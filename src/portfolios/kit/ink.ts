/**
 * Hand-drawn line for SVG and canvas: perfect-freehand ink strokes, named pen
 * presets, "being written" progress, a seeded line boil, and rough.js shapes
 * as SVG path data. Pure: no React, no DOM (except `inkPath2D`, client only).
 *
 * Imports `perfect-freehand` (~2 KB) and `roughjs` (~9 KB), so it is NOT
 * re-exported from the kit index. Import it by path:
 *
 *   import { inkPath, inkStrokes, createBoil, boilFrame, roughPaths } from "@/portfolios/kit/ink";
 *
 *   <path d={inkPath(points, { size: 4, thinning: 0.6 })} fill="currentColor" />
 *
 * Guarantees
 * - Deterministic: the same inputs and seed give the same strings on the server
 *   and in the browser. Nothing here calls `Math.random` or reads the clock.
 *   Seeds (number or string) go through the kit's `createRng` / `hashString`.
 * - Rounded: every path string is rounded to `digits` decimals (default 2). The
 *   stroke caps of perfect-freehand and rough.js ellipses, arcs and hachure
 *   fills use `Math.sin`/`cos`; rounding to 2 decimals absorbs the last-bit
 *   differences between engines, so keep `digits` at 2 or below for markup that
 *   is server-rendered (or render those shapes after mount with `useMounted`).
 * - Points and displacements returned as numbers (`inkSlice`, `boilPoints`,
 *   `inkOutline`, `BoilTable.offset`) are NOT rounded: they feed the path
 *   builders here, or you round them (`round` from the kit) before markup.
 * - Units are user units (SVG/CSS px). `size` is the stroke diameter.
 * - Reduced motion: nothing here animates by itself. Hold the boil on frame 0
 *   (`boilFrame(t, frames, { still })` returns 0 while `still`), draw strokes
 *   at `progress: 1`, and stop any loop that drives them.
 *
 * Input points are `[x, y]`, `[x, y, pressure]` or `{ x, y, pressure? }`
 * (the kit's `Point` fits). Points with a non-finite coordinate are skipped.
 * Pressure (0–1) is only used when `simulatePressure: false`.
 *
 * Sections: points and arc length · freehand ink · presets and multi-pass
 * strokes · boil · rough.js shapes.
 */
import { getStroke, type StrokeOptions } from "perfect-freehand";
import rough from "roughjs";
import type { Drawable, Options as RoughJsOptions } from "roughjs/bin/core";
import { round } from "./geometry";
import { createValueNoise2D, type Noise2D } from "./noise";
import { drawingIndex } from "./rig";
import { createRng, hashString } from "./utils";

export type { StrokeOptions } from "perfect-freehand";

/* ── Points and arc length ───────────────────────────────────────────── */

/** An input point: `[x, y]`, `[x, y, pressure]` or `{ x, y, pressure? }`, in user units. */
export type InkPoint =
  | readonly number[]
  | { readonly x: number; readonly y: number; readonly pressure?: number };

/** A normalized point: `[x, y]` or `[x, y, pressure]`. Not rounded. */
export type InkTuple = [x: number, y: number] | [x: number, y: number, pressure: number];

const MAX_DIGITS = 6;

function toDigits(digits: number | undefined): number {
  if (digits === undefined || !Number.isFinite(digits)) return 2;
  return Math.min(MAX_DIGITS, Math.max(0, Math.trunc(digits)));
}

function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

/** Copies `points` into tuples, skipping any point with a non-finite x or y. */
function toTuples(points: readonly InkPoint[]): InkTuple[] {
  const out: InkTuple[] = [];
  for (const point of points) {
    let x: number | undefined;
    let y: number | undefined;
    let p: number | undefined;
    if (Array.isArray(point)) {
      const tuple = point as readonly number[];
      [x, y, p] = tuple;
    } else {
      const object = point as { readonly x: number; readonly y: number; readonly pressure?: number };
      x = object.x;
      y = object.y;
      p = object.pressure;
    }
    if (x === undefined || y === undefined || !Number.isFinite(x) || !Number.isFinite(y)) continue;
    out.push(p !== undefined && Number.isFinite(p) ? [x, y, p] : [x, y]);
  }
  return out;
}

/** Cumulative arc length at each point (first entry 0). */
function cumulative(points: readonly InkTuple[]): number[] {
  const lengths = new Array<number>(points.length);
  let total = 0;
  for (let i = 0; i < points.length; i += 1) {
    if (i > 0) total += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
    lengths[i] = total;
  }
  return lengths;
}

/** The point at arc length `at` on segment i-1 → i (pressure interpolated when both ends have one). */
function pointAt(points: readonly InkTuple[], lengths: readonly number[], i: number, at: number): InkTuple {
  const a = points[i - 1];
  const b = points[i];
  const span = lengths[i] - lengths[i - 1];
  const t = span > 0 ? (at - lengths[i - 1]) / span : 1;
  const x = a[0] + (b[0] - a[0]) * t;
  const y = a[1] + (b[1] - a[1]) * t;
  const pa = a[2];
  const pb = b[2];
  return pa !== undefined && pb !== undefined ? [x, y, pa + (pb - pa) * t] : [x, y];
}

/**
 * Total arc length of a polyline in user units (0 for fewer than 2 points).
 * `polylineLength([[0, 0], [3, 4]]) → 5`. Not rounded.
 */
export function polylineLength(points: readonly InkPoint[]): number {
  const tuples = toTuples(points);
  return tuples.length < 2 ? 0 : cumulative(tuples)[tuples.length - 1];
}

/**
 * The part of a polyline between fractions `start` and `end` (0–1) of its arc
 * length, with the cut ends interpolated (pressure too), so a line can be
 * "drawn" over time: `inkSlice(points, t)` is the first `t` of it. Returns a
 * copy of every point for `end ≥ 1, start ≤ 0`, and `[]` when `end ≤ start` or
 * `end ≤ 0` (NaN counts as 0). A single point, or points that all coincide,
 * come back whole for any `end > start`. Not rounded.
 *
 *   const tip = inkSlice(points, 0.4).at(-1); // where the pen is at 40 %
 */
export function inkSlice(points: readonly InkPoint[], end: number, start = 0): InkTuple[] {
  return sliceTuples(toTuples(points), end, start);
}

function sliceTuples(points: InkTuple[], end: number, start: number): InkTuple[] {
  const to = Number.isNaN(end) ? 0 : clamp01(end);
  const from = Number.isNaN(start) ? 0 : clamp01(start);
  if (points.length === 0 || to <= from) return [];
  if (from === 0 && to === 1) return points.map((p) => [...p] as InkTuple);
  const lengths = cumulative(points);
  const total = lengths[lengths.length - 1];
  if (points.length === 1 || total === 0) return points.map((p) => [...p] as InkTuple);
  const fromLength = from * total;
  const toLength = to * total;
  const out: InkTuple[] = [];
  let i = 1;
  while (i < points.length - 1 && lengths[i] <= fromLength) i += 1;
  out.push(from === 0 ? ([...points[0]] as InkTuple) : pointAt(points, lengths, i, fromLength));
  for (; i < points.length && lengths[i] < toLength; i += 1) {
    if (lengths[i] > fromLength) out.push([...points[i]] as InkTuple);
  }
  if (i < points.length) out.push(pointAt(points, lengths, i, toLength));
  return out;
}

/* ── Freehand ink ────────────────────────────────────────────────────── */

/**
 * perfect-freehand's options plus the kit's extras. perfect-freehand's
 * defaults apply where unset (size 16, thinning 0.5, smoothing 0.5,
 * streamline 0.5, simulatePressure true), except `last`, which defaults to
 * true here: the points are taken as a finished stroke, so the end is not
 * pulled back by `streamline`. While capturing live pointer input, pass
 * `last: false` until pointerup.
 */
export interface InkOptions extends StrokeOptions {
  /** Fraction (0–1) of the polyline's arc length to draw, from its start. Default 1. The growing end tapers with `end.taper`. */
  progress?: number;
  /**
   * Close the loop by repeating the first point at the end (frames, circled
   * marks, balloons). Pair with `start/end: { taper: 0, cap: true }` so the
   * join does not pinch. Default false.
   */
  closed?: boolean;
  /** Decimals kept in path data, 0–6. Default 2 (keep ≤ 2 for server-rendered markup). */
  digits?: number;
}

function prepare(points: readonly InkPoint[], closed: boolean | undefined): InkTuple[] {
  const tuples = toTuples(points);
  if (closed && tuples.length >= 3) {
    const first = tuples[0];
    const last = tuples[tuples.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) tuples.push([...first] as InkTuple);
  }
  return tuples;
}

/** perfect-freehand ignores the kit's extra keys, so the options pass through with `last` defaulted. */
function strokeOptions(options: InkOptions): StrokeOptions {
  return { last: true, ...options };
}

function outlineOf(points: InkTuple[], options: StrokeOptions): [number, number][] {
  if (points.length === 0) return [];
  return getStroke(points, options);
}

/**
 * The raw perfect-freehand outline polygon of a stroke: `[x, y]` pairs, NOT
 * rounded. Use it for canvas drawing, hit tests or your own path builder;
 * use `inkPath` for markup. Empty input (or `progress: 0`) → `[]`; a single
 * point → a dot.
 */
export function inkOutline(points: readonly InkPoint[], options: InkOptions = {}): [number, number][] {
  const tuples = sliceTuples(prepare(points, options.closed), options.progress ?? 1, 0);
  return outlineOf(tuples, strokeOptions(options));
}

/**
 * A closed outline polygon → SVG path data, smoothed with quadratic curves
 * through the midpoints of its edges (`M … Q … T … Z`) and rounded to `digits`
 * decimals (default 2). Fewer than 3 points → `""`. Works on any polygon, e.g.
 * an outline you post-processed from `inkOutline`.
 */
export function outlineToPath(outline: readonly (readonly number[])[], digits = 2): string {
  const n = outline.length;
  if (n < 3) return "";
  const d = toDigits(digits);
  const num = (value: number) => String(round(value, d));
  const mid = (i: number) => {
    const a = outline[i % n];
    const b = outline[(i + 1) % n];
    return `${num((a[0] + b[0]) / 2)} ${num((a[1] + b[1]) / 2)}`;
  };
  const p1 = outline[1];
  // Q through p1, then T: each T's implied control point is the next outline point.
  let path = `M${mid(0)}Q${num(p1[0])} ${num(p1[1])} ${mid(1)}`;
  for (let i = 2; i <= n; i += 1) path += `T${mid(i)}`;
  return `${path}Z`;
}

/**
 * SVG path data (`<path d fill>`; fill it, don't stroke it) for a
 * perfect-freehand stroke through `points`, smoothed with quadratic midpoints
 * and rounded to 2 decimals. Hydration safe when the points and options are
 * deterministic. Empty input or `progress: 0` → `""`.
 *
 *   <path d={inkPath(points, { size: 3, thinning: 0.6, progress })} fill="currentColor" aria-hidden />
 *
 * Cost: about 1 ms for 2,000 points; cache static strokes (module scope or
 * `useMemo`) and only rebuild the moving one.
 */
export function inkPath(points: readonly InkPoint[], options: InkOptions = {}): string {
  return outlineToPath(inkOutline(points, options), options.digits);
}

/**
 * `inkPath` as a canvas `Path2D`: `ctx.fill(inkPath2D(points, options)!)`.
 * Client only: returns null where `Path2D` does not exist (the server).
 * Call it from an effect, a frame loop or a handler, never during render.
 */
export function inkPath2D(points: readonly InkPoint[], options: InkOptions = {}): Path2D | null {
  if (typeof Path2D !== "function") return null;
  return new Path2D(inkPath(points, options));
}

/* ── Presets and multi-pass strokes ──────────────────────────────────── */

/** One layer of a multi-pass stroke. */
export interface InkPass {
  /** Opacity of this layer, 0–1. Put it on the `<path>` (`opacity`) or `ctx.globalAlpha`. */
  opacity: number;
  /** Size multiplier for this layer. Default 1. */
  scale?: number;
  /**
   * Low-frequency offset in px (at most this much per axis), seeded per layer:
   * the "second hand" of a doubled pencil line. Default 0 (on the line).
   */
  wobble?: number;
}

/**
 * A starting point for a hand, not a finished look: perfect-freehand options
 * at 1x (`size` in px) plus the layers drawn for each stroke. Spread and
 * override freely: `{ ...INK_PRESETS.pencil, stroke: { ...INK_PRESETS.pencil.stroke, size: 3 } }`.
 */
export interface InkPreset {
  readonly stroke: Readonly<StrokeOptions>;
  readonly passes: readonly InkPass[];
  /** Style of each extra pass added by `retraces` (see `inkStrokes`). */
  readonly retrace: InkPass;
}

/** The preset names in `INK_PRESETS`. */
export type InkPresetName = "pen" | "pencil" | "ballpoint" | "conte" | "brush" | "marker";

const easeOutQuad = (t: number) => t * (2 - t);

/**
 * Named starting points (sizes in px, tune them to your scale):
 *
 * - `pen`: gel/fineliner. size 3, thinning 0.55, short end taper (6). One pass.
 * - `pencil`: graphite. size 2, light thinning (0.3), tapers 10/14, drawn twice:
 *   a 0.8-opacity line plus a 0.4-opacity second line, 0.8x as wide, wobbling up
 *   to 1 px off it (the doubled, slightly offset stroke).
 * - `ballpoint`: thin (1.4), nearly even (thinning 0.2), streamline 0.6, small
 *   tapers. One pass; add `retraces: 1–3` in `inkStrokes` for the gone-over
 *   look (each retrace covers a seeded 35–100 % stretch at 0.35 opacity).
 * - `conte`: chalk/conté ribbon. size 7, thinning 0.65, long tapers (18/32),
 *   pressure eased out, plus a 0.3-opacity "dry edge" pass 0.55x wide wobbling
 *   1.4 px. Grain is a texture on top, not geometry: mask or filter the group,
 *   e.g. `<filter id="grain"><feTurbulence type="fractalNoise" baseFrequency="0.9"
 *   numOctaves="2" seed="3"/><feColorMatrix values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0
 *   0 0 0 -1.6 1.25"/><feComposite in="SourceGraphic" operator="in"/></filter>`
 *   (static, so no per-frame cost); freeze it under reduced motion.
 * - `brush`: ink brush. size 10, strong thinning (0.8), tapers 12/40. One pass.
 * - `marker`: highlighter/marker. size 14, no thinning, no tapers, round caps,
 *   ignores pressure, one 0.45-opacity pass (use `mix-blend-mode: multiply`).
 */
export const INK_PRESETS: Readonly<Record<InkPresetName, InkPreset>> = Object.freeze({
  pen: {
    stroke: { size: 3, thinning: 0.55, smoothing: 0.5, streamline: 0.45, start: { taper: 0, cap: true }, end: { taper: 6 } },
    passes: [{ opacity: 1 }],
    retrace: { opacity: 0.4, scale: 0.9, wobble: 0.6 },
  },
  pencil: {
    stroke: { size: 2, thinning: 0.3, smoothing: 0.6, streamline: 0.4, start: { taper: 10 }, end: { taper: 14 } },
    passes: [{ opacity: 0.8 }, { opacity: 0.4, scale: 0.8, wobble: 1 }],
    retrace: { opacity: 0.3, scale: 0.7, wobble: 1.2 },
  },
  ballpoint: {
    stroke: { size: 1.4, thinning: 0.2, smoothing: 0.5, streamline: 0.6, start: { taper: 4 }, end: { taper: 6 } },
    passes: [{ opacity: 0.95 }],
    retrace: { opacity: 0.35, scale: 0.9, wobble: 0.6 },
  },
  conte: {
    stroke: {
      size: 7,
      thinning: 0.65,
      smoothing: 0.4,
      streamline: 0.3,
      easing: easeOutQuad,
      start: { taper: 18 },
      end: { taper: 32 },
    },
    passes: [{ opacity: 0.9 }, { opacity: 0.3, scale: 0.55, wobble: 1.4 }],
    retrace: { opacity: 0.25, scale: 0.6, wobble: 1.6 },
  },
  brush: {
    stroke: { size: 10, thinning: 0.8, smoothing: 0.6, streamline: 0.5, start: { taper: 12 }, end: { taper: 40 } },
    passes: [{ opacity: 1 }],
    retrace: { opacity: 0.35, scale: 0.6, wobble: 1 },
  },
  marker: {
    stroke: {
      size: 14,
      thinning: 0,
      smoothing: 0.5,
      streamline: 0.5,
      simulatePressure: false,
      start: { taper: 0, cap: true },
      end: { taper: 0, cap: true },
    },
    passes: [{ opacity: 0.45 }],
    retrace: { opacity: 0.25, scale: 1, wobble: 0.8 },
  },
});

/** Options of `inkStrokes`. */
export interface InkStrokesOptions {
  /** Seed for the wobble of offset passes and the retrace spans. Default "ink". Use a stable id. */
  seed?: number | string;
  /** Overrides the preset's base size (px). Pass scales still apply. */
  size?: number;
  /** Extra perfect-freehand options merged over the preset's. */
  stroke?: StrokeOptions;
  /** Extra passes over seeded sub-stretches of the line (ballpoint going over itself). 0–8, default 0. */
  retraces?: number;
  /** Fraction (0–1) of the line drawn so far. Default 1. Retraces grow with it. */
  progress?: number;
  /** See `InkOptions.closed`. */
  closed?: boolean;
  /** A boil table and the frame to show; the points are boiled before the passes. */
  boil?: BoilTable;
  /** Boil frame (any integer, wrapped). Default 0. Ignored without `boil`. */
  frame?: number;
  /** Decimals kept in path data, 0–6. Default 2. */
  digits?: number;
}

/** One layer of a multi-pass stroke: fill `d` at `opacity` (rounded to 2 decimals). */
export interface InkStroke {
  d: string;
  opacity: number;
}

const PASS_WAVELENGTH = 36;

function wobbleTuples(points: InkTuple[], amount: number, seed: string): InkTuple[] {
  if (!(amount > 0)) return points;
  const nx = createValueNoise2D(`${seed}:x`);
  const ny = createValueNoise2D(`${seed}:y`);
  return points.map((p) => {
    const u = p[0] / PASS_WAVELENGTH;
    const v = p[1] / PASS_WAVELENGTH;
    const x = p[0] + amount * nx(u, v);
    const y = p[1] + amount * ny(u, v);
    return p.length === 3 ? [x, y, p[2]] : [x, y];
  });
}

/**
 * A stroke in a preset's hand: one `{ d, opacity }` per layer (the preset's
 * passes, then any retraces), each a filled path as `inkPath` makes it.
 * Deterministic for the same points, preset and seed, so it is hydration safe;
 * layers with nothing to draw (empty input, `progress: 0`) are left out.
 *
 *   {inkStrokes(points, "pencil", { seed: `edge-${id}`, progress }).map((s, i) => (
 *     <path key={i} d={s.d} opacity={s.opacity} fill="currentColor" />
 *   ))}
 *
 * Boiling: pass `boil` (from `createBoil`) and `frame` (from `boilFrame`).
 */
export function inkStrokes(
  points: readonly InkPoint[],
  preset: InkPresetName | InkPreset,
  options: InkStrokesOptions = {},
): InkStroke[] {
  const hand = typeof preset === "string" ? INK_PRESETS[preset] : preset;
  const { seed = "ink", size, stroke, retraces = 0, progress = 1, closed, boil, frame = 0, digits } = options;
  const base: StrokeOptions = { last: true, ...hand.stroke, ...stroke };
  const baseSize = size ?? base.size ?? 16;
  const full = prepare(points, closed);
  const key = `${seed}`;
  const out: InkStroke[] = [];

  const draw = (pass: InkPass, from: number, to: number, passKey: string) => {
    let tuples = sliceTuples(full, to, from);
    if (tuples.length === 0) return;
    if (boil) tuples = boilTuples(tuples, frame, boil);
    tuples = wobbleTuples(tuples, pass.wobble ?? 0, passKey);
    const d = outlineToPath(outlineOf(tuples, { ...base, size: baseSize * (pass.scale ?? 1) }), digits);
    if (d) out.push({ d, opacity: round(clamp01(pass.opacity)) });
  };

  const reach = Number.isNaN(progress) ? 0 : clamp01(progress);
  hand.passes.forEach((pass, i) => draw(pass, 0, reach, `${key}:pass:${i}`));

  const count = Math.min(8, Math.max(0, Math.trunc(Number.isFinite(retraces) ? retraces : 0)));
  const rng = createRng(`${key}:retrace`);
  for (let r = 0; r < count; r += 1) {
    const from = rng.range(0, 0.35);
    const to = Math.min(1, rng.range(from + 0.35, 1.1));
    draw(hand.retrace, from, Math.min(to, reach), `${key}:retrace:${r}`);
  }
  return out;
}

/* ── Boil ────────────────────────────────────────────────────────────── */

/** Options of `createBoil`. */
export interface BoilOptions {
  /** Seed. Default "boil". Different seeds give different wobbles. */
  seed?: number | string;
  /** Distinct drawings in the cycle, an integer 1–64. Default 4 (3–6 reads as hand-drawn). */
  frames?: number;
  /** Largest displacement per axis, px. Default 1.2 (0.6–2 is typical). 0 turns the boil off. */
  amplitude?: number;
  /** Feature size of the wobble along the line, px. Default 32. Points closer than this move together. */
  wavelength?: number;
}

/** A seeded wobble table for a line boil (see `createBoil`). */
export interface BoilTable {
  readonly frames: number;
  readonly amplitude: number;
  readonly wavelength: number;
  /** Per-frame offsets into the noise field (the jitter table), one `[u, v]` per frame. */
  readonly offsets: readonly (readonly [number, number])[];
  /** Displacement `[dx, dy]` in px at (x, y) on `frame` (wrapped into 0…frames-1; NaN → 0). Not rounded. */
  offset(x: number, y: number, frame: number): [number, number];
}

function wrapFrame(frame: number, frames: number): number {
  if (!Number.isFinite(frame)) return 0;
  const f = Math.round(frame) % frames;
  return f < 0 ? f + frames : f;
}

/**
 * A deterministic line-boil table: each frame is a different smooth wobble
 * field (seeded value noise, no trig), so the same frame always gives the same
 * drawing on the server and the client. The field is spatial: points at the
 * same place move the same way, so strokes that meet at a joint stay joined.
 * Frame 0 is a wobbled drawing too, the one to show under reduced motion.
 *
 *   const BOIL = createBoil({ seed: "p214", frames: 4, amplitude: 1.2 }); // module scope
 *   const frame = boilFrame(time, BOIL.frames, { still });                 // 8 fps, 0 when still
 *   const d = inkPath(boilPoints(points, frame, BOIL), INK_PRESETS.pen.stroke);
 */
export function createBoil({ seed = "boil", frames = 4, amplitude = 1.2, wavelength = 32 }: BoilOptions = {}): BoilTable {
  const count = Number.isFinite(frames) ? Math.min(64, Math.max(1, Math.round(frames))) : 4;
  const amp = Number.isFinite(amplitude) ? Math.max(0, amplitude) : 1.2;
  const wave = Number.isFinite(wavelength) && wavelength > 0 ? wavelength : 32;
  const key = `${seed}`;
  const rng = createRng(`${key}:boil`);
  const offsets = Object.freeze(
    Array.from({ length: count }, () => Object.freeze([rng.range(0, 4096), rng.range(0, 4096)] as const)),
  );
  const nx: Noise2D = createValueNoise2D(`${key}:boil:x`);
  const ny: Noise2D = createValueNoise2D(`${key}:boil:y`);
  return Object.freeze({
    frames: count,
    amplitude: amp,
    wavelength: wave,
    offsets,
    offset(x: number, y: number, frame: number): [number, number] {
      if (amp === 0) return [0, 0];
      const [ou, ov] = offsets[wrapFrame(frame, count)];
      const u = x / wave + ou;
      const v = y / wave + ov;
      return [amp * nx(u, v), amp * ny(u, v)];
    },
  });
}

function boilTuples(points: InkTuple[], frame: number, table: BoilTable): InkTuple[] {
  if (table.amplitude === 0) return points.map((p) => [...p] as InkTuple);
  return points.map((p) => {
    const [dx, dy] = table.offset(p[0], p[1], frame);
    return p.length === 3 ? [p[0] + dx, p[1] + dy, p[2]] : [p[0] + dx, p[1] + dy];
  });
}

/**
 * `points` displaced by the boil table's `frame` (pressure kept). Returns new
 * tuples, NOT rounded: feed them to `inkPath`/`inkStrokes`, or round them
 * (`round` from the kit) before they reach markup. For rough.js shapes, boil
 * by re-seeding instead: `roughPaths(shape, { seed: base + frame })`.
 */
export function boilPoints(points: readonly InkPoint[], frame: number, table: BoilTable): InkTuple[] {
  return boilTuples(toTuples(points), frame, table);
}

/** Options of `boilFrame`. */
export interface BoilFrameOptions {
  /** Drawings per second. Default 8 (8–12 reads as hand-drawn; never smooth). */
  fps?: number;
  /** Hold frame 0: pass `reduced || paused` (`useMotionControl().still`). Default false. */
  still?: boolean;
}

/**
 * The boil frame to show at `timeMs` (any ms clock, e.g. the `time` of a
 * `useFrameLoop` tick): steps at `fps` (default 8) through `0 … frames-1`.
 * Returns 0 when `still` (reduced motion or paused), for `frames ≤ 1`, and for
 * a negative or non-finite time or fps, so the server and the first client
 * render agree on frame 0. Redraw only when the returned frame changes.
 *
 *   const { still } = useMotionControl();
 *   useFrameLoop((time) => { const f = boilFrame(time, BOIL.frames, { still }); if (f !== last) draw(f); }, { active: !still });
 */
export function boilFrame(timeMs: number, frames: number, { fps = 8, still = false }: BoilFrameOptions = {}): number {
  if (still || !Number.isFinite(frames) || frames <= 1) return 0;
  if (!Number.isFinite(timeMs) || timeMs < 0 || !Number.isFinite(fps) || fps <= 0) return 0;
  return drawingIndex(timeMs, fps, frames);
}

/* ── rough.js shapes ─────────────────────────────────────────────────── */

/** rough.js fill styles that are deterministic ("dots" is left out: it calls Math.random). */
export type RoughFillStyle = "hachure" | "solid" | "zigzag" | "cross-hatch" | "dashed" | "zigzag-line";

const FILL_STYLES: ReadonlySet<string> = new Set(["hachure", "solid", "zigzag", "cross-hatch", "dashed", "zigzag-line"]);

/** A shape for `roughPaths`. Angles (arc) are radians, clockwise from 3 o'clock; sizes are full widths. */
export type RoughShape =
  | { type: "line"; x1: number; y1: number; x2: number; y2: number }
  | { type: "rectangle"; x: number; y: number; width: number; height: number }
  | { type: "ellipse"; cx: number; cy: number; width: number; height: number }
  | { type: "circle"; cx: number; cy: number; diameter: number }
  | { type: "arc"; cx: number; cy: number; width: number; height: number; start: number; stop: number; closed?: boolean }
  | { type: "polygon"; points: readonly InkPoint[] }
  | { type: "linearPath"; points: readonly InkPoint[] }
  | { type: "curve"; points: readonly InkPoint[] }
  | { type: "path"; d: string };

/**
 * rough.js options (roughness, bowing, stroke, strokeWidth, fill, hachureGap,
 * hachureAngle, fillWeight, disableMultiStroke, …) with a kit seed and
 * rounding. `stroke` defaults to "currentColor" so the theme drives it.
 */
export interface RoughOptions extends Omit<RoughJsOptions, "seed" | "fixedDecimalPlaceDigits" | "fillStyle"> {
  /** Seed, number or string. Default 1. The same seed redraws the same wobble; change it per frame to boil. */
  seed?: number | string;
  /** Decimals kept in path data, 0–6. Default 2. */
  digits?: number;
  /** Default "hachure" (rough.js's default). */
  fillStyle?: RoughFillStyle;
}

/** One SVG path of a rough shape: `<path d stroke fill strokeWidth>`. `"none"` means no paint. */
export interface RoughPath {
  d: string;
  stroke: string;
  fill: string;
  strokeWidth: number;
}

const generator = rough.generator();

/** A rough.js seed in 1 … 2^31-2 (rough.js treats seed 0 as "use Math.random"). */
function roughSeed(seed: number | string): number {
  const word = typeof seed === "string" ? hashString(seed) : Math.abs(Math.trunc(Number.isFinite(seed) ? seed : 1));
  return (word % 2147483646) + 1;
}

function toPairs(points: readonly InkPoint[]): [number, number][] {
  return toTuples(points).map((p) => [p[0], p[1]]);
}

const finite = (...values: number[]): boolean => values.every(Number.isFinite);

/** True when rough.js would throw or draw a mark the data does not have (nothing to draw). */
function isDegenerate(shape: RoughShape): boolean {
  switch (shape.type) {
    case "line":
      return !finite(shape.x1, shape.y1, shape.x2, shape.y2) || (shape.x1 === shape.x2 && shape.y1 === shape.y2);
    case "rectangle":
      return !finite(shape.x, shape.y, shape.width, shape.height) || shape.width === 0 || shape.height === 0;
    case "ellipse":
      return !finite(shape.cx, shape.cy, shape.width, shape.height) || shape.width <= 0 || shape.height <= 0;
    case "circle":
      return !finite(shape.cx, shape.cy, shape.diameter) || shape.diameter <= 0;
    case "arc":
      return !finite(shape.cx, shape.cy, shape.width, shape.height, shape.start, shape.stop) || shape.width <= 0 || shape.height <= 0 || shape.start === shape.stop;
    case "polygon":
      return toPairs(shape.points).length < 3;
    case "linearPath":
    case "curve":
      return toPairs(shape.points).length < 2;
    case "path":
      return shape.d.trim() === "";
  }
}

function drawShape(shape: RoughShape, o: RoughJsOptions): Drawable {
  switch (shape.type) {
    case "line":
      return generator.line(shape.x1, shape.y1, shape.x2, shape.y2, o);
    case "rectangle":
      return generator.rectangle(shape.x, shape.y, shape.width, shape.height, o);
    case "ellipse":
      return generator.ellipse(shape.cx, shape.cy, shape.width, shape.height, o);
    case "circle":
      return generator.circle(shape.cx, shape.cy, shape.diameter, o);
    case "arc":
      return generator.arc(shape.cx, shape.cy, shape.width, shape.height, shape.start, shape.stop, shape.closed ?? false, o);
    case "polygon":
      return generator.polygon(toPairs(shape.points), o);
    case "linearPath":
      return generator.linearPath(toPairs(shape.points), o);
    case "curve":
      return generator.curve(toPairs(shape.points), o);
    case "path":
      return generator.path(shape.d, o);
  }
}

/**
 * Sketchy rough.js shapes as SVG path data, computed with `rough.generator()`
 * (no DOM), a fixed seed and path data rounded to 2 decimals, so the same
 * shape and options give the same markup on the server and the client.
 * Returns one entry per rough.js layer (outline, solid fill, hachure), in
 * paint order. Empty (draw nothing) for a degenerate shape: non-finite
 * numbers, a zero-length line, a rectangle with a zero side, an ellipse,
 * circle or arc with no size (or an arc with start = stop), fewer than 3
 * finite points for a polygon or 2 for a linearPath or curve, or an empty `d`.
 *
 *   {roughPaths({ type: "rectangle", x: 4, y: 4, width: 200, height: 120 }, { seed: `card-${id}`, roughness: 1.2 })
 *     .map((p, i) => <path key={i} d={p.d} stroke={p.stroke} fill={p.fill} strokeWidth={p.strokeWidth} />)}
 *
 * Ellipse, circle and arc outlines, and every hachure-family fill (which is
 * rotated by `hachureAngle`), use trigonometry: they are hydration safe only
 * thanks to the rounding (keep `digits` ≤ 2), or render them after mount.
 * "Boiling" means redrawing with a new seed on a stepped clock
 * (`seed: base + boilFrame(...)`); hold one seed under reduced motion. Mark the
 * drawn layer `aria-hidden`; text stays real text.
 */
export function roughPaths(shape: RoughShape, options: RoughOptions = {}): RoughPath[] {
  if (isDegenerate(shape)) return [];
  const { seed = 1, digits, fillStyle, ...rest } = options;
  const places = toDigits(digits);
  const resolved: RoughJsOptions = {
    stroke: "currentColor",
    ...rest,
    fillStyle: fillStyle && FILL_STYLES.has(fillStyle) ? fillStyle : "hachure",
    seed: roughSeed(seed),
    fixedDecimalPlaceDigits: places,
  };
  const drawable = drawShape(shape, resolved);
  const o = drawable.options;
  const width = round(o.strokeWidth, places);
  const out: RoughPath[] = [];
  for (const set of drawable.sets) {
    const d = generator.opsToPath(set, places);
    if (!d) continue;
    if (set.type === "path") out.push({ d, stroke: o.stroke, fill: "none", strokeWidth: width });
    else if (set.type === "fillPath") out.push({ d, stroke: "none", fill: o.fill ?? "none", strokeWidth: 0 });
    else {
      const weight = o.fillWeight < 0 ? o.strokeWidth / 2 : o.fillWeight;
      out.push({ d, stroke: o.fill ?? "none", fill: "none", strokeWidth: round(weight, places) });
    }
  }
  return out;
}
