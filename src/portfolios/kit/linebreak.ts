/**
 * Line breaking over caller-measured widths: Knuth–Plass total fit (`breakTotalFit`, the TeX
 * paragraph builder: boxes, glue, penalties, fitness classes, demerits) and first fit
 * (`breakGreedy`, what browsers do), with a width per line for shaped measures (a triangle,
 * a rag following data, a column around an obstacle) and a policy for words wider than a line.
 * No hyphenation unless the items carry it (flagged penalties).
 *
 *   const items = wordItems(widths, space);                    // words as boxes, spaces as glue
 *   const fit = breakTotalFit(items, 480);                     // every line 480 px
 *   const shaped = breakTotalFit(items, (i) => 200 + i * 24);  // a widening wedge
 *   const first = breakGreedy(items, 480);                     // the browser's choice, to compare
 *   fit.lines.map((l) => [l.boxStart, l.boxEnd, round(l.ratio, 2)]); // word ranges and ratios
 *   setLine(items, fit.lines[0]).gaps;                         // justified gap widths (rounded)
 *
 * Measuring. Widths are whatever unit the caller measures in (CSS px), unrounded; measure on
 * the client after the fonts are ready, never during render, and run the breakers in an effect
 * or handler (they are pure and cheap, so they may also run during render on numbers already
 * in state):
 * - kit canvas-text: `const font = canvasFontOf(el)`, then `measureTextWidth(word, font)` per word
 *   and `measureTextWidth(" ", font)` for the space, inside `onFontsReady(…)` (./layout) so a
 *   late face re-measures. Letter-spacing is not included: add `letterSpacing × graphemes`.
 * - @chenglou/pretext: `prepareWithSegments(text, font)` (dynamic import, after fonts are ready)
 *   gives `segments`, `kinds` and `widths`: a "space" segment is glue of that width and the
 *   "text" segments between two spaces are one box (sum their widths; no break inside it). Keep
 *   the word ↔ segment map to render lines. Call its `clearCache()` and
 *   prepare again when `onFontsReady` fires for a late face.
 * Kerning across a space is ignored by both, so a set line may differ from the browser's own
 * by a fraction of a pixel; render lines as block spans with the computed gaps, not as one
 * wrapping paragraph.
 *
 * Units and precision: everything is unrounded except `setLine`, which rounds positions to
 * 2 decimals (geometry `round`). Ratios: 0 = natural spacing, +1 = all stretch used, −1 = all
 * shrink used; `Infinity` when a short line has no stretch (one word alone), `-Infinity` when
 * an overfull line has no shrink. Demerits follow Knuth & Plass (1981): badness
 * `100·|r|³` (capped at 10 000), line demerits `(linePenalty + badness)² ± penalty²`, plus
 * `flaggedDemerits` for two flagged breaks in a row and `fitnessDemerits` when adjacent lines'
 * fitness classes differ by more than one.
 *
 * Pure module: no React, no DOM, no clock; deterministic. Import by path:
 * `import { breakTotalFit } from "@/portfolios/kit/linebreak"` (not in the kit index).
 * Written from the paper, after comparing bramstein/typeset (BSD-3) and
 * robertknight/tex-linebreak (MIT); no code copied.
 */
import { round } from "./geometry";

/* ── Items ───────────────────────────────────────────────────────────── */

/** Penalty at or above this forbids a break; at or below its negative forces one (TeX's 10 000). */
export const PENALTY_INFINITY = 10000;

/** Material that is never broken or stretched: a word, a hyphen-less word part, an inline figure. */
export interface BoxItem {
  readonly type: "box";
  readonly width: number;
}
/** A space that can stretch and shrink; a legal break when a box comes right before it. */
export interface GlueItem {
  readonly type: "glue";
  readonly width: number;
  /** How far it may grow at ratio +1. `Infinity` is "fil" glue (finishing glue: a ragged last line). */
  readonly stretch: number;
  /** How far it may shrink at ratio −1 (never beyond). */
  readonly shrink: number;
}
/**
 * A possible break with a cost: `penalty` ≥ `PENALTY_INFINITY` forbids it, ≤ −`PENALTY_INFINITY`
 * forces it. `width` is added only when the line breaks here (a hyphen); `flagged` marks
 * hyphen-like breaks so two in a row cost `flaggedDemerits`. Glue right before a penalty
 * break stays on the line (TeX's rule), so end a paragraph as `wordItems` does.
 */
export interface PenaltyItem {
  readonly type: "penalty";
  readonly width: number;
  readonly penalty: number;
  readonly flagged?: boolean;
}
export type BreakItem = BoxItem | GlueItem | PenaltyItem;

/** Interword glue for `wordItems`: a width, or the full stretch/shrink. */
export interface SpaceGlue {
  width: number;
  /** Default `width / 2` (TeX-like). */
  stretch?: number;
  /** Default `width / 3`. */
  shrink?: number;
}

/**
 * Words as Knuth–Plass items: box, glue, box, glue … box, then a no-break penalty, finishing
 * glue (0, stretch `Infinity`) and a forced break, so the last line is ragged at zero badness
 * (the paper's paragraph end). Box number k is
 * word k, so a line's `boxStart`/`boxEnd` are word indices. `space` is the measured space width
 * (stretch w/2, shrink w/3) or a `SpaceGlue`. For a ragged (unjustified) setting that still
 * evens the rag, pass `{ width, stretch: 3 * width, shrink: 0 }` and render natural spaces.
 * Non-finite or negative widths count as 0; no words give [].
 *
 *   wordItems([31.2, 18.4, 44], 4.1) // 3 boxes, 2 glues, then the paragraph end (3 items)
 */
export function wordItems(widths: readonly number[], space: number | SpaceGlue): BreakItem[] {
  const spec = typeof space === "number" ? { width: space } : space;
  const width = safeWidth(spec.width);
  const glue: GlueItem = {
    type: "glue",
    width,
    stretch: safeWidth(spec.stretch ?? width / 2),
    shrink: safeWidth(spec.shrink ?? width / 3),
  };
  const items: BreakItem[] = [];
  widths.forEach((w, i) => {
    if (i > 0) items.push(glue);
    items.push({ type: "box", width: safeWidth(w) });
  });
  if (items.length === 0) return items;
  items.push(...PARAGRAPH_END);
  return items;
}

/** No break, finishing glue (fil), forced break: the paper's paragraph end. */
const PARAGRAPH_END: readonly BreakItem[] = [
  { type: "penalty", width: 0, penalty: PENALTY_INFINITY },
  { type: "glue", width: 0, stretch: Infinity, shrink: 0 },
  { type: "penalty", width: 0, penalty: -PENALTY_INFINITY },
];

function safeWidth(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/* ── Results ─────────────────────────────────────────────────────────── */

/** TeX fitness classes: 0 tight (r < −0.5), 1 decent (≤ 0.5), 2 loose (≤ 1), 3 very loose. */
export type FitnessClass = 0 | 1 | 2 | 3;
/** Names of the fitness classes, by class number. */
export const FITNESS_NAMES: readonly ["tight", "decent", "loose", "very loose"] = ["tight", "decent", "loose", "very loose"];

/**
 * The fitness class of an adjustment ratio: tight below −0.5, decent to +0.5, loose to +1,
 * very loose above (and for `Infinity`).
 *
 *   FITNESS_NAMES[fitnessClass(0.7)] // "loose"
 */
export function fitnessClass(ratio: number): FitnessClass {
  if (ratio < -0.5) return 0;
  if (ratio <= 0.5) return 1;
  if (ratio <= 1) return 2;
  return 3;
}

/** One line of a break result. Item indices refer to the items passed in. */
export interface BrokenLine {
  /** Line number, 0-based, as passed to `widthOfLine`. */
  readonly index: number;
  /** First item on the line (glue and penalties after the previous break are discarded). */
  readonly start: number;
  /**
   * The break item ending the line (exclusive end of the line's material; its width counts only
   * for a penalty). For items passed without a closing forced break, the last line's `end`
   * points past them, into the paragraph end the breaker added.
   */
  readonly end: number;
  /** Box ordinals on the line, `[boxStart, boxEnd)`: word indices for `wordItems`. Equal for an empty line. */
  readonly boxStart: number;
  readonly boxEnd: number;
  /** Natural width of the line's material (boxes, interior glue, the break penalty's width). */
  readonly width: number;
  /** The measure it was set to: `widthOfLine(index)`. */
  readonly measure: number;
  /** Adjustment ratio (see the module header): 0 for an empty line and for a last line with fil glue that fits. */
  readonly ratio: number;
  readonly fitness: FitnessClass;
  /** `100·|ratio|³` capped at 10 000 (0 for empty lines). */
  readonly badness: number;
  /** This line's demerits (total fit; 0 for first fit, empty lines and an overfull emergency line). */
  readonly demerits: number;
  /** Wider than its measure even with all shrink used (an over-long word, or no shrink). */
  readonly overfull: boolean;
  /** Left empty by the `"skip"` policy because the next word did not fit its measure. */
  readonly empty: boolean;
  /** Ends at a flagged penalty (a hyphen). */
  readonly flagged: boolean;
}

/** A feasible line the total-fit search considered (`arcs: true`): an edge of the breakpoint graph. */
export interface BreakArc {
  /** Break item the line starts after (−1 = paragraph start). */
  readonly from: number;
  /** Break item the line ends at. */
  readonly to: number;
  /** Line number it would be set at. */
  readonly line: number;
  readonly ratio: number;
  readonly fitness: FitnessClass;
  /** This line's demerits. */
  readonly demerits: number;
  /** Total demerits of the best path through `from` plus this line. */
  readonly total: number;
}

/** What the breakers return. */
export interface BreakResult {
  /** Lines in order, including empty lines left by the `"skip"` policy. */
  readonly lines: BrokenLine[];
  /** Sum of the lines' demerits (0 for first fit). */
  readonly demerits: number;
  /**
   * Total fit: 1 when every line met `tolerance`, 2 when the emergency pass (`emergencyTolerance`,
   * plus overfull lines where nothing fits) was needed. Always 1 for first fit.
   */
  readonly pass: 1 | 2;
  /** Number of overfull lines. */
  readonly overfull: number;
  /** Feasible arcs of the final pass, in the order found (`arcs: true` only; else []). */
  readonly arcs: BreakArc[];
}

/** Width of line `index` (0-based), or one width for every line. ≤ 0, NaN: nothing fits. */
export type LineWidths = number | ((lineIndex: number) => number);

/** Options shared by both breakers. */
export interface BreakOptions {
  /**
   * What to do with a box wider than its line:
   * `"overflow"` (default) sets it on a line of its own that overflows (`overfull: true`);
   * `"skip"` leaves lines empty (`empty: true`) until one is wide enough, at most `maxSkip`
   * in a row, then overflows. "skip" suits shaped measures whose narrow lines (a wedge's tip)
   * should stay blank.
   */
  overlong?: "overflow" | "skip";
  /** Most consecutive empty lines `"skip"` leaves before overflowing. Default 8. */
  maxSkip?: number;
}

/** Options of `breakTotalFit`. */
export interface TotalFitOptions extends BreakOptions {
  /** Largest adjustment ratio of the first pass. Default 2 (TeX's tolerance 800 in badness). */
  tolerance?: number;
  /** Largest ratio of the emergency pass, which also allows overfull lines. Default `Infinity`. */
  emergencyTolerance?: number;
  /**
   * Stretch added to every line while the emergency pass judges it (TeX \emergencystretch), in
   * width units: short lines then rank by how short they are instead of all counting as
   * infinitely bad. Reported ratios and `setLine` use the real glue. Default 10% of the line's measure.
   */
  emergencyStretch?: number;
  /** Added to badness before squaring (TeX \linepenalty). Default 10. */
  linePenalty?: number;
  /** Extra demerits for two consecutive flagged breaks (TeX \doublehyphendemerits). Default 3000. */
  flaggedDemerits?: number;
  /** Extra demerits when adjacent lines' fitness classes differ by more than one (TeX \adjdemerits). Default 3000. */
  fitnessDemerits?: number;
  /**
   * Item indices that must be breaks (a compositor's override): each must be a legal break
   * (glue after a box, or a penalty below `PENALTY_INFINITY`); others are ignored.
   */
  forceBreaks?: Iterable<number>;
  /** Collect the feasible arcs of the final pass in `arcs` (for a breakpoint graph). Default false. */
  arcs?: boolean;
}

/** Options of `breakGreedy`. */
export interface GreedyOptions extends BreakOptions {
  /**
   * Let a line use glue shrink to fit one more word (TeX-like first fit). Default false: a word
   * goes on the line only if the natural width fits, as browsers wrap.
   */
  shrink?: boolean;
}

/* ── Shared machinery ────────────────────────────────────────────────── */

interface Prepared {
  items: readonly BreakItem[];
  /** Prefix sums before item i: width, finite stretch, fil count, shrink. */
  width: Float64Array;
  stretch: Float64Array;
  fil: Int32Array;
  shrink: Float64Array;
  /** Box ordinal of item i = boxes before it. */
  boxes: Int32Array;
  /** Index of the first box at or after i (items.length when none). */
  nextBox: Int32Array;
  lineWidth: (line: number) => number;
}

function prepare(source: readonly BreakItem[], widths: LineWidths): Prepared {
  const last = source[source.length - 1];
  // Without a closing forced break, end the paragraph as `wordItems` does (ragged last line).
  const items: BreakItem[] =
    last && last.type === "penalty" && last.penalty <= -PENALTY_INFINITY
      ? [...source]
      : [...source, ...PARAGRAPH_END];
  const n = items.length;
  const width = new Float64Array(n + 1);
  const stretch = new Float64Array(n + 1);
  const fil = new Int32Array(n + 1);
  const shrink = new Float64Array(n + 1);
  const boxes = new Int32Array(n + 1);
  for (let i = 0; i < n; i += 1) {
    const item = items[i];
    width[i + 1] = width[i] + (item.type === "penalty" ? 0 : finite(item.width));
    const isGlue = item.type === "glue";
    const infinite = isGlue && item.stretch === Infinity;
    stretch[i + 1] = stretch[i] + (isGlue && !infinite ? finite(item.stretch) : 0);
    fil[i + 1] = fil[i] + (infinite ? 1 : 0);
    shrink[i + 1] = shrink[i] + (isGlue ? finite(item.shrink) : 0);
    boxes[i + 1] = boxes[i] + (item.type === "box" ? 1 : 0);
  }
  const nextBox = new Int32Array(n + 1);
  nextBox[n] = n;
  for (let i = n - 1; i >= 0; i -= 1) nextBox[i] = items[i].type === "box" ? i : nextBox[i + 1];

  const cache = new Map<number, number>();
  const lineWidth = (line: number) => {
    if (typeof widths === "number") return finite(widths);
    let value = cache.get(line);
    if (value === undefined) {
      value = finite(widths(line));
      cache.set(line, value);
    }
    return value;
  };
  return { items, width, stretch, fil, shrink, boxes, nextBox, lineWidth };
}

function finite(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

function isForced(item: BreakItem): boolean {
  return item.type === "penalty" && item.penalty <= -PENALTY_INFINITY;
}

/** Whether item b is a legal breakpoint. */
function isLegal(p: Prepared, b: number): boolean {
  const item = p.items[b];
  if (item.type === "penalty") return item.penalty < PENALTY_INFINITY;
  return item.type === "glue" && b > 0 && p.items[b - 1].type === "box";
}

/** First item of the line after a break at `a` (−1 = paragraph start): discardables skipped. */
function lineStart(p: Prepared, a: number): number {
  let i = a + 1;
  while (i < p.items.length) {
    const item = p.items[i];
    if (item.type === "box" || isForced(item)) break;
    // A penalty that forbids breaking still starts content in TeX; treat it as discardable here.
    i += 1;
  }
  return Math.min(i, p.items.length - 1);
}

interface Measure {
  width: number;
  ratio: number;
}

/**
 * Natural width and adjustment ratio of the line from item `start` to break `b` at measure
 * `w`; `extraStretch` is added to the line's finite stretch (TeX's emergency stretch).
 */
function measureLine(p: Prepared, start: number, b: number, w: number, extraStretch = 0): Measure {
  const item = p.items[b];
  if (start >= b) return { width: item.type === "penalty" ? finite(item.width) : 0, ratio: 0 };
  const width = p.width[b] - p.width[start] + (item.type === "penalty" ? finite(item.width) : 0);
  let ratio = 0;
  if (width < w) {
    if (p.fil[b] - p.fil[start] > 0) ratio = 0;
    else {
      const y = p.stretch[b] - p.stretch[start] + extraStretch;
      ratio = y > 0 ? (w - width) / y : Infinity;
    }
  } else if (width > w) {
    const z = p.shrink[b] - p.shrink[start];
    ratio = z > 0 ? (w - width) / z : -Infinity;
  }
  return { width, ratio };
}

function badnessOf(ratio: number): number {
  if (!Number.isFinite(ratio)) return 10000;
  return Math.min(10000, 100 * Math.abs(ratio) ** 3);
}

/**
 * The line index a line starting after break `a` is set at, after `"skip"` leaves lines empty
 * while the first box does not fit (at most `maxSkip`; past that, overflow on `line`).
 */
function settleLine(p: Prepared, a: number, line: number, skip: boolean, maxSkip: number): number {
  if (!skip) return line;
  const box = p.nextBox[a + 1];
  if (box >= p.items.length) return line;
  const boxWidth = finite(p.items[box].width);
  let at = line;
  for (let skipped = 0; skipped < maxSkip && boxWidth > p.lineWidth(at); skipped += 1) at += 1;
  // Nothing within maxSkip fits: overflow on the first candidate line.
  return boxWidth > p.lineWidth(at) ? line : at;
}

function emptyLine(p: Prepared, index: number, at: number): BrokenLine {
  const box = p.boxes[at];
  return {
    index,
    start: at,
    end: at,
    boxStart: box,
    boxEnd: box,
    width: 0,
    measure: p.lineWidth(index),
    ratio: 0,
    fitness: 1,
    badness: 0,
    demerits: 0,
    overfull: false,
    empty: true,
    flagged: false,
  };
}

function makeLine(p: Prepared, index: number, a: number, b: number, demerits: number): BrokenLine {
  const start = lineStart(p, a);
  const measure = p.lineWidth(index);
  const { width, ratio } = measureLine(p, start, b, measure);
  const item = p.items[b];
  return {
    index,
    start,
    end: b,
    boxStart: p.boxes[Math.min(start, b)],
    boxEnd: p.boxes[b],
    width,
    measure,
    ratio,
    fitness: fitnessClass(ratio),
    badness: badnessOf(ratio),
    demerits,
    overfull: ratio < -1,
    empty: false,
    flagged: item.type === "penalty" && !!item.flagged,
  };
}

function finish(lines: BrokenLine[], pass: 1 | 2, arcs: BreakArc[]): BreakResult {
  let demerits = 0;
  let overfull = 0;
  for (const line of lines) {
    demerits += line.demerits;
    if (line.overfull) overfull += 1;
  }
  return { lines, demerits, pass, overfull, arcs };
}

/* ── Total fit (Knuth–Plass) ─────────────────────────────────────────── */

interface Node {
  /** Break item (−1 = paragraph start). */
  position: number;
  /** First item of the line after it (`lineStart`). */
  start: number;
  /** Line index the next line is set at (after any skipped lines). */
  line: number;
  /** Line index of the line ending at this break. */
  setAt: number;
  fitness: FitnessClass;
  total: number;
  lineDemerits: number;
  flagged: boolean;
  previous: Node | null;
}

/**
 * Breaks `items` into lines with the Knuth–Plass total-fit algorithm: the set of breaks with
 * the fewest total demerits, so spacing stays even across the paragraph rather than line by
 * line. `widths` is one measure or `widthOfLine(lineIndex)` for shaped settings (line numbers
 * count from 0 and include empty lines). A first pass at `tolerance` (ratio ≤ 2) keeps only
 * well-spaced lines and is exact; if no such paragraph exists, an emergency pass judges lines
 * with `emergencyStretch`, accepts any stretch and, where even a single box cannot fit, sets an
 * overfull line (TeX's final pass) — `pass` says which. With a width per line the emergency
 * pass keeps the 6 cheapest line counts per break (a beam), so it is near-optimal, not exact.
 * Items should end with a forced break (as `wordItems` does); the paragraph end is added when
 * missing. Deterministic; ties go to the earlier candidate.
 * Cost (Node, 2026 laptop): a 120-word paragraph at one measure ≈ 0.3 ms; 600 words in a
 * shaped measure that needs the emergency pass ≈ 20 ms. For per-frame re-breaking during an
 * animation use `breakGreedy` (< 1 ms), or total fit only on the frames that settle.
 *
 *   const result = breakTotalFit(wordItems(widths, space), (i) => wedge(i), { overlong: "skip" });
 *   result.lines.forEach((line) => render(words.slice(line.boxStart, line.boxEnd), line.ratio));
 */
export function breakTotalFit(items: readonly BreakItem[], widths: LineWidths, options: TotalFitOptions = {}): BreakResult {
  const p = prepare(items, widths);
  if (p.boxes[p.items.length] === 0) return finish([], 1, []);
  const tolerance = options.tolerance !== undefined && options.tolerance >= 0 ? options.tolerance : 2;
  const emergency = options.emergencyTolerance !== undefined && options.emergencyTolerance >= 0 ? options.emergencyTolerance : Infinity;
  // One measure for every line (skip never moves a line then: a box too wide for one line is too wide for all).
  const uniform = typeof widths === "number";
  const first = runTotalFit(p, tolerance, false, options, uniform);
  if (first) return first;
  // The final pass always ends with a node (artificial demerits), so it never returns null.
  return runTotalFit(p, Math.max(tolerance, emergency), true, options, uniform) ?? finish([], 2, []);
}

/**
 * With a width per line, breaks reached after different numbers of lines are different states.
 * Each break keeps at most this many line counts per fitness class (the cheapest): exact in
 * practice for the first pass, a beam that keeps the emergency pass fast.
 */
const MAX_LINE_COUNTS = 6;

interface Candidate {
  from: Node;
  total: number;
  demerits: number;
  fitness: FitnessClass;
}

function runTotalFit(p: Prepared, tolerance: number, final: boolean, options: TotalFitOptions, uniform: boolean): BreakResult | null {
  const linePenalty = options.linePenalty ?? 10;
  const flaggedDemerits = options.flaggedDemerits ?? 3000;
  const fitnessDemerits = options.fitnessDemerits ?? 3000;
  const emergencyStretch = options.emergencyStretch;
  const skip = options.overlong === "skip";
  const maxSkip = Math.max(0, Math.floor(options.maxSkip ?? 8));
  const forced = new Set<number>();
  for (const index of options.forceBreaks ?? []) if (Number.isInteger(index)) forced.add(index);
  const collect = options.arcs === true;
  const arcs: BreakArc[] = [];

  const startLine = settleLine(p, -1, 0, skip, maxSkip);
  let active: Node[] = [
    { position: -1, start: lineStart(p, -1), line: startLine, setAt: -1, fitness: 1, total: 0, lineDemerits: 0, flagged: false, previous: null },
  ];
  const n = p.items.length;
  // Best candidate per (line it would set next, fitness class); with one measure for every
  // line the line number cannot change a later line, so candidates merge across it (TeX's j0).
  const best = new Map<number, Candidate>();
  const dropped: Node[] = [];

  for (let b = 0; b < n; b += 1) {
    if (!isLegal(p, b)) continue;
    const item = p.items[b];
    const forcedItem = isForced(item);
    const mustBreak = forcedItem || forced.has(b);
    const penalty = item.type === "penalty" ? item.penalty : 0;
    const flagged = item.type === "penalty" && !!item.flagged;

    best.clear();
    dropped.length = 0;
    let kept = 0;
    for (const a of active) {
      const measure = p.lineWidth(a.line);
      const { ratio } = measureLine(p, a.start, b, measure);
      if (ratio < -1 || mustBreak) dropped.push(a);
      else active[kept++] = a;
      if (ratio < -1) continue;
      // The emergency pass judges lines with extra stretch (TeX's \emergencystretch), so a
      // short line still ranks by how short it is; the reported ratio stays the real one.
      const judged = final && ratio > 0 ? measureLine(p, a.start, b, measure, emergencyStretch ?? 0.1 * measure).ratio : ratio;
      if (judged > tolerance) continue;
      // A line with no box is no line, unless a forced break asks for it (a blank line).
      if (!forcedItem && p.boxes[b] - p.boxes[Math.min(a.start, b)] === 0) continue;
      const base = (linePenalty + badnessOf(judged)) ** 2;
      let demerits = base;
      if (penalty > 0) demerits = base + penalty ** 2;
      else if (penalty < 0 && penalty > -PENALTY_INFINITY) demerits = base - penalty ** 2;
      if (flagged && a.flagged) demerits += flaggedDemerits;
      const fitness = fitnessClass(ratio);
      if (a.position >= 0 && Math.abs(fitness - a.fitness) > 1) demerits += fitnessDemerits;
      const total = a.total + demerits;
      if (collect) arcs.push({ from: a.position, to: b, line: a.line, ratio, fitness, demerits, total });
      const key = (uniform ? 0 : a.line * 4) + fitness;
      const current = best.get(key);
      if (!current || total < current.total) best.set(key, { from: a, total, demerits, fitness });
    }
    active.length = kept;

    if (best.size === 0 && kept === 0 && final && dropped.length > 0) {
      // TeX's final pass: nothing fits, so break here anyway from the latest dropped node
      // (an over-long box gets a line of its own) with artificial demerits.
      let from = dropped[0];
      for (const node of dropped) {
        if (node.position > from.position || (node.position === from.position && node.total < from.total)) from = node;
      }
      best.set(1, { from, total: from.total, demerits: 0, fitness: 1 });
    }
    const start = lineStart(p, b);
    let candidates: Iterable<Candidate> = best.values();
    if (!uniform && best.size > 4 * MAX_LINE_COUNTS) {
      // Shaped measures: keep the cheapest MAX_LINE_COUNTS line numbers per fitness class.
      const byFitness: Candidate[][] = [[], [], [], []];
      for (const candidate of best.values()) byFitness[candidate.fitness].push(candidate);
      candidates = byFitness.flatMap((group) =>
        group.length <= MAX_LINE_COUNTS ? group : [...group].sort((x, y) => x.total - y.total || x.from.line - y.from.line).slice(0, MAX_LINE_COUNTS),
      );
    }
    for (const candidate of candidates) {
      active.push({
        position: b,
        start,
        line: settleLine(p, b, candidate.from.line + 1, skip, maxSkip),
        setAt: candidate.from.line,
        fitness: candidate.fitness,
        total: candidate.total,
        lineDemerits: candidate.demerits,
        flagged,
        previous: candidate.from,
      });
    }
    if (active.length === 0) return null; // first pass failed
  }

  // The last item is a forced break, so every active node now ends there.
  let end: Node | null = null;
  for (const node of active) {
    if (node.position !== n - 1) continue;
    if (!end || node.total < end.total) end = node;
  }
  if (!end) return null;

  const chain: Node[] = [];
  for (let node: Node | null = end; node && node.position >= -1 && node.previous; node = node.previous) chain.push(node);
  chain.reverse();
  const lines: BrokenLine[] = [];
  let a = -1;
  let next = startLine;
  for (let i = 0; i < next; i += 1) lines.push(emptyLine(p, i, 0));
  for (const node of chain) {
    for (let i = next; i < node.setAt; i += 1) lines.push(emptyLine(p, i, lineStart(p, a)));
    lines.push(makeLine(p, node.setAt, a, node.position, node.lineDemerits));
    a = node.position;
    next = node.setAt + 1;
  }
  return finish(lines, final ? 2 : 1, arcs);
}

/* ── First fit ───────────────────────────────────────────────────────── */

/**
 * Breaks `items` first-fit: each line takes as much as fits at natural width (or with shrink,
 * `shrink: true`), like a browser's wrap, then the next line starts. Same items, measures,
 * over-long policy and result shape as `breakTotalFit` (`demerits` are 0); compare the two to
 * show what total fit buys. Forced breaks are honoured; ratios are reported for justification.
 *
 *   const greedy = breakGreedy(items, measure);
 *   const loose = greedy.lines.filter((l) => l.fitness >= 2).length;
 */
export function breakGreedy(items: readonly BreakItem[], widths: LineWidths, options: GreedyOptions = {}): BreakResult {
  const p = prepare(items, widths);
  if (p.boxes[p.items.length] === 0) return finish([], 1, []);
  const skip = options.overlong === "skip";
  const maxSkip = Math.max(0, Math.floor(options.maxSkip ?? 8));
  const allowShrink = options.shrink === true;
  const n = p.items.length;
  const lines: BrokenLine[] = [];

  let a = -1; // last break
  let line = settleLine(p, -1, 0, skip, maxSkip);
  for (let i = 0; i < line; i += 1) lines.push(emptyLine(p, i, 0));
  let candidate = -1; // last break that fits on the current line
  for (let b = 0; b < n; b += 1) {
    if (!isLegal(p, b)) continue;
    const start = lineStart(p, a);
    const w = p.lineWidth(line);
    const { width, ratio } = measureLine(p, start, b, w);
    const fits = width <= w || (allowShrink && ratio >= -1);
    const forcedHere = isForced(p.items[b]);
    let breakAt = -1;
    if (fits) {
      candidate = b;
      if (forcedHere) breakAt = b;
    } else {
      // Break at the last fitting candidate; with none, the over-long material overflows here.
      breakAt = candidate > a ? candidate : b;
    }
    if (breakAt < 0) continue;
    lines.push(makeLine(p, line, a, breakAt, 0));
    const nextLine = settleLine(p, breakAt, line + 1, skip, maxSkip);
    for (let i = line + 1; i < nextLine; i += 1) lines.push(emptyLine(p, i, lineStart(p, breakAt)));
    line = nextLine;
    a = breakAt;
    candidate = a;
    // Re-examine this breakpoint from the new line start when we broke earlier than b.
    if (breakAt !== b) b = breakAt;
  }
  return finish(lines, 1, []);
}

/* ── Setting a line ──────────────────────────────────────────────────── */

/** A positioned item of `setLine`. */
export interface SetItem {
  /** Item index. */
  readonly index: number;
  /** Offset from the line's start and width, rounded to 2 decimals. */
  readonly x: number;
  readonly width: number;
}

/** What `setLine` returns. */
export interface SetLine {
  /** Boxes in order, with positions. */
  readonly boxes: SetItem[];
  /** Interior glue in order (the gaps between boxes), with set widths. */
  readonly gaps: SetItem[];
  /** The break penalty's width when it has one (a hyphen), else null. */
  readonly hyphen: SetItem | null;
  /** Total set width, rounded. */
  readonly width: number;
}

/**
 * Positions of a broken line's boxes and gaps. Justified (default): glue gets `width + r·stretch`
 * (r ≥ 0) or `width + r·shrink` (r < 0, never below −1); a line with an infinite or fil ratio
 * (a lone word, the last line) keeps natural spaces. `justify: false` sets natural spaces
 * everywhere (ragged). Positions are rounded to 2 decimals for markup.
 *
 *   const { boxes, gaps } = setLine(items, line);
 *   // words as spans; gaps as inline-block spans of gaps[k].width px
 */
export function setLine(items: readonly BreakItem[], line: BrokenLine, { justify = true }: { justify?: boolean } = {}): SetLine {
  const ratio = justify && Number.isFinite(line.ratio) ? Math.max(-1, line.ratio) : 0;
  const boxes: SetItem[] = [];
  const gaps: SetItem[] = [];
  let x = 0;
  const end = Math.min(line.end, items.length);
  for (let i = line.start; i < end; i += 1) {
    const item = items[i];
    if (item.type === "box") {
      boxes.push({ index: i, x: round(x), width: round(finite(item.width)) });
      x += finite(item.width);
    } else if (item.type === "glue") {
      // Glue before the first box or after the last one on the line is not interior.
      if (boxes.length === 0) continue;
      let rest = i + 1;
      while (rest < end && items[rest].type !== "box") rest += 1;
      if (rest >= end) break;
      const stretch = item.stretch === Infinity ? 0 : finite(item.stretch);
      const set = finite(item.width) + (ratio >= 0 ? ratio * stretch : ratio * finite(item.shrink));
      gaps.push({ index: i, x: round(x), width: round(set) });
      x += set;
    }
  }
  const breakItem = items[line.end];
  let hyphen: SetItem | null = null;
  if (breakItem && breakItem.type === "penalty" && finite(breakItem.width) > 0) {
    hyphen = { index: line.end, x: round(x), width: round(breakItem.width) };
    x += breakItem.width;
  }
  return { boxes, gaps, hyphen, width: round(x) };
}
