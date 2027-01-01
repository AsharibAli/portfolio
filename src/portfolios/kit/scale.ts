/**
 * Chart scales and ticks. Pure: no React, no DOM, no clock.
 *
 *   const x = linearScale([0, 61], [0, 320], { nice: true });
 *   x.domain            // [0, 70]  (niced)
 *   x(27)               // 123.43  (pixels, rounded to 2 decimals)
 *   x.ticks(5)          // [0, 10, 20, 30, 40, 50, 60, 70]
 *   x.tickFormat(5)(20) // "20"
 *   const y = bandScale(["a", "b"], [0, 120], { paddingInner: 0.2 });
 *   y("b"); y.bandwidth;   // 66.67 and 53.33
 *   const t = monthScale({ year: 2020, month: 0 }, { year: 2026, month: 10 }, [0, 600]);
 *   t.span(job.period.start, job.period.end)  // { x, width } of a role, whole months
 *   t.yearTicks()                             // [{ year: 2020, x: 0, label: "2020", … }, …]
 *
 * What reaches markup is rounded (geometry.ts `round`, 2 decimals by default, `digits` to
 * change it), so the server HTML and the first client render agree: `scale(v)`,
 * `bandwidth`, `step`, tick positions. Data-space results (`invert`, tick values) are
 * cleaned of float noise (0.30000000000000004 → 0.3) but are data, not pixels.
 * Ticks use 1-2-5 steps computed from integers, so 0.1 · 3 prints "0.3", never "0.30000000000000004".
 *
 * Sections: tick steps and formatting · linear · band and point · months.
 */
import { round } from "./geometry";

/* ────────────────────────────────────────────────────────────────────────
 * Tick steps and formatting
 * ──────────────────────────────────────────────────────────────────────── */

const E10 = Math.sqrt(50);
const E5 = Math.sqrt(10);
const E2 = Math.sqrt(2);

/** Integer tick indices [i1, i2] and the step as `inc` (> 0: multiply) or `-inc` (< 0: divide). */
function tickSpec(lo: number, hi: number, count: number): [number, number, number] {
  const step = (hi - lo) / Math.max(0, count);
  const power = Math.floor(Math.log10(step));
  const error = step / 10 ** power;
  const factor = error >= E10 ? 10 : error >= E5 ? 5 : error >= E2 ? 2 : 1;
  let i1: number;
  let i2: number;
  let inc: number;
  if (power < 0) {
    // Divide by an integer instead of multiplying by a fraction: 3 / 10 is exactly 0.3.
    inc = 10 ** -power / factor;
    i1 = Math.round(lo * inc);
    i2 = Math.round(hi * inc);
    if (i1 / inc < lo) i1 += 1;
    if (i2 / inc > hi) i2 -= 1;
    inc = -inc;
  } else {
    inc = 10 ** power * factor;
    i1 = Math.round(lo / inc);
    i2 = Math.round(hi / inc);
    if (i1 * inc < lo) i1 += 1;
    if (i2 * inc > hi) i2 -= 1;
  }
  if (i2 < i1 && count >= 0.5 && count < 2) return tickSpec(lo, hi, count * 2);
  return [i1, i2, inc];
}

function validCount(count: number): number {
  return Number.isFinite(count) && count > 0 ? count : 0;
}

/**
 * Removes binary float noise from a data value: `trimFloat(0.1 + 0.2) → 0.3`,
 * `trimFloat(2020.0000000001) → 2020`. Keeps 12 significant digits by default; -0 → 0;
 * NaN and ±Infinity pass through. Use it on `invert` results or sums before printing.
 */
export function trimFloat(value: number, significant = 12): number {
  if (!Number.isFinite(value)) return value;
  return Number(value.toPrecision(Math.min(17, Math.max(1, Math.trunc(significant))))) + 0;
}

/**
 * The 1-2-5 step (1, 2, 5, 10, 20, 0.5…) that gives about `count` ticks across [min, max].
 * Positive whatever the order of min and max; 0 when min = max, `count` ≤ 0 or an input is
 * not finite. `tickStep(0, 61, 5) → 10`, `tickStep(0, 1, 5) → 0.2`.
 */
export function tickStep(min: number, max: number, count = 5): number {
  const n = validCount(count);
  if (!n || !Number.isFinite(min) || !Number.isFinite(max) || min === max) return 0;
  const [, , inc] = tickSpec(Math.min(min, max), Math.max(min, max), n);
  return trimFloat(inc < 0 ? 1 / -inc : inc);
}

/**
 * About `count` (default 5) round tick values inside [min, max] on a 1-2-5 step, ascending
 * whatever the order of min and max, with exact decimals (computed as integer / 10ⁿ).
 * Ticks lie inside the range: call `niceDomain` first (or `linearScale(…, { nice: true })`)
 * to make the ends ticks too. Degenerate range → `[min]`; `count` ≤ 0 or a non-finite
 * input → `[]`.
 *
 *   niceTicks(0, 1)        // [0, 0.2, 0.4, 0.6, 0.8, 1]
 *   niceTicks(0, 61)       // [0, 10, 20, 30, 40, 50, 60]
 *   niceTicks(2020, 2026)  // [2020, 2021, …, 2026]
 *   niceTicks(-3.5, 2, 2)  // [-2, 0, 2]
 */
export function niceTicks(min: number, max: number, count = 5): number[] {
  const n = validCount(count);
  if (!n || !Number.isFinite(min) || !Number.isFinite(max)) return [];
  if (min === max) return [trimFloat(min)];
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  const [i1, i2, inc] = tickSpec(lo, hi, n);
  if (!(i2 >= i1)) return [];
  const ticks: number[] = [];
  for (let i = i1; i <= i2; i += 1) ticks.push(trimFloat(inc < 0 ? i / -inc : i * inc));
  return ticks;
}

/**
 * Extends [min, max] outward to whole multiples of its 1-2-5 tick step, so the axis starts
 * and ends on a tick: `niceDomain(0, 61) → [0, 70]`, `niceDomain(0.13, 0.92, 10) → [0.1, 1]`.
 * Keeps the given order (`niceDomain(61, 0) → [70, 0]`). A degenerate or non-finite domain is
 * returned unchanged.
 */
export function niceDomain(min: number, max: number, count = 5): [number, number] {
  const n = validCount(count);
  if (!n || !Number.isFinite(min) || !Number.isFinite(max) || min === max) return [min, max];
  const reversed = max < min;
  let lo = Math.min(min, max);
  let hi = Math.max(min, max);
  let previous: number | undefined;
  // The step can change once the ends move; d3 iterates the same way until it settles.
  for (let i = 0; i < 10; i += 1) {
    const [, , inc] = tickSpec(lo, hi, n);
    if (inc === previous) break;
    if (inc > 0) {
      lo = Math.floor(lo / inc) * inc;
      hi = Math.ceil(hi / inc) * inc;
    } else if (inc < 0) {
      lo = Math.ceil(lo * inc) / inc;
      hi = Math.floor(hi * inc) / inc;
    } else break;
    previous = inc;
  }
  lo = trimFloat(lo);
  hi = trimFloat(hi);
  return reversed ? [hi, lo] : [lo, hi];
}

/** Decimals needed to print `step` exactly (0 for 1, 10, 0.5 → 1, 0.25 → 2). At most 12. */
export function stepDecimals(step: number): number {
  if (!Number.isFinite(step) || step === 0) return 0;
  const s = Math.abs(step);
  for (let d = 0; d < 12; d += 1) {
    const scaled = s * 10 ** d;
    if (Math.abs(scaled - Math.round(scaled)) < 1e-9 * Math.max(1, scaled)) return d;
  }
  return 12;
}

/** Options of `formatTick` and `formatNumber`. */
export interface NumberFormatOptions {
  /** Fixed decimals (0–20). Omitted: the shortest exact form, noise trimmed (see `formatNumber`). */
  decimals?: number;
  /** Thousands separator, e.g. "," → "12,500". Default "" (none), so years print "2026". */
  group?: string;
  /** The minus sign. Default "-" (hyphen-minus); pass "−" (U+2212) for typeset figures. */
  minus?: string;
  /** Printed before the number (after the sign), e.g. "$". */
  prefix?: string;
  /** Printed after the number, e.g. "%", " mo". */
  suffix?: string;
}

/**
 * Prints a number with fixed decimals, never float noise and never "-0":
 * `formatNumber(0.1 + 0.2, { decimals: 2 }) → "0.30"`, `formatNumber(-0.001, { decimals: 2 }) → "0.00"`,
 * `formatNumber(12500, { group: "," }) → "12,500"`. Without `decimals` it prints the
 * shortest exact form of the value trimmed to 12 significant digits (`0.1 + 0.2 → "0.3"`).
 * Deterministic (no Intl, no locale), so it is safe in server-rendered markup.
 * NaN prints "NaN"; ±Infinity prints "∞" / "-∞".
 */
export function formatNumber(value: number, options: NumberFormatOptions = {}): string {
  const { decimals, group = "", minus = "-", prefix = "", suffix = "" } = options;
  if (Number.isNaN(value)) return "NaN";
  if (!Number.isFinite(value)) return `${value < 0 ? minus : ""}${prefix}∞${suffix}`;
  let body: string;
  if (decimals === undefined) {
    const trimmed = trimFloat(value);
    // toPrecision can yield exponents; String() of the trimmed number is the shortest form.
    body = String(Math.abs(trimmed));
    if (/e/i.test(body)) body = Math.abs(trimmed).toFixed(Math.min(20, stepDecimals(trimmed)));
  } else {
    body = Math.abs(value).toFixed(Math.min(20, Math.max(0, Math.trunc(decimals))));
  }
  const negative = value < 0 && /[1-9]/.test(body);
  if (group) {
    const [int, frac] = body.split(".");
    body = int.replace(/\B(?=(\d{3})+(?!\d))/g, group) + (frac === undefined ? "" : `.${frac}`);
  }
  return `${negative ? minus : ""}${prefix}${body}${suffix}`;
}

/**
 * Prints one tick value with as many decimals as its tick `step` needs, so every label on
 * an axis has the same precision: steps of 0.2 print "0.4", "1.0"; steps of 10 print "20".
 * `formatTick(0.30000000000000004, 0.1) → "0.3"`. A step of 0 (a degenerate domain) prints
 * the value's shortest exact form. Same options as `formatNumber`.
 *
 *   const step = tickStep(0, 1, 5);
 *   niceTicks(0, 1, 5).map((v) => formatTick(v, step, { suffix: "%" }))
 */
export function formatTick(value: number, step: number, options: Omit<NumberFormatOptions, "decimals"> = {}): string {
  if (!Number.isFinite(step) || step === 0) return formatNumber(value, options);
  return formatNumber(value, { ...options, decimals: stepDecimals(step) });
}

/* ────────────────────────────────────────────────────────────────────────
 * Linear
 * ──────────────────────────────────────────────────────────────────────── */

/** A [start, end] pair in data or pixel units. Either order. */
export type Extent = readonly [number, number];

/** Options of `linearScale`. */
export interface LinearScaleOptions {
  /** Keep outputs inside the range (and `invert` inside the domain). Default false. */
  clamp?: boolean;
  /**
   * Extend the domain to round tick values (`niceDomain`). `true` nices for 5 ticks; a number
   * nices for that tick count. Default false.
   */
  nice?: boolean | number;
  /** Decimals of `scale(v)`. Default 2 (geometry.ts `round`). */
  digits?: number;
}

/** A linear map from a numeric domain to a pixel range. Call it: `x(value)`. */
export interface LinearScale {
  /** The rounded pixel position of `value`. NaN → NaN. A degenerate domain maps to the range midpoint. */
  (value: number): number;
  /** The domain after `nice`, in the given order. */
  readonly domain: readonly [number, number];
  readonly range: readonly [number, number];
  /** The data value at pixel `px`, float noise trimmed, not snapped (round or snap it yourself). */
  invert(px: number): number;
  /** About `count` (default 5) 1-2-5 tick values inside the domain, ascending. */
  ticks(count?: number): number[];
  /** A formatter giving every tick of `ticks(count)` the same decimals. */
  tickFormat(count?: number, options?: Omit<NumberFormatOptions, "decimals">): (value: number) => string;
}

/**
 * A linear scale from `domain` (data units) to `range` (pixels). Either may be reversed
 * (`[height, 0]` for a y axis pointing up), values may be negative. Outputs are rounded to
 * `digits` (default 2) for markup; `invert` returns unrounded data values (noise trimmed).
 * A degenerate domain ([0, 0], e.g. every count is zero) maps everything to the middle of the
 * range and ticks to `[d0]`; pass `[0, Math.max(1, max)]` when zero should sit at the start.
 *
 *   const x = linearScale([0, maxBullets], [0, width], { nice: true });
 *   <line x1={x(v)} … />
 *   x.ticks(4).map((t) => <text key={t} x={x(t)}>{x.tickFormat(4)(t)}</text>)
 */
export function linearScale(domain: Extent, range: Extent, options: LinearScaleOptions = {}): LinearScale {
  const { clamp = false, nice = false, digits = 2 } = options;
  const [d0, d1] = nice ? niceDomain(domain[0], domain[1], nice === true ? 5 : nice) : [domain[0], domain[1]];
  const [r0, r1] = [range[0], range[1]];
  const dSpan = d1 - d0;
  const rSpan = r1 - r0;
  const fraction = (value: number): number => {
    if (Number.isNaN(value)) return Number.NaN;
    if (dSpan === 0) return 0.5;
    const t = (value - d0) / dSpan;
    return clamp ? Math.min(1, Math.max(0, t)) : t;
  };
  const scale = (value: number): number => round(r0 + fraction(value) * rSpan, digits);
  return Object.assign(scale, {
    domain: [d0, d1] as const,
    range: [r0, r1] as const,
    invert(px: number): number {
      if (Number.isNaN(px)) return Number.NaN;
      if (rSpan === 0) return trimFloat((d0 + d1) / 2);
      let t = (px - r0) / rSpan;
      if (clamp) t = Math.min(1, Math.max(0, t));
      return trimFloat(d0 + t * dSpan);
    },
    ticks(count = 5): number[] {
      return niceTicks(d0, d1, count);
    },
    tickFormat(count = 5, format: Omit<NumberFormatOptions, "decimals"> = {}): (value: number) => string {
      const step = tickStep(d0, d1, count);
      return (value: number) => formatTick(value, step, format);
    },
  });
}

/* ────────────────────────────────────────────────────────────────────────
 * Band and point
 * ──────────────────────────────────────────────────────────────────────── */

/** Options of `bandScale`. */
export interface BandScaleOptions {
  /** Gap between bands as a fraction of the step, 0–1. Default 0. */
  paddingInner?: number;
  /** Space before the first and after the last band, in steps (≥ 0). Default 0. */
  paddingOuter?: number;
  /** Where leftover space goes when outer padding is uneven: 0 start, 0.5 centre (default), 1 end. */
  align?: number;
  /** Decimals of positions, `bandwidth` and `step`. Default 2. */
  digits?: number;
}

/** A categorical scale: equal bands (bars, rows, columns) in key order. Call it: `y(key)`. */
export interface BandScale<K> {
  /** The rounded start (left or top edge) of `key`'s band, or `undefined` for an unknown key. */
  (key: K): number | undefined;
  readonly keys: readonly K[];
  readonly range: readonly [number, number];
  /** Rounded width of each band (0 for a point scale). */
  readonly bandwidth: number;
  /** Rounded distance between the starts of neighbouring bands. */
  readonly step: number;
  /** The rounded centre of `key`'s band, or `undefined`. */
  center(key: K): number | undefined;
  /** Index of `key` in `keys`, or -1. */
  index(key: K): number;
  /** The key whose band centre is nearest pixel `px` (pointer → key), or `undefined` when there are no keys. */
  keyAt(px: number): K | undefined;
}

/**
 * Equal bands for `keys` across `range`, the d3 band model: `step` is the distance between
 * band starts, `bandwidth = step · (1 − paddingInner)`, `paddingOuter` steps of space at both
 * ends. A reversed range (`[height, 0]`) lays the first key at the far end. Duplicate keys
 * keep their first position. 0 keys → no bands, `keyAt` → `undefined`.
 * Positions, `bandwidth` and `step` are rounded to `digits` (default 2).
 *
 *   const y = bandScale(roles.map((r) => r.id), [0, height], { paddingInner: 0.25, paddingOuter: 0.5 });
 *   <rect y={y(role.id)} height={y.bandwidth} … />
 */
export function bandScale<K>(keys: readonly K[], range: Extent, options: BandScaleOptions = {}): BandScale<K> {
  const { digits = 2 } = options;
  const paddingInner = Math.min(1, Math.max(0, options.paddingInner ?? 0));
  const paddingOuter = Math.max(0, options.paddingOuter ?? 0);
  const align = Math.min(1, Math.max(0, options.align ?? 0.5));
  return buildBand(keys, range, paddingInner, paddingOuter, align, digits);
}

function buildBand<K>(
  keys: readonly K[],
  range: Extent,
  paddingInner: number,
  paddingOuter: number,
  align: number,
  digits: number,
): BandScale<K> {
  const list = [...keys];
  const indexOf = new Map<K, number>();
  list.forEach((key, i) => {
    if (!indexOf.has(key)) indexOf.set(key, i);
  });
  const n = list.length;
  const [r0, r1] = [range[0], range[1]];
  const reverse = r1 < r0;
  const lo = reverse ? r1 : r0;
  const hi = reverse ? r0 : r1;
  const step = (hi - lo) / Math.max(1, n - paddingInner + paddingOuter * 2);
  const start = lo + (hi - lo - step * (n - paddingInner)) * align;
  const bandwidth = step * (1 - paddingInner);
  const rawStart = (i: number): number => (reverse ? start + step * (n - 1 - i) : start + step * i);
  const index = (key: K): number => indexOf.get(key) ?? -1;
  const scale = (key: K): number | undefined => {
    const i = index(key);
    return i < 0 ? undefined : round(rawStart(i), digits);
  };
  return Object.assign(scale, {
    keys: list,
    range: [r0, r1] as const,
    bandwidth: round(bandwidth, digits),
    step: round(step, digits),
    center(key: K): number | undefined {
      const i = index(key);
      return i < 0 ? undefined : round(rawStart(i) + bandwidth / 2, digits);
    },
    index,
    keyAt(px: number): K | undefined {
      if (!n || Number.isNaN(px)) return undefined;
      const offset = (px - (start + bandwidth / 2)) / (step || 1);
      const i = Math.min(n - 1, Math.max(0, Math.round(offset)));
      return list[reverse ? n - 1 - i : i];
    },
  });
}

/** Options of `pointScale`. */
export interface PointScaleOptions {
  /** Space before the first and after the last point, in steps (≥ 0). Default 0 (points at the ends). */
  padding?: number;
  /** 0 start, 0.5 centre (default), 1 end; matters with one key or uneven padding. */
  align?: number;
  /** Decimals of positions and `step`. Default 2. */
  digits?: number;
}

/**
 * Evenly spaced points for `keys` across `range` (a band scale with zero bandwidth): the
 * x of each axis in parallel coordinates, each column of a dot plot. With `padding: 0` the
 * first and last keys sit on the range ends; one key sits at the `align` point (centre).
 * `scale(key)` and `center(key)` are the same rounded position.
 *
 *   const x = pointScale(axes, [0, width], { padding: 0.5 });
 *   axes.map((a) => <line key={a} x1={x(a)} x2={x(a)} … />)
 */
export function pointScale<K>(keys: readonly K[], range: Extent, options: PointScaleOptions = {}): BandScale<K> {
  const { digits = 2 } = options;
  const padding = Math.max(0, options.padding ?? 0);
  const align = Math.min(1, Math.max(0, options.align ?? 0.5));
  return buildBand(keys, range, 1, padding, align, digits);
}

/* ────────────────────────────────────────────────────────────────────────
 * Months
 * ──────────────────────────────────────────────────────────────────────── */

/* Kept local so this module stays a leaf (same as profile.ts MONTH_SHORT). */
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/**
 * A calendar month: `{ year, month }` with `month` 0–11 (a profile `PartialDate` qualifies,
 * `month: null` meaning the data gives only a year), or a month ordinal `year · 12 + month`
 * (the profile's `PartialDate.ordinal`, months since year 0).
 */
export type MonthInput = number | { year: number; month: number | null };

/**
 * The month ordinal (`year · 12 + month`) of `date`, the same number as
 * `PartialDate.ordinal`. A year-only date (`month: null`) is January for `edge: "start"`
 * (default) and December for `edge: "end"`, so a "2022 – 2023" record spans both whole years.
 * `monthOrdinal({ year: 2020, month: 0 }) → 24240`.
 */
export function monthOrdinal(date: MonthInput, edge: "start" | "end" = "start"): number {
  if (typeof date === "number") return Math.floor(date);
  const month = date.month ?? (edge === "end" ? 11 : 0);
  return date.year * 12 + month;
}

/** `{ year, month }` (month 0–11) of a month ordinal. `fromMonthOrdinal(24250) → { year: 2020, month: 10 }`. */
export function fromMonthOrdinal(ordinal: number): { year: number; month: number } {
  const n = Math.floor(ordinal);
  const year = Math.floor(n / 12);
  return { year, month: n - year * 12 };
}

/** "Nov 2026" for a month ordinal or date; `{ short: true }` → "Nov". Deterministic. */
export function monthLabel(date: MonthInput, options: { short?: boolean } = {}): string {
  const { year, month } = fromMonthOrdinal(monthOrdinal(date));
  return options.short ? MONTHS[month] : `${MONTHS[month]} ${year}`;
}

/** One tick of a month scale. */
export interface MonthTick {
  /** Month ordinal of the tick. */
  ordinal: number;
  year: number;
  /** 0–11. */
  month: number;
  /** Rounded position of the month's start edge. */
  x: number;
  /** "2024" for a year tick, "Mar" for a month tick. */
  label: string;
}

/** Options of `monthScale`. */
export interface MonthScaleOptions {
  /** Decimals of positions and widths. Default 2. */
  digits?: number;
}

/** Months laid end to end across a range. Call it: `t(month)` is the month's start edge. */
export interface MonthScale {
  /** Rounded start edge of a month (ordinal or date; a year-only date is its January). Outside the domain it extrapolates. */
  (date: MonthInput): number;
  /** First and last month ordinals, inclusive. */
  readonly from: number;
  readonly to: number;
  /** Months covered, `to − from + 1` (≥ 1). */
  readonly months: number;
  readonly range: readonly [number, number];
  /** Rounded width of one month in the range's units (negative for a reversed range). */
  readonly monthWidth: number;
  /** Rounded centre of a month. */
  center(date: MonthInput): number;
  /** Rounded end edge of a month (the next month's start). */
  end(date: MonthInput): number;
  /**
   * `{ x, width }` (rounded, width ≥ 0) covering whole months `start` through `end`
   * inclusive, clipped to the domain; `null` when the span lies outside it. A year-only end
   * covers its December. Pass a profile period's `start` and `end`.
   */
  span(start: MonthInput, end: MonthInput): { x: number; width: number } | null;
  /** The month ordinal under pixel `px`, clamped to the domain (pointer → month). */
  monthAt(px: number): number;
  /** January of every `every`-th year (default 1) inside the domain, aligned to years divisible by `every`. */
  yearTicks(every?: number): MonthTick[];
  /** Every `every`-th month (default 1) inside the domain, aligned to calendar months (every 3 → Jan, Apr, Jul, Oct). */
  monthTicks(every?: number): MonthTick[];
}

/**
 * A scale for career periods: each month from `from` through `to` (inclusive) gets an equal
 * slice of `range` (reverse it for newest-on-top). Months are slots, not instants: `t(m)` is a
 * month's start edge, `t.center(m)` its middle, `t.span(start, end)` a period's whole months.
 * Pass the profile's own dates (`profile.now` for the open end of a running role, never the
 * client clock) so server and client agree. Positions are rounded to `digits` (default 2).
 * A year-only date keeps year precision only if you draw it that way: `span` covers its whole
 * year(s), and labels for study records must still come from `periodLabel`.
 *
 *   const t = monthScale({ year: 2020, month: 0 }, profile.now, [0, width]);
 *   const bar = t.span(job.period.start, job.period.end);   // { x, width }
 *   t.yearTicks().map((tick) => <text key={tick.ordinal} x={tick.x}>{tick.label}</text>)
 */
export function monthScale(from: MonthInput, to: MonthInput, range: Extent, options: MonthScaleOptions = {}): MonthScale {
  const { digits = 2 } = options;
  const a = monthOrdinal(from, "start");
  const b = monthOrdinal(to, "end");
  const first = Math.min(a, b);
  const last = Math.max(a, b);
  const months = last - first + 1;
  const [r0, r1] = [range[0], range[1]];
  const width = (r1 - r0) / months;
  const edge = (ordinal: number): number => r0 + (ordinal - first) * width;
  const scale = (date: MonthInput): number => round(edge(monthOrdinal(date, "start")), digits);
  const tick = (ordinal: number, label: string): MonthTick => {
    const { year, month } = fromMonthOrdinal(ordinal);
    return { ordinal, year, month, x: round(edge(ordinal), digits), label };
  };
  return Object.assign(scale, {
    from: first,
    to: last,
    months,
    range: [r0, r1] as const,
    monthWidth: round(width, digits),
    center(date: MonthInput): number {
      return round(edge(monthOrdinal(date, "start")) + width / 2, digits);
    },
    end(date: MonthInput): number {
      return round(edge(monthOrdinal(date, "end") + 1), digits);
    },
    span(start: MonthInput, end: MonthInput): { x: number; width: number } | null {
      let s = monthOrdinal(start, "start");
      let e = monthOrdinal(end, "end");
      if (e < s) [s, e] = [e, s];
      s = Math.max(s, first);
      e = Math.min(e, last);
      if (e < s) return null;
      const p = edge(s);
      const q = edge(e + 1);
      const x = round(Math.min(p, q), digits);
      return { x, width: round(Math.abs(q - p), digits) };
    },
    monthAt(px: number): number {
      if (Number.isNaN(px) || width === 0) return first;
      return Math.min(last, Math.max(first, first + Math.floor((px - r0) / width)));
    },
    yearTicks(every = 1): MonthTick[] {
      const n = Math.max(1, Math.trunc(every) || 1);
      const ticks: MonthTick[] = [];
      for (let year = Math.ceil(first / 12); year * 12 <= last; year += 1) {
        if (year % n === 0) ticks.push(tick(year * 12, String(year)));
      }
      return ticks;
    },
    monthTicks(every = 1): MonthTick[] {
      const n = Math.max(1, Math.trunc(every) || 1);
      const ticks: MonthTick[] = [];
      for (let ordinal = first; ordinal <= last; ordinal += 1) {
        const month = ordinal - Math.floor(ordinal / 12) * 12;
        if (month % n === 0) ticks.push(tick(ordinal, MONTHS[month]));
      }
      return ticks;
    },
  });
}
