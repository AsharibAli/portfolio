/**
 * Display labels the honesty rules depend on (AUTHORING → Data). Pure: no React, no DOM,
 * no clock. Same inputs → same string on the server and in the browser, so these are
 * safe during render.
 *
 *   periodLabel(job)                                  // "Jul 2025 – Present"
 *   periodLabel(job, { now: profile.now })            // "Jul 2025 – Present (Nov 2026)"
 *   periodLabel(study)                                // "2024 – in progress" (also `study.years`)
 *   toRoman(4)                                        // "IV"
 *
 * Only type imports from `./profile`, so `profile.ts` can use these at build time without
 * a module cycle.
 */
import type { Period, Profile } from "./profile";

/* Kept local (not imported from ./profile) so this module stays a leaf. Same as MONTH_SHORT. */
const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/**
 * Anything with a `period` that `periodLabel` can tell apart: a `WorkItem` (role), an
 * `EducationItem` (study record, recognised by its `school`) or a `TimelineEvent`
 * (`kind: "work" | "education"`).
 */
export interface PeriodRecord {
  period: Period;
  /** Present on `EducationItem`: marks a study record. */
  school?: string;
  /** Present on `TimelineEvent`: "education" marks a study record. */
  kind?: string;
}

/** Options of `periodLabel`. */
export interface PeriodLabelOptions {
  /**
   * What a bare `Period` belongs to: "role" (default) or "study". Ignored when a record is
   * passed, because the record decides (an `EducationItem` or `kind: "education"` is a study).
   */
  kind?: "role" | "study";
  /**
   * Roles only: pass `profile.now` to date the open end, "Jul 2025 – Present (Nov 2026)".
   * Without it an ongoing role reads "Jul 2025 – Present". Ignored for study records.
   */
  now?: Pick<Profile["now"], "year" | "month"> | null;
  /**
   * Roles only: "month" (default) keeps the precision the data has ("Jul 2025", or "2024"
   * when the data gives only a year); "year" shows years only ("2025 – Present (2026)").
   * Study records are always year precision.
   */
  precision?: "month" | "year";
  /** Roles only: the word for an open end. Default "Present" (e.g. "present" mid-sentence). */
  present?: string;
  /** Between start and end. Default " – " (spaced en dash), e.g. "–" or " → ". */
  separator?: string;
}

function isRecord(subject: Period | PeriodRecord): subject is PeriodRecord {
  return "period" in subject;
}

/**
 * The one label for a role's or a study record's dates, following AUTHORING's rules:
 *
 * - Roles: "Jul 2025 – Present", or with `{ now: profile.now }` "Jul 2025 – Present (Nov 2026)"
 *   (the open end resolved to the profile's reference month, never the client clock).
 *   Finished: "Aug 2024 – Jan 2026"; a period that starts and ends on the same label
 *   collapses to it ("2023" with `precision: "year"` for Oct–Dec 2023).
 * - Study records (an `EducationItem`, a `TimelineEvent` of kind "education", or a bare
 *   period with `{ kind: "study" }`): always year precision and never "Present":
 *   "2020 – 2022", "2022" when it starts and ends in one year, "2024 – in progress" while current.
 *   `EducationItem.years` holds this label precomputed.
 *
 * Pure and deterministic, so it is safe during render.
 *
 *   <time>{periodLabel(job, { now: profile.now })}</time>
 *   <span>{periodLabel(event)}</span>            // a TimelineEvent: role or study, decided by kind
 *   periodLabel(job.period, { precision: "year", separator: "–" })   // "2025–Present"
 */
export function periodLabel(subject: Period | PeriodRecord, options: PeriodLabelOptions = {}): string {
  const period = isRecord(subject) ? subject.period : subject;
  const study = isRecord(subject)
    ? typeof subject.school === "string" || subject.kind === "education"
    : options.kind === "study";
  const separator = options.separator ?? " – ";
  const { start, end } = period;

  if (study) {
    const from = String(start.year);
    if (end.present) return `${from}${separator}in progress`;
    return start.year === end.year ? from : `${from}${separator}${end.year}`;
  }

  const years = options.precision === "year";
  const from = years ? String(start.year) : start.label;
  if (end.present) {
    const now = options.now;
    const word = options.present ?? "Present";
    if (!now) return `${from}${separator}${word}`;
    const asOf = years ? String(now.year) : `${MONTH_LABELS[now.month] ?? ""} ${now.year}`.trim();
    return `${from}${separator}${word} (${asOf})`;
  }
  const to = years ? String(end.year) : end.label;
  return from === to ? from : `${from}${separator}${to}`;
}

const ROMAN_TABLE: ReadonlyArray<readonly [number, string]> = [
  [1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"],
  [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"],
];

/**
 * Standard Roman numeral for an integer from 1 to 3999: toRoman(4) → "IV",
 * toRoman(1994) → "MCMXCIV", toRoman(12, { lower: true }) → "xii". Anything else
 * (0, negatives, fractions, 4000 and above, NaN, ±Infinity) comes back as `String(value)`,
 * so a long list never renders "undefined" the way a fixed numeral array does. Pure.
 *
 *   items.map((item, i) => <li key={item.id}><span aria-hidden>{toRoman(i + 1)}</span>…</li>)
 */
export function toRoman(value: number, options: { lower?: boolean } = {}): string {
  if (!Number.isInteger(value) || value < 1 || value > 3999) return String(value);
  let rest = value;
  let out = "";
  for (const [amount, glyph] of ROMAN_TABLE) {
    while (rest >= amount) {
      out += glyph;
      rest -= amount;
    }
  }
  return options.lower ? out.toLowerCase() : out;
}
