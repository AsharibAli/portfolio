/**
 * The contract for `src/data/resume-data.json`.
 *
 * Every page renders this one file, and the parsers in
 * `src/portfolios/kit/profile.ts` are forgiving: a misspelled month becomes a
 * bare year, a summary link whose label isn't in the summary disappears, an
 * unknown key is ignored. This schema turns those quiet degradations into a
 * failed build with a readable list of what to fix.
 *
 * It is validated on the server when the data is loaded (`src/lib/data.ts`),
 * so `next build` fails on a bad edit, and by `pnpm validate:data` for a fast
 * check without a build. Keep this file free of `@/` imports and non-erasable
 * TypeScript (enums, namespaces) — Node runs it directly for that script.
 */
import { z } from "zod";

/* ── Building blocks ─────────────────────────────────────────────────── */

const text = z.string().refine((value) => value.trim().length > 0, { error: "is empty" });

const link = z.url({
  protocol: /^https?$/,
  hostname: z.regexes.domain,
  error: "must be a full web address, like https://example.com/page",
});

const MONTH =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const PARTIAL_DATE = new RegExp(`^\\s*(?:\\d{4}\\s+${MONTH}|${MONTH}\\s+\\d{4}|\\d{4})\\s*$`, "i");
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DATE_HELP = 'Use "2024 July", "July 2024", "Jul 2024" or just "2024"';

/** "2024 July" → { year: 2024, month: 6 }; month is null for a bare year. */
function partialDate(value: string): { year: number; month: number | null } | null {
  if (!PARTIAL_DATE.test(value)) return null;
  const year = Number(/\d{4}/.exec(value)?.[0]);
  const word = value.replace(/\d{4}/, "").trim().slice(0, 3).toLowerCase();
  return { year, month: word ? MONTHS.indexOf(word) : null };
}

const isPresent = (value: string) => /^\s*present\s*$/i.test(value);
const plausibleYear = (value: string) => {
  const parsed = partialDate(value);
  return parsed === null || (parsed.year >= 1900 && parsed.year <= 2100);
};

/** A start date: a month and year, or a year. */
const startDate = z
  .string()
  .refine((value) => partialDate(value) !== null, { error: `isn't a date the site can read. ${DATE_HELP}.` })
  .refine(plausibleYear, { error: "has an implausible year" });

/** An end date: like a start date, or "Present". */
const endDate = z
  .string()
  .refine((value) => isPresent(value) || partialDate(value) !== null, {
    error: `isn't a date the site can read. ${DATE_HELP}, or "Present".`,
  })
  .refine(plausibleYear, { error: "has an implausible year" });

/** Rejects an end date that falls before its start date. */
function endNotBeforeStart(entry: { start: string; end: string }, ctx: z.RefinementCtx) {
  const start = partialDate(entry.start);
  const end = isPresent(entry.end) ? null : partialDate(entry.end);
  if (!start || !end) return;
  // Compare at the coarsest precision either side gives.
  const startOrdinal = start.year * 12 + (start.month ?? 0);
  const endOrdinal = end.year * 12 + (end.month ?? 11);
  if (endOrdinal < startOrdinal) {
    ctx.addIssue({ code: "custom", path: ["end"], message: `is before the start date ("${entry.start}")` });
  }
}

const namedLink = z.strictObject({ name: text, url: link });

/**
 * Social networks the site has an icon for. A new one also needs an icon in
 * `src/lib/icons-mapper.ts` (TypeScript enforces that) and a key in
 * `SOCIAL_KEYS` in `src/portfolios/kit/profile.ts`.
 */
export const SOCIAL_NETWORKS = [
  "WhatsApp",
  "Telegram",
  "LinkedIn",
  "X",
  "Medium",
  "GitHub",
  "Youtube",
  "Facebook",
  "Instagram",
] as const;
export type SocialNetwork = (typeof SOCIAL_NETWORKS)[number];

/** profile.ts recomputes the age from the birth date in this exact shape. */
const AGE_WITH_BIRTH_DATE = /^\d+\s+years?\s+old\s*\(\d{1,2}-([A-Za-z]{3})-\d{4}\)/;

/* ── The résumé ──────────────────────────────────────────────────────── */

export const resumeDataSchema = z
  .strictObject({
    name: text,
    initials: text,
    location: text,
    locationLink: link,
    about: text,
    summary: text,
    /** Each label is linked where it appears in `summary`. */
    summaryLinks: z.array(z.strictObject({ label: text, url: link })),
    avatarUrl: link,
    personalWebsiteUrl: link,
    contact: z.strictObject({
      email: z.email({ error: "must be an email address, like name@example.com" }),
      social: z
        .array(
          z.strictObject({
            name: z.enum(SOCIAL_NETWORKS, {
              error: `must be one of ${SOCIAL_NETWORKS.join(", ")} (a new network needs an icon first — see src/lib/resume-schema.ts)`,
            }),
            url: link,
          }),
        )
        .min(1, { error: "needs at least one social link" }),
    }),
    education: z
      .array(
        z
          .strictObject({ school: text, degree: text, start: startDate, end: endDate })
          .superRefine(endNotBeforeStart),
      )
      .min(1, { error: "needs at least one entry" }),
    achievements: z
      .array(z.strictObject({ title: text, reference: z.array(namedLink) }))
      .min(1, { error: "needs at least one entry" }),
    work: z
      .array(
        z
          .strictObject({
            company: text,
            link,
            /** Optional contact address at this company, shown with the role. */
            email: z.email({ error: "must be an email address, like name@example.com" }).optional(),
            badges: z.array(text),
            title: text,
            start: startDate,
            end: endDate,
            description: text,
            bulletPoints: z
              .array(z.strictObject({ text, links: z.array(namedLink).optional() }))
              .min(1, { error: "needs at least one bullet point" }),
          })
          .superRefine(endNotBeforeStart),
      )
      .min(1, { error: "needs at least one entry" }),
    skills: z.array(text).min(1, { error: "needs at least one skill" }),
    projects: z
      .array(
        z.strictObject({
          title: text,
          techStack: z.array(text),
          description: text,
          link: z.strictObject({ label: text, href: link }),
        }),
      )
      .min(1, { error: "needs at least one project" }),
    keyHighlights: z
      .array(z.strictObject({ title: text, description: text, icon: text }))
      .min(1, { error: "needs at least one highlight" }),
  })
  .superRefine(
    (data, ctx) => {
      // Cross-field rules the parsers in profile.ts depend on.
      // Runs even when other fields failed (see `when` below), so that one
      // build reports every problem — read the data defensively.
      const squash = (value: string) => value.replace(/\s+/g, " ").trim();
      const summary = typeof data.summary === "string" ? squash(data.summary) : null;
      if (summary !== null && Array.isArray(data.summaryLinks)) {
        data.summaryLinks.forEach((item, index) => {
          if (typeof item?.label !== "string" || !item.label.trim() || summary.includes(squash(item.label))) return;
          ctx.addIssue({
            code: "custom",
            path: ["summaryLinks", index, "label"],
            message: `"${item.label}" doesn't appear in the summary, so this link would never be shown. Match the summary's wording exactly.`,
          });
        });
      }

      if (Array.isArray(data.keyHighlights)) {
        data.keyHighlights.forEach((item, index) => {
          if (typeof item?.title !== "string" || typeof item.description !== "string") return;
          if (!/^\s*age\s*$/i.test(item.title)) return;
          const match = AGE_WITH_BIRTH_DATE.exec(item.description.trim());
          if (match && MONTHS.includes(match[1].toLowerCase())) return;
          ctx.addIssue({
            code: "custom",
            path: ["keyHighlights", index, "description"],
            message: 'must look like "21 years old (04-Sep-2004)" — the site recomputes the age from that birth date.',
          });
        });
      }
    },
    { when: () => true },
  );

export type ResumeData = z.infer<typeof resumeDataSchema>;

/* ── Validation with a readable report ───────────────────────────────── */

export interface ResumeDataProblem {
  /** e.g. "work[2].start" */
  path: string;
  /** The entry the problem is in, to find it in the file (e.g. "GIAIC"). */
  entry: string | null;
  message: string;
}

export class ResumeDataError extends Error {
  problems: ResumeDataProblem[];

  constructor(source: string, problems: ResumeDataProblem[]) {
    super(formatProblems(source, problems));
    this.name = "ResumeDataError";
    this.problems = problems;
  }
}

type PathKey = PropertyKey;

function formatPath(path: readonly PathKey[]): string {
  let out = "";
  for (const key of path) out += typeof key === "number" ? `[${key}]` : `${out ? "." : ""}${String(key)}`;
  return out || "(top level)";
}

function valueAt(input: unknown, path: readonly PathKey[]): unknown {
  let value = input;
  for (const key of path) {
    if (value === null || typeof value !== "object") return undefined;
    value = (value as Record<PropertyKey, unknown>)[key];
  }
  return value;
}

/** A readable name for the top-level list item a path points into. */
function entryLabel(input: unknown, path: readonly PathKey[]): string | null {
  const at = path.findIndex((key) => typeof key === "number");
  if (at < 0) return null;
  const entry = valueAt(input, path.slice(0, at + 1));
  if (entry === null || typeof entry !== "object") return null;
  const record = entry as Record<string, unknown>;
  for (const key of ["company", "school", "title", "name", "label"]) {
    if (typeof record[key] === "string" && record[key]) return record[key];
  }
  return null;
}

/** Field names the schema allows at `path` (for "did you mean" hints). */
function allowedKeys(path: readonly PathKey[]): string[] {
  let schema: z.ZodType = resumeDataSchema;
  for (const key of path) {
    while (schema instanceof z.ZodOptional) schema = schema.unwrap() as z.ZodType;
    if (typeof key === "number" && schema instanceof z.ZodArray) schema = schema.element as z.ZodType;
    else if (typeof key === "string" && schema instanceof z.ZodObject && key in schema.shape)
      schema = schema.shape[key] as z.ZodType;
    else return [];
  }
  while (schema instanceof z.ZodOptional) schema = schema.unwrap() as z.ZodType;
  return schema instanceof z.ZodObject ? Object.keys(schema.shape) : [];
}

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const current = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1].toLowerCase() === b[j - 1].toLowerCase() ? 0 : 1));
      previous = current;
    }
  }
  return row[b.length];
}

const show = (value: unknown) => {
  const json = JSON.stringify(value);
  return json.length > 70 ? `${json.slice(0, 67)}…` : json;
};

function describeIssue(issue: z.core.$ZodIssue, input: unknown): ResumeDataProblem[] {
  const value = valueAt(input, issue.path);

  if (issue.code === "unrecognized_keys") {
    const allowed = allowedKeys(issue.path);
    return issue.keys.map((key) => {
      const guess = allowed.filter((name) => distance(key, name) <= 2).sort((a, b) => distance(key, a) - distance(key, b))[0];
      return {
        path: formatPath([...issue.path, key]),
        entry: entryLabel(input, issue.path),
        message: `is not a known field${guess ? ` — did you mean "${guess}"?` : ` (known fields: ${allowed.join(", ")})`}`,
      };
    });
  }

  let message = issue.message;
  if (value === undefined && issue.code === "invalid_type") message = "is missing";
  else if (issue.code === "invalid_type") message = `should be ${issue.expected === "array" ? "a list" : `a ${issue.expected}`}, not ${show(value)}`;
  else if (typeof value === "string" && value.trim() && !message.startsWith(`"`)) message = `${show(value)} ${message}`;

  return [{ path: formatPath(issue.path), entry: entryLabel(input, issue.path), message }];
}

function formatProblems(source: string, problems: ResumeDataProblem[]): string {
  const count = problems.length === 1 ? "1 problem" : `${problems.length} problems`;
  const lines = problems.map(
    (problem) => `  • ${problem.path}${problem.entry ? `  (${problem.entry})` : ""}\n      ${problem.message}`,
  );
  return `${source} has ${count}:\n\n${lines.join("\n")}\n\nFix the file and rebuild. The rules live in src/lib/resume-schema.ts.`;
}

/**
 * Validates parsed résumé JSON and returns it typed. Throws a
 * `ResumeDataError` listing every problem (path, entry, what's wrong).
 */
export function validateResumeData(input: unknown, source = "src/data/resume-data.json"): ResumeData {
  const result = resumeDataSchema.safeParse(input);
  if (result.success) return result.data;
  throw new ResumeDataError(
    source,
    result.error.issues.flatMap((issue) => describeIssue(issue, input)),
  );
}
