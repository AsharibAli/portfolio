/**
 * Hydration-safe geometry and motion curves. Pure: no React, no DOM.
 *
 * Node and the browser can disagree on the last bits of `Math.sin`/`Math.cos`.
 * A raw float in an SVG attribute, path `d` or inline style then differs
 * between the server HTML and the first client render, and React reports a
 * hydration mismatch. Every geometry helper here rounds what it returns, so
 * the same inputs give the same markup on both sides.
 *
 * Angles are radians, one convention everywhere: 0 is at 3 o'clock and
 * positive angles turn clockwise on screen (SVG and canvas y points down), the
 * plain `cx + r·cos(a), cy + r·sin(a)`. Pass `{ from: "top" }` to put 0 at
 * 12 o'clock instead, still clockwise (clock faces, compass dials):
 *
 *   polar(50, 50, 40, Math.PI / 2)                  // → { x: 50, y: 90 }  (6 o'clock)
 *   polar(50, 50, 40, Math.PI / 2, { from: "top" }) // → { x: 90, y: 50 }  (3 o'clock)
 *
 * `ease`, `damp`, `springStep`, `mod`, `wrapAngle` and `angleDelta` are maths
 * for animation frames and are not rounded: round their results before they
 * reach server-rendered markup. The rectangle and label helpers round what
 * they return (2 decimals by default).
 *
 * Sections: rounding and circles · angles and wrap-around · rectangles ·
 * label placement · easing, damping and springs.
 */

/** A full turn, 2π radians. `angle = (i / n) * TAU`. */
export const TAU = Math.PI * 2;
/** Radians per degree, π / 180. `30 * DEG` is 30° in radians; `rad / DEG` is degrees. */
export const DEG = Math.PI / 180;
const MAX_DIGITS = 12;

/** Where angle 0 sits. Both origins turn clockwise on screen. */
export type AngleOrigin = "right" | "top";

/** Shared options of `polar`, `arcPath` and `sectorPath`. */
export interface GeometryOptions {
  /** "right" (default): 0 at 3 o'clock. "top": 0 at 12 o'clock. Clockwise either way. */
  from?: AngleOrigin;
  /** Decimals kept in the output. Default 2; use 3 for viewBoxes of about 10 units or less. */
  digits?: number;
}

/** A point in user units (SVG/CSS pixels), already rounded. */
export interface Point {
  x: number;
  y: number;
}

function toDigits(digits: number): number {
  if (!Number.isFinite(digits)) return 2;
  return Math.min(MAX_DIGITS, Math.max(0, Math.trunc(digits)));
}

/**
 * Rounds to `digits` decimals (an integer 0–12, default 2) and turns -0 into 0,
 * so `String(round(x))` is identical on server and client. Use it for any
 * computed number that reaches markup or an inline style. NaN and ±Infinity
 * pass through unchanged. `round(-0.004) → 0`, `round(Math.PI, 3) → 3.142`.
 */
export function round(value: number, digits = 2): number {
  const factor = 10 ** toDigits(digits);
  // `+ 0` turns -0 into 0: Math.round(-0.4) is -0, and Intl/toLocaleString print it as "-0".
  return Math.round(value * factor) / factor + 0;
}

/** Unrounded point on the circle; `angle` follows the module's convention. */
function rawPoint(cx: number, cy: number, r: number, angle: number, from: AngleOrigin): Point {
  const a = from === "top" ? angle - Math.PI / 2 : angle;
  return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
}

function roundPoint(point: Point, digits: number): Point {
  return { x: round(point.x, digits), y: round(point.y, digits) };
}

/**
 * The point at `angle` radians on the circle of radius `r` around (cx, cy),
 * rounded (default 2 decimals). Angle 0 is 3 o'clock, or 12 o'clock with
 * `{ from: "top" }`; positive angles turn clockwise on screen.
 * `polar(0, 0, 10, 0, { from: "top" }) → { x: 0, y: -10 }`.
 */
export function polar(cx: number, cy: number, r: number, angle: number, options: GeometryOptions = {}): Point {
  const { from = "right", digits = 2 } = options;
  return roundPoint(rawPoint(cx, cy, r, angle, from), digits);
}

type PathValue = number | string;

function buildPath(digits: number, strings: TemplateStringsArray, values: readonly PathValue[]): string {
  let out = strings[0] ?? "";
  for (let i = 0; i < values.length; i += 1) {
    const value = values[i];
    out += typeof value === "number" ? String(round(value, digits)) : value;
    out += strings[i + 1] ?? "";
  }
  return out;
}

/**
 * Tagged template for SVG path data that rounds every interpolated number to
 * 2 decimals; strings (commands, arc flags, other paths) are inserted as they
 * are. Hydration safe for any finite input; NaN/Infinity print as such, which
 * makes the path invalid.
 *
 *   svgPath`M ${x} ${y} L ${polar(cx, cy, r, a).x} ${polar(cx, cy, r, a).y}`
 */
export function svgPath(strings: TemplateStringsArray, ...values: PathValue[]): string {
  return buildPath(2, strings, values);
}

/**
 * `svgPath` with a different precision, for small viewBoxes:
 * svgPathWith(3)`M ${x} ${y}`. `digits` is an integer 0–12.
 */
export function svgPathWith(digits: number): (strings: TemplateStringsArray, ...values: PathValue[]) => string {
  const d = toDigits(digits);
  return (strings, ...values) => buildPath(d, strings, values);
}

/** Classifies the span between two angles on a circle of rounded radius `r`. */
type Span =
  | { kind: "empty" }
  | { kind: "full"; sweep: 0 | 1 }
  | { kind: "arc"; sweep: 0 | 1; large: 0 | 1; start: Point; end: Point };

function classifySpan(
  cx: number,
  cy: number,
  r: number,
  start: number,
  end: number,
  from: AngleOrigin,
  digits: number,
): Span {
  const span = end - start;
  if (!(r > 0) || !Number.isFinite(span)) return { kind: "empty" };
  const sweep: 0 | 1 = span >= 0 ? 1 : 0;
  const size = Math.abs(span);
  if (size >= TAU) return { kind: "full", sweep };
  const a = roundPoint(rawPoint(cx, cy, r, start, from), digits);
  const b = roundPoint(rawPoint(cx, cy, r, end, from), digits);
  // When the rounded endpoints meet, SVG drops the arc entirely: a tiny span
  // draws nothing, and a span just short of a turn must be drawn as a circle.
  if (a.x === b.x && a.y === b.y) return size > Math.PI ? { kind: "full", sweep } : { kind: "empty" };
  return { kind: "arc", sweep, large: size > Math.PI ? 1 : 0, start: a, end: b };
}

/** A closed circle as two half arcs (one SVG arc cannot draw a full circle). */
function circlePath(cx: number, cy: number, r: number, start: number, sweep: 0 | 1, from: AngleOrigin, d: number): string {
  const tag = svgPathWith(d);
  const a = roundPoint(rawPoint(cx, cy, r, start, from), d);
  const b = roundPoint(rawPoint(cx, cy, r, start + (sweep ? Math.PI : -Math.PI), from), d);
  return tag`M ${a.x} ${a.y} A ${r} ${r} 0 0 ${sweep} ${b.x} ${b.y} A ${r} ${r} 0 0 ${sweep} ${a.x} ${a.y} Z`;
}

/**
 * SVG path data for an arc stroke of radius `r` from angle `start` to `end`
 * (radians, module convention), rounded. Draws clockwise when end > start and
 * counter-clockwise when end < start, so the path direction follows the
 * angles (useful with `pathLength` dash animations).
 * - A span over π sets the large-arc flag.
 * - A span of a full turn or more is a closed circle made of two half arcs.
 * - A zero span, r ≤ 0 or non-finite angles give `M x y` alone, which renders nothing.
 */
export function arcPath(
  cx: number,
  cy: number,
  r: number,
  start: number,
  end: number,
  options: GeometryOptions = {},
): string {
  const { from = "right" } = options;
  const d = toDigits(options.digits ?? 2);
  const tag = svgPathWith(d);
  const radius = round(r, d);
  const span = classifySpan(cx, cy, radius, start, end, from, d);
  switch (span.kind) {
    case "empty": {
      const p = Number.isFinite(start) && radius > 0 ? polar(cx, cy, radius, start, { from, digits: d }) : roundPoint({ x: cx, y: cy }, d);
      return tag`M ${p.x} ${p.y}`;
    }
    case "full":
      return circlePath(cx, cy, radius, start, span.sweep, from, d);
    case "arc":
      return tag`M ${span.start.x} ${span.start.y} A ${radius} ${radius} 0 ${span.large} ${span.sweep} ${span.end.x} ${span.end.y}`;
    default: {
      const exhaustive: never = span;
      return exhaustive;
    }
  }
}

/**
 * SVG path data for a filled annular sector between radii `r0` (inner) and
 * `r1` (outer) from angle `start` to `end` (radians, module convention),
 * rounded and closed. The radii may be given in either order.
 * - r0 = 0 (or rounding to 0) gives a pie wedge through the centre.
 * - Reversed angles fill the same region, traced the other way.
 * - A full turn or more gives a disc, or a ring whose hole is traced in the
 *   opposite direction, so it stays empty under both `nonzero` and `evenodd`.
 * - A zero span, an outer radius ≤ 0 or non-finite angles give `M x y`
 *   alone, which renders nothing.
 */
export function sectorPath(
  cx: number,
  cy: number,
  r0: number,
  r1: number,
  start: number,
  end: number,
  options: GeometryOptions = {},
): string {
  const { from = "right" } = options;
  const d = toDigits(options.digits ?? 2);
  const tag = svgPathWith(d);
  const inner = Math.max(0, round(Math.min(r0, r1), d));
  const outer = round(Math.max(r0, r1), d);
  const span = classifySpan(cx, cy, outer, start, end, from, d);
  const centre = roundPoint({ x: cx, y: cy }, d);
  switch (span.kind) {
    case "empty":
      return tag`M ${centre.x} ${centre.y}`;
    case "full": {
      const disc = circlePath(cx, cy, outer, start, span.sweep, from, d);
      if (!(inner > 0)) return disc;
      const hole = circlePath(cx, cy, inner, start, span.sweep === 1 ? 0 : 1, from, d);
      return `${disc} ${hole}`;
    }
    case "arc": {
      const { start: a, end: b, large, sweep } = span;
      const outerArc = tag`M ${a.x} ${a.y} A ${outer} ${outer} 0 ${large} ${sweep} ${b.x} ${b.y}`;
      if (!(inner > 0)) return tag`${outerArc} L ${centre.x} ${centre.y} Z`;
      const c = polar(cx, cy, inner, end, { from, digits: d });
      const e = polar(cx, cy, inner, start, { from, digits: d });
      const back = sweep === 1 ? 0 : 1;
      return tag`${outerArc} L ${c.x} ${c.y} A ${inner} ${inner} 0 ${large} ${back} ${e.x} ${e.y} Z`;
    }
    default: {
      const exhaustive: never = span;
      return exhaustive;
    }
  }
}

/* ── Angles and wrap-around ──────────────────────────────────────────── */

/**
 * Modulo that is never negative: the result is in [0, |m|), also for a
 * negative `n` (`mod(-1, 5) → 4`, `mod(7.5, 5) → 2.5`), so it indexes arrays
 * and wraps carousels safely: `items[mod(index + step, items.length)]`.
 * The sign of `m` is ignored. m = 0 or a non-finite input gives NaN. Not rounded.
 */
export function mod(n: number, m: number): number {
  if (!Number.isFinite(n) || !Number.isFinite(m) || m === 0) return Number.NaN;
  const size = Math.abs(m);
  const r = n % size;
  const out = r < 0 ? r + size : r;
  // A tiny negative `r` plus `size` can round up to `size` itself.
  return out >= size ? 0 : out + 0;
}

/** Unit of `wrapAngle` and `angleDelta`. */
export type AngleUnit = "rad" | "deg";

/**
 * Wraps an angle into (-π, π], or (-180, 180] with `"deg"`:
 * `wrapAngle(3 * Math.PI / 2) → -π/2`, `wrapAngle(-180, "deg") → 180`.
 * Both ends of the half-open interval map to +π (+180). Non-finite input
 * gives NaN. Not rounded. For [0, 2π) use `mod(angle, TAU)`.
 */
export function wrapAngle(angle: number, unit: AngleUnit = "rad"): number {
  const period = unit === "deg" ? 360 : TAU;
  const half = period / 2;
  const out = mod(angle + half, period) - half;
  return out <= -half ? half : out + 0;
}

/**
 * The shortest signed turn from `from` to `to`, in (-π, π] (or (-180, 180]
 * with `"deg"`): positive turns clockwise on screen, like the rest of this
 * module. `angleDelta(0.1, TAU - 0.1) → -0.2`. Exactly opposite angles give
 * +π. Ease an angle the short way round with
 * `a += angleDelta(a, target) * k`. Not rounded.
 */
export function angleDelta(from: number, to: number, unit: AngleUnit = "rad"): number {
  return wrapAngle(to - from, unit);
}

/* ── Rectangles ──────────────────────────────────────────────────────── */

/**
 * An axis-aligned box in user units: top-left corner, width and height (y
 * points down). A `DOMRect` from `getBoundingClientRect()` is a `Rect`, and so
 * is `navRect()`'s result.
 */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A width and height, e.g. a measured label (`element.getBoundingClientRect()` fits). */
export interface Size {
  width: number;
  height: number;
}

/** `rect` with every field rounded to `digits` decimals (default 2), for markup and inline styles. */
export function roundRect(rect: Rect, digits = 2): Rect {
  return { x: round(rect.x, digits), y: round(rect.y, digits), width: round(rect.width, digits), height: round(rect.height, digits) };
}

/**
 * True when `a` and `b` share area, or come closer than `gap` (default 0).
 * Boxes that only touch do not overlap; with a gap they must stay at least
 * `gap` apart on one axis. A negative gap tolerates that much overlap.
 * Any NaN gives false. `rectsOverlap(label, navRect(...), 8)`.
 */
export function rectsOverlap(a: Rect, b: Rect, gap = 0): boolean {
  const g = Number.isFinite(gap) ? gap : 0;
  return a.x < b.x + b.width + g && b.x < a.x + a.width + g && a.y < b.y + b.height + g && b.y < a.y + a.height + g;
}

/**
 * True when `inner` lies entirely within `outer`, keeping `inset` (default 0)
 * from every edge; touching an edge counts as inside. Any NaN gives false.
 * `rectInside(label, { x: 0, y: 0, width: w, height: h }, 4)`.
 */
export function rectInside(inner: Rect, outer: Rect, inset = 0): boolean {
  return insideBy(inner, outer, Number.isFinite(inset) ? inset : 0);
}

function insideBy(inner: Rect, outer: Rect, inset: number): boolean {
  return (
    inner.x >= outer.x + inset &&
    inner.y >= outer.y + inset &&
    inner.x + inner.width <= outer.x + outer.width - inset &&
    inner.y + inner.height <= outer.y + outer.height - inset
  );
}

/**
 * `rect` grown by `dx` on the left and right and `dy` (default `dx`) on the
 * top and bottom, rounded to 2 decimals. Negative values shrink it; a box
 * shrunk past nothing collapses to zero size at its centre.
 * `inflateRect(navRect(corner, w, h), 8)` keeps labels 8 px off the navigator.
 */
export function inflateRect(rect: Rect, dx: number, dy = dx): Rect {
  const width = rect.width + 2 * dx;
  const height = rect.height + 2 * dy;
  return roundRect({
    x: width < 0 ? rect.x + rect.width / 2 : rect.x - dx,
    y: height < 0 ? rect.y + rect.height / 2 : rect.y - dy,
    width: Math.max(0, width),
    height: Math.max(0, height),
  });
}

/**
 * The smallest box containing every rect, rounded to 2 decimals; null for an
 * empty list. Rects with a non-finite field are skipped (null when none is
 * left). `unionRects([title, subtitle])` frames a group of labels.
 */
export function unionRects(rects: readonly Rect[]): Rect | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const r of rects) {
    if (!finiteRect(r)) continue;
    x0 = Math.min(x0, r.x, r.x + r.width);
    y0 = Math.min(y0, r.y, r.y + r.height);
    x1 = Math.max(x1, r.x, r.x + r.width);
    y1 = Math.max(y1, r.y, r.y + r.height);
  }
  if (x0 === Infinity) return null;
  return roundRect({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
}

function finiteRect(r: Rect): boolean {
  return Number.isFinite(r.x) && Number.isFinite(r.y) && Number.isFinite(r.width) && Number.isFinite(r.height);
}

function overlapArea(a: Rect, b: Rect, gap: number): number {
  const w = Math.min(a.x + a.width, b.x + b.width + gap) - Math.max(a.x, b.x - gap);
  const h = Math.min(a.y + a.height, b.y + b.height + gap) - Math.max(a.y, b.y - gap);
  return w > 0 && h > 0 ? w * h : 0;
}

/* ── Label placement ─────────────────────────────────────────────────── */

/** Where a label box sits relative to its anchor point. */
export type LabelSide =
  | "right"
  | "top"
  | "left"
  | "bottom"
  | "top-right"
  | "bottom-right"
  | "top-left"
  | "bottom-left"
  | "center";

/** Default `labelCandidates` sides, in preference order. */
export const LABEL_SIDES: readonly LabelSide[] = Object.freeze([
  "right",
  "top",
  "left",
  "bottom",
  "top-right",
  "bottom-right",
  "top-left",
  "bottom-left",
] as const);

/** Options of `labelCandidates`. */
export interface LabelCandidateOptions {
  /** Distance in user units between the anchor and the nearest edge (or corner) of the box. Default 6. */
  offset?: number;
  /** Sides to try, in preference order. Default `LABEL_SIDES` (no "center"). */
  sides?: readonly LabelSide[];
  /**
   * Anchor-to-box distances for leader-line candidates, nearest first; each is
   * tried on every side except "center". Default `offset + [1.5, 3, 5] × height`
   * (12 stands in for a zero height). `[]` turns leader candidates off.
   */
  leaderGaps?: readonly number[];
  /** Decimals kept in the boxes. Default 2. */
  digits?: number;
}

/** What `labelCandidates` returns: spread it into a `LabelRequest`. */
export interface LabelCandidates {
  anchor: Point;
  candidates: Rect[];
  leaderCandidates: Rect[];
}

function boxAt(anchor: Point, size: Size, side: LabelSide, gap: number): Rect {
  const { width: w, height: h } = size;
  const d = gap * Math.SQRT1_2;
  const left = anchor.x - gap - w;
  const above = anchor.y - gap - h;
  const midX = anchor.x - w / 2;
  const midY = anchor.y - h / 2;
  switch (side) {
    case "right":
      return { x: anchor.x + gap, y: midY, width: w, height: h };
    case "left":
      return { x: left, y: midY, width: w, height: h };
    case "top":
      return { x: midX, y: above, width: w, height: h };
    case "bottom":
      return { x: midX, y: anchor.y + gap, width: w, height: h };
    case "top-right":
      return { x: anchor.x + d, y: anchor.y - d - h, width: w, height: h };
    case "bottom-right":
      return { x: anchor.x + d, y: anchor.y + d, width: w, height: h };
    case "top-left":
      return { x: anchor.x - d - w, y: anchor.y - d - h, width: w, height: h };
    case "bottom-left":
      return { x: anchor.x - d - w, y: anchor.y + d, width: w, height: h };
    case "center":
      return { x: midX, y: midY, width: w, height: h };
    default: {
      const exhaustive: never = side;
      return exhaustive;
    }
  }
}

/**
 * Candidate boxes of a label of measured `size` around `anchor`, rounded:
 * one per side at `offset`, then leader-line candidates further out (every
 * leader gap × every side). Diagonal sides put the box's near corner `offset`
 * away along 45°. Pure; give it sizes measured in an effect (or estimated from
 * the string for server-rendered SVG).
 *
 *   placeLabels(points.map((p) => ({ key: p.id, priority: p.weight, ...labelCandidates(p, sizes[p.id]) })), { bounds })
 */
export function labelCandidates(anchor: Point, size: Size, options: LabelCandidateOptions = {}): LabelCandidates {
  const { offset = 6, sides = LABEL_SIDES } = options;
  const d = toDigits(options.digits ?? 2);
  const unit = size.height > 0 ? size.height : 12;
  const gaps = options.leaderGaps ?? [offset + 1.5 * unit, offset + 3 * unit, offset + 5 * unit];
  const candidates = sides.map((side) => roundRect(boxAt(anchor, size, side, offset), d));
  const leaderSides = sides.filter((side) => side !== "center");
  const leaderCandidates: Rect[] = [];
  for (const gap of gaps) {
    for (const side of leaderSides) leaderCandidates.push(roundRect(boxAt(anchor, size, side, gap), d));
  }
  return { anchor: roundPoint(anchor, d), candidates, leaderCandidates };
}

/** One label to place. */
export interface LabelRequest<K> {
  /** Identifies the label in the result. Keep keys unique: a repeated key reports only the request placed last (all of them still block). */
  key: K;
  /** Boxes in preference order; the first that fits wins. Measured sizes are fine. */
  candidates: readonly Rect[];
  /** Further-out boxes tried only when no candidate fits; a pick from these gets a leader line. */
  leaderCandidates?: readonly Rect[];
  /** The point the label names: start of the leader line, and kept clear by `anchorClearance`. */
  anchor?: Point;
  /** Higher places first. Default 0 (NaN counts as 0); ties keep input order. */
  priority?: number;
}

/** Options of `placeLabels`. */
export interface PlaceLabelsOptions {
  /** Every placed box lies fully inside this box (the stage, viewBox or frame). */
  bounds: Rect;
  /** Boxes no label may cover: titles, controls, `navRect(...)` for the site navigator. */
  obstacles?: readonly Rect[];
  /** Minimum distance between a label and any other label, obstacle or anchor. Default 0. */
  gap?: number;
  /**
   * Half-size of a square kept clear around every other request's anchor, so
   * no label hides another label's mark (hidden labels' marks included). Default 0 (off).
   */
  anchorClearance?: number;
  /** Slide a candidate that crosses `bounds` back inside (instead of skipping it). Default false. */
  clamp?: boolean;
  /**
   * When nothing fits: "hide" (default) gives null, so the label lives only in
   * the DOM list; "overlap" takes the in-bounds box that covers the least
   * area of what is already there, flagged `overlapping`.
   */
  fallback?: "hide" | "overlap";
  /** Decimals kept in the result. Default 2. */
  digits?: number;
}

/** A line from the anchor to the nearest point of the label box, rounded: ready for `<line>`. */
export interface LabelLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** Where a label went. */
export interface LabelPlacement {
  /** The placed box, rounded: exactly the box that was tested. */
  rect: Rect;
  /** Which list the box came from. */
  source: "candidate" | "leader";
  /** Index of the box in that list (`candidates` or `leaderCandidates`). */
  candidate: number;
  /** For a `leader` pick with an `anchor`: the leader line. Otherwise null. */
  leader: LabelLine | null;
  /** True only for a `fallback: "overlap"` pick, which overlaps something. */
  overlapping: boolean;
}

interface Option {
  rect: Rect;
  source: "candidate" | "leader";
  index: number;
}

/**
 * Greedy, deterministic, collision-free label placement. Pure: no DOM, no
 * React, same input → same output, so it can run in render (estimated sizes)
 * or in an effect (measured sizes) and the result can go straight to markup.
 *
 * Requests go in priority order (ties keep input order). Each takes its
 * first candidate that lies inside `bounds` and stays `gap` clear of the
 * obstacles, of the labels placed before it and (with `anchorClearance`) of
 * the other anchors; then its first such leader candidate; then the
 * `fallback`. Boxes are rounded to `digits` before they are tested, so what
 * you render is what was checked. Cost is about requests² × candidates, fine
 * for a few hundred labels; place again only when inputs change.
 *
 * The returned Map has every key in input order: a `LabelPlacement`, or null
 * for a hidden label. Every hidden label still needs a route in the DOM
 * index (AUTHORING Pitfall 12).
 *
 *   const spots = placeLabels(requests, {
 *     bounds: { x: 0, y: 0, width: w, height: h },
 *     obstacles: [navRect("bottom-left", w, h)],
 *     gap: 4,
 *     anchorClearance: 5,
 *   });
 *   const spot = spots.get(id); // null → listed in the DOM index only
 */
export function placeLabels<K>(requests: readonly LabelRequest<K>[], options: PlaceLabelsOptions): Map<K, LabelPlacement | null> {
  const { bounds, obstacles = [], clamp = false, fallback = "hide" } = options;
  const d = toDigits(options.digits ?? 2);
  // Rounding a box can move an edge by up to one unit of the last digit; don't count that as a hit.
  const eps = 10 ** -d;
  const gap = Number.isFinite(options.gap) ? (options.gap ?? 0) : 0;
  const clearance = options.anchorClearance ?? 0;
  const anchorBoxes: Array<Rect | null> = requests.map(({ anchor }) =>
    clearance > 0 && anchor && Number.isFinite(anchor.x) && Number.isFinite(anchor.y)
      ? { x: anchor.x - clearance, y: anchor.y - clearance, width: 2 * clearance, height: 2 * clearance }
      : null,
  );

  const result = new Map<K, LabelPlacement | null>();
  for (const request of requests) result.set(request.key, null);

  const rank = (p: number | undefined) => (p === undefined || Number.isNaN(p) ? 0 : p);
  const order = requests.map((_, i) => i);
  order.sort((a, b) => {
    const pa = rank(requests[a]?.priority);
    const pb = rank(requests[b]?.priority);
    return pa > pb ? -1 : pa < pb ? 1 : a - b;
  });

  const placed: Rect[] = [];
  const prepare = (box: Rect): Rect | null => {
    if (!finiteRect(box) || box.width < 0 || box.height < 0) return null;
    let { x, y } = box;
    if (clamp) {
      x = Math.max(bounds.x, Math.min(x, bounds.x + bounds.width - box.width));
      y = Math.max(bounds.y, Math.min(y, bounds.y + bounds.height - box.height));
    }
    const rect = roundRect({ x, y, width: box.width, height: box.height }, d);
    return insideBy(rect, bounds, -eps) ? rect : null;
  };

  for (const i of order) {
    const request = requests[i];
    if (!request) continue;
    const blockers: Rect[] = [...obstacles, ...placed];
    anchorBoxes.forEach((box, j) => {
      if (box && j !== i) blockers.push(box);
    });
    const choices: Option[] = [];
    request.candidates.forEach((box, index) => {
      const rect = prepare(box);
      if (rect) choices.push({ rect, source: "candidate", index });
    });
    (request.leaderCandidates ?? []).forEach((box, index) => {
      const rect = prepare(box);
      if (rect) choices.push({ rect, source: "leader", index });
    });

    let pick = choices.find((o) => !blockers.some((b) => rectsOverlap(o.rect, b, gap - eps)));
    let overlapping = false;
    if (!pick && fallback === "overlap" && choices.length) {
      let least = Infinity;
      for (const o of choices) {
        const area = blockers.reduce((sum, b) => sum + overlapArea(o.rect, b, gap), 0);
        if (area < least) {
          least = area;
          pick = o;
        }
      }
      overlapping = true;
    }
    if (!pick) {
      result.set(request.key, null);
      continue;
    }

    placed.push(pick.rect);
    const { anchor } = request;
    const { rect } = pick;
    const leader =
      pick.source === "leader" && anchor && Number.isFinite(anchor.x) && Number.isFinite(anchor.y)
        ? {
            x1: round(anchor.x, d),
            y1: round(anchor.y, d),
            x2: round(Math.max(rect.x, Math.min(anchor.x, rect.x + rect.width)), d),
            y2: round(Math.max(rect.y, Math.min(anchor.y, rect.y + rect.height)), d),
          }
        : null;
    result.set(request.key, { rect, source: pick.source, candidate: pick.index, leader, overlapping });
  }
  return result;
}

/* ── Easing and damping ──────────────────────────────────────────────── */

/** Names of the curves in `ease`. */
export type EaseName =
  | "linear"
  | "inQuad"
  | "outQuad"
  | "inOutQuad"
  | "outCubic"
  | "inOutCubic"
  | "outQuart"
  | "inOutSine"
  | "outBack"
  | "outExpo";

/** Maps progress t in [0, 1] to eased progress. */
export type Easing = (t: number) => number;

/** Clamps t to [0, 1] and pins the endpoints, so every curve gives exactly 0 and 1. */
function curve(f: Easing): Easing {
  return (t) => (t <= 0 ? 0 : t >= 1 ? 1 : f(t));
}

const BACK = 1.70158;

/**
 * Standard easing curves (the easings.net formulas). Input is clamped to
 * [0, 1]; f(0) is exactly 0 and f(1) exactly 1. `outBack` overshoots past 1
 * (about 1.1) before settling. Output is not rounded. Picking a curve is a
 * design decision: ease-out to enter, ease-in-out to move, linear for
 * constant motion. `lerp(from, to, ease.outCubic(t))`.
 */
export const ease: Readonly<Record<EaseName, Easing>> = Object.freeze({
  linear: curve((t) => t),
  inQuad: curve((t) => t * t),
  outQuad: curve((t) => 1 - (1 - t) * (1 - t)),
  inOutQuad: curve((t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2)),
  outCubic: curve((t) => 1 - (1 - t) ** 3),
  inOutCubic: curve((t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)),
  outQuart: curve((t) => 1 - (1 - t) ** 4),
  inOutSine: curve((t) => -(Math.cos(Math.PI * t) - 1) / 2),
  outBack: curve((t) => 1 + (BACK + 1) * (t - 1) ** 3 + BACK * (t - 1) ** 2),
  outExpo: curve((t) => 1 - 2 ** (-10 * t)),
});

/**
 * Frame-rate-independent exponential approach of `current` toward `target`.
 * `smoothingMs` is the time constant τ: after τ ms about 63% of the gap is
 * closed, after 3τ about 95%, after 5τ about 99%, whatever the frame rate.
 * Call once per frame with the frame's elapsed `deltaMs`:
 *
 *   x = damp(x, targetX, 120, deltaMs)
 *
 * smoothingMs ≤ 0 or an infinite delta jumps to `target`; deltaMs ≤ 0 returns
 * `current`. It never lands exactly on `target`, so stop a loop with a
 * tolerance (`Math.abs(x - target) < 0.01`). Not rounded.
 */
export function damp(current: number, target: number, smoothingMs: number, deltaMs: number): number {
  if (!(deltaMs > 0)) return current;
  if (!(smoothingMs > 0) || deltaMs === Infinity) return target;
  return target + (current - target) * Math.exp(-deltaMs / smoothingMs);
}

/** A spring's position and velocity. `velocity` is in value units per second. */
export interface SpringState {
  value: number;
  velocity: number;
}

/** What `springStep` returns: the next state, and whether it has come to rest. */
export interface SpringStepResult extends SpringState {
  /** True once at rest: `value` is then exactly `target` and `velocity` 0. Stop the loop. */
  settled: boolean;
}

/**
 * Spring parameters (mass-spring-damper, time in seconds). Give either
 * stiffness/damping/mass, or frequency/dampingRatio, or mix them:
 * `frequency` replaces stiffness and `dampingRatio` replaces damping.
 */
export interface SpringOptions {
  /** Spring constant k (per s² at mass 1). Default 170. Higher is snappier. */
  stiffness?: number;
  /** Damping c (per s at mass 1). Default 26 (just under critical at the defaults). 0 never settles. */
  damping?: number;
  /** Mass. Default 1. */
  mass?: number;
  /** Undamped natural frequency in Hz (oscillations per second); replaces `stiffness`. */
  frequency?: number;
  /** Damping ratio ζ: 1 critical (no overshoot), < 1 bouncy, > 1 sluggish; replaces `damping`. */
  dampingRatio?: number;
  /**
   * Rest threshold in value units. Default 0.001 (use about 0.5 for pixels).
   * Settled when |value − target| ≤ tolerance and |velocity| ≤ 10 × tolerance
   * per second.
   */
  tolerance?: number;
}

function springRest(target: number): SpringStepResult {
  return { value: target, velocity: 0, settled: true };
}

/**
 * Advances a damped spring toward `target` by `deltaMs` milliseconds and
 * returns the new state (the input is not changed). It uses the exact
 * closed-form solution of the spring, not Euler steps, so it is stable for any
 * stiffness and any delta, and frame-rate independent: two 8 ms steps land
 * where one 16 ms step does. A huge delta (a tab back from the background)
 * lands on the target instead of exploding. Call it once per frame:
 *
 *   const { wake } = useFrameLoop((_, deltaMs) => {
 *     const next = springStep(springRef.current, targetRef.current, deltaMs, { frequency: 2, dampingRatio: 0.6 });
 *     springRef.current = next;
 *     elRef.current?.style.setProperty("translate", `${round(next.value, 1)}px 0`);
 *     return !next.settled; // sleep at rest; call wake() after changing the target
 *   }, { active: !reduced });
 *
 * - deltaMs ≤ 0 or NaN keeps the state (and still reports `settled`); Infinity rests at the target.
 * - A non-finite value or velocity, or stiffness/frequency/mass ≤ 0, jumps to the target, settled.
 * - A non-finite target keeps the state and reports settled, so the loop stops.
 * - Negative damping counts as 0. Not rounded: round before markup, and jump
 *   straight to the target under reduced motion.
 */
export function springStep(state: SpringState, target: number, deltaMs: number, options: SpringOptions = {}): SpringStepResult {
  const tolerance = options.tolerance !== undefined && options.tolerance >= 0 ? options.tolerance : 0.001;
  if (!Number.isFinite(target)) return { value: state.value, velocity: state.velocity, settled: true };
  if (!Number.isFinite(state.value) || !Number.isFinite(state.velocity)) return springRest(target);
  const { mass = 1, stiffness = 170, damping = 26 } = options;
  if (!(mass > 0) || !Number.isFinite(mass)) return springRest(target);
  // ω: undamped angular frequency (rad/s); a: decay rate c / 2m (1/s).
  const omega = options.frequency !== undefined ? TAU * options.frequency : Math.sqrt(stiffness / mass);
  if (!(omega > 0) || !Number.isFinite(omega)) return springRest(target);
  const decay = options.dampingRatio !== undefined ? options.dampingRatio * omega : damping / (2 * mass);
  const a = decay > 0 && Number.isFinite(decay) ? decay : 0;

  let x = state.value - target;
  let v = state.velocity;
  if (deltaMs === Infinity) return springRest(target);
  if (deltaMs > 0) {
    const t = deltaMs / 1000;
    // x(t) = c·x0 + s·(v0 + a·x0), v(t) = c·v0 − s·(ω²·x0 + a·v0), with q = ω² − a²:
    // q > 0 underdamped (cos/sin), q < 0 overdamped (cosh/sinh), q = 0 critical.
    const q = omega * omega - a * a;
    let c: number;
    let s: number;
    if (Math.abs(q) <= 1e-12 * omega * omega) {
      const e = Math.exp(-a * t);
      c = e;
      s = e * t;
    } else if (q > 0) {
      const wd = Math.sqrt(q);
      const e = Math.exp(-a * t);
      c = e * Math.cos(wd * t);
      s = (e * Math.sin(wd * t)) / wd;
    } else {
      const wd = Math.sqrt(-q);
      if (wd * t < 20) {
        const e = Math.exp(-a * t);
        c = e * Math.cosh(wd * t);
        s = (e * Math.sinh(wd * t)) / wd;
      } else {
        // cosh/sinh would overflow; the e^(−(a+wd)t) half is negligible here.
        const g = Math.exp((wd - a) * t) / 2;
        c = g;
        s = g / wd;
      }
    }
    const x0 = x;
    const v0 = v;
    x = c * x0 + s * (v0 + a * x0);
    v = c * v0 - s * (omega * omega * x0 + a * v0);
  }
  if (Math.abs(x) <= tolerance && Math.abs(v) <= 10 * tolerance) return springRest(target);
  return { value: target + x, velocity: v, settled: false };
}
