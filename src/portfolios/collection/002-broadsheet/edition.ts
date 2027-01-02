/**
 * The Broadsheet — how the profile is laid out as a newspaper edition.
 *
 * Pure functions only: everything here is derived from the Profile (no clock,
 * no randomness), so the server and client render the same edition.
 */
import {
  canonicalTag,
  hostOf,
  MONTH_SHORT,
  type Achievement,
  type AchievementKind,
  type Highlight,
  type Profile,
  type Project,
  type ProjectKind,
  type SkillGroup,
  type WorkItem,
} from "@/portfolios/kit";

/* ── Pages ─────────────────────────────────────────────────────────────── */

export type PageId = "A1" | "A2" | "A3" | "B1" | "B2" | "C1" | "C2";

export interface PageInfo {
  id: PageId;
  /** Section name printed on the page. */
  section: string;
  /** Tab label. */
  short: string;
}

export const PAGES: readonly PageInfo[] = [
  { id: "A1", section: "Front Page", short: "Front" },
  { id: "A2", section: "Current Posts", short: "Now" },
  { id: "A3", section: "The Record", short: "Record" },
  { id: "B1", section: "Briefs", short: "Briefs" },
  { id: "B2", section: "Honors", short: "Honors" },
  { id: "C1", section: "Classified", short: "Classified" },
  { id: "C2", section: "Letters", short: "Letters" },
];

export const MASTHEAD = "The Daily Vitae";

export function pageIndex(id: PageId): number {
  return PAGES.findIndex((page) => page.id === id);
}

export function pageInfo(id: PageId): PageInfo {
  return PAGES[pageIndex(id)] ?? PAGES[0];
}

export function isPageId(value: string): value is PageId {
  return PAGES.some((page) => page.id === value);
}

/* ── Anchors (every jump target and the page it is printed on) ─────────── */

export const storyAnchor = (job: WorkItem) => `story-${job.id}`;
export const teaserAnchor = (job: WorkItem) => `teaser-${job.id}`;
export const briefAnchor = (project: Project) => `brief-${project.id}`;
export const kindAnchor = (kind: ProjectKind) => `briefs-${kind.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
export const honorAnchor = (achievement: Achievement) => `honor-${achievement.id}`;
export const honorKindAnchor = (kind: AchievementKind) => `honors-${kind}`;
export const adsAnchor = (group: SkillGroup) => `ads-${group.id}`;

export const ANCHOR = {
  challenges: "challenge-index",
  chronology: "chronology",
  schools: "schools",
  numbers: "by-the-numbers",
  almanac: "almanac",
  desk: "letters-desk",
  bureaus: "bureaus",
} as const;

/* ── Small formatters ──────────────────────────────────────────────────── */

const NUMBER_WORDS = [
  "no", "one", "two", "three", "four", "five", "six",
  "seven", "eight", "nine", "ten", "eleven", "twelve",
];

export function numberWord(value: number): string {
  return NUMBER_WORDS[value] ?? String(value);
}

export function roman(value: number): string {
  const table: Array<[number, string]> = [
    [1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"],
    [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"],
  ];
  let rest = Math.max(1, Math.floor(value));
  let out = "";
  for (const [amount, glyph] of table) {
    while (rest >= amount) {
      out += glyph;
      rest -= amount;
    }
  }
  return out;
}

/** 1-based day of the year for an ISO date, without touching the clock. */
export function dayOfYear(iso: string): number {
  const [year, month, day] = iso.split("-").map(Number);
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const lengths = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return lengths.slice(0, Math.max(0, month - 1)).reduce((sum, days) => sum + days, 0) + day;
}

/** "2024-06-05" → "Jun 2024" (for `postedOn` dates, always labelled as post dates). */
export function monthYear(iso: string): string {
  const [year, month] = iso.split("-").map(Number);
  return `${MONTH_SHORT[(month || 1) - 1]} ${year}`;
}

/** "a, b and c" */
export function listJoin(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** The first `words` words of a text, for front-page copy that jumps inside. */
export function excerpt(value: string, words: number): { text: string; cut: boolean } {
  const parts = value.split(/\s+/);
  if (parts.length <= words) return { text: value, cut: false };
  return { text: parts.slice(0, words).join(" ").replace(/[\s,;:—–-]+$/, ""), cut: true };
}

/* ── Derived furniture ─────────────────────────────────────────────────── */

export interface ChallengeRow {
  id: string;
  name: string;
  /** The figure exactly as written in the data, e.g. "5k+". */
  figure: string;
  /** Lower bound parsed from the figure, for proportional bars only. */
  value: number;
  href: string;
  host: string;
  postedOn?: string;
  /** Index into `challengeNotes`. */
  note: number;
  /** Position in the data. */
  order: number;
}

export interface ChallengeNote {
  mark: string;
  /** The bullet these challenges were listed under, verbatim. */
  text: string;
  company: string;
  jobId: string;
}

export interface Ad {
  skill: string;
  /** 1-based position of the skill in the data — the ad's box number. */
  box: number;
  /** Project tags this skill names literally (e.g. "React/Next.js" → React, Next.js). */
  tags: string[];
  projectIds: string[];
}

export interface Edition {
  volume: string;
  number: number;
  lead: { headline: string; deck: string };
  current: WorkItem[];
  past: WorkItem[];
  pageOfStory: Map<string, PageId>;
  challengeRows: ChallengeRow[];
  challengeNotes: ChallengeNote[];
  classified: Array<{ group: SkillGroup; ads: Ad[] }>;
  metrics: Highlight[];
  almanac: Highlight[];
  projectsByKind: Array<{ kind: ProjectKind; projects: Project[] }>;
  honorsByKind: Array<{ kind: AchievementKind; label: string; items: Achievement[] }>;
  /** Every element id a jump can target, mapped to the page that prints it. */
  anchors: Map<string, PageId>;
}

const PARTICIPANTS = /^(.*?)\s*\(\s*([\d.,]+\s*[kKmM]?\+?)\s+participants?\s*\)\s*$/i;
const NOTE_MARKS = ["*", "†", "‡", "§", "‖", "¶"];

function parseFigure(raw: string): number {
  const match = /([\d.,]+)\s*([kKmM])?/.exec(raw);
  if (!match) return 0;
  const base = Number(match[1].replace(/,/g, ""));
  const scale = match[2] ? (match[2].toLowerCase() === "k" ? 1_000 : 1_000_000) : 1;
  return Number.isFinite(base) ? base * scale : 0;
}

function challengeIndex(profile: Profile): { rows: ChallengeRow[]; notes: ChallengeNote[] } {
  const rows: ChallengeRow[] = [];
  const notes: ChallengeNote[] = [];
  for (const job of profile.work) {
    for (const bullet of job.bullets) {
      const hits = bullet.links.flatMap((link) => {
        const match = PARTICIPANTS.exec(link.label);
        return match ? [{ link, name: match[1].trim(), figure: match[2].replace(/\s+/g, "") }] : [];
      });
      if (!hits.length) continue;
      const note = notes.length;
      notes.push({ mark: NOTE_MARKS[note] ?? String(note + 1), text: bullet.text, company: job.company, jobId: job.id });
      for (const hit of hits) {
        rows.push({
          id: `challenge-${rows.length + 1}`,
          name: hit.name,
          figure: hit.figure,
          value: parseFigure(hit.figure),
          href: hit.link.href,
          host: hostOf(hit.link.href),
          postedOn: hit.link.postedOn,
          note,
          order: rows.length,
        });
      }
    }
  }
  return { rows, notes };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Tags a skill names word-for-word; a tag inside a longer matching tag is dropped. */
function tagsNamedBy(skill: string, tags: string[]): string[] {
  const hits = tags.filter((tag) => new RegExp(`(^|[^a-z0-9])${escapeRegExp(tag)}($|[^a-z0-9])`, "i").test(skill));
  return hits.filter(
    (tag) => !hits.some((other) => other !== tag && other.toLowerCase().includes(tag.toLowerCase())),
  );
}

function classifieds(profile: Profile): Edition["classified"] {
  const tagList = profile.projectTags.map((entry) => entry.tag);
  return profile.skillGroups.map((group) => ({
    group,
    ads: group.skills.map((skill) => {
      const tags = tagsNamedBy(skill, tagList);
      const projectIds = profile.projects
        .filter((project) => project.tags.some((tag) => tags.includes(canonicalTag(tag))))
        .map((project) => project.id);
      return { skill, box: profile.skills.indexOf(skill) + 1, tags, projectIds };
    }),
  }));
}

function leadStory(profile: Profile): Edition["lead"] {
  const roles = profile.currentWork;
  const deck = listJoin(roles.map((job) => `${job.title} at ${job.company}`));
  if (roles.length >= 2) {
    return { headline: `${profile.name} holds ${numberWord(roles.length)} posts at once`, deck };
  }
  if (roles.length === 1) {
    return { headline: `${profile.name} serves as ${roles[0].title} at ${roles[0].company}`, deck: profile.about };
  }
  return { headline: `${profile.name}: ${numberWord(profile.counts.work)} posts on the record`, deck: profile.about };
}

export function buildEdition(profile: Profile): Edition {
  const current = profile.work.filter((job) => job.period.current);
  const past = profile.work.filter((job) => !job.period.current);
  const { rows, notes } = challengeIndex(profile);

  const pageOfStory = new Map<string, PageId>();
  for (const job of current) pageOfStory.set(job.id, "A2");
  for (const job of past) pageOfStory.set(job.id, "A3");

  const anchors = new Map<string, PageId>();
  for (const job of profile.work) {
    anchors.set(storyAnchor(job), pageOfStory.get(job.id) ?? "A2");
    anchors.set(teaserAnchor(job), "A1");
  }
  anchors.set(ANCHOR.numbers, "A1");
  anchors.set(ANCHOR.challenges, "A2");
  anchors.set(ANCHOR.chronology, "A3");
  anchors.set(ANCHOR.schools, "A3");
  for (const project of profile.projects) anchors.set(briefAnchor(project), "B1");
  for (const entry of profile.projectKinds) anchors.set(kindAnchor(entry.kind), "B1");
  for (const achievement of profile.achievements) anchors.set(honorAnchor(achievement), "B2");
  for (const entry of profile.achievementKinds) anchors.set(honorKindAnchor(entry.kind), "B2");
  for (const group of profile.skillGroups) anchors.set(adsAnchor(group), "C1");
  anchors.set(ANCHOR.almanac, "C1");
  anchors.set(ANCHOR.desk, "C2");
  anchors.set(ANCHOR.bureaus, "C2");

  return {
    volume: roman(profile.now.year - profile.span.careerStartYear + 1),
    number: dayOfYear(profile.now.iso),
    lead: leadStory(profile),
    current,
    past,
    pageOfStory,
    challengeRows: rows,
    challengeNotes: notes,
    classified: classifieds(profile),
    metrics: profile.highlights.filter((item) => item.metric),
    almanac: profile.highlights.filter((item) => !item.metric),
    projectsByKind: profile.projectKinds.map(({ kind }) => ({
      kind,
      projects: profile.projects.filter((project) => project.kind === kind),
    })),
    honorsByKind: profile.achievementKinds.map(({ kind, label }) => ({
      kind,
      label,
      items: profile.achievements.filter((achievement) => achievement.kind === kind),
    })),
    anchors,
  };
}

/** Where a URL fragment points: a page id ("#B1") or any registered anchor. */
export function resolveFragment(
  hash: string,
  anchors: Map<string, PageId>,
): { page: PageId; anchor: string | null } | null {
  let id = hash.replace(/^#/, "");
  try {
    id = decodeURIComponent(id);
  } catch {
    /* keep it raw */
  }
  if (!id) return { page: "A1", anchor: null };
  if (isPageId(id)) return { page: id, anchor: null };
  const page = anchors.get(id);
  return page ? { page, anchor: id } : null;
}
