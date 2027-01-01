/**
 * Low-precision astronomy for sky pieces: Julian day, the Sun's position
 * (declination, right ascension, equation of time, altitude and azimuth), the
 * analemma for a year, and the Moon (phase angle, illuminated fraction, age,
 * lunation number, true new / quarter / full moon times and a phase-disc SVG
 * path). Pure: no React, no DOM, deterministic, so it is safe at module scope
 * and during render (round results before they reach markup).
 *
 *   import { sunPosition, newMoonsBetween, moonPhase, terminatorPath } from "@/portfolios/kit/astro";
 *
 *   sunPosition("2024-06-20T20:51Z").declination;       // 23.44 (June solstice)
 *   newMoonsBetween("2024-04-01", "2024-05-01")[0].iso; // "2024-04-08T18:21Z"
 *   const m = moonPhase("2025-03-14T12:00+05:00");       // { illuminatedFraction: 1.00, name: "full moon", … }
 *   <path d={terminatorPath(50, 50, 40, m.illuminatedFraction, m.waxing)} />
 *
 * Import it by path; it is not re-exported from the kit index.
 *
 * Time input (`AstroTime`): a `Date` (an instant), or a string read as UTC
 * civil time: "YYYY-MM-DD", "YYYY-MM-DDTHH:MM", "YYYY-MM-DDTHH:MM:SS(.sss)",
 * optionally ending in "Z" or an offset like "+05:00". Unlike `new Date(…)`, a
 * string with a time and no zone is UTC here, never the machine's local zone,
 * so server and client agree. Invalid input gives `NaN` results (or an empty
 * list), never a throw. Dates are proleptic Gregorian (no Julian-calendar
 * switch before 1582); results are meant for roughly 1800–2200.
 *
 * Precision (from the formulas, checked against published values in the tests):
 * - Sun: Meeus, *Astronomical Algorithms* (2nd ed.), ch. 25 low-precision
 *   theory: longitude, right ascension and declination within about 0.01°;
 *   equation of time (Smart's formula, ch. 28) within a few seconds.
 * - Altitude and azimuth: geometric (no atmospheric refraction, which lifts
 *   objects near the horizon by up to about 0.6°), within about 0.02°.
 * - Moon phases: Meeus ch. 49 with all periodic and planetary terms; times
 *   within about a minute of published tables. Phase angle and illuminated
 *   fraction: ch. 48's low-precision formula (fraction within about 0.01);
 *   elongation from the main terms of ch. 47 (within about 0.1°).
 * - TT − UT (ΔT) comes from the Espenak–Meeus polynomials (`deltaT`), a few
 *   seconds off for recent years; it matters only at the minute level.
 *
 * Units: angles in degrees, times as Julian days (UT) or minutes as named,
 * durations in days. Every result is unrounded: round it (`round` from the kit)
 * before it reaches server-rendered markup. `terminatorPath` is the exception;
 * it rounds its coordinates.
 *
 * Honesty: this describes the sky, never the person. Nothing here has a
 * default place: callers pass latitude and longitude explicitly, and no
 * coordinates may be presented as where the person is (the data says only
 * "Based in Pakistan"). Post dates are dates of posts, so a Moon computed for
 * a `postedOn` date is the sky on the day of the post, labelled as computed.
 */
import { mod, svgPathWith } from "./geometry";

/* ── Time ────────────────────────────────────────────────────────────── */

/** An instant: a `Date`, or a UTC civil-time string (see the module notes). */
export type AstroTime = Date | string;

const DAY_MS = 86_400_000;
const UNIX_EPOCH_JD = 2_440_587.5;
const J2000 = 2_451_545;
const RAD = Math.PI / 180;

const ISO =
  /^\s*(-?\d{4,6})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?)?\s*(Z|[+-]\d{2}:?\d{2})?\s*$/i;

/** Milliseconds since the Unix epoch of a civil UTC date-time; months 1–12. Valid for any year (no 0–99 remap). */
function utcMs(year: number, month: number, day: number, hours = 0, minutes = 0, seconds = 0): number {
  const date = new Date(Date.UTC(2000, 0, 1));
  date.setUTCFullYear(year, month - 1, day);
  return date.getTime() + ((hours * 60 + minutes) * 60 + seconds) * 1000;
}

function parseTime(time: AstroTime): number {
  if (time instanceof Date) return time.getTime();
  if (typeof time !== "string") return Number.NaN;
  const m = ISO.exec(time);
  if (!m) return Number.NaN;
  const [, y, mo, d, hh = "0", mi = "0", ss = "0", frac = "", zone] = m;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  const hours = Number(hh);
  const minutes = Number(mi);
  const seconds = Number(ss) + (frac ? Number(`0.${frac}`) : 0);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hours > 24 || minutes > 59 || seconds >= 61) return Number.NaN;
  let ms = utcMs(year, month, day, hours, minutes, seconds);
  if (new Date(utcMs(year, month, day)).getUTCDate() !== day) return Number.NaN; // 31 Apr, 29 Feb 2023…
  if (zone && zone.toUpperCase() !== "Z") {
    const sign = zone.startsWith("-") ? -1 : 1;
    const digits = zone.slice(1).replace(":", "");
    ms -= sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4))) * 60_000;
  }
  return ms;
}

/**
 * Julian day (UT) of an instant: days since noon UT on 1 January 4713 BC
 * (proleptic Julian), so `julianDay("2000-01-01T12:00Z") → 2451545`. `NaN` for
 * invalid input.
 */
export function julianDay(time: AstroTime): number {
  return parseTime(time) / DAY_MS + UNIX_EPOCH_JD;
}

/**
 * Julian day of a UTC civil date (proleptic Gregorian, month 1–12); `day` and
 * `hours` may carry fractions. `julianDayFromCivil(1957, 10, 4.81) → 2436116.31`
 * (Meeus example 7.a).
 */
export function julianDayFromCivil(year: number, month: number, day: number, hours = 0): number {
  let y = year;
  let m = month;
  if (m <= 2) {
    y -= 1;
    m += 12;
  }
  const a = Math.floor(y / 100);
  const b = 2 - a + Math.floor(a / 4);
  return Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (m + 1)) + day + hours / 24 + b - 1524.5;
}

/** The instant of a Julian day (UT), to the millisecond. */
export function dateFromJulianDay(jd: number): Date {
  return new Date(Math.round((jd - UNIX_EPOCH_JD) * DAY_MS));
}

/**
 * A Julian day (UT) as an ISO string in UTC: "minute" (default) rounds to the
 * nearest minute, "2024-04-08T18:21Z"; "day" is the UTC date containing the
 * instant, "2024-04-08". "" for a non-finite input.
 */
export function isoFromJulianDay(jd: number, precision: "day" | "minute" = "minute"): string {
  if (!Number.isFinite(jd)) return "";
  const ms = (jd - UNIX_EPOCH_JD) * DAY_MS;
  const date = new Date(precision === "minute" ? Math.round(ms / 60_000) * 60_000 : Math.floor(ms));
  const iso = date.toISOString();
  return precision === "day" ? iso.slice(0, 10) : `${iso.slice(0, 16)}Z`;
}

/** Decimal year of a Julian day (good enough for ΔT). */
function yearOf(jd: number): number {
  return 2000 + (jd - J2000) / 365.25;
}

/**
 * ΔT = TT − UT in seconds for a decimal year, from the Espenak–Meeus
 * polynomials (NASA eclipse pages) for 1900–2150 and the Morrison–Stephenson
 * parabola outside. A model: recent real values are a few seconds lower.
 * `deltaT(2024) → 74`.
 */
export function deltaT(year: number): number {
  const y = year;
  if (y >= 2050 && y < 2150) return -20 + 32 * ((y - 1820) / 100) ** 2 - 0.5628 * (2150 - y);
  if (y >= 2005 && y < 2050) {
    const t = y - 2000;
    return 62.92 + 0.32217 * t + 0.005589 * t * t;
  }
  if (y >= 1986 && y < 2005) {
    const t = y - 2000;
    return 63.86 + 0.3345 * t - 0.060374 * t ** 2 + 0.0017275 * t ** 3 + 0.000651814 * t ** 4 + 0.00002373599 * t ** 5;
  }
  if (y >= 1961 && y < 1986) {
    const t = y - 1975;
    return 45.45 + 1.067 * t - t ** 2 / 260 - t ** 3 / 718;
  }
  if (y >= 1941 && y < 1961) {
    const t = y - 1950;
    return 29.07 + 0.407 * t - t ** 2 / 233 + t ** 3 / 2547;
  }
  if (y >= 1920 && y < 1941) {
    const t = y - 1920;
    return 21.2 + 0.84493 * t - 0.0761 * t ** 2 + 0.0020936 * t ** 3;
  }
  if (y >= 1900 && y < 1920) {
    const t = y - 1900;
    return -2.79 + 1.494119 * t - 0.0598939 * t ** 2 + 0.0061966 * t ** 3 - 0.000197 * t ** 4;
  }
  return -20 + 32 * ((y - 1820) / 100) ** 2;
}

/** Julian Ephemeris Day (TT) of a Julian day (UT). */
function toJde(jd: number): number {
  return jd + deltaT(yearOf(jd)) / 86_400;
}

/** Julian day (UT) of a Julian Ephemeris Day (TT). */
function fromJde(jde: number): number {
  return jde - deltaT(yearOf(jde)) / 86_400;
}

const sin = (deg: number) => Math.sin(deg * RAD);
const cos = (deg: number) => Math.cos(deg * RAD);
const deg = (rad: number) => rad / RAD;

/* ── Sun ─────────────────────────────────────────────────────────────── */

/** The Sun's apparent geocentric position at an instant. Angles in degrees. */
export interface SunPosition {
  /** Julian day (UT) of the instant. */
  readonly jd: number;
  /** Apparent ecliptic longitude, [0, 360). */
  readonly longitude: number;
  /** Apparent right ascension, [0, 360) (divide by 15 for hours). */
  readonly rightAscension: number;
  /** Apparent declination, about −23.44 to +23.44. */
  readonly declination: number;
  /** Earth–Sun distance in astronomical units. */
  readonly distance: number;
  /** Apparent obliquity of the ecliptic. */
  readonly obliquity: number;
  /** Equation of time in minutes: apparent minus mean solar time (+16.4 in early November, −14.2 in mid-February). */
  readonly equationOfTime: number;
}

function sunAt(jd: number): SunPosition {
  const t = (toJde(jd) - J2000) / 36_525;
  const l0 = mod(280.46646 + 36_000.76983 * t + 0.0003032 * t * t, 360);
  const m = 357.52911 + 35_999.05029 * t - 0.0001537 * t * t;
  const e = 0.016708634 - 0.000042037 * t - 0.0000001267 * t * t;
  const c =
    (1.914602 - 0.004817 * t - 0.000014 * t * t) * sin(m) + (0.019993 - 0.000101 * t) * sin(2 * m) + 0.000289 * sin(3 * m);
  const trueLongitude = l0 + c;
  const anomaly = m + c;
  const distance = (1.000001018 * (1 - e * e)) / (1 + e * cos(anomaly));
  const omega = 125.04 - 1934.136 * t;
  const longitude = mod(trueLongitude - 0.00569 - 0.00478 * sin(omega), 360);
  const eps0 = 23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60;
  const obliquity = eps0 + 0.00256 * cos(omega);
  const ra = mod(deg(Math.atan2(cos(obliquity) * sin(longitude), cos(longitude))), 360);
  const declination = deg(Math.asin(sin(obliquity) * sin(longitude)));
  // Smart's equation of time (Meeus 28.3), in radians, then minutes (4 min per degree).
  const y = Math.tan((obliquity * RAD) / 2) ** 2;
  const eot =
    y * sin(2 * l0) -
    2 * e * sin(m) +
    4 * e * y * sin(m) * cos(2 * l0) -
    0.5 * y * y * sin(4 * l0) -
    1.25 * e * e * sin(2 * m);
  return { jd, longitude, rightAscension: ra, declination, distance, obliquity, equationOfTime: deg(eot) * 4 };
}

/**
 * The Sun's apparent position (Meeus ch. 25, low precision) at an instant.
 * All fields `NaN` for invalid input.
 *
 *   sunPosition("2024-12-21T09:20Z").declination; // −23.44
 */
export function sunPosition(time: AstroTime): SunPosition {
  return sunAt(julianDay(time));
}

/** Solar declination in degrees at an instant: `solarDeclination("2024-03-20T03:06Z") → 0.00`. */
export function solarDeclination(time: AstroTime): number {
  return sunPosition(time).declination;
}

/**
 * Equation of time in minutes (apparent − mean solar time) at an instant:
 * sundial time runs ahead of clock time when positive.
 * `equationOfTime("2024-11-03T12:00Z") → 16.49` (published ≈ 16.43).
 */
export function equationOfTime(time: AstroTime): number {
  return sunPosition(time).equationOfTime;
}

/** Greenwich mean sidereal time in degrees for a Julian day (UT), Meeus 12.4. */
function siderealTime(jd: number): number {
  const t = (jd - J2000) / 36_525;
  return mod(280.46061837 + 360.98564736629 * (jd - J2000) + 0.000387933 * t * t - (t * t * t) / 38_710_000, 360);
}

/** Where the Sun stands in a local sky. Degrees. */
export interface HorizontalPosition {
  /** Geometric altitude above the horizon, −90 to 90 (no refraction; negative is below the horizon). */
  readonly altitude: number;
  /** Azimuth measured from north through east, [0, 360): 90 is east, 180 south. */
  readonly azimuth: number;
  /** Local hour angle, (−180, 180]: negative before local apparent noon, positive after. */
  readonly hourAngle: number;
}

/**
 * The Sun's altitude and azimuth for an observer at `latitude` (degrees, north
 * positive) and `longitude` (degrees, east positive) at an instant. Geometric:
 * add refraction yourself if a horizon matters. Pass a place that the piece
 * states as a reference (a city, the equator); never present it as the
 * person's location.
 *
 *   sunHorizontal("2024-06-21T12:00Z", 51.48, 0).altitude; // ≈ 62 (Greenwich, June noon)
 */
export function sunHorizontal(time: AstroTime, latitude: number, longitude: number): HorizontalPosition {
  const jd = julianDay(time);
  const sun = sunAt(jd);
  const h = mod(siderealTime(jd) + longitude - sun.rightAscension + 180, 360) - 180;
  const hourAngle = h <= -180 ? 180 : h;
  const dec = sun.declination;
  const altitude = deg(Math.asin(sin(latitude) * sin(dec) + cos(latitude) * cos(dec) * cos(hourAngle)));
  // Meeus 13.5 gives azimuth from the south; +180 turns it to from-north.
  const fromSouth = deg(Math.atan2(sin(hourAngle), cos(hourAngle) * sin(latitude) - Math.tan(dec * RAD) * cos(latitude)));
  return { altitude, azimuth: mod(fromSouth + 180, 360), hourAngle };
}

/* ── Analemma ────────────────────────────────────────────────────────── */

/** One day of `analemmaPoints`. */
export interface AnalemmaPoint {
  /** Day of the year, 1-based (1 January is 1; 31 December is 365 or 366). */
  readonly dayOfYear: number;
  /** Month 1–12. */
  readonly month: number;
  /** Day of the month. */
  readonly day: number;
  /** "YYYY-MM-DD". */
  readonly iso: string;
  /** Solar declination in degrees (the analemma's vertical axis). */
  readonly declination: number;
  /** Equation of time in minutes (its horizontal axis; ×0.25 for degrees). */
  readonly equationOfTime: number;
}

/**
 * The Sun's declination and equation of time for every day of `year` at
 * `hoursUtc` (default 12:00 UTC): 365 points, or 366 in a leap year (29
 * February included; filter `month === 2 && day === 29` for a common-year
 * count). The figure-eight is x = equationOfTime, y = declination. Unrounded;
 * about 2 ms for a year. An invalid year gives `[]`.
 *
 *   const pts = analemmaPoints(2026);
 *   const d = pts.map((p, i) => `${i ? "L" : "M"}${round(p.equationOfTime * 6)} ${round(-p.declination * 6)}`).join("");
 */
export function analemmaPoints(year: number, options: { hoursUtc?: number } = {}): AnalemmaPoint[] {
  const { hoursUtc = 12 } = options;
  if (!Number.isInteger(year) || !Number.isFinite(hoursUtc)) return [];
  const start = utcMs(year, 1, 1);
  const days = Math.round((utcMs(year + 1, 1, 1) - start) / DAY_MS);
  const points: AnalemmaPoint[] = [];
  for (let i = 0; i < days; i += 1) {
    const date = new Date(start + i * DAY_MS);
    const sun = sunAt((start + i * DAY_MS + hoursUtc * 3_600_000) / DAY_MS + UNIX_EPOCH_JD);
    points.push({
      dayOfYear: i + 1,
      month: date.getUTCMonth() + 1,
      day: date.getUTCDate(),
      iso: date.toISOString().slice(0, 10),
      declination: sun.declination,
      equationOfTime: sun.equationOfTime,
    });
  }
  return points;
}

/* ── Moon phases (Meeus ch. 49) ──────────────────────────────────────── */

/** Mean synodic month in days (new moon to new moon). */
export const SYNODIC_MONTH = 29.530588861;

/** Which principal phase a `LunarEvent` is. */
export type LunarPhaseKind = "new" | "first-quarter" | "full" | "last-quarter";

const PHASE_OFFSET: Readonly<Record<LunarPhaseKind, number>> = {
  new: 0,
  "first-quarter": 0.25,
  full: 0.5,
  "last-quarter": 0.75,
};

const NEW_TERMS = [
  -0.4072, 0.17241, 0.01608, 0.01039, 0.00739, -0.00514, 0.00208, -0.00111, -0.00057, 0.00056, -0.00042, 0.00042,
  0.00038, -0.00024, -0.00017, -0.00007, 0.00004, 0.00004, 0.00003, 0.00003, -0.00003, 0.00003, -0.00002, -0.00002,
  0.00002,
] as const;
const FULL_TERMS = [
  -0.40614, 0.17302, 0.01614, 0.01043, 0.00734, -0.00515, 0.00209, -0.00111, -0.00057, 0.00056, -0.00042, 0.00042,
  0.00038, -0.00024, -0.00017, -0.00007, 0.00004, 0.00004, 0.00003, 0.00003, -0.00003, 0.00003, -0.00002, -0.00002,
  0.00002,
] as const;
const PLANETARY: readonly (readonly [number, number, number])[] = [
  [299.77, 0.107408, 0.000325],
  [251.88, 0.016321, 0.000165],
  [251.83, 26.651886, 0.000164],
  [349.42, 36.412478, 0.000126],
  [84.66, 18.206239, 0.00011],
  [141.74, 53.303771, 0.000062],
  [207.14, 2.453732, 0.00006],
  [154.84, 7.30686, 0.000056],
  [34.52, 27.261239, 0.000047],
  [207.19, 0.121824, 0.000042],
  [291.34, 1.844379, 0.00004],
  [161.72, 24.198154, 0.000037],
  [239.56, 25.513099, 0.000035],
  [331.55, 3.592518, 0.000023],
];

/** JDE (TT) of the true phase with Meeus lunation number `k` (integer + 0, .25, .5 or .75). */
function truePhaseJde(k: number): number {
  const t = k / 1236.85;
  const t2 = t * t;
  const t3 = t2 * t;
  const t4 = t3 * t;
  const jde = 2_451_550.09766 + SYNODIC_MONTH * k + 0.00015437 * t2 - 0.00000015 * t3 + 0.00000000073 * t4;
  const e = 1 - 0.002516 * t - 0.0000074 * t2;
  const m = 2.5534 + 29.1053567 * k - 0.0000014 * t2 - 0.00000011 * t3;
  const mp = 201.5643 + 385.81693528 * k + 0.0107582 * t2 + 0.00001238 * t3 - 0.000000058 * t4;
  const f = 160.7108 + 390.67050284 * k - 0.0016118 * t2 - 0.00000227 * t3 + 0.000000011 * t4;
  const om = 124.7746 - 1.56375588 * k + 0.0020672 * t2 + 0.00000215 * t3;
  const quarter = mod(k, 1);
  let corr = 0;
  if (quarter < 0.1 || Math.abs(quarter - 0.5) < 0.1) {
    const c = quarter < 0.1 ? NEW_TERMS : FULL_TERMS;
    const args = [
      sin(mp), e * sin(m), sin(2 * mp), sin(2 * f), e * sin(mp - m), e * sin(mp + m), e * e * sin(2 * m),
      sin(mp - 2 * f), sin(mp + 2 * f), e * sin(2 * mp + m), sin(3 * mp), e * sin(m + 2 * f), e * sin(m - 2 * f),
      e * sin(2 * mp - m), sin(om), sin(mp + 2 * m), sin(2 * mp - 2 * f), sin(3 * m), sin(mp + m - 2 * f),
      sin(2 * mp + 2 * f), sin(mp + m + 2 * f), sin(mp - m + 2 * f), sin(mp - m - 2 * f), sin(3 * mp + m), sin(4 * mp),
    ];
    for (let i = 0; i < args.length; i += 1) corr += (c[i] ?? 0) * (args[i] ?? 0);
  } else {
    corr =
      -0.62801 * sin(mp) + 0.17172 * e * sin(m) - 0.01183 * e * sin(mp + m) + 0.00862 * sin(2 * mp) +
      0.00804 * sin(2 * f) + 0.00454 * e * sin(mp - m) + 0.00204 * e * e * sin(2 * m) - 0.0018 * sin(mp - 2 * f) -
      0.0007 * sin(mp + 2 * f) - 0.0004 * sin(3 * mp) - 0.00034 * e * sin(2 * mp - m) + 0.00032 * e * sin(m + 2 * f) +
      0.00032 * e * sin(m - 2 * f) - 0.00028 * e * e * sin(mp + 2 * m) + 0.00027 * e * sin(2 * mp + m) -
      0.00017 * sin(om) - 0.00005 * sin(mp - m - 2 * f) + 0.00004 * sin(2 * mp + 2 * f) -
      0.00004 * sin(mp + m + 2 * f) + 0.00004 * sin(mp - 2 * m) + 0.00003 * sin(mp + m - 2 * f) + 0.00003 * sin(3 * m) +
      0.00002 * sin(2 * mp - 2 * f) + 0.00002 * sin(mp - m + 2 * f) - 0.00002 * sin(3 * mp + m);
    const w =
      0.00306 - 0.00038 * e * cos(m) + 0.00026 * cos(mp) - 0.00002 * cos(mp - m) + 0.00002 * cos(mp + m) +
      0.00002 * cos(2 * f);
    corr += quarter < 0.5 ? w : -w;
  }
  let planetary = 0;
  for (const [i, [base, rate, amp]] of PLANETARY.entries()) {
    planetary += amp * sin(base + rate * k - (i === 0 ? 0.009173 * t2 : 0));
  }
  return jde + corr + planetary;
}

/** A principal lunar phase (new, first quarter, full, last quarter) at its true time. */
export interface LunarEvent {
  readonly kind: LunarPhaseKind;
  /** Meeus lunation number of the lunation it belongs to (0 is the new moon of 6 January 2000). */
  readonly lunation: number;
  /** Julian day (UT). */
  readonly jd: number;
  /** The instant. */
  readonly date: Date;
  /** UTC to the minute, "2024-04-08T18:21Z". */
  readonly iso: string;
}

function lunarEvent(lunation: number, kind: LunarPhaseKind): LunarEvent {
  const jd = fromJde(truePhaseJde(lunation + PHASE_OFFSET[kind]));
  return { kind, lunation, jd, date: dateFromJulianDay(jd), iso: isoFromJulianDay(jd) };
}

/** Meeus lunation number of the new moon at or before `jd` (UT). */
function lunationAtJd(jd: number): number {
  let k = Math.floor((jd - 2_451_550.09766) / SYNODIC_MONTH);
  while (fromJde(truePhaseJde(k)) > jd) k -= 1;
  while (fromJde(truePhaseJde(k + 1)) <= jd) k += 1;
  return k;
}

/** Upper bound on events returned by one call (about 120 years of new moons). */
const MAX_EVENTS = 1500;

/**
 * The principal lunar phases with `start ≤ time < end`, in time order, at their
 * true times (Meeus ch. 49, within about a minute). `kinds` defaults to all
 * four. At most 1,500 events per call; `[]` for invalid or reversed input.
 *
 *   lunarPhasesBetween("2025-03-01", "2025-04-01", ["full"])[0].iso; // "2025-03-14T06:55Z"
 */
export function lunarPhasesBetween(
  start: AstroTime,
  end: AstroTime,
  kinds: readonly LunarPhaseKind[] = ["new", "first-quarter", "full", "last-quarter"],
): LunarEvent[] {
  const from = julianDay(start);
  const to = julianDay(end);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || kinds.length === 0) return [];
  const wanted = (["new", "first-quarter", "full", "last-quarter"] as const).filter((kind) => kinds.includes(kind));
  const out: LunarEvent[] = [];
  for (let k = lunationAtJd(from) - 1; out.length < MAX_EVENTS; k += 1) {
    let past = false;
    for (const kind of wanted) {
      const event = lunarEvent(k, kind);
      if (event.jd >= to) past = true;
      else if (event.jd >= from) out.push(event);
    }
    if (past) break;
  }
  return out.slice(0, MAX_EVENTS);
}

/**
 * The true new moons with `start ≤ time < end`: lunation bounds.
 * `newMoonsBetween("2024-04-01", "2024-05-01")` → one event, "2024-04-08T18:21Z",
 * lunation 300.
 */
export function newMoonsBetween(start: AstroTime, end: AstroTime): LunarEvent[] {
  return lunarPhasesBetween(start, end, ["new"]);
}

/**
 * The lunation an instant falls in, counted from the last true new moon at or
 * before it. Meeus numbering (default): 0 is the lunation that began with the
 * new moon of 6 January 2000. Brown numbering is Meeus + 953 (lunation 1 began
 * 17 January 1923). These are astronomical lunations, not any civil or
 * religious calendar month. `NaN` for invalid input.
 *
 *   lunationNumber("2023-03-27");                      // 287
 *   lunationNumber("2023-03-27", { scheme: "brown" }); // 1240
 */
export function lunationNumber(time: AstroTime, options: { scheme?: "meeus" | "brown" } = {}): number {
  const jd = julianDay(time);
  if (!Number.isFinite(jd)) return Number.NaN;
  return lunationAtJd(jd) + (options.scheme === "brown" ? 953 : 0);
}

/* ── Moon illumination (Meeus ch. 47 / 48) ───────────────────────────── */

/** The eight conventional phase names. */
export type MoonPhaseName =
  | "new moon"
  | "waxing crescent"
  | "first quarter"
  | "waxing gibbous"
  | "full moon"
  | "waning gibbous"
  | "last quarter"
  | "waning crescent";

const PHASE_NAMES: readonly MoonPhaseName[] = [
  "new moon",
  "waxing crescent",
  "first quarter",
  "waxing gibbous",
  "full moon",
  "waning gibbous",
  "last quarter",
  "waning crescent",
];

/** The Moon's phase at an instant. */
export interface MoonPhase {
  /** Julian day (UT) of the instant. */
  readonly jd: number;
  /** Phase angle Sun–Moon–Earth in degrees, 0 (full) to 180 (new). */
  readonly phaseAngle: number;
  /** Illuminated fraction of the disc, 0–1: (1 + cos phaseAngle) / 2. */
  readonly illuminatedFraction: number;
  /** Moon minus Sun ecliptic longitude, [0, 360): 0 new, 90 first quarter, 180 full, 270 last quarter. */
  readonly elongation: number;
  /** Position in the cycle, [0, 1): `elongation / 360`. */
  readonly cycle: number;
  /** True from new moon to full moon (the lit side is the west limb, on the right as seen from the northern hemisphere). */
  readonly waxing: boolean;
  /** Days since the last true new moon (0 to about 29.8). */
  readonly age: number;
  /** Meeus lunation number of the current lunation (see `lunationNumber`). */
  readonly lunation: number;
  /**
   * Conventional name: "new moon", "first quarter", "full moon" or "last quarter"
   * within 12° of elongation (about a day) of the exact phase, otherwise the
   * crescent or gibbous between them. A convention, not a measurement.
   */
  readonly name: MoonPhaseName;
}

function moonPhaseAt(jd: number): MoonPhase {
  const t = (toJde(jd) - J2000) / 36_525;
  const t2 = t * t;
  const t3 = t2 * t;
  const t4 = t3 * t;
  const d = mod(297.8501921 + 445_267.1114034 * t - 0.0018819 * t2 + t3 / 545_868 - t4 / 113_065_000, 360);
  const m = mod(357.5291092 + 35_999.0502909 * t - 0.0001536 * t2 + t3 / 24_490_000, 360);
  const mp = mod(134.9633964 + 477_198.8675055 * t + 0.0087414 * t2 + t3 / 69_699 - t4 / 14_712_000, 360);
  const f = mod(93.272095 + 483_202.0175233 * t - 0.0036539 * t2 - t3 / 3_526_000 + t4 / 863_310_000, 360);
  const lp = 218.3164477 + 481_267.88123421 * t - 0.0015786 * t2 + t3 / 538_841 - t4 / 65_194_000;
  const e = 1 - 0.002516 * t - 0.0000074 * t2;
  // Phase angle, Meeus 48.4.
  const i = mod(
    180 - d - 6.289 * sin(mp) + 2.1 * sin(m) - 1.274 * sin(2 * d - mp) - 0.658 * sin(2 * d) - 0.214 * sin(2 * mp) - 0.11 * sin(d),
    360,
  );
  const phaseAngle = i > 180 ? 360 - i : i;
  // Moon longitude from the main terms of Meeus table 47.A (≈0.1°), for the waxing/waning side.
  const moonLongitude =
    lp +
    6.288774 * sin(mp) +
    1.274027 * sin(2 * d - mp) +
    0.658314 * sin(2 * d) +
    0.213618 * sin(2 * mp) -
    0.185116 * e * sin(m) -
    0.114332 * sin(2 * f) +
    0.058793 * sin(2 * d - 2 * mp) +
    0.057066 * e * sin(2 * d - m - mp) +
    0.053322 * sin(2 * d + mp) +
    0.045758 * e * sin(2 * d - m) -
    0.040923 * e * sin(m - mp) -
    0.03472 * sin(d) -
    0.030383 * e * sin(m + mp);
  const elongation = mod(moonLongitude - sunAt(jd).longitude, 360);
  const lunation = lunationAtJd(jd);
  return {
    jd,
    phaseAngle,
    illuminatedFraction: (1 + cos(phaseAngle)) / 2,
    elongation,
    cycle: elongation / 360,
    waxing: elongation < 180,
    age: jd - fromJde(truePhaseJde(lunation)),
    lunation,
    name: phaseName(elongation),
  };
}

/** Half-width, in degrees of elongation, of the principal-phase names (≈ 1 day at 12.2°/day). */
const PRINCIPAL_WINDOW = 12;

function phaseName(elongation: number): MoonPhaseName {
  const quarter = Math.round(elongation / 90) % 4; // nearest principal phase 0–3
  const off = Math.abs(elongation - Math.round(elongation / 90) * 90);
  if (off <= PRINCIPAL_WINDOW) return PHASE_NAMES[quarter * 2] ?? "new moon";
  return PHASE_NAMES[Math.floor(elongation / 90) * 2 + 1] ?? "new moon";
}

/**
 * The Moon's phase at an instant: phase angle, illuminated fraction, elongation,
 * waxing or waning, age, lunation and a conventional name. All numbers are `NaN`
 * for invalid input. Describes the sky only; label it "computed".
 *
 *   const m = moonPhase("2023-03-27T12:00+05:00"); // 12:00 PKT
 *   m.waxing;                                      // true; m.age ≈ 5.6 days
 */
export function moonPhase(time: AstroTime): MoonPhase {
  const jd = julianDay(time);
  if (!Number.isFinite(jd)) {
    return {
      jd,
      phaseAngle: Number.NaN,
      illuminatedFraction: Number.NaN,
      elongation: Number.NaN,
      cycle: Number.NaN,
      waxing: false,
      age: Number.NaN,
      lunation: Number.NaN,
      name: "new moon",
    };
  }
  return moonPhaseAt(jd);
}

/** Illuminated fraction of the Moon's disc (0–1) at an instant (Meeus 48.4, within about 0.01). */
export function moonIllumination(time: AstroTime): number {
  return moonPhase(time).illuminatedFraction;
}

/** The Moon's age in days (time since the last true new moon) at an instant. */
export function moonAge(time: AstroTime): number {
  return moonPhase(time).age;
}

/* ── Phase disc ──────────────────────────────────────────────────────── */

/**
 * SVG path data for the lit part of a Moon disc of radius `r` centred on
 * (cx, cy), north up: an outer semicircle on the lit side closed by the
 * terminator, a half-ellipse with x-radius r·|2·fraction − 1| (= r·|cos i|).
 * Waxing is lit on the right, as seen from the northern hemisphere; pass
 * `!waxing` for a southern view. Draw the dark disc as a circle underneath.
 * `fraction` is clamped to [0, 1]; the command structure is the same for every
 * fraction (M A A Z), so a tween can rebuild it each frame. Coordinates are
 * rounded to `digits` (default 2), so the string is hydration-safe.
 *
 *   <circle cx={50} cy={50} r={40} fill="var(--night)" />
 *   <path d={terminatorPath(50, 50, 40, 0.25, true)} fill="var(--moon)" />
 */
export function terminatorPath(
  cx: number,
  cy: number,
  r: number,
  fraction: number,
  waxing: boolean,
  options: { digits?: number } = {},
): string {
  const path = svgPathWith(options.digits ?? 2);
  const k = Math.min(1, Math.max(0, Number.isFinite(fraction) ? fraction : 0));
  const radius = Math.abs(r);
  const rx = radius * Math.abs(2 * k - 1);
  const outerSweep = waxing ? "1" : "0";
  // From the bottom back to the top: sweep 0 bulges right, sweep 1 bulges left.
  // A crescent's terminator bulges toward the lit limb, a gibbous one away from it.
  const bulgesRight = waxing === (k < 0.5);
  const innerSweep = bulgesRight ? "0" : "1";
  return path`M ${cx} ${cy - radius} A ${radius} ${radius} 0 0 ${outerSweep} ${cx} ${cy + radius} A ${rx} ${radius} 0 0 ${innerSweep} ${cx} ${cy - radius} Z`;
}
