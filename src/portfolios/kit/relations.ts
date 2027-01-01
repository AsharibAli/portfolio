/**
 * How the records relate, as the data states it: typed, de-duplicated edges between records,
 * each carrying the exact strings (with their JSON paths) that justify it, plus the URL and
 * host rules those edges use.
 *
 *   const edges = recordRelations(profile);   // every relation, typed, with evidence
 *   const stated = statedLinks(profile);      // only what the record states (links, skill evidence)
 *   const pairs = linkedProjects(profile);    // role → project, "address" or "site"
 *   normalizeUrl("https://www.Mavick.si/");   // "mavick.si"
 *   hostFamily("kit.eduhub.dev").key;         // "eduhub.dev"
 *
 * Relation types (print `RELATION_RULES` beside any view that draws them):
 * - "summary-link": the summary links a record's own URL (Safock, EduHub, GIAIC roles).
 * - "bullet-to-project": a role's bullet links a project's address, or a page on the project's
 *   site (same registrable domain, not a shared platform or generic host).
 * - "reference-to-project": an achievement's reference links a project's address or site.
 * - "same-url": two records hold the same URL (after `normalizeUrl`), when none of the three
 *   above already relates them.
 * - "same-site": two records hold URLs on the same site (`sameSite`), when nothing above does.
 * - "shared-tag": two projects carry the same canonical tag (`canonicalTag`).
 * - "skill-evidence": the reviewed skill → project table (./skill-evidence), nothing else.
 * - "title-mention": a record's text names another record's title (company, school, project or
 *   achievement title) exactly, case and all, as whole words; `GENERIC_TITLES` are never matched.
 *
 * Honesty bar: an edge exists only when its evidence strings exist in the data (every
 * `evidence[].path` points into resume-data.json and `text` is the string found there, or the
 * part of it that matched). Similarity (shared tags, same site) is typed as such and kept out of
 * `statedLinks`. Skills relate to projects only through `skillEvidence`, so a skill name in a
 * description is not a title mention. Post dates and kinds never make an edge.
 *
 * Pure module: no React, no DOM, no clock. `recordRelations` is cached per profile object and
 * deeply frozen, so it is safe in render and at module scope.
 */
import {
  canonicalTag,
  profileEntries,
  type Profile,
  type ProfileEntry,
  type ProfileEntryKind,
  type Project,
  type WorkItem,
} from "./profile";
import { HOST_TAXONOMY, platformOf, registrableDomain, type HostRule } from "./record";
import { describeMatch, skillEvidence, type SkillMatch } from "./skill-evidence";
import { formatJsonPath } from "./source";

/* ────────────────────────────────────────────────────────────────────────
 * URLs
 * ──────────────────────────────────────────────────────────────────────── */

/** Query parameters that only track a visit (matched on the decoded key, any case). */
const TRACKING_PARAM = /^(?:utm_[\w-]*|fbclid|gclid|dclid|gbraid|wbraid|msclkid|yclid|igshid|mc_cid|mc_eid|ref_src|ref_url|rcm|trk|trkInfo|lipi|si)$/i;
/** X/Twitter add `s` (share source) and `t` (share token) to status links. */
const X_TRACKING_PARAM = /^(?:s|t)$/;
/** Sites whose paths (user names, repositories, post slugs) ignore letter case. */
const CASE_INSENSITIVE_PATHS = new Set(["github.com", "x.com", "twitter.com", "linkedin.com", "instagram.com", "facebook.com", "t.me"]);

/**
 * A comparison key for a URL, so two spellings of the same address compare equal. It is not a
 * URL to link to (always link the data's own `href`). Rules:
 * - The scheme is dropped (http and https are the same address), as are a leading "www.",
 *   a trailing dot, user info, ports 80 and 443, duplicate slashes and trailing slashes.
 *   The host is lower-cased; other ports stay (":8080").
 * - The path keeps its case, except on sites whose paths ignore it (github.com, x.com,
 *   twitter.com, linkedin.com, instagram.com, facebook.com, t.me: lower-cased). Percent escapes
 *   are upper-cased.
 * - The query keeps every parameter except tracking ones (utm_*, fbclid, gclid, igshid, rcm,
 *   trk, si…, and s/t on x.com and twitter.com), sorted by key (stable for repeated keys).
 * - The fragment ("#…") is dropped: it names a place in the same document.
 * - "mailto:" addresses come back as "mailto:" + the lower-cased address; other schemes as
 *   the URL parser writes them; a string that doesn't parse, trimmed and lower-cased.
 *
 *   normalizeUrl("https://www.linkedin.com/posts/x-Yp/?utm_source=share&rcm=A") // "linkedin.com/posts/x-yp"
 *   normalizeUrl("http://Mavick.si:443/")                                       // "mavick.si"
 */
export function normalizeUrl(url: string): string {
  const raw = url.trim();
  if (!raw) return "";
  if (/^mailto:/i.test(raw)) return `mailto:${raw.slice(7).trim().toLowerCase()}`;
  let parsed: URL;
  try {
    parsed = new URL(/^[a-z][a-z\d+.-]*:/i.test(raw) ? raw : `https://${raw.replace(/^\/\//, "")}`);
  } catch {
    return raw.toLowerCase();
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return parsed.href;

  const host = parsed.hostname.toLowerCase().replace(/\.+$/, "").replace(/^www\.(?=[^.]+\.)/, "");
  const port = parsed.port && parsed.port !== "80" && parsed.port !== "443" ? `:${parsed.port}` : "";
  let path = parsed.pathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "");
  if (CASE_INSENSITIVE_PATHS.has(registrableDomain(host))) path = path.toLowerCase();
  path = path.replace(/%[\da-f]{2}/gi, (escape) => escape.toUpperCase());

  const xHost = host === "x.com" || host === "twitter.com" || host.endsWith(".twitter.com");
  const params = [...parsed.searchParams.entries()]
    .filter(([key]) => key !== "" && !TRACKING_PARAM.test(key) && !(xHost && X_TRACKING_PARAM.test(key)))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const query = params.length ? `?${new URLSearchParams(params).toString()}` : "";
  return `${host}${port}${path}${query}`;
}

/* ────────────────────────────────────────────────────────────────────────
 * Hosts
 * ──────────────────────────────────────────────────────────────────────── */

/** One row of `GENERIC_HOSTS`. */
export interface GenericHost {
  /** The registrable domain the row matches (the domain itself or any subdomain). */
  readonly domain: string;
  readonly name: string;
}

/**
 * Hosts that are not in `HOST_TAXONOMY` but still hold many unrelated people's pages, so two
 * links on them say nothing about each other (frozen; print it beside a same-site view):
 * bounty, hackathon and event listings, page builders and docs hosts that give each user a
 * subdomain or path, cloud storage and app hosts, and reference sites. Together with
 * `isSharedPlatform` it decides what `sameSite` ignores.
 */
export const GENERIC_HOSTS: readonly GenericHost[] = Object.freeze(
  (
    [
      ["superteam.fun", "Superteam Earn (bounty listings)"],
      ["devpost.com", "Devpost"],
      ["dorahacks.io", "DoraHacks"],
      ["hackquest.io", "HackQuest"],
      ["ethglobal.com", "ETHGlobal"],
      ["lu.ma", "Luma (events)"],
      ["eventbrite.com", "Eventbrite"],
      ["meetup.com", "Meetup"],
      ["notion.site", "Notion (published pages)"],
      ["notion.so", "Notion"],
      ["gitbook.io", "GitBook"],
      ["readthedocs.io", "Read the Docs"],
      ["webflow.io", "Webflow"],
      ["wixsite.com", "Wix"],
      ["framer.website", "Framer"],
      ["carrd.co", "Carrd"],
      ["canva.site", "Canva sites"],
      ["replit.app", "Replit"],
      ["repl.co", "Replit"],
      ["streamlit.app", "Streamlit"],
      ["hf.space", "Hugging Face Spaces"],
      ["amazonaws.com", "Amazon Web Services"],
      ["cloudfront.net", "Amazon CloudFront"],
      ["azurewebsites.net", "Azure App Service"],
      ["forms.gle", "Google Forms"],
      ["calendly.com", "Calendly"],
      ["figma.com", "Figma"],
      ["behance.net", "Behance"],
      ["dribbble.com", "Dribbble"],
      ["kaggle.com", "Kaggle"],
      ["stackoverflow.com", "Stack Overflow"],
      ["producthunt.com", "Product Hunt"],
      ["coursera.org", "Coursera"],
      ["udemy.com", "Udemy"],
      ["wikipedia.org", "Wikipedia"],
      ["archive.org", "Internet Archive"],
    ] as const
  ).map(([domain, name]) => Object.freeze({ domain, name })),
);

function hostKey(input: string): string {
  const value = input.trim().toLowerCase();
  if (!value) return "";
  if (value.startsWith("mailto:") || (!value.includes("://") && value.includes("@"))) {
    return value.slice(value.lastIndexOf("@") + 1).replace(/\.+$/, "").replace(/^www\./, "");
  }
  const normalized = normalizeUrl(value.includes("://") ? value : `https://${value}`);
  return normalized.split(/[/?:]/)[0] ?? "";
}

const isIp = (host: string): boolean => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.startsWith("[");

/** True when the host (or URL, or email) is on `GENERIC_HOSTS`. Pure. */
export function isGenericHost(host: string): boolean {
  const value = hostKey(host);
  return GENERIC_HOSTS.some((row) => value === row.domain || value.endsWith(`.${row.domain}`));
}

/**
 * The registrable domain two links must share to be "the same site", or null when the host
 * can't say anything about a site: empty, an IP address, a single label, a shared platform
 * (`isSharedPlatform`: github.com, linkedin.com, x.com, *.vercel.app…) or a `GENERIC_HOSTS`
 * row. Pure.
 */
function siteOf(host: string): string | null {
  const value = hostKey(host);
  if (!value || isIp(value) || !value.includes(".")) return null;
  if (platformOf(value) || isGenericHost(value)) return null;
  return registrableDomain(value);
}

/**
 * True when two hosts (or URLs, or emails) are on the same site: the same registrable domain
 * (`registrableDomain`), neither on a shared platform nor a generic host. "kit.eduhub.dev" and
 * "eduhub.dev" are; "github.com/a" and "github.com/b" are not; "a.vercel.app" and
 * "b.vercel.app" are not. Pure.
 *
 *   sameSite(bulletLink.host, project.host)
 */
export function sameSite(a: string, b: string): boolean {
  const site = siteOf(a);
  return site !== null && site === siteOf(b);
}

/**
 * "hosting": a per-user subdomain of an app host (*.vercel.app, *.github.io);
 * "platform": a shared platform (github.com, linkedin.com, medium.com and their subdomains);
 * "country": a site under a multi-part country suffix (*.com.pk, *.org.pk → ".pk");
 * "site": any other site, by registrable domain (kit.eduhub.dev → eduhub.dev).
 */
export type HostFamilyType = "hosting" | "platform" | "country" | "site";

/** A host's family (see `hostFamily`). */
export interface HostFamily {
  /** Stable grouping key: "vercel.app", "github.com", ".pk", "eduhub.dev". */
  readonly key: string;
  /** Printable pattern: "*.vercel.app", "github.com", "*.pk", "eduhub.dev". */
  readonly label: string;
  /** Printable name: "Vercel", "GitHub", "Pakistan", "eduhub.dev". */
  readonly name: string;
  readonly type: HostFamilyType;
  /** The `HOST_TAXONOMY` row behind the family (for "country", the suffix row), or null for "site". */
  readonly rule: HostRule | null;
}

/**
 * The family a host belongs to, for grouping projects or links by where they live, coarser than
 * the host and built on `HOST_TAXONOMY`: hosting subdomains fold into their host
 * ("talkn-rho.vercel.app" → "vercel.app", type "hosting"); a shared platform's hosts into the
 * platform ("asharibali.medium.com" → "medium.com", "platform"); sites under a multi-part
 * country suffix into the country ("hamqadam.com.pk" and "jamiat.org.pk" → ".pk", "country");
 * everything else into its registrable domain ("kit.eduhub.dev" → "eduhub.dev", "site").
 * Single-label country domains are not folded (".co", ".si", ".ai" are used as generic
 * suffixes): "mavick.si" → "mavick.si". Accepts a host, URL or email; empty input gives key "".
 * Pure; the rule is editorial, so print `label`/`name` beside a view that groups by it.
 *
 *   const families = groupBy(profile.projects, (p) => hostFamily(p.host).key);
 */
export function hostFamily(host: string): HostFamily {
  const value = hostKey(host);
  const platform = value ? platformOf(value) : null;
  if (platform) {
    const hosting = platform.type === "hosting";
    return Object.freeze({
      key: platform.domain,
      label: hosting ? `*.${platform.domain}` : platform.domain,
      name: platform.name,
      type: hosting ? "hosting" : "platform",
      rule: platform,
    });
  }
  const domain = value && !isIp(value) ? registrableDomain(value) : value;
  let suffix: HostRule | null = null;
  for (const rule of HOST_TAXONOMY) {
    if (rule.type !== "suffix" || !domain.endsWith(`.${rule.domain}`)) continue;
    if (!suffix || rule.domain.length > suffix.domain.length) suffix = rule;
  }
  if (suffix) {
    const tld = suffix.domain.slice(suffix.domain.lastIndexOf(".") + 1);
    return Object.freeze({
      key: `.${tld}`,
      label: `*.${tld}`,
      name: suffix.name.replace(/\s*\(.*\)\s*$/, ""),
      type: "country",
      rule: suffix,
    });
  }
  return Object.freeze({ key: domain, label: domain, name: domain, type: "site", rule: null });
}

/* ────────────────────────────────────────────────────────────────────────
 * Relations: types
 * ──────────────────────────────────────────────────────────────────────── */

/** Every relation type, in the order `recordRelations` lists them (frozen). */
export const RELATION_TYPES = Object.freeze([
  "summary-link",
  "bullet-to-project",
  "reference-to-project",
  "same-url",
  "same-site",
  "shared-tag",
  "skill-evidence",
  "title-mention",
] as const);

export type RelationType = (typeof RELATION_TYPES)[number];

/** Each type's rule in one plain sentence, for a legend or a "how links are made" note (frozen). */
export const RELATION_RULES: Readonly<Record<RelationType, string>> = Object.freeze({
  "summary-link": "The summary links this record's own address.",
  "bullet-to-project": "A bullet of this role links the project's address, or a page on the project's own site.",
  "reference-to-project": "A reference of this achievement links the project's address, or a page on its own site.",
  "same-url": "Both records hold the same address.",
  "same-site": "Both records link pages on the same site (shared platforms such as GitHub, LinkedIn, X or Vercel don't count).",
  "shared-tag": "Both projects carry the same tag.",
  "skill-evidence": "The reviewed evidence table matches this project to the skill.",
  "title-mention": "This record's text names the other record exactly.",
});

/** What a relation endpoint is: a `profileEntries` kind, or "summary" for the about line, the summary and its links. */
export type RelationNodeKind = ProfileEntryKind | "summary";

/** The node id of the about line, the summary and its links (every other node is a `profileEntries` id). */
export const SUMMARY_NODE = "summary";

/** One string from the data that justifies an edge. */
export interface RelationEvidence {
  /** Which endpoint it belongs to. */
  readonly side: "from" | "to";
  /** Its JSON path in resume-data.json: "work[0].bulletPoints[0].links[0].url", "projects[3].techStack[1]". */
  readonly path: string;
  /**
   * The string at `path`, or the part of it that matched: a URL as written, a tag as written
   * ("Nextjs"), the matched words of a description or title, a skill.
   */
  readonly text: string;
  /**
   * The whole field the evidence belongs to when that reads better than `text`: the bullet's
   * text for a bullet link, the sentence or description a title mention sits in. Null otherwise.
   */
  readonly context: string | null;
  /** A short citation: "IJT, bullet 1, link 1", "Project: Mavick", "Skill: Solidity". */
  readonly source: string;
  /** For URL evidence: whether this occurrence matched by "address" or "site"; null otherwise. */
  readonly match: "address" | "site" | null;
}

/** One typed edge between two records (see `recordRelations`). */
export interface RecordRelation {
  /** Unique and stable for the same data: "<type>:<from>~<to>". */
  readonly id: string;
  readonly type: RelationType;
  /** Node id: "summary" or a `profileEntries` id ("work-giaic", "project-mavick", "skill-solidity"). */
  readonly from: string;
  readonly to: string;
  readonly fromKind: RelationNodeKind;
  readonly toKind: RelationNodeKind;
  /**
   * True when the relation reads one way: summary → record, role → project, achievement →
   * project, skill → project, mentioner → mentioned. False for same-url, same-site and
   * shared-tag, whose `from` is simply the endpoint listed first (summary, then `profileEntries` order).
   */
  readonly directed: boolean;
  /** For URL types, "address" when any evidence matched by address, else "site"; null for other types. */
  readonly match: "address" | "site" | null;
  /** The canonical tags two projects share ("shared-tag" only; empty otherwise). */
  readonly tags: readonly string[];
  /** A short, factual caption: "same address: mavick.si", "shared tags: Next.js, TypeScript", "tagged Solidity", "names “Safock”". */
  readonly reason: string;
  /** The strings that justify the edge, from-side first, in data order. Never empty. */
  readonly evidence: readonly RelationEvidence[];
}

/* ────────────────────────────────────────────────────────────────────────
 * Relations: building
 * ──────────────────────────────────────────────────────────────────────── */

/**
 * Record titles that are common words or phrases, so a sentence can contain them without naming
 * the record (frozen, reviewed against the data). They are never matched as title mentions.
 */
export const GENERIC_TITLES: readonly string[] = Object.freeze(["Portfolio", "Mini Projects", "AI Terms", "Ecommerce Store"]);

interface Occurrence {
  owner: string;
  kind: "summary" | "company" | "bullet" | "project" | "reference" | "social" | "website";
  url: string;
  norm: string;
  site: string | null;
  host: string;
  path: string;
  source: string;
  context: string | null;
}

interface Draft {
  type: RelationType;
  from: string;
  to: string;
  directed: boolean;
  match: "address" | "site" | null;
  tags: string[];
  reason: string;
  evidence: RelationEvidence[];
}

const path = (...segments: (string | number)[]): string => formatJsonPath(segments);

function evidence(
  side: "from" | "to",
  at: string,
  text: string,
  source: string,
  context: string | null = null,
  match: "address" | "site" | null = null,
): RelationEvidence {
  return { side, path: at, text, context, source, match };
}

/** Index of each raw tech-stack entry behind a canonical tag of the project (first one wins). */
function tagPaths(project: Project): Map<string, { at: string; text: string }> {
  const map = new Map<string, { at: string; text: string }>();
  const offset = project.techStack.length - project.tags.length; // 1 when the category tag was consumed
  project.tags.forEach((tag, index) => {
    const canonical = canonicalTag(tag);
    if (!map.has(canonical)) map.set(canonical, { at: path("projects", project.index, "techStack", index + offset), text: tag });
  });
  return map;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildRelations(profile: Profile): readonly RecordRelation[] {
  const entries = profileEntries(profile);
  const order = new Map<string, number>([[SUMMARY_NODE, 0]]);
  const kindOf = new Map<string, RelationNodeKind>([[SUMMARY_NODE, "summary"]]);
  entries.forEach((entry, index) => {
    order.set(entry.id, index + 1);
    kindOf.set(entry.id, entry.kind);
  });
  const ofKind = <K extends ProfileEntry["kind"]>(kind: K) =>
    entries.filter((entry): entry is Extract<ProfileEntry, { kind: K }> => entry.kind === kind);
  const work = ofKind("work");
  const projects = ofKind("project");
  const achievements = ofKind("achievement");
  const education = ofKind("education");
  const skills = ofKind("skill");
  const socials = ofKind("social");
  const website = entries.find((entry) => entry.kind === "website");

  const drafts: Draft[] = [];

  /* ── URL occurrences ── */
  const occurrences: Occurrence[] = [];
  const addUrl = (owner: string, kind: Occurrence["kind"], url: string, at: string, source: string, context: string | null = null) => {
    const href = url.trim();
    if (!href || /^mailto:/i.test(href)) return;
    occurrences.push({ owner, kind, url: href, norm: normalizeUrl(href), site: siteOf(href), host: hostKey(href), path: at, source, context });
  };
  let summaryLink = 0;
  for (const part of profile.summaryParts) {
    if (!part.href) continue;
    addUrl(SUMMARY_NODE, "summary", part.href, path("summaryLinks", summaryLink, "url"), `Summary, link ${summaryLink + 1}`, part.text);
    summaryLink += 1;
  }
  work.forEach((entry, i) => {
    const { item } = entry;
    addUrl(entry.id, "company", item.href, path("work", i, "link"), item.company);
    item.bullets.forEach((bullet, j) =>
      bullet.links.forEach((link, k) =>
        addUrl(entry.id, "bullet", link.href, path("work", i, "bulletPoints", j, "links", k, "url"), `${item.company}, bullet ${j + 1}, link ${k + 1}`, bullet.text),
      ),
    );
  });
  projects.forEach((entry) =>
    addUrl(entry.id, "project", entry.item.href, path("projects", entry.item.index, "link", "href"), `Project: ${entry.item.title}`),
  );
  achievements.forEach((entry) =>
    entry.item.references.forEach((reference, j) =>
      addUrl(entry.id, "reference", reference.href, path("achievements", entry.item.index, "reference", j, "url"), `Achievement: ${entry.item.title}, reference ${j + 1}`, entry.item.title),
    ),
  );
  socials.forEach((entry, i) => addUrl(entry.id, "social", entry.item.href, path("contact", "social", i, "url"), `Social: ${entry.item.name}`));
  if (website?.href) addUrl(website.id, "website", website.href, path("personalWebsiteUrl"), "Contact, website");

  type UrlMatch = { a: Occurrence; b: Occurrence; match: "address" | "site" };
  const pairs = new Map<string, { a: string; b: string; matches: UrlMatch[] }>();
  for (let i = 0; i < occurrences.length; i += 1) {
    for (let j = i + 1; j < occurrences.length; j += 1) {
      let a = occurrences[i]!;
      let b = occurrences[j]!;
      if (a.owner === b.owner) continue;
      const match = a.norm === b.norm ? "address" : a.site !== null && a.site === b.site ? "site" : null;
      if (!match) continue;
      if (order.get(a.owner)! > order.get(b.owner)!) [a, b] = [b, a];
      const key = `${a.owner}~${b.owner}`;
      const pair = pairs.get(key) ?? { a: a.owner, b: b.owner, matches: [] };
      pair.matches.push({ a, b, match });
      pairs.set(key, pair);
    }
  }

  const urlEvidence = (matches: UrlMatch[], fromOwner: string): RelationEvidence[] => {
    const from: RelationEvidence[] = [];
    const to: RelationEvidence[] = [];
    const seen = new Set<string>();
    for (const { a, b, match } of matches) {
      for (const occ of [a, b]) {
        const side = occ.owner === fromOwner ? "from" : "to";
        const key = `${side}|${occ.path}`;
        if (seen.has(key)) continue;
        seen.add(key);
        (side === "from" ? from : to).push(evidence(side, occ.path, occ.url, occ.source, occ.context, match));
      }
    }
    // An occurrence that matched by address on one pairing and by site on another reads "address".
    const strongest = (list: RelationEvidence[]) =>
      list.map((item) =>
        item.match === "site" && matches.some((m) => m.match === "address" && (m.a.path === item.path || m.b.path === item.path))
          ? { ...item, match: "address" as const }
          : item,
      );
    return [...strongest(from), ...strongest(to)];
  };

  const urlReason = (type: RelationType, matches: UrlMatch[]): string => {
    const address = matches.find((m) => m.match === "address");
    if (address) return `${type === "same-url" ? "same address" : "links"}: ${address.a.norm}`;
    const first = matches[0]!;
    return `same site: ${first.a.site}`;
  };

  for (const { a, b, matches } of pairs.values()) {
    const kindA = kindOf.get(a)!;
    const kindB = kindOf.get(b)!;
    const hasAddress = (list: UrlMatch[]) => list.some((m) => m.match === "address");
    const push = (type: RelationType, from: string, to: string, directed: boolean, list: UrlMatch[], reason: string) =>
      drafts.push({
        type,
        from,
        to,
        directed,
        match: hasAddress(list) ? "address" : "site",
        tags: [],
        reason,
        evidence: urlEvidence(list, from),
      });

    if (kindA === "summary") {
      const address = matches.filter((m) => m.match === "address");
      if (address.length) {
        push("summary-link", a, b, true, address, `summary link “${address[0]!.a.context ?? ""}”: ${address[0]!.a.norm}`);
        continue;
      }
    }
    const pairKinds = new Set([kindA, kindB]);
    if (pairKinds.has("work") && pairKinds.has("project")) {
      const role = kindA === "work" ? a : b;
      const viaBullets = matches.filter((m) => (m.a.owner === role ? m.a : m.b).kind === "bullet");
      if (viaBullets.length) {
        const project = role === a ? b : a;
        push("bullet-to-project", role, project, true, viaBullets, urlReason("bullet-to-project", viaBullets));
        continue;
      }
    }
    if (pairKinds.has("achievement") && pairKinds.has("project")) {
      const honour = kindA === "achievement" ? a : b;
      const viaReferences = matches.filter((m) => (m.a.owner === honour ? m.a : m.b).kind === "reference");
      if (viaReferences.length) {
        const project = honour === a ? b : a;
        push("reference-to-project", honour, project, true, viaReferences, urlReason("reference-to-project", viaReferences));
        continue;
      }
    }
    const address = matches.filter((m) => m.match === "address");
    if (address.length) push("same-url", a, b, false, address, urlReason("same-url", address));
    else push("same-site", a, b, false, matches, urlReason("same-site", matches));
  }

  /* ── Shared tags ── */
  const tagIndex = projects.map((entry) => tagPaths(entry.item));
  for (let i = 0; i < projects.length; i += 1) {
    for (let j = i + 1; j < projects.length; j += 1) {
      const tagsA = tagIndex[i]!;
      const tagsB = tagIndex[j]!;
      const shared = [...tagsA.keys()].filter((tag) => tagsB.has(tag));
      if (!shared.length) continue;
      const a = projects[i]!;
      const b = projects[j]!;
      drafts.push({
        type: "shared-tag",
        from: a.id,
        to: b.id,
        directed: false,
        match: null,
        tags: shared,
        reason: `shared tag${shared.length > 1 ? "s" : ""}: ${shared.join(", ")}`,
        evidence: [
          ...shared.map((tag) => evidence("from", tagsA.get(tag)!.at, tagsA.get(tag)!.text, `Project: ${a.item.title}, tags`)),
          ...shared.map((tag) => evidence("to", tagsB.get(tag)!.at, tagsB.get(tag)!.text, `Project: ${b.item.title}, tags`)),
        ],
      });
    }
  }

  /* ── Skill evidence ── */
  const projectEntry = new Map(projects.map((entry) => [entry.item.id, entry]));
  skillEvidence(profile).forEach((line, skillIndex) => {
    const skill = skills[skillIndex];
    if (!skill) return;
    for (const project of line.projects) {
      const entry = projectEntry.get(project.id);
      const match: SkillMatch | undefined = line.matchedBy[project.id];
      if (!entry || !match) continue;
      const tags = tagPaths(project);
      const source = `Project: ${project.title}`;
      const toSide: RelationEvidence[] = [];
      const addTag = (tag: string) => {
        const found = tags.get(tag);
        if (found) toSide.push(evidence("to", found.at, found.text, `${source}, tags`));
      };
      if (match.by === "tag") addTag(match.tag);
      else if (match.by === "allOf") match.tags.forEach(addTag);
      else if (match.by === "kind") {
        toSide.push(evidence("to", path("projects", project.index, "techStack", 0), project.techStack[0] ?? "", `${source}, category`));
      } else {
        toSide.push(evidence("to", path("projects", project.index, "description"), match.text, `${source}, description`, project.description));
      }
      drafts.push({
        type: "skill-evidence",
        from: skill.id,
        to: entry.id,
        directed: true,
        match: null,
        tags: [],
        reason: describeMatch(match),
        evidence: [evidence("from", path("skills", skillIndex), line.skill, `Skill: ${line.skill}`), ...toSide],
      });
    }
  });

  /* ── Title mentions ── */
  interface Target {
    node: string;
    name: string;
    at: string;
    source: string;
  }
  const targets: Target[] = [
    ...work.map((entry, i) => ({ node: entry.id, name: entry.item.company, at: path("work", i, "company"), source: entry.item.company })),
    ...education.map((entry, i) => ({ node: entry.id, name: entry.item.school, at: path("education", i, "school"), source: entry.item.school })),
    ...projects.map((entry) => ({ node: entry.id, name: entry.item.title, at: path("projects", entry.item.index, "title"), source: `Project: ${entry.item.title}` })),
    ...achievements.map((entry) => ({ node: entry.id, name: entry.item.title, at: path("achievements", entry.item.index, "title"), source: `Achievement: ${entry.item.title}` })),
  ].filter((target) => target.name.length >= 2 && !GENERIC_TITLES.includes(target.name));
  // A name two different records share can't say which one is meant: it never matches.
  const owners = new Map<string, Set<string>>();
  for (const target of targets) owners.set(target.name, (owners.get(target.name) ?? new Set()).add(target.node));
  const matchers = targets
    .filter((target) => owners.get(target.name)!.size === 1)
    .map((target) => ({ target, pattern: new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(target.name)}(?![\\p{L}\\p{N}])`, "gu") }));

  const mentionDrafts = new Map<string, Draft>();
  const scan = (owner: string, text: string, at: string, source: string, isOwnName: boolean) => {
    if (!text) return;
    const spans: Array<{ start: number; end: number; target: Target }> = [];
    for (const { target, pattern } of matchers) {
      if (isOwnName && target.node === owner) continue; // the field is the record's own name
      for (const found of text.matchAll(pattern)) spans.push({ start: found.index, end: found.index + found[0].length, target });
    }
    // Longest match wins where names overlap ("Safock DeFi" over "Safock"); the record's own name
    // takes its span, so its words never count as a mention of a shorter title.
    spans.sort((x, y) => x.start - y.start || y.end - y.start - (x.end - x.start));
    let reach = -1;
    for (const span of spans) {
      if (span.start < reach) continue;
      reach = span.end;
      if (span.target.node === owner) continue;
      const key = `${owner}~${span.target.node}`;
      const draft =
        mentionDrafts.get(key) ??
        ({ type: "title-mention", from: owner, to: span.target.node, directed: true, match: null, tags: [], reason: `names “${span.target.name}”`, evidence: [] } satisfies Draft);
      draft.evidence.push(evidence("from", at, text.slice(span.start, span.end), source, text));
      mentionDrafts.set(key, draft);
    }
  };
  scan(SUMMARY_NODE, profile.about, path("about"), "About", false);
  scan(SUMMARY_NODE, profile.summary, path("summary"), "Summary", false);
  work.forEach((entry, i) => {
    const { item } = entry;
    scan(entry.id, item.description, path("work", i, "description"), `${item.company}, description`, false);
    item.bullets.forEach((bullet, j) => {
      scan(entry.id, bullet.text, path("work", i, "bulletPoints", j, "text"), `${item.company}, bullet ${j + 1}`, false);
      bullet.links.forEach((link, k) =>
        scan(entry.id, link.label, path("work", i, "bulletPoints", j, "links", k, "name"), `${item.company}, bullet ${j + 1}, link ${k + 1}`, false),
      );
    });
  });
  education.forEach((entry, i) => scan(entry.id, entry.item.degree, path("education", i, "degree"), `${entry.item.school}, degree`, false));
  projects.forEach((entry) =>
    scan(entry.id, entry.item.description, path("projects", entry.item.index, "description"), `Project: ${entry.item.title}, description`, false),
  );
  achievements.forEach((entry) =>
    scan(entry.id, entry.item.title, path("achievements", entry.item.index, "title"), `Achievement: ${entry.item.title}`, true),
  );
  const targetOf = new Map(targets.map((target) => [target.node, target]));
  for (const draft of mentionDrafts.values()) {
    const target = targetOf.get(draft.to)!;
    draft.evidence.push(evidence("to", target.at, target.name, target.source));
    drafts.push(draft);
  }

  /* ── Order, ids, freeze ── */
  const typeRank = new Map<RelationType, number>(RELATION_TYPES.map((type, index) => [type, index]));
  drafts.sort(
    (x, y) =>
      typeRank.get(x.type)! - typeRank.get(y.type)! ||
      order.get(x.from)! - order.get(y.from)! ||
      order.get(x.to)! - order.get(y.to)!,
  );
  return Object.freeze(
    drafts.map((draft) =>
      Object.freeze({
        id: `${draft.type}:${draft.from}~${draft.to}`,
        type: draft.type,
        from: draft.from,
        to: draft.to,
        fromKind: kindOf.get(draft.from)!,
        toKind: kindOf.get(draft.to)!,
        directed: draft.directed,
        match: draft.match,
        tags: Object.freeze([...draft.tags]),
        reason: draft.reason,
        evidence: Object.freeze(draft.evidence.map((item) => Object.freeze(item))),
      }),
    ),
  );
}

const cache = new WeakMap<Profile, readonly RecordRelation[]>();

/**
 * Every relation between records the data supports, typed (`RELATION_TYPES`), one edge per
 * (type, pair), each with its evidence: the exact strings and their JSON paths. Nodes are
 * `profileEntries` ids plus `SUMMARY_NODE` ("summary": the about line, the summary and its
 * links). Rules per type are in the module header and `RELATION_RULES`; in short:
 * - URL types (summary-link, bullet-to-project, reference-to-project, same-url, same-site)
 *   compare every link of two records by `normalizeUrl` ("address") or `sameSite` ("site").
 *   A pair gets at most one URL edge, the most specific type in that order, so the IJT role
 *   and the Jamiat Website project are "bullet-to-project", not also "same-url".
 *   Role emails, the location map link and the avatar take no part.
 * - shared-tag: one edge per project pair with all canonical tags they share (`tags`).
 *   Filter by `tags.length` or by a tag's frequency (`profile.projectTags`) for a sparse view.
 * - skill-evidence: exactly the pairs `skillEvidence` lists, `reason` from `describeMatch`.
 * - title-mention: whole-word, case-sensitive mentions of a company, school, project or
 *   achievement title in another record's text (about, summary, role descriptions, bullets
 *   and bullet link names, degrees, project descriptions, achievement titles); the longest
 *   overlapping name wins, names shared by two records and `GENERIC_TITLES` never match, and
 *   skills are never targets (skills relate only through skill-evidence).
 * Different types may join the same pair (a role → project bullet link and a title mention).
 * Sorted by type, then `from`, then `to` in record order. Deterministic; cached per profile
 * and deeply frozen, so it is safe in render and at module scope.
 *
 *   const edges = recordRelations(profile).filter((e) => e.type === "bullet-to-project");
 *   const sparseTags = recordRelations(profile).filter((e) => e.type === "shared-tag" && e.tags.length >= 2);
 *   <li>{edge.reason} <cite>{edge.evidence.map((e) => e.source).join("; ")}</cite></li>
 */
export function recordRelations(profile: Profile): readonly RecordRelation[] {
  const cached = cache.get(profile);
  if (cached) return cached;
  const relations = buildRelations(profile);
  cache.set(profile, relations);
  return relations;
}

/** Options of `statedLinks`. */
export interface StatedLinksOptions {
  /** Leave out the undirected "same-url" co-citations: only edges where one record links the other. Default false. */
  readonly directedOnly?: boolean;
}

/**
 * Only the relations the record states outright, never similarity or inference: summary
 * links, bullet and reference links to a project's exact address, identical URLs held by two
 * records ("same-url"), and the reviewed skill evidence. Leaves out same-site matches
 * (including site-only bullet links), shared tags and title mentions. A subset of
 * `recordRelations` (the same objects), in its order; a new array per call.
 *
 * "same-url" edges are undirected co-citations (`directed: false`): both records cite the
 * same address (a role and an achievement citing one LinkedIn post), and neither links the
 * other. Never draw them as an arrow or say "X links Y"; print their `reason` / the
 * `RELATION_RULES` line ("Both records hold the same address."), draw them without a head, or
 * pass `{ directedOnly: true }` for a view of who links whom.
 *
 *   const sightLines = statedLinks(profile).filter((e) => e.fromKind !== "skill");
 *   const arrows = statedLinks(profile, { directedOnly: true });   // every edge reads from → to
 */
export function statedLinks(profile: Profile, options: StatedLinksOptions = {}): readonly RecordRelation[] {
  return recordRelations(profile).filter((edge) => {
    switch (edge.type) {
      case "same-url":
        return !options.directedOnly;
      case "summary-link":
      case "skill-evidence":
        return true;
      case "bullet-to-project":
      case "reference-to-project":
        return edge.match === "address";
      default:
        return false;
    }
  });
}

/** One role → project pair (see `linkedProjects`). */
export interface LinkedProject {
  readonly role: WorkItem;
  readonly project: Project;
  /** "address": a bullet links the project's own address; "site": only pages on its site. */
  readonly match: "address" | "site";
  /** The "bullet-to-project" edge, with the bullet links (and their bullet text as `context`) as evidence. */
  readonly relation: RecordRelation;
}

/**
 * Every role → project pair where one of the role's bullets links the project's address
 * ("address") or a page on the project's own site ("site", via `sameSite`): the
 * "bullet-to-project" edges of `recordRelations` with the profile's own WorkItem and Project
 * objects, roles and projects in data order. A role that links no project has no pair. A new
 * array per call (the edges are cached).
 *
 *   const threads = linkedProjects(profile).filter((p) => p.role.id === job.id);
 *   <p>{pair.match === "address" ? "links its address" : "links a page on its site"}</p>
 */
export function linkedProjects(profile: Profile): LinkedProject[] {
  const entries = profileEntries(profile);
  const roles = new Map(entries.flatMap((entry) => (entry.kind === "work" ? [[entry.id, entry.item] as const] : [])));
  const projects = new Map(entries.flatMap((entry) => (entry.kind === "project" ? [[entry.id, entry.item] as const] : [])));
  const pairs: LinkedProject[] = [];
  for (const relation of recordRelations(profile)) {
    if (relation.type !== "bullet-to-project") continue;
    const role = roles.get(relation.from);
    const project = projects.get(relation.to);
    if (role && project) pairs.push({ role, project, match: relation.match === "address" ? "address" : "site", relation });
  }
  return pairs;
}
