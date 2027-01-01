/**
 * Civil-date maths on the proleptic Gregorian calendar, in UTC. Pure: no React, no DOM, no
 * clock and no `Date` arithmetic, so a day never shifts with the visitor's time zone and the
 * server and the client always agree.
 *
 *   import { parseIsoDay, weekday, isoWeek, commonYearDay } from "@/portfolios/kit/calendar";
 *
 *   const day = parseIsoDay(profile.now.iso)!;  // { year: 2026, month: 10, day: 25 }
 *   weekday(day)                                // 2 (Wednesday; 0 = Monday … 6 = Sunday)
 *   isoWeek("2026-11-25")                       // { year: 2026, week: 48 }
 *   commonYearDay("2024-03-01")                 // 60 (29 Feb has none)
 *   addDays("2024-02-28", 1)                    // { year: 2024, month: 1, day: 29 }
 *   formatIsoDay(addDays(day, 7))               // "2026-12-02"
 *
 * Conventions (the same as the rest of the kit):
 * - `month` is 0–11 (January = 0), like `PartialDate.month` and `fromMonthOrdinal`; `day` is
 *   1–31. Only ISO strings write months 01–12.
 * - `weekday` is 0 = Monday … 6 = Sunday (ISO order, Monday-first weeks). ISO's own weekday
 *   number is `weekday(d) + 1`. This is NOT `Date#getUTCDay` (0 = Sunday).
 * - A day number is the count of days since 1970-01-01 (negative before it), from Howard
 *   Hinnant's public-domain `days_from_civil` / `civil_from_days` algorithms, valid for any
 *   year. Day numbers make day arithmetic plain integer arithmetic.
 * - Month ordinals (`year · 12 + month`) come from `./scale` (`monthOrdinal`,
 *   `fromMonthOrdinal`, `monthLabel`), the same numbers as `PartialDate.ordinal`.
 *
 * Every function that takes a day accepts a `CivilDate` or a strict "YYYY-MM-DD" string and
 * throws a RangeError for anything else (an impossible date such as "2023-02-29", a timestamp,
 * a month 12). Validate untrusted input (a URL parameter) with `parseIsoDay` first. Results are
 * integers, so nothing here needs rounding.
 */
import { mod } from "./geometry";
import { monthOrdinal, type MonthInput } from "./scale";

/** A calendar day: `month` 0–11, `day` 1–31. A valid one passes `isCivilDate`. */
export interface CivilDate {
  readonly year: number;
  /** 0–11 (January = 0). */
  readonly month: number;
  /** 1–31, within the month. */
  readonly day: number;
}

/** A `CivilDate` or a strict ISO "YYYY-MM-DD" string. */
export type DayInput = CivilDate | string;

/** Monday-first weekday: 0 = Monday … 6 = Sunday. */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/* ────────────────────────────────────────────────────────────────────────
 * Years and months
 * ──────────────────────────────────────────────────────────────────────── */

const COMMON_MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

/** Gregorian leap year: divisible by 4, except centuries not divisible by 400. `isLeapYear(2024) → true`, `isLeapYear(1900) → false`. */
export function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

/** 365 or 366. */
export function daysInYear(year: number): number {
  return isLeapYear(year) ? 366 : 365;
}

/** Days in a month (`month` 0–11): `daysInMonth(2024, 1) → 29`. NaN for a month outside 0–11. */
export function daysInMonth(year: number, month: number): number {
  if (!Number.isInteger(month) || month < 0 || month > 11) return Number.NaN;
  return month === 1 && isLeapYear(year) ? 29 : COMMON_MONTH_DAYS[month];
}

/* ────────────────────────────────────────────────────────────────────────
 * Construction, parsing and formatting
 * ──────────────────────────────────────────────────────────────────────── */

/** True for integer fields with `month` 0–11 and `day` inside that month ("2023-02-29" is not). */
export function isCivilDate(value: CivilDate): boolean {
  const { year, month, day } = value;
  return (
    Number.isInteger(year) &&
    Number.isInteger(month) &&
    Number.isInteger(day) &&
    month >= 0 &&
    month <= 11 &&
    day >= 1 &&
    day <= daysInMonth(year, month)
  );
}

/** A validated `CivilDate` (`month` 0–11), or null when the day does not exist: `civilDate(2024, 1, 30) → null`. */
export function civilDate(year: number, month: number, day: number): CivilDate | null {
  const value = { year, month, day };
  return isCivilDate(value) ? value : null;
}

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Strict ISO calendar date: exactly "YYYY-MM-DD" (years 0000–9999) naming a day that exists.
 * Everything else is null: "2023-02-29", "2023-13-01", "2023-1-5", "2023-10", timestamps,
 * surrounding spaces. Never goes through `Date`, so it cannot shift by a time zone.
 *
 *   const day = parseIsoDay(searchParams.get("on") ?? "") ?? parseIsoDay(profile.now.iso)!;
 */
export function parseIsoDay(iso: string): CivilDate | null {
  const match = ISO_DAY.exec(iso);
  if (!match) return null;
  return civilDate(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

/**
 * "YYYY-MM-DD" for a day (months written 01–12). Years outside 0–9999 use ISO's expanded
 * form ("+010000-01-01", "-000001-12-31"). Inverse of `parseIsoDay` for years 0–9999.
 */
export function formatIsoDay(date: DayInput): string {
  const { year, month, day } = toCivil(date);
  const yyyy =
    year >= 0 && year <= 9999 ? String(year).padStart(4, "0") : `${year < 0 ? "-" : "+"}${String(Math.abs(year)).padStart(6, "0")}`;
  return `${yyyy}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * Normalises a day input: a valid `CivilDate` comes back as a plain `{ year, month, day }`, a
 * strict ISO string is parsed. Throws a RangeError for anything else.
 */
export function toCivil(date: DayInput): CivilDate {
  if (typeof date === "string") {
    const parsed = parseIsoDay(date);
    if (!parsed) throw new RangeError(`Not a valid YYYY-MM-DD day: "${date}"`);
    return parsed;
  }
  if (!isCivilDate(date)) throw new RangeError(`Not a valid civil date: ${JSON.stringify(date)}`);
  return { year: date.year, month: date.month, day: date.day };
}

/**
 * The UTC calendar day of a `Date` (its getUTC* fields), or null for an invalid Date. For a
 * client clock from `useNow()` after mount; never call it with `new Date()` during render.
 *
 *   const now = useNow(60_000);
 *   const today = (now && civilDateFromUtc(now)) ?? parseIsoDay(profile.now.iso)!;
 */
export function civilDateFromUtc(date: Date): CivilDate | null {
  const time = date.getTime();
  if (Number.isNaN(time)) return null;
  return { year: date.getUTCFullYear(), month: date.getUTCMonth(), day: date.getUTCDate() };
}

/* ────────────────────────────────────────────────────────────────────────
 * Day numbers and arithmetic
 * ──────────────────────────────────────────────────────────────────────── */

/** Days since 1970-01-01 (Hinnant's days_from_civil): `dayNumber("1970-01-02") → 1`, `dayNumber("1969-12-31") → -1`. */
export function dayNumber(date: DayInput): number {
  const { year, month, day } = toCivil(date);
  const m = month + 1; // 1–12
  const y = m <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400; // [0, 399]
  const doy = Math.floor((153 * (m > 2 ? m - 3 : m + 9) + 2) / 5) + day - 1; // [0, 365]
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy; // [0, 146096]
  return era * 146097 + doe - 719468;
}

/** The day `days` days after 1970-01-01 (Hinnant's civil_from_days); the inverse of `dayNumber`. Non-integers are floored. */
export function fromDayNumber(days: number): CivilDate {
  const z = Math.floor(days) + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097; // [0, 146096]
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100)); // [0, 365]
  const mp = Math.floor((5 * doy + 2) / 153); // [0, 11], March = 0
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9; // 1–12
  return { year: yoe + era * 400 + (m <= 2 ? 1 : 0), month: m - 1, day };
}

/** The day `days` days later (negative: earlier), across months, years and leap days: `addDays("2024-02-28", 1)` is 29 Feb. */
export function addDays(date: DayInput, days: number): CivilDate {
  return fromDayNumber(dayNumber(date) + Math.trunc(days));
}

/** Whole days from `from` to `to` (negative when `to` is earlier): `daysBetween("2024-02-28", "2024-03-01") → 2`. */
export function daysBetween(from: DayInput, to: DayInput): number {
  return dayNumber(to) - dayNumber(from);
}

/** Sort comparator for days (ascending): `days.sort(compareDays)`. */
export function compareDays(a: DayInput, b: DayInput): number {
  return dayNumber(a) - dayNumber(b);
}

/* ────────────────────────────────────────────────────────────────────────
 * Weeks
 * ──────────────────────────────────────────────────────────────────────── */

/**
 * Day of the week, Monday-first: 0 = Monday … 6 = Sunday (1970-01-01 was a Thursday, 3).
 * ISO 8601's weekday number is `weekday(d) + 1`. Not `getUTCDay()`, where 0 is Sunday.
 */
export function weekday(date: DayInput): Weekday {
  return mod(dayNumber(date) + 3, 7) as Weekday;
}

/** The Monday that starts the ISO week holding `date`. */
export function startOfIsoWeek(date: DayInput): CivilDate {
  const n = dayNumber(date);
  return fromDayNumber(n - mod(n + 3, 7));
}

/** 52 or 53: ISO weeks in an ISO week-numbering year (53 when 1 January is a Thursday, or a Wednesday in a leap year). */
export function isoWeeksInYear(year: number): 52 | 53 {
  const p = (y: number): number => mod(y + Math.floor(y / 4) - Math.floor(y / 100) + Math.floor(y / 400), 7);
  return p(year) === 4 || p(year - 1) === 3 ? 53 : 52;
}

/**
 * ISO 8601 week date: weeks start on Monday and week 1 holds the year's first Thursday, so the
 * week-numbering `year` can differ from the calendar year near 1 January:
 * `isoWeek("2024-12-30") → { year: 2025, week: 1 }`, `isoWeek("2021-01-03") → { year: 2020, week: 53 }`.
 */
export function isoWeek(date: DayInput): { year: number; week: number } {
  const civil = toCivil(date);
  const isoDay = weekday(civil) + 1; // 1–7
  const week = Math.floor((dayOfYear(civil) - isoDay + 10) / 7);
  if (week < 1) return { year: civil.year - 1, week: isoWeeksInYear(civil.year - 1) };
  if (week > isoWeeksInYear(civil.year)) return { year: civil.year + 1, week: 1 };
  return { year: civil.year, week };
}

/* ────────────────────────────────────────────────────────────────────────
 * Days of the year
 * ──────────────────────────────────────────────────────────────────────── */

/** 1-based day of the year, 1–365 (366 in a leap year): `dayOfYear("2024-12-31") → 366`. */
export function dayOfYear(date: DayInput): number {
  const civil = toCivil(date);
  return dayNumber(civil) - dayNumber({ year: civil.year, month: 0, day: 1 }) + 1;
}

/** The day that is day `n` (1-based) of `year`, or null when `n` is not an integer in 1…daysInYear(year). */
export function dateOfDayOfYear(year: number, n: number): CivilDate | null {
  if (!Number.isInteger(year) || !Number.isInteger(n) || n < 1 || n > daysInYear(year)) return null;
  return fromDayNumber(dayNumber({ year, month: 0, day: 1 }) + n - 1);
}

/**
 * Day N of a 365-day year (1–365), the same number for a date in every year: 1 January is 1,
 * 1 March is 60 and 31 December is 365, leap year or not. 29 February has no common-year day
 * and returns null (show it as "no day N", never fold it into 28 Feb or 1 Mar).
 *
 *   const n = commonYearDay(today);   // No. N of the collection, or null on 29 Feb
 */
export function commonYearDay(date: DayInput): number | null {
  const civil = toCivil(date);
  const n = dayOfYear(civil);
  if (!isLeapYear(civil.year) || n < 60) return n;
  return n === 60 ? null : n - 1;
}

/**
 * The date in `year` whose common-year day is `n` (1–365), skipping 29 February in a leap
 * year (`dateOfCommonYearDay(2024, 60)` is 1 March). Null when `n` is not an integer in 1–365.
 */
export function dateOfCommonYearDay(year: number, n: number): CivilDate | null {
  if (!Number.isInteger(n) || n < 1 || n > 365) return null;
  return dateOfDayOfYear(year, isLeapYear(year) && n >= 60 ? n + 1 : n);
}

/* ────────────────────────────────────────────────────────────────────────
 * Months
 * ──────────────────────────────────────────────────────────────────────── */

/** The month ordinal (`year · 12 + month`, as `PartialDate.ordinal`) of a day. */
export function monthOrdinalOfDay(date: DayInput): number {
  const { year, month } = toCivil(date);
  return monthOrdinal({ year, month });
}

/**
 * Whole calendar months from `from` to `to` (negative when `to` is earlier), ignoring the day
 * of the month: Jan 2026 → Nov 2026 is 10, whatever the days. Takes month ordinals, profile
 * `PartialDate`s, `{ year, month }` or `CivilDate`s (a day input as a string goes through
 * `monthOrdinalOfDay` first). A year-only date (`month: null`) counts as its January; pass
 * `monthOrdinal(date, "end")` to measure from its December instead.
 *
 *   `ended ${monthLabel(job.period.end)}, ${monthDistance(job.period.end, day)} months before this day`
 */
export function monthDistance(from: MonthInput, to: MonthInput): number {
  return monthOrdinal(to) - monthOrdinal(from);
}

/** First and last day of a month (ordinal or `{ year, month }`; a year-only date is its January). */
export function monthDays(date: MonthInput): { first: CivilDate; last: CivilDate } {
  const ordinal = monthOrdinal(date);
  const year = Math.floor(ordinal / 12);
  const month = ordinal - year * 12;
  return { first: { year, month, day: 1 }, last: { year, month, day: daysInMonth(year, month) } };
}
