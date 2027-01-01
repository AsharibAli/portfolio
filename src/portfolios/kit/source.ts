/**
 * The record in its file's own order: every item of `src/data/resume-data.json` (top-level
 * fields, list entries, bullets, links, references) as one flat list in the order the file
 * lists them, each with a stable id and its JSON path.
 *
 *   const items = sourceItems(profile);          // top-level fields and entries, then nested bullets, links…
 *   items[0];                                    // { id: "name", path: "name", kind: "name", … }
 *   jsonPathOf(profile, "work/giaic/bullet-1");  // "work[2].bulletPoints[0]"
 *
 * Ids follow `recordLines` / `linkInventory` (./record): "work/giaic", "work/giaic/bullet-3",
 * "work/giaic/bullet-3/link-1", "achievements/<id>/reference-1", "summary/link-2",
 * "socials/github", "contact/email", "contact/website", "contact/avatar"; an item that those
 * lists also hold has the same id here. Field-level ids of those lists ("work/giaic/title",
 * "work/giaic/link", "projects/mavick/link", "summary/sentence-2", "work/giaic/start") are not
 * items, but `jsonPathOf` resolves them to the field's path. Ids are slugs of the data (not
 * positions), so an item keeps its id when others are inserted before it. Prefix with your
 * folder's `pNNN-` and replace "/" before using one as a DOM id.
 *
 * Honesty bar: nothing here adds facts. Paths are positions in the file; labels are the
 * profile's own text. The profile does not remember the file's key order, so the top-level
 * order is `SOURCE_KEY_ORDER` (checked against the file by the kit tests); a server component
 * that reads the file itself can pass `Object.keys(resumeData)` as `keyOrder`.
 *
 * Pure module: no React, no DOM, no clock. Results are cached per profile object and frozen,
 * so calling it during render is cheap and returns the same array each time.
 */
import type { ResumeData } from "@/lib/data";

import { profileEntries, type Profile, type ProfileEntry } from "./profile";
import { splitSentences } from "./sentences";

/* ────────────────────────────────────────────────────────────────────────
 * Types
 * ──────────────────────────────────────────────────────────────────────── */

/** A top-level key of resume-data.json. */
export type SourceKey = keyof ResumeData;

/**
 * The file's top-level keys in the order resume-data.json lists them (frozen). This is also the
 * order of `src/lib/resume-schema.ts`. Identity and contact first, then education,
 * achievements, work, skills, projects and highlights.
 */
export const SOURCE_KEY_ORDER: readonly SourceKey[] = Object.freeze([
  "name",
  "initials",
  "location",
  "locationLink",
  "about",
  "summary",
  "summaryLinks",
  "avatarUrl",
  "personalWebsiteUrl",
  "contact",
  "education",
  "achievements",
  "work",
  "skills",
  "projects",
  "keyHighlights",
] as const satisfies readonly SourceKey[]);

/**
 * What an item is: the top-level fields ("name", "initials", "location", "location-link",
 * "about", "summary", "avatar", "website", "email"), a list entry ("summary-link", "social",
 * "education", "achievement", "work", "skill", "project", "highlight"), or a nested entry
 * ("reference" of an achievement, "bullet" of a role, "bullet-link" of a bullet).
 */
export type SourceItemKind =
  | "name"
  | "initials"
  | "location"
  | "location-link"
  | "about"
  | "summary"
  | "summary-link"
  | "avatar"
  | "website"
  | "email"
  | "social"
  | "education"
  | "achievement"
  | "reference"
  | "work"
  | "bullet"
  | "bullet-link"
  | "skill"
  | "project"
  | "highlight";

/** One item of resume-data.json (see `sourceItems`). */
export interface SourceItem {
  /** Stable, unique id (see the module header): "work/giaic/bullet-3/link-1". */
  readonly id: string;
  /**
   * Its JSON path in resume-data.json, dot and bracket form without a root sign:
   * "name", "contact.social[5]", "work[2].bulletPoints[0].links[1]". Prepend "$." for
   * JSONPath; append ".url", ".title"… for one of the item's fields.
   */
  readonly path: string;
  /** The same path as keys and 0-based indexes: ["work", 2, "bulletPoints", 0]. */
  readonly segments: readonly (string | number)[];
  readonly kind: SourceItemKind;
  /** The top-level key the item sits under ("contact" for the email and the socials). */
  readonly section: SourceKey;
  /** 0-based position in the file's reading order (a parent comes before its children). */
  readonly order: number;
  /** 0-based position in its own list, or null for a top-level field. */
  readonly index: number | null;
  /** 0 for a top-level field or list entry, 1 for a bullet or reference, 2 for a bullet link. */
  readonly depth: number;
  /** The id of the item it is nested in (a bullet's role, a link's bullet), or null. */
  readonly parentId: string | null;
  /**
   * The `profileEntries` id of the résumé item it belongs to ("work-giaic", "project-mavick",
   * "social-github", "email", "website"), or null for name, initials, location, about, summary
   * and summary links, which are no entry.
   */
  readonly ownerId: string | null;
  /**
   * Short text naming the item, as the profile holds it: the name, the location text, about,
   * summary, a link's label, a social's name, a degree, an achievement or project title, a
   * role's company, a bullet's text, a skill, a highlight's title, "Profile photo" for the
   * avatar. Never shortened; a reference reads "Reference" or "Reference 2" as on the profile.
   */
  readonly label: string;
  /** The item's URL (links, socials, projects, the role's company site; `mailto:` for the email), or null. */
  readonly href: string | null;
  /** A personal highlight (`Highlight.personal`): plain personal list only. False otherwise. */
  readonly personal: boolean;
  /** A sensitive highlight (`Highlight.sensitive`: age, status): plain list text only. */
  readonly sensitive: boolean;
}

/** Options for `sourceItems`. */
export interface SourceItemsOptions {
  /**
   * The file's top-level key order, e.g. `Object.keys(resumeData)` in a server component that
   * imports the data. Unknown keys are ignored and missing ones follow in `SOURCE_KEY_ORDER`.
   * Defaults to `SOURCE_KEY_ORDER`.
   */
  readonly keyOrder?: readonly string[];
}

/* ────────────────────────────────────────────────────────────────────────
 * Building
 * ──────────────────────────────────────────────────────────────────────── */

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

/** The entry id without its kind prefix, exactly as ./record derives its id segments. */
function segmentOf(entry: ProfileEntry): string {
  const prefix = ENTRY_PREFIX[entry.kind];
  return prefix && entry.id.startsWith(prefix) ? entry.id.slice(prefix.length) : entry.id;
}

/** "work", 2, "bulletPoints", 0 → "work[2].bulletPoints[0]". */
export function formatJsonPath(segments: readonly (string | number)[]): string {
  let path = "";
  for (const segment of segments) {
    if (typeof segment === "number") path += `[${segment}]`;
    else path += path ? `.${segment}` : segment;
  }
  return path;
}

function resolveKeyOrder(keyOrder: readonly string[] | undefined): SourceKey[] {
  const known = new Set<string>(SOURCE_KEY_ORDER);
  const order: SourceKey[] = [];
  for (const key of keyOrder ?? SOURCE_KEY_ORDER) {
    if (known.has(key) && !order.includes(key as SourceKey)) order.push(key as SourceKey);
  }
  for (const key of SOURCE_KEY_ORDER) if (!order.includes(key)) order.push(key);
  return order;
}

type Draft = Omit<SourceItem, "order" | "path"> & { segments: (string | number)[] };

function build(profile: Profile, keyOrder: readonly SourceKey[]): readonly SourceItem[] {
  const entries = profileEntries(profile);
  const byKind = <K extends ProfileEntry["kind"]>(kind: K) =>
    entries.filter((entry): entry is Extract<ProfileEntry, { kind: K }> => entry.kind === kind);
  const work = byKind("work");
  const education = byKind("education");
  const projects = byKind("project");
  const achievements = byKind("achievement");
  const skills = byKind("skill");
  const highlights = byKind("highlight");
  const socials = byKind("social");
  const emailEntry = entries.find((entry) => entry.kind === "email");
  const siteEntry = entries.find((entry) => entry.kind === "website");

  const drafts: Draft[] = [];
  const base = { index: null, depth: 0, parentId: null, ownerId: null, href: null, personal: false, sensitive: false };
  const push = (draft: Partial<Draft> & Pick<Draft, "id" | "segments" | "kind" | "section" | "label">) =>
    drafts.push({ ...base, ...draft });

  for (const key of keyOrder) {
    switch (key) {
      case "name":
        push({ id: "name", segments: ["name"], kind: "name", section: key, label: profile.name });
        break;
      case "initials":
        push({ id: "initials", segments: ["initials"], kind: "initials", section: key, label: profile.initials });
        break;
      case "location":
        push({ id: "contact/location", segments: ["location"], kind: "location", section: key, label: profile.location.text });
        break;
      case "locationLink":
        push({
          id: "contact/location-link",
          segments: ["locationLink"],
          kind: "location-link",
          section: key,
          label: profile.location.text,
          href: profile.location.href || null,
        });
        break;
      case "about":
        push({ id: "about", segments: ["about"], kind: "about", section: key, label: profile.about });
        break;
      case "summary":
        push({ id: "summary", segments: ["summary"], kind: "summary", section: key, label: profile.summary });
        break;
      case "summaryLinks": {
        // summaryParts holds the links in the order their labels occur in the summary; the
        // schema requires every label to occur, and the data lists them in that order.
        let n = 0;
        for (const part of profile.summaryParts) {
          if (!part.href) continue;
          push({
            id: `summary/link-${n + 1}`,
            segments: ["summaryLinks", n],
            kind: "summary-link",
            section: key,
            index: n,
            label: part.text,
            href: part.href,
          });
          n += 1;
        }
        break;
      }
      case "avatarUrl":
        push({
          id: "contact/avatar",
          segments: ["avatarUrl"],
          kind: "avatar",
          section: key,
          label: "Profile photo",
          href: profile.avatarUrl || null,
        });
        break;
      case "personalWebsiteUrl":
        push({
          id: "contact/website",
          segments: ["personalWebsiteUrl"],
          kind: "website",
          section: key,
          label: profile.website.label,
          href: profile.website.href || null,
          ownerId: siteEntry?.id ?? null,
        });
        break;
      case "contact":
        push({
          id: "contact/email",
          segments: ["contact", "email"],
          kind: "email",
          section: key,
          label: profile.email,
          href: profile.email ? `mailto:${profile.email}` : null,
          ownerId: emailEntry?.id ?? null,
        });
        socials.forEach((entry, index) =>
          push({
            id: `socials/${segmentOf(entry)}`,
            segments: ["contact", "social", index],
            kind: "social",
            section: key,
            index,
            label: entry.item.name,
            href: entry.item.href,
            ownerId: entry.id,
          }),
        );
        break;
      case "education":
        education.forEach((entry, index) =>
          push({
            id: `education/${segmentOf(entry)}`,
            segments: ["education", index],
            kind: "education",
            section: key,
            index,
            label: entry.item.degree,
            ownerId: entry.id,
          }),
        );
        break;
      case "achievements":
        achievements.forEach((entry, index) => {
          const id = `achievements/${segmentOf(entry)}`;
          push({
            id,
            segments: ["achievements", index],
            kind: "achievement",
            section: key,
            index,
            label: entry.item.title,
            href: entry.item.href,
            ownerId: entry.id,
          });
          entry.item.references.forEach((reference, refIndex) =>
            push({
              id: `${id}/reference-${refIndex + 1}`,
              segments: ["achievements", index, "reference", refIndex],
              kind: "reference",
              section: key,
              index: refIndex,
              depth: 1,
              parentId: id,
              label: reference.label,
              href: reference.href,
              ownerId: entry.id,
            }),
          );
        });
        break;
      case "work":
        work.forEach((entry, index) => {
          const id = `work/${segmentOf(entry)}`;
          push({
            id,
            segments: ["work", index],
            kind: "work",
            section: key,
            index,
            label: entry.item.company,
            href: entry.item.href || null,
            ownerId: entry.id,
          });
          entry.item.bullets.forEach((bullet, bulletIndex) => {
            const bulletId = `${id}/bullet-${bulletIndex + 1}`;
            push({
              id: bulletId,
              segments: ["work", index, "bulletPoints", bulletIndex],
              kind: "bullet",
              section: key,
              index: bulletIndex,
              depth: 1,
              parentId: id,
              label: bullet.text,
              ownerId: entry.id,
            });
            bullet.links.forEach((link, linkIndex) =>
              push({
                id: `${bulletId}/link-${linkIndex + 1}`,
                segments: ["work", index, "bulletPoints", bulletIndex, "links", linkIndex],
                kind: "bullet-link",
                section: key,
                index: linkIndex,
                depth: 2,
                parentId: bulletId,
                label: link.label,
                href: link.href,
                ownerId: entry.id,
              }),
            );
          });
        });
        break;
      case "skills":
        skills.forEach((entry, index) =>
          push({
            id: `skills/${segmentOf(entry)}`,
            segments: ["skills", index],
            kind: "skill",
            section: key,
            index,
            label: entry.item,
            ownerId: entry.id,
          }),
        );
        break;
      case "projects":
        projects.forEach((entry, index) =>
          push({
            id: `projects/${segmentOf(entry)}`,
            segments: ["projects", index],
            kind: "project",
            section: key,
            index,
            label: entry.item.title,
            href: entry.item.href || null,
            ownerId: entry.id,
          }),
        );
        break;
      case "keyHighlights":
        highlights.forEach((entry, index) =>
          push({
            id: `highlights/${segmentOf(entry)}`,
            segments: ["keyHighlights", index],
            kind: "highlight",
            section: key,
            index,
            label: entry.item.title,
            ownerId: entry.id,
            personal: entry.item.personal,
            sensitive: entry.item.sensitive,
          }),
        );
        break;
    }
  }

  return Object.freeze(
    drafts.map((draft, order) =>
      Object.freeze({
        ...draft,
        segments: Object.freeze(draft.segments),
        path: formatJsonPath(draft.segments),
        order,
      }),
    ),
  );
}

const cache = new WeakMap<Profile, readonly SourceItem[]>();
const pathCache = new WeakMap<Profile, ReadonlyMap<string, string>>();

/**
 * Every item of resume-data.json in the file's own reading order, depth first (a role, then its
 * bullets, each followed by its links): name, initials, location, location link, about,
 * summary, summary links, avatar, website, email, socials, education, achievements (each with
 * its references), work (with bullets and bullet links), skills, projects, highlights. Ids
 * are unique and stable; `path` is the item's JSON path, `order` its position in this list,
 * `ownerId` the `profileEntries` id it belongs to. Personal highlights keep their
 * `personal`/`sensitive` flags: they still go to one plain personal list.
 *
 * Covers every list entry the completeness rule names (each role's email and company site
 * are fields of its "work" item: `item.path + ".email"`). Deterministic; cached per profile
 * (with the default key order) and deeply frozen, so it is safe in render and at module scope.
 *
 *   const arrivals = sourceItems(profile).filter((item) => item.depth === 0);  // top-level, file order
 *   const houseNo = arrivals.filter((i) => i.kind === "project").findIndex((i) => i.ownerId === id) + 1;
 */
export function sourceItems(profile: Profile, options: SourceItemsOptions = {}): readonly SourceItem[] {
  if (options.keyOrder) return build(profile, resolveKeyOrder(options.keyOrder));
  const cached = cache.get(profile);
  if (cached) return cached;
  const items = build(profile, SOURCE_KEY_ORDER);
  cache.set(profile, items);
  return items;
}

/** The raw field behind each field-level id suffix that ./record and ./dated use, per entry kind. */
const FIELD_KEYS: Partial<Record<SourceItemKind, Readonly<Record<string, string>>>> = {
  work: { title: "title", org: "company", description: "description", link: "link", email: "email", start: "start", end: "end" },
  education: { title: "degree", org: "school", start: "start", end: "end" },
  project: { title: "title", description: "description", link: "link.href" },
  achievement: { title: "title" },
  highlight: { title: "title", description: "description" },
  // A social's handle is derived from its URL, the only field that holds it.
  social: { title: "name", handle: "url" },
};

function buildPaths(profile: Profile): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  const entries = new Map(profileEntries(profile).map((entry) => [entry.id, entry]));
  for (const item of sourceItems(profile)) {
    map.set(item.id, item.path);
    if (!item.ownerId || item.depth !== 0) continue;
    // The item that *is* an entry (not its bullets or links) also answers to the entry id…
    if (!map.has(item.ownerId)) map.set(item.ownerId, item.path);
    // …and its fields answer to the field ids of recordLines / linkInventory / datedEvents.
    const entry = entries.get(item.ownerId);
    for (const [suffix, key] of Object.entries(FIELD_KEYS[item.kind] ?? {})) {
      if (entry?.kind === "work" && suffix === "email" && !entry.item.email) continue;
      if (entry?.kind === "work" && suffix === "link" && !entry.item.href) continue;
      map.set(`${item.id}/${suffix}`, `${item.path}.${key}`);
    }
    if (entry?.kind === "work") {
      entry.item.badges.forEach((_, index) => map.set(`${item.id}/badge-${index + 1}`, `${item.path}.badges[${index}]`));
    }
  }
  // recordLines splits the summary into sentence lines; each one lives in the one summary field.
  splitSentences(profile.summary).forEach((_, index) => map.set(`summary/sentence-${index + 1}`, "summary"));
  return map;
}

/**
 * The JSON path in resume-data.json (dot and bracket form, no root sign) of a record id, or null
 * for an id the profile has no item or field for. It resolves:
 *
 * - every `sourceItems` id ("work/giaic/bullet-1" → "work[2].bulletPoints[0]");
 * - every `profileEntries` id ("work-giaic" → "work[2]", "email" → "contact.email", "website" →
 *   "personalWebsiteUrl");
 * - every `recordLines` id and `RecordLine.path` (./record): "work/giaic/title" →
 *   "work[2].title", "/org" → ".company" (".school" for a study), "/badge-2" → ".badges[1]",
 *   "/description", "education/<id>/title" → ".degree", "socials/github/title" → ".name",
 *   "socials/github/handle" → ".url" (the handle is derived from it), and every
 *   "summary/sentence-N" → "summary" (the sentence is part of that field);
 * - every `linkInventory` id: "work/giaic/link" → "work[2].link", "work/safock/email" →
 *   "work[n].email", "projects/mavick/link" → "projects[n].link.href";
 * - the span ids of `datedEvents` (./dated): "work/giaic/start" → "work[2].start",
 *   "education/<id>/end" → "education[n].end". Post events share their link's id, so they
 *   resolve too, except the rare post that `datedEvents` cannot place (a "/post-N" id: null).
 *
 * Cached per profile; pure. Guard the null before printing it.
 *
 *   const path = jsonPathOf(profile, line.id);           // "work[2].description"
 *   {path && <code>{"$." + path}</code>}
 */
export function jsonPathOf(profile: Profile, id: string): string | null {
  let paths = pathCache.get(profile);
  if (!paths) {
    paths = buildPaths(profile);
    pathCache.set(profile, paths);
  }
  return paths.get(id) ?? null;
}
