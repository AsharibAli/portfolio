/**
 * The record as text and as links: every human-readable line and every URL the profile
 * holds, each with a stable id and its place in the record, plus the host rules (registrable
 * domain, shared platform) that link views group by.
 *
 *   const lines = recordLines(profile);        // about, summary sentences, roles, bullets…
 *   const links = linkInventory(profile);      // every href and mailto, once per occurrence
 *   registrableDomain("kit.eduhub.dev");       // "eduhub.dev"
 *   isSharedPlatform("talkn-rho.vercel.app");  // true (app hosting)
 *
 * Honesty bar: nothing here adds facts. Lines are the profile's own text (verbatim, as
 * cleaned by `buildProfile`); links are the data's URLs; the host table is an editorial
 * taxonomy, so print `HOST_TAXONOMY` (or the rows a page uses) wherever a view groups by it
 * ("grouping is ours, counts are computed").
 *
 * Built on `profileEntries`, so the two never disagree about what exists or in what order.
 * Pure module: no React, no DOM, no clock. Safe during render; each call builds new arrays,
 * so derive once per render or in `useMemo` when the result feeds effects.
 */
import { hostOf, postDateFromUrl, profileEntries, type Profile, type ProfileEntry } from "./profile";
import { splitSentences } from "./sentences";
import { postedLabel } from "./utils";

/* ────────────────────────────────────────────────────────────────────────
 * Shared
 * ──────────────────────────────────────────────────────────────────────── */

/** Where in the record a line or link sits, in reading order. */
export type RecordSection =
  | "about"
  | "summary"
  | "work"
  | "education"
  | "projects"
  | "achievements"
  | "skills"
  | "highlights"
  | "socials"
  | "contact";

const ENTRY_PREFIX: Record<ProfileEntry["kind"], string> = {
  work: "work-",
  education: "education-",
  project: "project-",
  achievement: "achievement-",
  skill: "skill-",
  highlight: "highlight-",
  social: "social-",
  email: "",
  website: "",
};

/** The entry id without its kind prefix: "work-giaic" → "giaic". Unique within a kind. */
function segmentOf(entry: ProfileEntry): string {
  const prefix = ENTRY_PREFIX[entry.kind];
  return prefix && entry.id.startsWith(prefix) ? entry.id.slice(prefix.length) : entry.id;
}

// The sentence rules live in ./sentences (dependency-free, shared with ./timeline).
export { isAbbreviation, splitSentences } from "./sentences";

/* ────────────────────────────────────────────────────────────────────────
 * Lines
 * ──────────────────────────────────────────────────────────────────────── */

/**
 * What a line is within its item: "title" (role title, degree, project or achievement title,
 * highlight title, social name), "org" (company or school), "badge" (a role badge such as
 * "Remote"), "description" (role, project or highlight prose), "bullet", "reference" (an
 * achievement's reference label), "sentence" (a summary sentence), "about", "skill", "handle"
 * (a social handle), "email" (a role's contact address, or the main one under "contact"), and
 * the contact lines "location", "email", "website".
 */
export type RecordLineField =
  | "about"
  | "sentence"
  | "title"
  | "org"
  | "badge"
  | "description"
  | "bullet"
  | "reference"
  | "skill"
  | "handle"
  | "location"
  | "email"
  | "website";

/** One human-readable line of the record (see `recordLines`). */
export interface RecordLine {
  /**
   * Unique and stable for the same data: "about", "summary/sentence-2", "work/giaic/title",
   * "work/giaic/org", "work/giaic/badge-1", "work/giaic/description", "work/giaic/bullet-3",
   * "work/safock/email",
   * "education/virtual-university/title", "projects/mavick/description",
   * "achievements/<id>/reference-1", "skills/typescript", "highlights/experience/description",
   * "socials/github/handle", "contact/location". Segments are the item ids from `profileEntries`
   * (kind prefix dropped) and numbers are 1-based data positions. Prefix with your folder's
   * `pNNN-` and replace "/" for DOM ids.
   */
  id: string;
  /** Where the text lives: the same as `id`, except summary sentences, whose path is "summary". */
  path: string;
  section: RecordSection;
  field: RecordLineField;
  /** The text exactly as the profile holds it (never shortened or reworded). */
  text: string;
  /** The `profileEntries` id of the owning item ("work-giaic", "email"), or null for about, summary and location. */
  itemId: string | null;
  /** A short citation for the line: "GIAIC, bullet 3", "Project: Mavick", "Summary, sentence 1". */
  source: string;
  /** A personal highlight's line (`Highlight.personal`): plain personal list only. False otherwise. */
  personal: boolean;
  /** A sensitive highlight's line (`Highlight.sensitive`: age, status): plain list text only. */
  sensitive: boolean;
}

/**
 * Every human-readable line of the profile, in reading order: about; the summary, one line per
 * sentence (`splitSentences`); each role's title, company ("org"), badges, description,
 * bullets and contact email (field "email", section "work");
 * each study's degree ("title") and school ("org"); each project's title and description;
 * each achievement's title and reference labels; every skill; each highlight's title and
 * description (personal ones flagged `personal`, age and status also `sensitive`, exactly as
 * `Highlight` flags them); each social's name and handle; then location text, email and
 * website label. Empty texts are skipped (their numbering is kept). Ids are unique and stable
 * for the same data. Dates are not lines: show them with `periodLabel` (./labels). URLs are in
 * `linkInventory`, whose ids match the email, website and reference lines.
 *
 * Filter by `field`/`section` for a view: prose for a verb index is `about`, `sentence`,
 * `description` and `bullet` lines plus achievement titles; keep `personal` lines in one plain
 * personal list and never chart them. Pure; derive once (`useMemo`) when it feeds effects.
 *
 *   const lines = recordLines(profile);
 *   const bullets = lines.filter((line) => line.field === "bullet"); // 27 today
 *   const prose = lines.filter((line) => !line.personal && ["description", "bullet", "sentence"].includes(line.field));
 *   <li id={`p234-${line.id.replaceAll("/", "-")}`}>{line.text} <cite>{line.source}</cite></li>
 */
export function recordLines(profile: Profile): RecordLine[] {
  const lines: RecordLine[] = [];
  const add = (
    id: string,
    section: RecordSection,
    field: RecordLineField,
    text: string,
    itemId: string | null,
    source: string,
    flags: { path?: string; personal?: boolean; sensitive?: boolean } = {},
  ) => {
    if (!text) return;
    lines.push({
      id,
      path: flags.path ?? id,
      section,
      field,
      text,
      itemId,
      source,
      personal: flags.personal ?? false,
      sensitive: flags.sensitive ?? false,
    });
  };

  add("about", "about", "about", profile.about, null, "About");
  splitSentences(profile.summary).forEach((sentence, index) =>
    add(`summary/sentence-${index + 1}`, "summary", "sentence", sentence, null, `Summary, sentence ${index + 1}`, {
      path: "summary",
    }),
  );

  for (const entry of profileEntries(profile)) {
    const key = segmentOf(entry);
    switch (entry.kind) {
      case "work": {
        const { item } = entry;
        const base = `work/${key}`;
        add(`${base}/title`, "work", "title", item.title, entry.id, `${item.company}, title`);
        add(`${base}/org`, "work", "org", item.company, entry.id, item.company);
        item.badges.forEach((badge, index) =>
          add(`${base}/badge-${index + 1}`, "work", "badge", badge, entry.id, `${item.company}, badge ${index + 1}`),
        );
        add(`${base}/description`, "work", "description", item.description, entry.id, `${item.company}, description`);
        item.bullets.forEach((bullet, index) =>
          add(`${base}/bullet-${index + 1}`, "work", "bullet", bullet.text, entry.id, `${item.company}, bullet ${index + 1}`),
        );
        add(`${base}/email`, "work", "email", item.email ?? "", entry.id, `${item.company}, email`);
        break;
      }
      case "education": {
        const { item } = entry;
        add(`education/${key}/title`, "education", "title", item.degree, entry.id, `${item.school}, degree`);
        add(`education/${key}/org`, "education", "org", item.school, entry.id, item.school);
        break;
      }
      case "project": {
        const { item } = entry;
        add(`projects/${key}/title`, "projects", "title", item.title, entry.id, `Project: ${item.title}`);
        add(`projects/${key}/description`, "projects", "description", item.description, entry.id, `Project: ${item.title}, description`);
        break;
      }
      case "achievement": {
        const { item } = entry;
        add(`achievements/${key}/title`, "achievements", "title", item.title, entry.id, `Achievement: ${item.title}`);
        item.references.forEach((reference, index) =>
          add(
            `achievements/${key}/reference-${index + 1}`,
            "achievements",
            "reference",
            reference.label,
            entry.id,
            `Achievement: ${item.title}, reference ${index + 1}`,
          ),
        );
        break;
      }
      case "skill":
        add(`skills/${key}`, "skills", "skill", entry.item, entry.id, `Skill: ${entry.item}`);
        break;
      case "highlight": {
        const { item } = entry;
        const flags = { personal: item.personal, sensitive: item.sensitive };
        add(`highlights/${key}/title`, "highlights", "title", item.title, entry.id, `Highlight: ${item.title}`, flags);
        add(`highlights/${key}/description`, "highlights", "description", item.description, entry.id, `Highlight: ${item.title}`, flags);
        break;
      }
      case "social": {
        const { item } = entry;
        add(`socials/${key}/title`, "socials", "title", item.name, entry.id, `Social: ${item.name}`);
        add(`socials/${key}/handle`, "socials", "handle", item.handle, entry.id, `Social: ${item.name}, handle`);
        break;
      }
      case "email":
      case "website":
        break; // after the location, below
    }
  }

  add("contact/location", "contact", "location", profile.location.text, null, "Contact, location");
  add("contact/email", "contact", "email", profile.email, profile.email ? "email" : null, "Contact, email");
  add("contact/website", "contact", "website", profile.website.href ? profile.website.label : "", "website", "Contact, website");
  return lines;
}

/* ────────────────────────────────────────────────────────────────────────
 * Links
 * ──────────────────────────────────────────────────────────────────────── */

/**
 * Where a link comes from: "summary" (a summary link), "company" (a role's organisation
 * site), "bullet" (a bullet link), "role-email" (a role's contact address), "project",
 * "achievement-reference", "social", "email" (the main address), "website", "location" (the
 * map link behind the location text) and "avatar" (the photo's source URL: in the data, but
 * not a link the record cites; most link views drop it). The data has no study links.
 */
export type RecordLinkKind =
  | "summary"
  | "company"
  | "bullet"
  | "role-email"
  | "project"
  | "achievement-reference"
  | "social"
  | "email"
  | "website"
  | "location"
  | "avatar";

/** One URL occurrence in the record (see `linkInventory`). */
export interface RecordLink {
  /**
   * Unique and stable for the same data, and equal to `path`: "summary/link-1", "work/giaic/link"
   * (the company site), "work/giaic/bullet-3/link-1", "work/safock/email",
   * "projects/mavick/link", "achievements/<id>/reference-2", "socials/github", "contact/email",
   * "contact/website", "contact/location", "contact/avatar". A reference's id matches its
   * `recordLines` line ("achievements/<id>/reference-1"), as do role emails ("work/safock/email"),
   * "contact/email" and "contact/website".
   */
  id: string;
  /** Where the link sits in the record; the same string as `id`. */
  path: string;
  kind: RecordLinkKind;
  section: RecordSection;
  /** The URL as in the data (trimmed); emails as `mailto:` links. */
  href: string;
  /**
   * The link's own text: the data's link name for bullets, the summary words it covers, the
   * company, project or social name, "Reference 1" for references, the address for emails,
   * the site label, `location.text`, and "Profile photo" for the avatar.
   */
  label: string;
  /**
   * `hostOf(href)` ("linkedin.com", "ai.eduhub.dev"); for an email, its mail domain
   * ("safock.com"). Group with `registrableDomain(host)` or `isSharedPlatform(host)`.
   */
  host: string;
  /** The `profileEntries` id of the owning item ("work-giaic", "project-mavick", "email"), or null for summary, location and avatar links. */
  itemId: string | null;
  /** A short citation: "GIAIC, bullet 3, link 1", "Project: Mavick", "Social: GitHub". */
  source: string;
  /**
   * Post date (YYYY-MM-DD) decoded from an X status or LinkedIn activity URL by
   * `postDateFromUrl`, for every kind of link (bullet, reference, company, project, summary,
   * social…), or null. Label it "posted …".
   */
  postedOn: string | null;
  /** `postedLabel(postedOn)` ("posted Oct 2023"), or null with `postedOn`. */
  posted: string | null;
}

function mailDomain(email: string): string {
  return email.slice(email.lastIndexOf("@") + 1).toLowerCase();
}

/**
 * Every URL in the record, exactly once per occurrence (a URL cited twice is two entries), in
 * reading order: summary links, then per role its company site, bullet links (in bullet and
 * link order) and contact email (kind "role-email", with the role's `itemId`); projects;
 * achievement references; socials; then the main email, website, location map link and the
 * avatar's source URL. Every `href`, `links[].href` and `mailto:` that `profileEntries` lists
 * is here, plus the summary, location and avatar URLs.
 *
 * Summary links come from `profile.summaryParts`, so a summary link whose label does not occur
 * in the summary text (which the profile can't place) is not listed. The avatar is the photo's
 * source, not a cited link: filter `kind !== "avatar"` for link views. Pure; derive once
 * (`useMemo`) when it feeds effects.
 *
 *   const links = linkInventory(profile).filter((link) => link.kind !== "avatar");
 *   const domains = new Set(links.map((link) => registrableDomain(link.host)));
 *   const cites = links.filter((link) => link.kind === "bullet" && link.itemId === "work-ijt");
 */
export function linkInventory(profile: Profile): RecordLink[] {
  const links: RecordLink[] = [];
  const add = (
    id: string,
    kind: RecordLinkKind,
    section: RecordSection,
    href: string,
    label: string,
    itemId: string | null,
    source: string,
  ) => {
    const url = href.trim();
    if (!url) return;
    const email = url.toLowerCase().startsWith("mailto:");
    // The same decoder `Link.postedOn` uses, for every kind (company, project, social… too).
    const postedOn = email ? null : postDateFromUrl(url);
    links.push({
      id,
      path: id,
      kind,
      section,
      href: url,
      label,
      host: email ? mailDomain(url.slice(7)) : hostOf(url),
      itemId,
      source,
      postedOn,
      posted: postedOn ? postedLabel(postedOn) : null,
    });
  };

  let summaryIndex = 0;
  for (const part of profile.summaryParts) {
    if (!part.href) continue;
    summaryIndex += 1;
    add(`summary/link-${summaryIndex}`, "summary", "summary", part.href, part.text, null, `Summary, link ${summaryIndex}`);
  }

  const entries = profileEntries(profile);
  for (const entry of entries) {
    const key = segmentOf(entry);
    switch (entry.kind) {
      case "work": {
        const { item } = entry;
        add(`work/${key}/link`, "company", "work", item.href, item.company, entry.id, item.company);
        item.bullets.forEach((bullet, bulletIndex) =>
          bullet.links.forEach((link, linkIndex) =>
            add(
              `work/${key}/bullet-${bulletIndex + 1}/link-${linkIndex + 1}`,
              "bullet",
              "work",
              link.href,
              link.label,
              entry.id,
              `${item.company}, bullet ${bulletIndex + 1}, link ${linkIndex + 1}`,
            ),
          ),
        );
        if (item.email) {
          add(`work/${key}/email`, "role-email", "work", `mailto:${item.email}`, item.email, entry.id, `${item.company}, email`);
        }
        break;
      }
      case "project":
        add(`projects/${key}/link`, "project", "projects", entry.item.href, entry.item.title, entry.id, `Project: ${entry.item.title}`);
        break;
      case "achievement": {
        const { item } = entry;
        item.references.forEach((reference, index) =>
          add(
            `achievements/${key}/reference-${index + 1}`,
            "achievement-reference",
            "achievements",
            reference.href,
            reference.label,
            entry.id,
            `Achievement: ${item.title}, reference ${index + 1}`,
          ),
        );
        break;
      }
      case "social":
        add(`socials/${key}`, "social", "socials", entry.item.href, entry.item.name, entry.id, `Social: ${entry.item.name}`);
        break;
      default:
        break; // education has no links; email and website follow below
    }
  }

  const emailEntry = entries.find((entry) => entry.kind === "email");
  if (emailEntry?.href) add("contact/email", "email", "contact", emailEntry.href, profile.email, emailEntry.id, "Contact, email");
  const siteEntry = entries.find((entry) => entry.kind === "website");
  if (siteEntry?.href) add("contact/website", "website", "contact", siteEntry.href, profile.website.label, siteEntry.id, "Contact, website");
  add("contact/location", "location", "contact", profile.location.href, profile.location.text, null, "Contact, location");
  add("contact/avatar", "avatar", "contact", profile.avatarUrl, "Profile photo", null, "Contact, profile photo");
  return links;
}

/* ────────────────────────────────────────────────────────────────────────
 * Hosts
 * ──────────────────────────────────────────────────────────────────────── */

/**
 * "suffix": a registry suffix (com.pk, co.uk); each name under it is its own site.
 * "hosting": a platform that gives each user a subdomain (vercel.app, github.io): each
 * subdomain is its own site (as in the Public Suffix List's private section), and the host is
 * on a shared platform. "platform": a shared platform's own domain (github.com, medium.com):
 * its subdomains belong to it, so they share its registrable domain.
 */
export type HostRuleType = "suffix" | "hosting" | "platform";

/** The editorial category of a shared platform. */
export type HostCategory =
  | "social"
  | "video"
  | "blogging"
  | "code"
  | "messaging"
  | "links"
  | "media"
  | "hosting"
  | "service";

/** One row of `HOST_TAXONOMY`. */
export interface HostRule {
  /** The domain or suffix the row matches (the host itself or any subdomain of it). */
  readonly domain: string;
  readonly type: HostRuleType;
  /** Null for registry suffixes, which are not platforms. */
  readonly category: HostCategory | null;
  /** Printable name: "Vercel", "Pakistan (com.pk)", "GitHub". */
  readonly name: string;
}

const row = (domain: string, type: HostRuleType, category: HostCategory | null, name: string): HostRule =>
  Object.freeze({ domain, type, category, name });

/**
 * The printed host table behind `registrableDomain`, `isSharedPlatform` and `platformOf`
 * (frozen). It is small on purpose, not the full Public Suffix List: the multi-part registry
 * suffixes and per-user hosting suffixes that this data or common portfolios use, and the
 * shared platforms (social networks, video, blogging, code hosts, messaging, link hubs, image
 * hosts, app hosting). Hosts it doesn't cover fall back to "last two labels" and are not
 * shared platforms. Print it beside any view that groups by host, so the rule is visible:
 *
 *   <table>{HOST_TAXONOMY.filter((r) => r.type !== "suffix").map((r) =>
 *     <tr key={r.domain}><td>{r.domain}</td><td>{r.name}</td><td>{r.category}</td></tr>)}</table>
 */
export const HOST_TAXONOMY: readonly HostRule[] = Object.freeze([
  // Registry suffixes with two labels.
  ...["com.pk", "edu.pk", "org.pk", "net.pk", "gov.pk", "gob.pk", "web.pk"].map((d) => row(d, "suffix", null, `Pakistan (${d})`)),
  ...["co.uk", "org.uk", "ac.uk", "gov.uk", "me.uk", "ltd.uk", "plc.uk"].map((d) => row(d, "suffix", null, `United Kingdom (${d})`)),
  ...["com.au", "net.au", "org.au", "edu.au"].map((d) => row(d, "suffix", null, `Australia (${d})`)),
  ...["co.in", "net.in", "org.in", "ac.in", "edu.in"].map((d) => row(d, "suffix", null, `India (${d})`)),
  ...["co.jp", "ne.jp", "or.jp", "ac.jp"].map((d) => row(d, "suffix", null, `Japan (${d})`)),
  ...[
    ["co.nz", "New Zealand"], ["co.za", "South Africa"], ["com.br", "Brazil"], ["com.cn", "China"],
    ["com.sg", "Singapore"], ["com.my", "Malaysia"], ["com.tr", "Türkiye"], ["com.mx", "Mexico"],
    ["com.ar", "Argentina"], ["co.id", "Indonesia"], ["com.ng", "Nigeria"], ["com.bd", "Bangladesh"],
    ["com.sa", "Saudi Arabia"], ["com.eg", "Egypt"], ["co.ae", "United Arab Emirates"], ["co.kr", "South Korea"],
  ].map(([d = "", country = ""]) => row(d, "suffix", null, `${country} (${d})`)),
  // Per-user hosting: every subdomain is its own site.
  row("vercel.app", "hosting", "hosting", "Vercel"),
  row("netlify.app", "hosting", "hosting", "Netlify"),
  row("pages.dev", "hosting", "hosting", "Cloudflare Pages"),
  row("workers.dev", "hosting", "hosting", "Cloudflare Workers"),
  row("github.io", "hosting", "hosting", "GitHub Pages"),
  row("gitlab.io", "hosting", "hosting", "GitLab Pages"),
  row("herokuapp.com", "hosting", "hosting", "Heroku"),
  row("onrender.com", "hosting", "hosting", "Render"),
  row("web.app", "hosting", "hosting", "Firebase Hosting"),
  row("firebaseapp.com", "hosting", "hosting", "Firebase Hosting"),
  row("fly.dev", "hosting", "hosting", "Fly.io"),
  row("surge.sh", "hosting", "hosting", "Surge"),
  row("glitch.me", "hosting", "hosting", "Glitch"),
  row("blogspot.com", "hosting", "blogging", "Blogger"),
  // Shared platforms: subdomains belong to the platform.
  row("linkedin.com", "platform", "social", "LinkedIn"),
  row("lnkd.in", "platform", "social", "LinkedIn (short links)"),
  row("x.com", "platform", "social", "X"),
  row("twitter.com", "platform", "social", "X (Twitter)"),
  row("t.co", "platform", "social", "X (short links)"),
  row("facebook.com", "platform", "social", "Facebook"),
  row("instagram.com", "platform", "social", "Instagram"),
  row("threads.net", "platform", "social", "Threads"),
  row("tiktok.com", "platform", "social", "TikTok"),
  row("reddit.com", "platform", "social", "Reddit"),
  row("bsky.app", "platform", "social", "Bluesky"),
  row("youtube.com", "platform", "video", "YouTube"),
  row("youtu.be", "platform", "video", "YouTube (short links)"),
  row("vimeo.com", "platform", "video", "Vimeo"),
  row("twitch.tv", "platform", "video", "Twitch"),
  row("loom.com", "platform", "video", "Loom"),
  row("medium.com", "platform", "blogging", "Medium"),
  row("substack.com", "platform", "blogging", "Substack"),
  row("dev.to", "platform", "blogging", "DEV"),
  row("hashnode.dev", "platform", "blogging", "Hashnode"),
  row("wordpress.com", "platform", "blogging", "WordPress.com"),
  row("github.com", "platform", "code", "GitHub"),
  row("githubusercontent.com", "platform", "code", "GitHub (content)"),
  row("gitlab.com", "platform", "code", "GitLab"),
  row("bitbucket.org", "platform", "code", "Bitbucket"),
  row("npmjs.com", "platform", "code", "npm"),
  row("huggingface.co", "platform", "code", "Hugging Face"),
  row("t.me", "platform", "messaging", "Telegram"),
  row("telegram.me", "platform", "messaging", "Telegram"),
  row("whatsapp.com", "platform", "messaging", "WhatsApp"),
  row("wa.me", "platform", "messaging", "WhatsApp (short links)"),
  row("discord.gg", "platform", "messaging", "Discord (invites)"),
  row("discord.com", "platform", "messaging", "Discord"),
  row("linktr.ee", "platform", "links", "Linktree"),
  row("bit.ly", "platform", "links", "Bitly"),
  row("imgbb.com", "platform", "media", "ImgBB"),
  row("ibb.co", "platform", "media", "ImgBB (images)"),
  row("google.com", "platform", "service", "Google"),
]);

/**
 * Lower-cased host from a host, URL or email address, without "www.", port or trailing dot:
 * "https://www.GitHub.com:443/x" → "github.com", "me@safock.com" → "safock.com".
 */
function normalizeHost(input: string): string {
  let value = input.trim().toLowerCase();
  if (value.startsWith("mailto:")) value = value.slice(7);
  if (value.includes("://")) value = hostOf(value);
  else if (value.includes("@")) value = value.slice(value.lastIndexOf("@") + 1);
  value = value.split(/[/?#]/)[0] ?? "";
  if (!value.startsWith("[")) value = value.replace(/:\d+$/, "");
  return value.replace(/\.+$/, "").replace(/^www\./, "");
}

const isIp = (host: string): boolean => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(":");

/** The longest `HOST_TAXONOMY` row of the given types whose domain is the host or a parent of it. */
function matchRule(host: string, types: readonly HostRuleType[]): HostRule | null {
  let best: HostRule | null = null;
  for (const rule of HOST_TAXONOMY) {
    if (!types.includes(rule.type)) continue;
    if (host !== rule.domain && !host.endsWith(`.${rule.domain}`)) continue;
    if (!best || rule.domain.length > best.domain.length) best = rule;
  }
  return best;
}

/**
 * The registrable domain (eTLD+1) of a host, URL or email address, using `HOST_TAXONOMY`'s
 * "suffix" and "hosting" rows as the public suffixes and one label as the default:
 * "kit.eduhub.dev" → "eduhub.dev", "hamqadam.com.pk" → "hamqadam.com.pk",
 * "talkn-rho.vercel.app" → "talkn-rho.vercel.app" (its own site), "asharibali.medium.com" →
 * "medium.com", "https://www.linkedin.com/in/x" → "linkedin.com". Lower case, without "www.",
 * port or trailing dot. A host that is itself a suffix ("vercel.app", "com.pk"), a single
 * label, an IP address or "" comes back as given (normalized). Internationalized hosts are
 * compared as given: pass the punycode form that `new URL()` produces. Pure.
 *
 *   const territory = platformOf(link.host)?.domain ?? registrableDomain(link.host); // one per platform
 */
export function registrableDomain(host: string): string {
  const value = normalizeHost(host);
  if (!value || isIp(value)) return value;
  const labels = value.split(".");
  if (labels.length < 2) return value;
  const rule = matchRule(value, ["suffix", "hosting"]);
  const suffixLabels = rule ? rule.domain.split(".").length : 1;
  if (labels.length <= suffixLabels) return value;
  return labels.slice(-(suffixLabels + 1)).join(".");
}

/**
 * The `HOST_TAXONOMY` platform row a host belongs to ("hosting" or "platform"), or null for an
 * own or organisation site: platformOf("ai.eduhub.dev") → null, platformOf("x.com") → X
 * (social), platformOf("quizzes-nine.vercel.app") → Vercel (hosting). The longest matching
 * domain wins. Accepts a host, URL or email address. Pure.
 */
export function platformOf(host: string): HostRule | null {
  const value = normalizeHost(host);
  return value ? matchRule(value, ["hosting", "platform"]) : null;
}

/**
 * True when the host is on a shared platform from `HOST_TAXONOMY`: a social network, video,
 * blogging, code, messaging, link-hub or image host ("github.com", "asharibali.medium.com",
 * "lnkd.in"), or a per-user app-hosting subdomain ("talkn-rho.vercel.app"). Two links on the
 * same shared platform say nothing about each other, so match "same site" by registrable
 * domain only when this is false. Pure.
 *
 *   const sameSite = (a: string, b: string) =>
 *     !isSharedPlatform(a) && !isSharedPlatform(b) && registrableDomain(a) === registrableDomain(b);
 */
export function isSharedPlatform(host: string): boolean {
  return platformOf(host) !== null;
}
