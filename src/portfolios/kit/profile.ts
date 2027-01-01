/**
 * The normalized, derived view of `src/data/resume-data.json` that every
 * portfolio renders from.
 *
 * Rules this module enforces for every portfolio:
 *  - The JSON stays the single source of truth. Nothing here adds facts; it
 *    only reshapes, parses, groups, and counts what the JSON already says.
 *  - Output is deterministic for a given `(data, now)` pair, so a page that
 *    was statically rendered at build time hydrates without mismatches. The
 *    reference date comes from the server (see `ProfileProvider`), never from
 *    the client clock.
 */
import type { ResumeData } from "@/lib/data";

import { periodLabel } from "./labels";
// utils.ts imports MONTH_SHORT from this module. The cycle is safe: neither module uses the
// other's bindings at import time, only inside functions.
import { postedLabel } from "./utils";

/* ────────────────────────────────────────────────────────────────────────
 * Public types
 * ──────────────────────────────────────────────────────────────────────── */

export interface Link {
  label: string;
  href: string;
  /** Short host label, e.g. "linkedin.com" (www. stripped) — same rule as `Project.host` (see `hostOf`). */
  host: string;
  /**
   * ISO date (YYYY-MM-DD) the linked X/LinkedIn post was published, decoded
   * from the post's snowflake id — present only when the URL carries one.
   * Label it as a post date ("posted Oct 2023"), never as the event date.
   */
  postedOn?: string;
  /**
   * `postedLabel(postedOn)` precomputed, e.g. "posted Oct 2023". Present exactly when
   * `postedOn` is (optional so hand-made `Link` objects still type-check).
   *
   *   {link.posted && <small>{link.posted}</small>}
   */
  posted?: string;
}

export type SocialKey =
  | "whatsapp"
  | "telegram"
  | "linkedin"
  | "x"
  | "medium"
  | "github"
  | "youtube"
  | "facebook"
  | "instagram"
  | "other";

export interface Social {
  /** Display name exactly as in the data, e.g. "GitHub". */
  name: string;
  key: SocialKey;
  href: string;
  /** Derived from the URL, e.g. "@0xAsharib", "AsharibAli", "in/asharibali". */
  handle: string;
}

export interface PartialDate {
  year: number;
  /** 0–11, or null when the data only gives a year. */
  month: number | null;
  /** Months since year 0 (month defaults to 0) — use for sorting/arithmetic. */
  ordinal: number;
  /** The original text from the data, e.g. "2025 July". */
  raw: string;
  /**
   * Normalized, e.g. "Jul 2025" or "2024"; "Present" when ongoing. Roles only: on a
   * study record an ongoing end still reads "Present" here, which the honesty rules
   * forbid. Show `periodLabel(record)` or `EducationItem.years` for studies.
   */
  label: string;
  present: boolean;
}

export interface Period {
  start: PartialDate;
  end: PartialDate;
  /**
   * e.g. "Jul 2025 – Present". Roles only: a study record reads "2024 – Present" here,
   * which the honesty rules forbid. Show `periodLabel(record)` (any role, study or
   * `TimelineEvent`) or `EducationItem.years` instead.
   */
  label: string;
  /** Whole months covered (≥ 1), measured to `profile.now` when ongoing. */
  months: number;
  /** e.g. "1 yr 5 mos", "6 mos", "2 yrs" */
  duration: string;
  current: boolean;
}

export interface WorkBullet {
  text: string;
  links: Link[];
}

export interface WorkItem {
  id: string;
  company: string;
  href: string;
  /** Short host label of `href`, e.g. "safock.com" — same rule as `Project.host` (see `hostOf`). */
  host: string;
  /**
   * Contact address for this role, e.g. "asharib@safock.com" — null when the
   * résumé lists none. Show it with the role as a `mailto:` link.
   */
  email: string | null;
  /** Role title, e.g. "Chief Technology Officer". */
  title: string;
  /** e.g. ["Remote", "Full-Time"] */
  badges: string[];
  period: Period;
  description: string;
  bullets: WorkBullet[];
}

export interface EducationItem {
  id: string;
  school: string;
  degree: string;
  /**
   * Dates for sorting and arithmetic. Don't render `period.label` or `period.end.label`:
   * they read "Present" for an ongoing study. Show `years` (or `periodLabel(item)`).
   * A study whose data gives an end after `profile.now` (an expected graduation) counts
   * as ongoing: `current` is true and the end is `present`, so no future date is shown.
   */
  period: Period;
  /**
   * The study-record label, year precision: "2020 – 2022", "2022" (one year) or
   * "2024 – in progress" while current, never "Present". Same as `periodLabel(item)`;
   * call that for another separator.
   */
  years: string;
}

/**
 * "Startup" is a product of a company the owner founded or co-founded (first
 * tag "Startup Project"); "Client" is software built for a client ("Client
 * Project"). Every portfolio that styles kinds individually has an entry for each.
 */
export type ProjectKind =
  | "Startup"
  | "Client"
  | "Hackathon"
  | "Side Project"
  | "Assignment"
  | "Volunteering"
  | "Clone"
  | "Course"
  | "Community"
  | "Translation"
  | "Personal"
  | "Portfolio"
  | "Open Source";

export interface Project {
  id: string;
  /** Position in the data (0-based). */
  index: number;
  title: string;
  description: string;
  href: string;
  /** Short host label, e.g. "github.com", "nextijt.com". */
  host: string;
  /** Category derived from the first tech-stack tag (see `projectKind`). */
  kind: ProjectKind;
  /** Tech-stack tags with the category tag removed. */
  tags: string[];
  /** The original tech-stack array, untouched. */
  techStack: string[];
}

export type AchievementKind =
  | "wins"
  | "speaking"
  | "contribution"
  | "recognition"
  | "community";

export interface Achievement {
  id: string;
  index: number;
  title: string;
  kind: AchievementKind;
  /** Reference links, labelled "Reference", or "Reference 1", "Reference 2"… */
  references: Link[];
  /** First reference URL, if any. */
  href: string | null;
  /** Earliest `postedOn` among the references, if any (see `Link.postedOn`). */
  postedOn: string | null;
  /** `postedLabel(postedOn)` precomputed ("posted Jun 2024"), or null when `postedOn` is. */
  posted: string | null;
}

/** A link from the data whose post date could be decoded (see `Link.postedOn`). */
export interface DatedPost {
  /** YYYY-MM-DD */
  postedOn: string;
  /** `postedLabel(postedOn)` precomputed, e.g. "posted Oct 2023". */
  posted: string;
  /** Achievement title, or "<Company>: <bullet link label>". */
  title: string;
  href: string;
  /** Short host label of `href`, e.g. "x.com" — same rule as `Project.host` (see `hostOf`). */
  host: string;
  kind: "achievement" | "work";
  /** Achievement id or work item id this post belongs to. */
  ownerId: string;
}

export interface HighlightMetric {
  /** Numeric value, e.g. 10000 for "10k+". */
  value: number;
  /** The figure as written, e.g. "10k+", "5+", "7". */
  display: string;
  /** Text after the figure, e.g. "students taught (onsite) about tech". */
  unit: string;
  /** Leading verb before the figure, if any, e.g. "Won", "Have". */
  lead: string;
}

export interface Highlight {
  id: string;
  /** e.g. "Experience" */
  title: string;
  /** Prose from the data (age is recomputed from the birth date). */
  description: string;
  /** Emoji from the data. */
  icon: string;
  /**
   * Parsed leading figure, or null when the prose has none or more than one
   * number (e.g. "4 failed & 1 successful startup"). Always render
   * `display` together with `unit` — never the figure alone with a guess.
   */
  metric: HighlightMetric | null;
  /**
   * True when the title (whole title, any case) is Language/Languages, Hobby/Hobbies,
   * Interest/Interests, or any `sensitive` title: personal facts that belong in a plain
   * personal list, not among the stated figures. See `personalHighlights`.
   */
  personal: boolean;
  /**
   * True when the title (whole title, any case) is Age, Status, Relationship status,
   * Marital status, Birthday or Date of birth; a subset of `personal`. Never a hero, card,
   * badge or punchline (AUTHORING honesty rules). Show them only as plain list text.
   */
  sensitive: boolean;
}

export interface SkillGroup {
  id: "frontend" | "backend" | "cloud" | "ai" | "web3" | "people" | "other";
  label: string;
  skills: string[];
}

export interface TimelineEvent {
  id: string;
  kind: "work" | "education";
  /** Role or degree. */
  title: string;
  /** Company or school. */
  org: string;
  href: string | null;
  /**
   * The role's or study's period. Don't render `period.label` for an event: an ongoing
   * study reads "Present" there. `periodLabel(event)` picks the right label by `kind`.
   */
  period: Period;
}

export interface Profile {
  name: string;
  firstName: string;
  lastName: string;
  initials: string;
  /** One-line positioning, e.g. "I build and teach AI & cloud-native systems". */
  about: string;
  summary: string;
  /** `summary` split so the labels from `summaryLinks` can be rendered as links. */
  summaryParts: Array<{ text: string; href?: string }>;
  location: {
    /**
     * As written, e.g. "Based in Pakistan 🇵🇰". Flag emoji render as two letters on
     * Windows, so display `text` instead.
     */
    label: string;
    /**
     * `label` without flag emoji, whitespace collapsed: "Based in Pakistan".
     * Falls back to `country` when nothing else is left. The one to display.
     */
    text: string;
    /** e.g. "Pakistan" */
    country: string;
    /** From the maps link when present, e.g. "Nawabshah". */
    city: string | null;
    /** e.g. "🇵🇰" */
    flag: string | null;
    href: string;
  };
  /** Remote avatar URL from the data. Prefer `avatarImage` from the kit for <Image>. */
  avatarUrl: string;
  website: { href: string; label: string };
  email: string;
  socials: Social[];
  /** In data order (most recent first). */
  work: WorkItem[];
  /** Roles whose end is "Present". */
  currentWork: WorkItem[];
  education: EducationItem[];
  /** Work + education merged, oldest start first. */
  timeline: TimelineEvent[];
  skills: string[];
  skillGroups: SkillGroup[];
  projects: Project[];
  /**
   * Project kinds, most frequent first (ties alphabetical). `projects` holds that
   * kind's items in data order (the same objects as in `projects`); `count` is its length.
   */
  projectKinds: Array<{ kind: ProjectKind; count: number; projects: Project[] }>;
  /** Every non-category tech tag (spelling variants merged) with its frequency, most used first. */
  projectTags: Array<{ tag: string; count: number }>;
  achievements: Achievement[];
  /**
   * Achievement kinds, most frequent first (ties alphabetical). `achievements` holds that
   * kind's items in data order (the same objects as in `achievements`); `count` is its length.
   */
  achievementKinds: Array<{ kind: AchievementKind; label: string; count: number; achievements: Achievement[] }>;
  /**
   * Every reference/bullet link whose publish date is encoded in its URL,
   * oldest first. Projects and most achievements carry no dates in the data;
   * this is the only honest way to place them in time.
   */
  datedPosts: DatedPost[];
  /** Every highlight, in data order. Use the two views below to keep personal facts apart. */
  highlights: Highlight[];
  /**
   * `highlights` without the personal ones, in data order (Experience, Teaching…): stated
   * figures, never measured readings (label them as stated). The same objects as in `highlights`.
   */
  statedHighlights: Highlight[];
  /**
   * The personal highlights (`personal: true`), in data order, for one plain personal list.
   * Age and Status (`sensitive: true`) never become a hero, card, badge or punchline.
   */
  personalHighlights: Highlight[];
  facts: {
    /**
     * Whole years at `now`. Sensitive (same as `Highlight.sensitive`): plain personal-list
     * text only, never a hero, card, badge, counter or punchline.
     */
    age: number | null;
    /** ISO date, e.g. "2004-09-04". Sensitive, as `age`: plain personal-list text only. */
    birthDate: string | null;
    languages: Array<{ name: string; level: string | null }>;
    hobbies: string[];
    /**
     * Relationship status as written. Sensitive (same as `Highlight.sensitive`): plain
     * personal-list text only, never a hero, card, badge or punchline.
     */
    status: string | null;
  };
  counts: {
    work: number;
    currentRoles: number;
    education: number;
    skills: number;
    projects: number;
    achievements: number;
    /** Achievements whose title names a hackathon win. */
    hackathonWins: number;
    talks: number;
    socials: number;
  };
  /** Earliest and latest years that appear in work/education. */
  span: { firstYear: number; careerStartYear: number; lastYear: number };
  /** The deterministic reference date everything above was computed against. */
  now: { iso: string; year: number; month: number; label: string };
  /** Machine-readable versions of this same data, served by the app. */
  endpoints: { json: string; markdown: string; llms: string };
}

/* ────────────────────────────────────────────────────────────────────────
 * Small helpers
 * ──────────────────────────────────────────────────────────────────────── */

const MONTHS = [
  "jan", "feb", "mar", "apr", "may", "jun",
  "jul", "aug", "sep", "oct", "nov", "dec",
] as const;

export const MONTH_SHORT = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
] as const;

function clean(value: string | undefined | null): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

export function slugify(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function uniqueId(base: string, seen: Map<string, number>): string {
  const slug = slugify(base) || "item";
  const count = seen.get(slug) ?? 0;
  seen.set(slug, count + 1);
  return count === 0 ? slug : `${slug}-${count + 1}`;
}

/**
 * Publish date of an X (Twitter) status or LinkedIn activity, decoded from
 * the snowflake id embedded in its URL. Returns YYYY-MM-DD or null.
 */
export function postDateFromUrl(url: string): string | null {
  try {
    const x = /(?:x|twitter)\.com\/[^/]+\/status\/(\d{15,20})/.exec(url);
    if (x) return new Date(Number((BigInt(x[1]) >> BigInt(22)) + BigInt(1288834974657))).toISOString().slice(0, 10);
    const linkedin = /activity[-:](\d{19})/.exec(url);
    if (linkedin) return new Date(Number(BigInt(linkedin[1]) >> BigInt(22))).toISOString().slice(0, 10);
  } catch {
    /* malformed id */
  }
  return null;
}

function link(label: string, href: string): Link {
  const url = href.trim();
  const postedOn = postDateFromUrl(url);
  const host = hostOf(url);
  return postedOn ? { label, href: url, host, postedOn, posted: postedLabel(postedOn) } : { label, href: url, host };
}

/**
 * Short host label of a URL with any leading "www." removed:
 * "https://www.github.com/x" → "github.com". Ports are dropped. A string that
 * does not parse as a URL falls back to its first path segment after the scheme.
 * This is the rule behind every `host` field on the profile.
 */
export function hostOf(url: string): string {
  try {
    return new URL(url.trim()).hostname.replace(/^www\./, "");
  } catch {
    return url.replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0] ?? url;
  }
}

function monthIndex(token: string): number | null {
  const index = MONTHS.indexOf(token.slice(0, 3).toLowerCase() as (typeof MONTHS)[number]);
  return index >= 0 ? index : null;
}

/** Parses "2025 July", "June 2025", "2024 Feb", "2024", "Present". */
export function parsePartialDate(raw: string, now: Date): PartialDate {
  const text = clean(raw);
  if (!text || /^present$/i.test(text)) {
    const year = now.getUTCFullYear();
    const month = now.getUTCMonth();
    return { year, month, ordinal: year * 12 + month, raw: text || "Present", label: "Present", present: true };
  }

  const yearMatch = /(\d{4})/.exec(text);
  const year = yearMatch ? Number(yearMatch[1]) : now.getUTCFullYear();
  const word = text.replace(/\d{4}/, "").trim();
  const month = word ? monthIndex(word) : null;

  return {
    year,
    month,
    ordinal: year * 12 + (month ?? 0),
    raw: text,
    label: month === null ? String(year) : `${MONTH_SHORT[month]} ${year}`,
    present: false,
  };
}

function formatDuration(months: number): string {
  const years = Math.floor(months / 12);
  const rest = months % 12;
  const parts: string[] = [];
  if (years) parts.push(`${years} yr${years === 1 ? "" : "s"}`);
  if (rest) parts.push(`${rest} mo${rest === 1 ? "" : "s"}`);
  return parts.join(" ") || "1 mo";
}

function toPeriod(startRaw: string, endRaw: string | undefined, now: Date): Period {
  const start = parsePartialDate(startRaw, now);
  const end = parsePartialDate(endRaw ?? "Present", now);

  // When either end is only known to the year, claim only year precision.
  const yearPrecision = start.month === null || (end.month === null && !end.present);
  const months = yearPrecision
    ? Math.max(1, (end.year - start.year) * 12)
    : Math.max(1, end.ordinal - start.ordinal + 1);
  const years = end.year - start.year;

  return {
    start,
    end,
    label: `${start.label} – ${end.label}`,
    months,
    duration: yearPrecision ? (years < 1 ? "< 1 yr" : `${years} yr${years === 1 ? "" : "s"}`) : formatDuration(months),
    current: end.present,
  };
}

/**
 * A study record's period. An end after `now` (an expected graduation year) is not a
 * fact yet, so the study counts as ongoing: the end becomes "Present" (keeping the
 * data's text in `end.raw`), `current` is true and `periodLabel` reads "in progress".
 */
function studyPeriod(startRaw: string, endRaw: string | undefined, now: Date): Period {
  const period = toPeriod(startRaw, endRaw, now);
  const { end } = period;
  if (end.present) return period;
  const nowYear = now.getUTCFullYear();
  const future = end.month === null ? end.year > nowYear : end.ordinal > nowYear * 12 + now.getUTCMonth();
  if (!future) return period;
  const ongoing = toPeriod(startRaw, "Present", now);
  return { ...ongoing, end: { ...ongoing.end, raw: end.raw } };
}

/** Merges spelling variants in the data ("Nextjs", "NextJS") for aggregation. */
export function canonicalTag(tag: string): string {
  const value = tag.trim();
  const aliases: Array<[RegExp, string]> = [
    [/^next\.?js$/i, "Next.js"],
    [/^typescript$/i, "TypeScript"],
    [/^(javascript|js)$/i, "JavaScript"],
    [/^tailwind ?css$/i, "Tailwind CSS"],
    [/^erc ?4337$/i, "ERC-4337"],
  ];
  for (const [pattern, canonical] of aliases) if (pattern.test(value)) return canonical;
  return value;
}

/* ────────────────────────────────────────────────────────────────────────
 * Field derivations
 * ──────────────────────────────────────────────────────────────────────── */

const SOCIAL_KEYS: Record<string, SocialKey> = {
  whatsapp: "whatsapp",
  telegram: "telegram",
  linkedin: "linkedin",
  x: "x",
  twitter: "x",
  medium: "medium",
  github: "github",
  youtube: "youtube",
  facebook: "facebook",
  instagram: "instagram",
};

function socialHandle(key: SocialKey, url: string): string {
  try {
    const parsed = new URL(url.trim());
    const segments = parsed.pathname.split("/").filter(Boolean);
    const last = segments[segments.length - 1] ?? "";
    switch (key) {
      case "medium": {
        const sub = parsed.hostname.split(".")[0];
        return sub && sub !== "medium" && sub !== "www" ? `@${sub}` : last.startsWith("@") ? last : `@${last}`;
      }
      case "linkedin":
        return segments.length >= 2 ? `${segments[0]}/${segments[1]}` : last;
      case "whatsapp":
        return segments[0] === "channel" ? "Channel" : last;
      case "x":
      case "telegram":
      case "instagram":
        return last.startsWith("@") ? last : `@${last}`;
      case "youtube":
        return last.startsWith("@") ? last : last;
      default:
        return last;
    }
  } catch {
    return url;
  }
}

/**
 * The first tech-stack tag often names a category ("Hackathon Project").
 * Returns the normalized kind and whether that tag was consumed.
 */
function projectKind(techStack: string[], href: string): { kind: ProjectKind; consumed: boolean } {
  const first = clean(techStack[0]);
  const rules: Array<[RegExp, ProjectKind]> = [
    [/^startup( project)?$/i, "Startup"],
    [/^client( project)?$/i, "Client"],
    [/hackathon/i, "Hackathon"],
    [/^side projects?$/i, "Side Project"],
    [/assignment/i, "Assignment"],
    [/volunteer/i, "Volunteering"],
    [/^clone project/i, "Clone"],
    [/^portfolio project$/i, "Portfolio"],
    [/^course$/i, "Course"],
    [/^giaic$/i, "Community"],
    [/^translation$/i, "Translation"],
    [/^(revision|personal)$/i, "Personal"],
  ];
  for (const [pattern, kind] of rules) {
    if (pattern.test(first)) return { kind, consumed: true };
  }
  // Untagged public repositories.
  return { kind: hostOf(href) === "github.com" ? "Open Source" : "Side Project", consumed: false };
}

function achievementKind(title: string): AchievementKind {
  if (/winner|hackathon|contest/i.test(title)) return "wins";
  if (/speaker|speak|\bama\b|workshop|bootcamp/i.test(title)) return "speaking";
  if (/contributor|translation|open-source|expert/i.test(title)) return "contribution";
  if (/recogni|appreciat|best student|honourable|honorable|most used/i.test(title)) return "recognition";
  if (/ambassador|community|champion/i.test(title)) return "community";
  return "recognition";
}

const ACHIEVEMENT_LABELS: Record<AchievementKind, string> = {
  wins: "Wins & Contests",
  speaking: "Speaking",
  contribution: "Open Source & Contributions",
  recognition: "Recognition",
  community: "Community",
};

const SKILL_GROUPS: Array<{ id: SkillGroup["id"]; label: string; test: RegExp }> = [
  { id: "ai", label: "AI", test: /\bai\b|prompt|llm|agent|langchain|langgraph|crewai|\bmcp\b|model context|\brag\b/i },
  {
    id: "web3",
    label: "Blockchain",
    test: /solidity|evm|blockchain|web3|smart contract|hardhat|foundry|erc-\d|account abstraction/i,
  },
  {
    id: "cloud",
    label: "Cloud & DevOps",
    test: /docker|ci\/cd|kubernetes|\bhelm\b|terraform|\bdapr\b|kafka|cloud|devops|event-driven/i,
  },
  { id: "frontend", label: "Frontend", test: /html|css|javascript|typescript|react|next|tailwind|frontend/i },
  {
    id: "backend",
    label: "Backend & Data",
    test: /postgres|sql|mongo|node|hono|express|python|fastapi|api|stripe|backend|full stack/i,
  },
  { id: "people", label: "Teaching & Community", test: /teach|content|community|management|writer|creator/i },
];

function groupSkills(skills: string[]): SkillGroup[] {
  const groups = new Map<SkillGroup["id"], SkillGroup>();
  for (const { id, label } of SKILL_GROUPS) groups.set(id, { id, label, skills: [] });
  groups.set("other", { id: "other", label: "Other", skills: [] });
  for (const skill of skills) {
    const match = SKILL_GROUPS.find((group) => group.test.test(skill));
    groups.get(match?.id ?? "other")!.skills.push(skill);
  }
  // Keep a stable, meaningful order and drop empty groups.
  const order: SkillGroup["id"][] = ["frontend", "backend", "cloud", "ai", "web3", "people", "other"];
  return order.map((id) => groups.get(id)!).filter((group) => group.skills.length > 0);
}

const AGE_WITH_DOB = /^(\d+)(\s+years?\s+old\s*\((\d{1,2})-([A-Za-z]{3})-(\d{4})\).*)$/;

function ageFrom(description: string, now: Date): { age: number | null; birthDate: string | null; text: string } {
  const match = AGE_WITH_DOB.exec(description);
  if (!match) return { age: null, birthDate: null, text: description };
  const [, , rest, day, monthName, year] = match;
  const month = monthIndex(monthName);
  if (month === null) return { age: null, birthDate: null, text: description };
  let age = now.getUTCFullYear() - Number(year);
  if (now.getUTCMonth() < month || (now.getUTCMonth() === month && now.getUTCDate() < Number(day))) age -= 1;
  const birthDate = `${year}-${String(month + 1).padStart(2, "0")}-${day.padStart(2, "0")}`;
  return { age, birthDate, text: `${age}${rest}` };
}

/**
 * Highlight titles that are personal facts rather than stated achievements (matched on the
 * cleaned title, any case). The sensitive ones are a subset and count as personal too.
 */
const PERSONAL_HIGHLIGHT = /^(?:languages?|hobby|hobbies|interests?)$/i;
const SENSITIVE_HIGHLIGHT = /^(?:age|(?:relationship |marital )?status|birthday|date of birth)$/i;

const METRIC = /^(?:([A-Za-z]+)\s+)?(\d+(?:\.\d+)?)([kKmM])?(\+)?\s+(.+)$/;

function parseMetric(description: string): HighlightMetric | null {
  const match = METRIC.exec(description);
  if (!match) return null;
  const [, lead = "", digits, scale, plus, unit] = match;
  if (/\d/.test(unit)) return null; // several figures — the prose must stay whole
  const multiplier = scale ? (scale.toLowerCase() === "k" ? 1_000 : 1_000_000) : 1;
  return {
    value: Number(digits) * multiplier,
    display: `${digits}${scale ?? ""}${plus ?? ""}`,
    unit: unit.trim(),
    lead,
  };
}

function splitList(value: string): string[] {
  return value
    .split(/,|\band\b/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function summaryParts(summary: string, links: Array<{ label: string; url: string }>): Profile["summaryParts"] {
  let parts: Profile["summaryParts"] = [{ text: summary }];
  for (const link of links) {
    const label = clean(link.label);
    if (!label) continue;
    const next: Profile["summaryParts"] = [];
    let done = false;
    for (const part of parts) {
      const at = part.href || done ? -1 : part.text.indexOf(label);
      if (at < 0) {
        next.push(part);
        continue;
      }
      if (at > 0) next.push({ text: part.text.slice(0, at) });
      next.push({ text: label, href: link.url.trim() });
      if (at + label.length < part.text.length) next.push({ text: part.text.slice(at + label.length) });
      done = true;
    }
    parts = next;
  }
  return parts;
}

function countBy<T extends string>(values: T[]): Array<{ value: T; count: number }> {
  const counts = new Map<T, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

/* ────────────────────────────────────────────────────────────────────────
 * Builder
 * ──────────────────────────────────────────────────────────────────────── */

export function buildProfile(data: ResumeData, now: Date): Profile {
  const name = clean(data.name);
  const [firstName = name, ...restOfName] = name.split(" ");

  const ids = new Map<string, number>();

  const work: WorkItem[] = data.work.map((job) => ({
    id: uniqueId(job.company, ids),
    company: clean(job.company),
    href: job.link.trim(),
    host: hostOf(job.link),
    email: job.email ? job.email.trim() : null,
    title: clean(job.title),
    badges: job.badges.map(clean),
    period: toPeriod(job.start, job.end, now),
    description: clean(job.description),
    bullets: job.bulletPoints.map((point) => ({
      text: clean(point.text),
      links:
        "links" in point && Array.isArray(point.links)
          ? point.links.map((item) => link(clean(item.name), item.url))
          : [],
    })),
  }));

  const education: EducationItem[] = data.education.map((entry) => {
    const period = studyPeriod(entry.start, entry.end, now);
    return {
      id: uniqueId(entry.school, ids),
      school: clean(entry.school),
      degree: clean(entry.degree),
      period,
      years: periodLabel(period, { kind: "study" }),
    };
  });

  const timeline: TimelineEvent[] = [
    ...work.map<TimelineEvent>((job) => ({
      id: `work-${job.id}`,
      kind: "work",
      title: job.title,
      org: job.company,
      href: job.href,
      period: job.period,
    })),
    ...education.map<TimelineEvent>((entry) => ({
      id: `education-${entry.id}`,
      kind: "education",
      title: entry.degree,
      org: entry.school,
      href: null,
      period: entry.period,
    })),
  ].sort((a, b) => a.period.start.ordinal - b.period.start.ordinal || a.org.localeCompare(b.org));

  const projects: Project[] = data.projects.map((project, index) => {
    const techStack = project.techStack.map(clean);
    const href = project.link.href.trim();
    const { kind, consumed } = projectKind(techStack, href);
    return {
      id: uniqueId(project.title, ids),
      index,
      title: clean(project.title),
      description: clean(project.description),
      href,
      host: hostOf(href),
      kind,
      tags: consumed ? techStack.slice(1) : techStack,
      techStack,
    };
  });

  const achievements: Achievement[] = data.achievements.map((achievement, index) => {
    const refs = achievement.reference.filter((ref) => ref.url.trim());
    const references = refs.map((ref, refIndex) =>
      link(refs.length > 1 ? `Reference ${refIndex + 1}` : "Reference", ref.url),
    );
    const dates = references.map((reference) => reference.postedOn).filter((date): date is string => Boolean(date));
    const postedOn = dates.length ? dates.sort()[0] : null;
    return {
      id: uniqueId(achievement.title, ids),
      index,
      title: clean(achievement.title),
      kind: achievementKind(achievement.title),
      references,
      href: references[0]?.href ?? null,
      postedOn,
      posted: postedOn ? postedLabel(postedOn) : null,
    };
  });

  const datedPosts: DatedPost[] = [
    ...achievements.flatMap((achievement) =>
      achievement.references
        .filter((reference) => reference.postedOn)
        .map((reference) => ({
          postedOn: reference.postedOn!,
          posted: postedLabel(reference.postedOn!),
          title: achievement.title,
          href: reference.href,
          host: reference.host,
          kind: "achievement" as const,
          ownerId: achievement.id,
        })),
    ),
    ...work.flatMap((job) =>
      job.bullets.flatMap((bullet) =>
        bullet.links
          .filter((item) => item.postedOn)
          .map((item) => ({
            postedOn: item.postedOn!,
            posted: postedLabel(item.postedOn!),
            title: `${job.company}: ${item.label}`,
            href: item.href,
            host: item.host,
            kind: "work" as const,
            ownerId: job.id,
          })),
      ),
    ),
  ].sort((a, b) => a.postedOn.localeCompare(b.postedOn) || a.title.localeCompare(b.title));

  let age: number | null = null;
  let birthDate: string | null = null;
  const highlights: Highlight[] = data.keyHighlights.map((item) => {
    let description = clean(item.description);
    const title = clean(item.title);
    if (/^age$/i.test(title)) {
      const computed = ageFrom(description, now);
      age = computed.age;
      birthDate = computed.birthDate;
      description = computed.text;
    }
    const sensitive = SENSITIVE_HIGHLIGHT.test(title);
    return {
      id: uniqueId(`highlight-${item.title}`, ids),
      title,
      description,
      icon: item.icon,
      metric: parseMetric(description),
      personal: sensitive || PERSONAL_HIGHLIGHT.test(title),
      sensitive,
    };
  });

  const highlight = (title: string) =>
    highlights.find((item) => item.title.toLowerCase() === title.toLowerCase())?.description ?? null;

  const languages = splitList(highlight("Languages") ?? "").map((entry) => {
    const match = /^(.*?)\s*\((.*)\)\s*$/.exec(entry);
    return match ? { name: match[1].trim(), level: match[2].trim() } : { name: entry, level: null };
  });

  const socials: Social[] = data.contact.social.map((social) => {
    const key = SOCIAL_KEYS[social.name.trim().toLowerCase()] ?? "other";
    return { name: clean(social.name), key, href: social.url.trim(), handle: socialHandle(key, social.url) };
  });

  const locationLabel = clean(data.location);
  const flagMatch = /([\u{1F1E6}-\u{1F1FF}]{2})/u.exec(locationLabel);
  const country = clean(locationLabel.replace(/^based in\s+/i, "").replace(/[\u{1F1E6}-\u{1F1FF}]/gu, ""));
  // Country flags are regional-indicator pairs; subdivision flags (e.g. Scotland) are
  // a black flag followed by tag characters.
  const locationText =
    clean(locationLabel.replace(/[\u{1F1E6}-\u{1F1FF}]|\u{1F3F4}[\u{E0020}-\u{E007F}]+/gu, "")) || country;
  const cityMatch = /\/place\/([^/?#]+)/.exec(data.locationLink);
  const city = cityMatch
    ? decodeURIComponent(cityMatch[1]).replace(/[+_-]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
    : null;

  const years = timeline.flatMap((event) => [event.period.start.year, event.period.end.year]);
  const workStarts = work.map((job) => job.period.start.year);

  const kindCounts = countBy(projects.map((project) => project.kind));
  const tagCounts = countBy(projects.flatMap((project) => project.tags.map(canonicalTag)));
  const achievementCounts = countBy(achievements.map((achievement) => achievement.kind));

  const nowIso = now.toISOString().slice(0, 10);

  return {
    name,
    firstName,
    lastName: restOfName.join(" "),
    initials: clean(data.initials) || name.split(" ").map((part) => part[0]).join(""),
    about: clean(data.about),
    summary: clean(data.summary),
    summaryParts: summaryParts(
      clean(data.summary),
      data.summaryLinks.map((link) => ({ label: link.label, url: link.url })),
    ),
    location: {
      label: locationLabel,
      text: locationText,
      country,
      city,
      flag: flagMatch ? flagMatch[1] : null,
      href: data.locationLink.trim(),
    },
    avatarUrl: data.avatarUrl.trim(),
    website: { href: data.personalWebsiteUrl.trim(), label: hostOf(data.personalWebsiteUrl) },
    email: clean(data.contact.email),
    socials,
    work,
    currentWork: work.filter((job) => job.period.current),
    education,
    timeline,
    skills: data.skills.map(clean),
    skillGroups: groupSkills(data.skills.map(clean)),
    projects,
    projectKinds: kindCounts.map(({ value, count }) => ({
      kind: value,
      count,
      projects: projects.filter((project) => project.kind === value),
    })),
    projectTags: tagCounts.map(({ value, count }) => ({ tag: value, count })),
    achievements,
    achievementKinds: achievementCounts.map(({ value, count }) => ({
      kind: value,
      label: ACHIEVEMENT_LABELS[value],
      count,
      achievements: achievements.filter((achievement) => achievement.kind === value),
    })),
    datedPosts,
    highlights,
    statedHighlights: highlights.filter((item) => !item.personal),
    personalHighlights: highlights.filter((item) => item.personal),
    facts: {
      age,
      birthDate,
      languages,
      hobbies: splitList(highlight("Hobbies") ?? ""),
      status: highlight("Status"),
    },
    counts: {
      work: work.length,
      currentRoles: work.filter((job) => job.period.current).length,
      education: education.length,
      skills: data.skills.length,
      projects: projects.length,
      achievements: achievements.length,
      hackathonWins: achievements.filter((a) => /hackathon/i.test(a.title) && /winner/i.test(a.title)).length,
      talks: achievements.filter((a) => a.kind === "speaking").length,
      socials: socials.length,
    },
    span: {
      firstYear: Math.min(...years),
      careerStartYear: Math.min(...workStarts),
      lastYear: Math.max(...years),
    },
    now: {
      iso: nowIso,
      year: now.getUTCFullYear(),
      month: now.getUTCMonth(),
      label: `${MONTH_SHORT[now.getUTCMonth()]} ${now.getUTCDate()}, ${now.getUTCFullYear()}`,
    },
    endpoints: { json: "/api/profile", markdown: "/api/profile.md", llms: "/llms.txt" },
  };
}

/* ────────────────────────────────────────────────────────────────────────
 * Every reachable item as one flat list
 * ──────────────────────────────────────────────────────────────────────── */

/** Fields every `ProfileEntry` has, whatever its kind. */
export interface ProfileEntryBase {
  /**
   * Unique across the list and stable for the same data: the kind, then the item's id
   * ("work-safock", "education-virtual-university", "project-safock-2", "highlight-age",
   * "skill-next-js", "social-github", "email", "website"). Work and education ids equal
   * the matching `TimelineEvent.id`. Prefix it with your folder's `pNNN-` for DOM ids.
   */
  id: string;
  /** The main text: role title, degree, project or achievement title, skill, highlight title, social name, the email, the site label. */
  title: string;
  /** The secondary text: company, school, project description, skill group label, highlight description, social handle; null when there is none. */
  detail: string | null;
  /**
   * Prose that must be rendered with the entry, in data order: a role's description (when
   * non-empty) then every bullet's text. Empty for every other kind (their prose is `detail`).
   */
  body: string[];
  /** The entry's main link: company site, project, first reference, social profile, `mailto:` email, website; null when it has none. */
  href: string | null;
  /**
   * Further links that must stay reachable, in data order: a role's bullet links then its
   * contact email as a `mailto:` link (host = the mail domain); an achievement's references
   * (the first one is also `href`). Empty for every other kind.
   */
  links: Link[];
  /**
   * A personal highlight (`Highlight.personal`: languages, hobbies, age, status…): it goes
   * in one plain personal list, apart from the stated figures. False for every other kind.
   */
  personal: boolean;
  /**
   * A sensitive highlight (`Highlight.sensitive`: age, relationship status, birthday):
   * plain personal-list text only, never a card, badge, hero or punchline. False otherwise.
   */
  sensitive: boolean;
}

/**
 * One reachable résumé item, discriminated by `kind`; `item` is the profile's own object
 * (the same reference as in `profile.work`, `profile.projects`…), a string for skills and
 * the email.
 */
export type ProfileEntry =
  | (ProfileEntryBase & { kind: "work"; item: WorkItem })
  | (ProfileEntryBase & { kind: "education"; item: EducationItem })
  | (ProfileEntryBase & { kind: "project"; item: Project })
  | (ProfileEntryBase & { kind: "achievement"; item: Achievement })
  | (ProfileEntryBase & { kind: "skill"; item: string })
  | (ProfileEntryBase & { kind: "highlight"; item: Highlight })
  | (ProfileEntryBase & { kind: "social"; item: Social })
  | (ProfileEntryBase & { kind: "email"; item: string })
  | (ProfileEntryBase & { kind: "website"; item: Profile["website"] });

export type ProfileEntryKind = ProfileEntry["kind"];

function mailLink(email: string): Link {
  return { label: email, href: `mailto:${email}`, host: email.slice(email.lastIndexOf("@") + 1) };
}

/**
 * Every item and link AUTHORING's completeness rule says must be reachable, as one flat,
 * typed list: work (with description and bullet text in `body`, bullet links and role
 * email in `links`), education, projects, achievements (with references), skills,
 * highlights, socials, the email and the website. Sections come in that order and items in
 * data order; reorder or group them however your design needs (sorting a copy, never the
 * profile's arrays). Useful for a DOM index, a logbook, search ("title + detail + body")
 * and coverage checks: every `body` line, `href` and `links[].href` is something the page
 * must render.
 *
 * Highlights with `personal` (languages, hobbies…; `sensitive` for age and status) go to one
 * plain personal list, never a card, badge, hero or punchline: filter on the flags before
 * giving entries a card treatment.
 *
 * Pure and deterministic, so it is safe during render; it builds a new array (and entry
 * objects) on each call, so derive it once per render or in `useMemo` when it feeds effects.
 *
 *   const entries = profileEntries(profile);
 *   const cards = entries.filter((e) => !e.personal);
 *   const hits = entries.filter((e) => [e.title, e.detail ?? "", ...e.body].join(" ").toLowerCase().includes(query));
 *   if (entry.kind === "work") entry.item.company; // narrowed to WorkItem
 */
export function profileEntries(profile: Profile): ProfileEntry[] {
  const seen = new Set<string>();
  // `id` is the full entry id. Profile item ids are unique across the profile, so work and
  // education ids (`work-<id>`, `education-<id>`, exactly as on TimelineEvent) never collide;
  // the suffix only guards the slugged kinds (skills, socials).
  const entryId = (id: string): string => {
    let unique = id;
    for (let n = 2; seen.has(unique); n += 1) unique = `${id}-${n}`;
    seen.add(unique);
    return unique;
  };
  const groupOf = new Map<string, string>();
  for (const group of profile.skillGroups) for (const skill of group.skills) groupOf.set(skill, group.label);
  const plain = { personal: false, sensitive: false } as const;

  return [
    ...profile.work.map<ProfileEntry>((item) => ({
      kind: "work",
      id: entryId(`work-${item.id}`),
      title: item.title,
      detail: item.company,
      body: [...(item.description ? [item.description] : []), ...item.bullets.map((bullet) => bullet.text)],
      href: item.href,
      links: [...item.bullets.flatMap((bullet) => bullet.links), ...(item.email ? [mailLink(item.email)] : [])],
      ...plain,
      item,
    })),
    ...profile.education.map<ProfileEntry>((item) => ({
      ...plain,
      body: [],
      kind: "education",
      id: entryId(`education-${item.id}`),
      title: item.degree,
      detail: item.school,
      href: null,
      links: [],
      item,
    })),
    ...profile.projects.map<ProfileEntry>((item) => ({
      ...plain,
      body: [],
      kind: "project",
      id: entryId(`project-${item.id}`),
      title: item.title,
      detail: item.description || null,
      href: item.href,
      links: [],
      item,
    })),
    ...profile.achievements.map<ProfileEntry>((item) => ({
      ...plain,
      body: [],
      kind: "achievement",
      id: entryId(`achievement-${item.id}`),
      title: item.title,
      detail: null,
      href: item.href,
      links: item.references,
      item,
    })),
    ...profile.skills.map<ProfileEntry>((item) => ({
      ...plain,
      body: [],
      kind: "skill",
      id: entryId(`skill-${slugify(item) || "item"}`),
      title: item,
      detail: groupOf.get(item) ?? null,
      href: null,
      links: [],
      item,
    })),
    ...profile.highlights.map<ProfileEntry>((item) => ({
      kind: "highlight",
      // Highlight ids already carry the "highlight-" prefix.
      id: entryId(item.id.startsWith("highlight-") ? item.id : `highlight-${item.id}`),
      title: item.title,
      detail: item.description || null,
      body: [],
      href: null,
      links: [],
      personal: item.personal,
      sensitive: item.sensitive,
      item,
    })),
    ...profile.socials.map<ProfileEntry>((item) => ({
      ...plain,
      body: [],
      kind: "social",
      id: entryId(`social-${slugify(item.name) || item.key}`),
      title: item.name,
      detail: item.handle || null,
      href: item.href,
      links: [],
      item,
    })),
    ...(profile.email
      ? [
          {
            ...plain,
            body: [],
            kind: "email",
            id: entryId("email"),
            title: profile.email,
            detail: null,
            href: `mailto:${profile.email}`,
            links: [],
            item: profile.email,
          } satisfies ProfileEntry,
        ]
      : []),
    ...(profile.website.href
      ? [
          {
            ...plain,
            body: [],
            kind: "website",
            id: entryId("website"),
            title: profile.website.label,
            detail: null,
            href: profile.website.href,
            links: [],
            item: profile.website,
          } satisfies ProfileEntry,
        ]
      : []),
  ];
}
