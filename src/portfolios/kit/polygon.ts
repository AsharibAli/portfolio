/**
 * Polygon and polyline maths: area, centroid, containment, convex hull,
 * simplification (Ramer–Douglas–Peucker), Chaikin smoothing, convex inset,
 * half-plane clipping (power / Voronoi cells), the spans a horizontal band
 * crosses (text set inside a shape), superellipse outlines, SVG path data and
 * a One-Euro filter for pointer input. Pure: no React, no DOM. Import by path:
 *
 *   import { lineRows, insetConvex, polygonPath } from "@/portfolios/kit/polygon";
 *
 * Conventions, everywhere in this module:
 * - Coordinates are user units (SVG/CSS pixels) with y pointing down. A point
 *   is `{ x, y }` or an `[x, y]` tuple (d3-delaunay cells, perfect-freehand
 *   outlines); results are always `{ x, y }` objects. A polygon is its vertex
 *   list, open (no repeated closing vertex; a repeated one is tolerated).
 * - Winding: `signedArea > 0` means the vertices run clockwise on screen.
 *   Helpers that build outlines (`convexHull`, `superellipse`, `insetConvex`)
 *   return that orientation.
 * - Rounding: every helper that returns coordinates rounds them to `digits`
 *   decimals (default 2, via `round` from ./geometry), so its output can go
 *   straight into markup. Pass `digits: null` for raw numbers when chaining
 *   maths (Lloyd loops, repeated clipping), and round before markup.
 *   Scalars (`signedArea`) and the One-Euro filters are unrounded frame maths.
 * - Degenerate input never throws: too few points, NaN or zero-area shapes give
 *   an empty list, `null` or 0 as documented per function.
 * - Hydration: the geometry helpers except `superellipse` use only + − × ÷ and
 *   √, which IEEE 754 rounds identically on every engine, so the same input
 *   gives the same output on the server and the client. `superellipse` uses
 *   cos, sin and pow and is rounded like `polar` (safe during render in
 *   practice). The One-Euro filters are event-time maths, never render-time.
 *
 * Sources: PNPOLY's crossing test (W. R. Franklin), Andrew's monotone chain,
 * Douglas & Peucker (1973), Chaikin (1974), Sutherland & Hodgman (1974), the
 * 1€ filter (Casiez, Roussel & Vogel, CHI 2012; reference code BSD-3, the
 * filter here is written from the paper's equations).
 */
import { round, type Point, type Rect } from "./geometry";

/* ── Types and shared plumbing ───────────────────────────────────────── */

/** A point as an object or an `[x, y]` tuple; results are always `{ x, y }`. */
export type PointLike = Point | readonly [number, number];

/** A polygon's vertices in order (open: the first vertex is not repeated at the end). */
export type Polygon = readonly PointLike[];

/** Output precision shared by the coordinate helpers. */
export interface DigitsOption {
  /** Decimals kept (integer 0–12, default 2). `null` returns raw numbers for further maths. */
  digits?: number | null;
}

function px(p: PointLike): number {
  return "x" in p ? p.x : p[0];
}

function py(p: PointLike): number {
  return "x" in p ? p.y : p[1];
}

/** Finite vertices as fresh `{ x, y }` objects, dropping a repeated closing vertex. */
function toPoints(points: readonly PointLike[], closed = true): Point[] {
  const out: Point[] = [];
  for (const p of points) {
    const x = px(p);
    const y = py(p);
    if (Number.isFinite(x) && Number.isFinite(y)) out.push({ x, y });
  }
  if (closed && out.length > 1) {
    const a = out[0];
    const b = out[out.length - 1];
    if (a.x === b.x && a.y === b.y) out.pop();
  }
  return out;
}

function out(point: Point, digits: number | null | undefined): Point {
  if (digits === null) return { x: point.x, y: point.y };
  const d = digits ?? 2;
  return { x: round(point.x, d), y: round(point.y, d) };
}

/** Rounds every point, then drops consecutive duplicates (and a closing duplicate when `closed`). */
function finish(points: readonly Point[], digits: number | null | undefined, closed: boolean): Point[] {
  const result: Point[] = [];
  for (const p of points) {
    const q = out(p, digits);
    const last = result[result.length - 1];
    if (last && last.x === q.x && last.y === q.y) continue;
    result.push(q);
  }
  if (closed && result.length > 1) {
    const a = result[0];
    const b = result[result.length - 1];
    if (a.x === b.x && a.y === b.y) result.pop();
  }
  return result;
}

function rawSignedArea(pts: readonly Point[]): number {
  const n = pts.length;
  if (n < 3) return 0;
  // Relative to the first vertex: keeps precision for shapes far from the origin.
  const ox = pts[0].x;
  const oy = pts[0].y;
  let sum = 0;
  for (let i = 1; i < n - 1; i += 1) {
    const ax = pts[i].x - ox;
    const ay = pts[i].y - oy;
    const bx = pts[i + 1].x - ox;
    const by = pts[i + 1].y - oy;
    sum += ax * by - bx * ay;
  }
  return sum / 2;
}

/* ── Measures and containment ────────────────────────────────────────── */

/**
 * The shoelace area of `polygon`, signed: positive when the vertices run
 * clockwise on screen (y down), negative counter-clockwise, 0 for fewer than
 * three finite vertices. Unrounded (square units). `Math.abs(signedArea(cell))`
 * is the area.
 *
 *   signedArea([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]) // → 100
 */
export function signedArea(polygon: Polygon): number {
  return rawSignedArea(toPoints(polygon));
}

/**
 * The area centroid of a simple polygon, rounded (`digits`, default 2). A
 * zero-area polygon (collinear points, fewer than three vertices) falls back to
 * the mean of its vertices; an empty or all-NaN input gives `null`. Holds for
 * either winding; for a self-intersecting polygon it is the signed-area
 * centroid, which may lie outside the shape.
 *
 *   centroid(cellPolygon) // → { x: 412.5, y: 230.17 }, where to put the cell's label
 */
export function centroid(polygon: Polygon, options: DigitsOption = {}): Point | null {
  const pts = toPoints(polygon);
  const n = pts.length;
  if (n === 0) return null;
  const ox = pts[0].x;
  const oy = pts[0].y;
  let a2 = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < n; i += 1) {
    const p = pts[i];
    const q = pts[(i + 1) % n];
    const x0 = p.x - ox;
    const y0 = p.y - oy;
    const x1 = q.x - ox;
    const y1 = q.y - oy;
    const cross = x0 * y1 - x1 * y0;
    a2 += cross;
    cx += (x0 + x1) * cross;
    cy += (y0 + y1) * cross;
  }
  let scale = 0;
  for (const p of pts) scale = Math.max(scale, Math.abs(p.x - ox), Math.abs(p.y - oy));
  if (n < 3 || Math.abs(a2) <= 1e-12 * scale * scale) {
    let sx = 0;
    let sy = 0;
    for (const p of pts) {
      sx += p.x;
      sy += p.y;
    }
    return out({ x: sx / n, y: sy / n }, options.digits);
  }
  return out({ x: ox + cx / (3 * a2), y: oy + cy / (3 * a2) }, options.digits);
}

/**
 * The axis-aligned bounding box of `polygon` (any point list), rounded
 * (`digits`, default 2); `null` when it has no finite vertex.
 *
 *   polygonBounds(room) // → { x: 120, y: 40, width: 310.5, height: 220 }
 */
export function polygonBounds(polygon: Polygon, options: DigitsOption = {}): Rect | null {
  const pts = toPoints(polygon, false);
  if (pts.length === 0) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of pts) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  if (options.digits === null) return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  const d = options.digits ?? 2;
  return { x: round(x0, d), y: round(y0, d), width: round(x1 - x0, d), height: round(y1 - y0, d) };
}

/**
 * True when `point` lies inside `polygon` by the even-odd rule (a ray-crossing
 * test, so concave and self-intersecting shapes work; holes need their own
 * test). Points exactly on an edge may land on either side, consistently for
 * a shared edge between two cells. Fewer than three vertices or a NaN
 * coordinate gives false. O(n) per call.
 *
 *   const picked = footprints.filter((f) => pointInPolygon(f.centre, lasso));
 */
export function pointInPolygon(point: PointLike, polygon: Polygon): boolean {
  const x = px(point);
  const y = py(point);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  const n = polygon.length;
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
    const xi = px(polygon[i]);
    const yi = py(polygon[i]);
    const xj = px(polygon[j]);
    const yj = py(polygon[j]);
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/* ── Hull, simplification, smoothing ─────────────────────────────────── */

function cross(o: Point, a: Point, b: Point): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

/**
 * The convex hull of `points` (Andrew's monotone chain, O(n log n)),
 * clockwise on screen (`signedArea > 0`), without collinear or duplicate
 * vertices, rounded (`digits`, default 2). Fewer than three distinct points
 * come back as they are (0–2 points); NaN points are skipped.
 *
 *   const hull = convexHull(cluster.map((n) => [n.x, n.y] as const));
 */
export function convexHull(points: readonly PointLike[], options: DigitsOption = {}): Point[] {
  const pts = toPoints(points, false).sort((a, b) => a.x - b.x || a.y - b.y);
  const unique: Point[] = [];
  for (const p of pts) {
    const last = unique[unique.length - 1];
    if (!last || last.x !== p.x || last.y !== p.y) unique.push(p);
  }
  if (unique.length < 3) return finish(unique, options.digits, false);
  const lower: Point[] = [];
  for (const p of unique) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Point[] = [];
  for (let i = unique.length - 1; i >= 0; i -= 1) {
    const p = unique[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  const hull = lower.concat(upper);
  if (rawSignedArea(hull) < 0) hull.reverse();
  return finish(hull, options.digits, true);
}

function segmentDistanceSq(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = p.x - (a.x + t * dx);
  const ey = p.y - (a.y + t * dy);
  return ex * ex + ey * ey;
}

/** Options of `simplify`. */
export interface SimplifyOptions extends DigitsOption {
  /** Treat the points as a closed ring (default false: an open polyline that keeps both ends). */
  closed?: boolean;
}

/**
 * Ramer–Douglas–Peucker simplification: the fewest of the input's own vertices
 * such that no dropped vertex lies farther than `tolerance` (user units) from
 * the kept line. An open polyline keeps its first and last points; a closed
 * ring keeps its first vertex and the vertex farthest from it, so a ring may
 * shrink to two points when `tolerance` exceeds its size. Rounded (`digits`,
 * default 2). Iterative (no recursion limit); O(n log n) on strokes and
 * outlines, O(n²) worst case on long periodic series (20 000 random-walk
 * points take about 15 ms).
 *
 *   const handles = simplify(lassoPoints, 6, { closed: true }); // editable handles
 *   const key = simplify(stroke, 2).slice(0, 16);              // compact line for a hash
 */
export function simplify(points: readonly PointLike[], tolerance: number, options: SimplifyOptions = {}): Point[] {
  const closed = options.closed ?? false;
  const pts = toPoints(points, closed);
  const tol = Number.isFinite(tolerance) && tolerance > 0 ? tolerance : 0;
  if (pts.length < 3) return finish(pts, options.digits, closed);
  // A closed ring is the open chain p0 … pn-1 p0, split first at the vertex
  // farthest from p0, which is always kept.
  const chain = closed ? [...pts, pts[0]] : pts;
  const last = chain.length - 1;
  const keep = new Uint8Array(chain.length);
  keep[0] = 1;
  keep[last] = 1;
  const tol2 = tol * tol;
  const stack: number[] = [];
  if (closed) {
    let far = 1;
    let farD = -1;
    for (let i = 1; i < last; i += 1) {
      const ex = chain[i].x - chain[0].x;
      const ey = chain[i].y - chain[0].y;
      const d = ex * ex + ey * ey;
      if (d > farD) {
        farD = d;
        far = i;
      }
    }
    keep[far] = 1;
    stack.push(0, far, far, last);
  } else {
    stack.push(0, last);
  }
  while (stack.length > 0) {
    const end = stack.pop() as number;
    const start = stack.pop() as number;
    let worst = -1;
    let worstD = -1;
    for (let i = start + 1; i < end; i += 1) {
      const d = segmentDistanceSq(chain[i], chain[start], chain[end]);
      if (d > worstD) {
        worstD = d;
        worst = i;
      }
    }
    if (worst !== -1 && worstD > tol2) {
      keep[worst] = 1;
      stack.push(start, worst, worst, end);
    }
  }
  const kept: Point[] = [];
  for (let i = 0; i < chain.length; i += 1) if (keep[i]) kept.push(chain[i]);
  return finish(kept, options.digits, closed);
}

/** Options of `chaikin`. */
export interface ChaikinOptions extends DigitsOption {
  /** Corner-cutting passes, 0–8 (default 2). Each pass roughly doubles the point count. */
  iterations?: number;
  /** Treat the points as a closed ring (default false: the ends stay where they are). */
  closed?: boolean;
  /** Where each corner is cut along its edges, 0–0.5 (default 0.25, Chaikin's quarter points). */
  ratio?: number;
}

/**
 * Chaikin corner cutting: each pass replaces every corner by two points at
 * `ratio` and `1 − ratio` along its edges, converging on a quadratic B-spline.
 * An open line keeps its two end points; a closed ring has no fixed points.
 * Rounded (`digits`, default 2); pass `digits: null` when smoothing every frame
 * and rounding happens later.
 *
 *   const smooth = chaikin(simplify(raw, 1.5), { iterations: 3 });
 *   <path d={polygonPath(smooth, { closed: false })} />
 */
export function chaikin(points: readonly PointLike[], options: ChaikinOptions = {}): Point[] {
  const closed = options.closed ?? false;
  const iterations = Math.min(8, Math.max(0, Math.trunc(Number.isFinite(options.iterations) ? (options.iterations as number) : 2)));
  const ratioRaw = options.ratio ?? 0.25;
  const r = Number.isFinite(ratioRaw) ? Math.min(0.5, Math.max(0, ratioRaw)) : 0.25;
  let pts = toPoints(points, closed);
  for (let pass = 0; pass < iterations && pts.length >= 3; pass += 1) {
    const n = pts.length;
    const next: Point[] = [];
    const edges = closed ? n : n - 1;
    if (!closed) next.push(pts[0]);
    for (let i = 0; i < edges; i += 1) {
      const p = pts[i];
      const q = pts[(i + 1) % n];
      const qPoint = { x: p.x + (q.x - p.x) * r, y: p.y + (q.y - p.y) * r };
      const rPoint = { x: p.x + (q.x - p.x) * (1 - r), y: p.y + (q.y - p.y) * (1 - r) };
      if (closed || i > 0) next.push(qPoint);
      if (closed || i < edges - 1) next.push(rPoint);
    }
    if (!closed) next.push(pts[n - 1]);
    pts = next;
  }
  return finish(pts, options.digits, closed);
}

/* ── Half-planes, clipping and inset ─────────────────────────────────── */

/**
 * The half-plane `a·x + b·y ≤ c`: the side of a line that clipping keeps.
 * Build one with `halfPlaneThrough` or `bisectorHalfPlane`, or directly.
 */
export interface HalfPlane {
  a: number;
  b: number;
  c: number;
}

/**
 * The half-plane bounded by the line through `point` that keeps the side
 * `normal` points away from: points `q` with `(q − point) · normal ≤ 0`.
 * `normal` need not be unit length. Unrounded coefficients.
 *
 *   clipByHalfPlane(cell, halfPlaneThrough({ x: 0, y: 300 }, { x: 0, y: 1 })) // keep y ≤ 300
 */
export function halfPlaneThrough(point: PointLike, normal: PointLike): HalfPlane {
  const nx = px(normal);
  const ny = py(normal);
  return { a: nx, b: ny, c: nx * px(point) + ny * py(point) };
}

/**
 * The half-plane of points at least as close to `site` as to `other` in power
 * distance `|q − s|² − w`: the Voronoi bisector when both weights are 0 (the
 * default), the power-diagram (Laguerre) boundary otherwise; a weight is a
 * squared radius in square user units, and a larger weight grows the site's
 * cell. Clip a container by every other site's bisector to get one cell:
 *
 *   let cell: Point[] = lobe;
 *   for (const o of sites) if (o !== s) cell = clipByHalfPlane(cell, bisectorHalfPlane(s, o, s.w, o.w), { digits: null });
 */
export function bisectorHalfPlane(site: PointLike, other: PointLike, siteWeight = 0, otherWeight = 0): HalfPlane {
  const sx = px(site);
  const sy = py(site);
  const ox = px(other);
  const oy = py(other);
  return {
    a: 2 * (ox - sx),
    b: 2 * (oy - sy),
    c: ox * ox + oy * oy - (sx * sx + sy * sy) - otherWeight + siteWeight,
  };
}

function clipRaw(pts: readonly Point[], plane: HalfPlane): Point[] {
  const n = pts.length;
  const result: Point[] = [];
  if (n === 0) return result;
  const { a, b, c } = plane;
  let prev = pts[n - 1];
  let fPrev = a * prev.x + b * prev.y - c;
  for (let i = 0; i < n; i += 1) {
    const cur = pts[i];
    const fCur = a * cur.x + b * cur.y - c;
    const curIn = fCur <= 0;
    const prevIn = fPrev <= 0;
    if (curIn !== prevIn) {
      const t = fPrev / (fPrev - fCur);
      result.push({ x: prev.x + (cur.x - prev.x) * t, y: prev.y + (cur.y - prev.y) * t });
    }
    if (curIn) result.push(cur);
    prev = cur;
    fPrev = fCur;
  }
  return result;
}

/**
 * The part of `polygon` inside the half-plane `a·x + b·y ≤ c`
 * (Sutherland–Hodgman against one line). Exact for convex input, which is
 * what power and Voronoi cells are; a concave polygon cut into several pieces
 * comes back joined by zero-width bridges along the line. Keeps the input's
 * winding. Rounded (`digits`, default 2); pass `digits: null` inside loops
 * that clip repeatedly. Empty (`[]`) when less than three distinct vertices
 * remain or a coefficient is NaN.
 *
 *   const right = clipByHalfPlane(slide, { a: -1, b: 0, c: -720 }); // keep x ≥ 720
 */
export function clipByHalfPlane(polygon: Polygon, plane: HalfPlane, options: DigitsOption = {}): Point[] {
  if (!Number.isFinite(plane.a) || !Number.isFinite(plane.b) || !Number.isFinite(plane.c)) return [];
  const clipped = clipRaw(toPoints(polygon), plane);
  const result = finish(clipped, options.digits, true);
  return result.length >= 3 ? result : [];
}

/** Drops duplicate and collinear vertices (raw maths; used before offsetting edges). */
function cleanRing(pts: readonly Point[]): Point[] {
  let ring = pts.filter((p, i) => {
    const q = pts[(i + 1) % pts.length];
    return pts.length < 2 || p.x !== q.x || p.y !== q.y;
  });
  let changed = true;
  while (changed && ring.length >= 3) {
    changed = false;
    const n = ring.length;
    let scale = 0;
    for (const p of ring) scale = Math.max(scale, Math.abs(p.x), Math.abs(p.y), 1);
    const eps = 1e-12 * scale * scale;
    for (let i = 0; i < n; i += 1) {
      const prev = ring[(i + n - 1) % n];
      const cur = ring[i];
      const next = ring[(i + 1) % n];
      if (Math.abs(cross(prev, cur, next)) <= eps) {
        ring = ring.filter((_, j) => j !== i);
        changed = true;
        break;
      }
    }
  }
  return ring;
}

/**
 * `polygon` moved `distance` user units inward along every edge: the exact
 * offset of a convex polygon (each edge's half-plane shifted inward, then
 * intersected, so edges that vanish drop out and a polygon thinner than twice
 * `distance` gives `[]`). A negative distance grows it outward with mitred
 * corners (sharp corners grow long points). Either winding is accepted; the
 * result runs clockwise on screen, rounded (`digits`, default 2). For a
 * concave polygon the result is the intersection of its shifted edge
 * half-planes, which loses the concave part: inset convex pieces instead.
 *
 *   const street = insetConvex(voronoiCell, 3);       // a 6 px street between blocks
 *   const room = insetConvex(counter, 8);              // keep type 8 px off the strokes
 */
export function insetConvex(polygon: Polygon, distance: number, options: DigitsOption = {}): Point[] {
  let pts = cleanRing(toPoints(polygon));
  if (pts.length < 3 || !Number.isFinite(distance)) return [];
  if (rawSignedArea(pts) < 0) pts = pts.slice().reverse();
  const n = pts.length;
  if (distance === 0) return finish(pts, options.digits, true);
  if (distance > 0) {
    let ring: Point[] = pts;
    for (let i = 0; i < n && ring.length >= 3; i += 1) {
      const p = pts[i];
      const q = pts[(i + 1) % n];
      const dx = q.x - p.x;
      const dy = q.y - p.y;
      const len = Math.sqrt(dx * dx + dy * dy);
      // Clockwise on screen: the interior lies along (-dy, dx).
      const nx = -dy / len;
      const ny = dx / len;
      ring = clipRaw(ring, { a: -nx, b: -ny, c: -(nx * p.x + ny * p.y) - distance });
    }
    const result = finish(ring, options.digits, true);
    return result.length >= 3 && Math.abs(rawSignedArea(result)) > 0 ? result : [];
  }
  // Outset: intersect consecutive edges' offset lines (mitre joins).
  const lines = pts.map((p, i) => {
    const q = pts[(i + 1) % n];
    const len = Math.sqrt((q.x - p.x) * (q.x - p.x) + (q.y - p.y) * (q.y - p.y));
    const nx = -(q.y - p.y) / len;
    const ny = (q.x - p.x) / len;
    // Shift outward (against the interior normal) by |distance|.
    return { p: { x: p.x + nx * distance, y: p.y + ny * distance }, d: { x: q.x - p.x, y: q.y - p.y } };
  });
  const grown: Point[] = [];
  for (let i = 0; i < n; i += 1) {
    const l1 = lines[(i + n - 1) % n];
    const l2 = lines[i];
    const denom = l1.d.x * l2.d.y - l1.d.y * l2.d.x;
    if (Math.abs(denom) < 1e-12) {
      grown.push(l2.p);
      continue;
    }
    const t = ((l2.p.x - l1.p.x) * l2.d.y - (l2.p.y - l1.p.y) * l2.d.x) / denom;
    grown.push({ x: l1.p.x + l1.d.x * t, y: l1.p.y + l1.d.y * t });
  }
  return finish(grown, options.digits, true);
}

/* ── Horizontal spans (text set inside a shape) ──────────────────────── */

/** A horizontal run inside a shape: it starts at `x` and is `width` user units wide. */
export interface LineSpan {
  x: number;
  width: number;
}

/** Options of `lineSpans` and `lineRows`. */
export interface LineSpanOptions extends DigitsOption {
  /** Kept clear inside each end of every span, in user units (default 0). */
  padding?: number;
  /** Spans narrower than this after padding are dropped (default 0: only empty spans go). */
  minWidth?: number;
}

type Interval = [number, number];

function edgeXAt(a: Point, b: Point, y: number): number {
  if (a.y === b.y) return a.x;
  return a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y);
}

/** Even-odd spans where the single line `y` lies inside the polygon. */
function spansAtY(pts: readonly Point[], y: number): Interval[] {
  const xs: number[] = [];
  const n = pts.length;
  for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
    const a = pts[j];
    const b = pts[i];
    if (a.y > y !== b.y > y) xs.push(edgeXAt(a, b, y));
  }
  xs.sort((p, q) => p - q);
  const spans: Interval[] = [];
  for (let k = 0; k + 1 < xs.length; k += 2) if (xs[k + 1] > xs[k]) spans.push([xs[k], xs[k + 1]]);
  return spans;
}

/** Spans valid for the whole slab ya < yb, which no vertex lies strictly inside. */
function spansInSlab(pts: readonly Point[], ya: number, yb: number): Interval[] {
  const ym = (ya + yb) / 2;
  const crossings: { m: number; a: number; b: number }[] = [];
  const n = pts.length;
  for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
    const p = pts[j];
    const q = pts[i];
    if (p.y > ym !== q.y > ym) crossings.push({ m: edgeXAt(p, q, ym), a: edgeXAt(p, q, ya), b: edgeXAt(p, q, yb) });
  }
  crossings.sort((u, v) => u.m - v.m);
  const spans: Interval[] = [];
  for (let k = 0; k + 1 < crossings.length; k += 2) {
    const left = crossings[k];
    const right = crossings[k + 1];
    // Edges are straight inside the slab, so each side's extreme is at a slab end.
    const lo = Math.max(left.a, left.b);
    const hi = Math.min(right.a, right.b);
    if (hi > lo) spans.push([lo, hi]);
  }
  return spans;
}

function intersectIntervals(a: readonly Interval[], b: readonly Interval[]): Interval[] {
  const result: Interval[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const lo = Math.max(a[i][0], b[j][0]);
    const hi = Math.min(a[i][1], b[j][1]);
    if (hi > lo) result.push([lo, hi]);
    if (a[i][1] < b[j][1]) i += 1;
    else j += 1;
  }
  return result;
}

function bandSpans(pts: readonly Point[], top: number, bottom: number): Interval[] {
  if (top === bottom) return spansAtY(pts, top);
  const events = [top, bottom];
  for (const p of pts) if (p.y > top && p.y < bottom) events.push(p.y);
  events.sort((p, q) => p - q);
  let acc: Interval[] | null = null;
  for (let k = 0; k + 1 < events.length; k += 1) {
    const ya = events[k];
    const yb = events[k + 1];
    if (yb <= ya) continue;
    const slab = spansInSlab(pts, ya, yb);
    acc = acc === null ? slab : intersectIntervals(acc, slab);
    if (acc.length === 0) return acc;
  }
  return acc ?? [];
}

function toLineSpans(intervals: readonly Interval[], options: LineSpanOptions): LineSpan[] {
  const pad = Number.isFinite(options.padding) ? Math.max(0, options.padding as number) : 0;
  const minWidth = Number.isFinite(options.minWidth) ? Math.max(0, options.minWidth as number) : 0;
  const digits = options.digits;
  const spans: LineSpan[] = [];
  for (const [lo0, hi0] of intervals) {
    const lo = lo0 + pad;
    const hi = hi0 - pad;
    if (hi - lo <= 0 || hi - lo < minWidth) continue;
    if (digits === null) {
      spans.push({ x: lo, width: hi - lo });
      continue;
    }
    const d = digits ?? 2;
    const x = round(lo, d);
    const width = round(round(hi, d) - x, d);
    if (width > 0 && width >= minWidth) spans.push({ x, width });
  }
  return spans;
}

/**
 * The horizontal runs where the band from `top` to `bottom` (y, user units)
 * lies entirely inside `polygon`, left to right: the room a line of type set
 * in that band has. Exact for any simple polygon, concave ones included (a
 * notch splits the band into several spans); even-odd rule for
 * self-intersecting outlines. `bottom` defaults to `top` (a single line).
 * `padding` trims each span's ends, `minWidth` drops slivers. Rounded so that
 * `x + width` is the rounded right edge (`digits`, default 2).
 *
 *   const [first] = lineSpans(insetRoom, baseline - ascent, baseline + descent, { padding: 4 });
 *   if (first) layoutNextLine(prepared, cursor, first.width); // then position at first.x
 */
export function lineSpans(polygon: Polygon, top: number, bottom = top, options: LineSpanOptions = {}): LineSpan[] {
  const pts = toPoints(polygon);
  if (pts.length < 3 || !Number.isFinite(top) || !Number.isFinite(bottom)) return [];
  const t = Math.min(top, bottom);
  const b = Math.max(top, bottom);
  return toLineSpans(bandSpans(pts, t, b), options);
}

/** One line slot from `lineRows`: the band from `top` to `top + height` and its spans. */
export interface LineRow {
  top: number;
  height: number;
  spans: LineSpan[];
}

/** Options of `lineRows`. */
export interface LineRowOptions extends LineSpanOptions {
  /** First row's top (default: the polygon's top). */
  top?: number;
  /** No row extends below this (default: the polygon's bottom). */
  bottom?: number;
  /** At most this many rows (default 2000). */
  maxRows?: number;
}

/**
 * Stacks rows of `lineHeight` from the polygon's top (or `options.top`) down
 * to its bottom (or `options.bottom`) and returns every row with the spans
 * where the whole row fits inside the shape (see `lineSpans`). Rows that the
 * shape pinches shut are kept with `spans: []`, so row indices stay aligned
 * with baselines. Rounded (`digits`, default 2); `[]` for an empty polygon or
 * a non-positive line height.
 *
 *   for (const row of lineRows(insetConvex(room, 6), 22, { minWidth: 40 }))
 *     for (const span of row.spans) setLine(row.top, span.x, span.width);
 */
export function lineRows(polygon: Polygon, lineHeight: number, options: LineRowOptions = {}): LineRow[] {
  const pts = toPoints(polygon);
  if (pts.length < 3 || !Number.isFinite(lineHeight) || lineHeight <= 0) return [];
  const bounds = polygonBounds(pts, { digits: null });
  if (!bounds) return [];
  const top = Number.isFinite(options.top) ? (options.top as number) : bounds.y;
  const bottom = Number.isFinite(options.bottom) ? (options.bottom as number) : bounds.y + bounds.height;
  const maxRows = Number.isFinite(options.maxRows) ? Math.max(0, Math.trunc(options.maxRows as number)) : 2000;
  const digits = options.digits;
  const rows: LineRow[] = [];
  for (let k = 0; k < maxRows; k += 1) {
    const y0 = top + k * lineHeight;
    const y1 = y0 + lineHeight;
    if (y1 > bottom + 1e-9) break;
    const spans = toLineSpans(bandSpans(pts, y0, y1), options);
    rows.push({
      top: digits === null ? y0 : round(y0, digits ?? 2),
      height: digits === null ? lineHeight : round(lineHeight, digits ?? 2),
      spans,
    });
  }
  return rows;
}

/* ── Outlines and path data ──────────────────────────────────────────── */

/** Options of `superellipse`. */
export interface SuperellipseOptions extends DigitsOption {
  /** Vertices around the outline, 8–1024 (default 64). */
  segments?: number;
}

/**
 * The outline of the superellipse `|x/a|ⁿ + |y/b|ⁿ = 1` inscribed in `rect`
 * (a = width / 2, b = height / 2), as `segments` vertices starting at the
 * right-hand midpoint and running clockwise on screen. `exponent` n: 2 is the
 * ellipse, 4–5 a squircle, large values approach the rectangle, 1 is the
 * diamond; the outline is convex for n ≥ 1 and pinched (a star) below 1.
 * Vertices gather where the curvature is (the corners at large n). Rounded
 * (`digits`, default 2). `[]` for a non-positive or NaN size or exponent.
 *
 *   const lobe = superellipse({ x: 40, y: 60, width: 320, height: 220 }, 3.2);
 *   <path d={polygonPath(lobe)} />
 */
export function superellipse(rect: Rect, exponent: number, options: SuperellipseOptions = {}): Point[] {
  const { x, y, width, height } = rect;
  if (![x, y, width, height, exponent].every(Number.isFinite) || width <= 0 || height <= 0 || exponent <= 0) return [];
  const segRaw = options.segments ?? 64;
  const segments = Math.min(1024, Math.max(8, Math.round(Number.isFinite(segRaw) ? segRaw : 64)));
  const a = width / 2;
  const b = height / 2;
  const cx = x + a;
  const cy = y + b;
  const e = 2 / exponent;
  const pts: Point[] = [];
  for (let k = 0; k < segments; k += 1) {
    const t = (k / segments) * Math.PI * 2;
    const c = Math.cos(t);
    const s = Math.sin(t);
    pts.push({ x: cx + a * Math.sign(c) * Math.abs(c) ** e, y: cy + b * Math.sign(s) * Math.abs(s) ** e });
  }
  return finish(pts, options.digits, true);
}

/** Options of `polygonPath`. */
export interface PolygonPathOptions {
  /** End with `Z` (default true). Pass false for an open polyline. */
  closed?: boolean;
  /** Decimals printed (integer 0–12, default 2). */
  digits?: number;
}

/**
 * SVG path data for a polygon or polyline: `M x y L x y … Z`, every number
 * rounded (`digits`, default 2), NaN points skipped. `""` for no points.
 *
 *   <path d={polygonPath(cell)} />
 *   <path d={polygonPath(line.points, { closed: line.closed })} fill="none" />
 */
export function polygonPath(points: readonly PointLike[], options: PolygonPathOptions = {}): string {
  const closed = options.closed ?? true;
  const d = options.digits ?? 2;
  const pts = toPoints(points, closed);
  if (pts.length === 0) return "";
  let path = "";
  for (let i = 0; i < pts.length; i += 1) {
    path += `${i === 0 ? "M" : " L"} ${round(pts[i].x, d)} ${round(pts[i].y, d)}`;
  }
  return closed && pts.length > 1 ? `${path} Z` : path;
}

/* ── One-Euro filter (pointer smoothing) ─────────────────────────────── */

/** Tuning of the One-Euro filters. Frequencies are in Hz, timestamps in ms. */
export interface OneEuroOptions {
  /**
   * Cutoff at rest, Hz (default 1). Lower removes more jitter when the pointer is
   * slow or still, at the cost of lag.
   */
  minCutoff?: number;
  /**
   * How fast the cutoff rises with speed (default 0.007, a starting point for
   * CSS-pixel input). Raise it until fast strokes stop lagging.
   */
  beta?: number;
  /** Cutoff for the speed estimate, Hz (default 1). Rarely needs changing. */
  derivativeCutoff?: number;
  /** Sample rate assumed for the first step and for repeated timestamps, Hz (default 60). */
  fallbackRate?: number;
}

/** A scalar One-Euro filter (see `createOneEuroFilter`). */
export interface OneEuroFilter {
  /** Feeds a sample taken at `timeMs` (e.g. `event.timeStamp`) and returns the smoothed value. */
  filter(value: number, timeMs: number): number;
  /** Forgets the history: the next sample passes through unchanged (call on pointerdown). */
  reset(): void;
}

/** A 2D One-Euro filter for pointer positions (see `createPointFilter`). */
export interface PointFilter {
  /** Feeds a position sampled at `timeMs` and returns the smoothed position (unrounded). */
  filter(point: PointLike, timeMs: number): Point;
  /** Forgets the history: the next sample passes through unchanged (call on pointerdown). */
  reset(): void;
}

interface EuroConfig {
  minCutoff: number;
  beta: number;
  dCutoff: number;
  fallbackDt: number;
}

function euroConfig(options: OneEuroOptions): EuroConfig {
  const pos = (v: number | undefined, d: number): number => (v !== undefined && Number.isFinite(v) && v > 0 ? v : d);
  const beta = options.beta !== undefined && Number.isFinite(options.beta) && options.beta >= 0 ? options.beta : 0.007;
  return {
    minCutoff: pos(options.minCutoff, 1),
    beta,
    dCutoff: pos(options.derivativeCutoff, 1),
    fallbackDt: 1 / pos(options.fallbackRate, 60),
  };
}

/** Smoothing factor of a first-order low-pass at `cutoff` Hz over `dt` seconds. */
function alpha(cutoff: number, dt: number): number {
  const tau = 1 / (2 * Math.PI * cutoff);
  return 1 / (1 + tau / dt);
}

/** Seconds since the previous sample; the last good step (or the fallback) when time does not advance. */
function stepSeconds(state: { lastTime: number | null; lastDt: number }, timeMs: number, fallbackDt: number): number {
  let dt = state.lastDt > 0 ? state.lastDt : fallbackDt;
  if (state.lastTime !== null && Number.isFinite(timeMs) && timeMs > state.lastTime) dt = (timeMs - state.lastTime) / 1000;
  if (Number.isFinite(timeMs) && (state.lastTime === null || timeMs > state.lastTime)) state.lastTime = timeMs;
  state.lastDt = dt;
  return dt;
}

/**
 * A 1€ filter for one noisy value (Casiez, Roussel & Vogel 2012): a low-pass
 * whose cutoff rises with speed, so slow motion is steady and fast motion stays
 * responsive. Timestamps are milliseconds (`PointerEvent.timeStamp`); repeated
 * or missing timestamps reuse the last step. Unrounded: round before markup.
 * Pure state, no timers: create it in a ref or effect, `reset()` per gesture.
 *
 *   const f = createOneEuroFilter({ minCutoff: 1.5, beta: 0.01 });
 *   const smoothed = f.filter(rawAngle, event.timeStamp);
 */
export function createOneEuroFilter(options: OneEuroOptions = {}): OneEuroFilter {
  const cfg = euroConfig(options);
  const time = { lastTime: null as number | null, lastDt: 0 };
  let x: number | null = null;
  let dx = 0;
  return {
    filter(value, timeMs) {
      if (!Number.isFinite(value)) return x ?? value;
      const dt = stepSeconds(time, timeMs, cfg.fallbackDt);
      if (x === null) {
        x = value;
        dx = 0;
        return value;
      }
      const rawDx = (value - x) / dt;
      dx += alpha(cfg.dCutoff, dt) * (rawDx - dx);
      const cutoff = cfg.minCutoff + cfg.beta * Math.abs(dx);
      x += alpha(cutoff, dt) * (value - x);
      return x;
    },
    reset() {
      x = null;
      dx = 0;
      time.lastTime = null;
      time.lastDt = 0;
    },
  };
}

/**
 * The 1€ filter for pointer positions. Both axes share one cutoff driven by the
 * speed's magnitude (px/s), so a diagonal stroke is smoothed like a horizontal
 * one. Timestamps in ms; unrounded output (round before markup). Feed every
 * coalesced sample (`event.getCoalescedEvents()`) with its own timestamp, and
 * `reset()` on pointerdown so a new stroke does not start from the old one.
 *
 *   const smoother = createPointFilter();            // once, e.g. in a ref set in an effect
 *   onPointerMove: for (const e of ev.getCoalescedEvents()) push(smoother.filter({ x: e.clientX, y: e.clientY }, e.timeStamp));
 */
export function createPointFilter(options: OneEuroOptions = {}): PointFilter {
  const cfg = euroConfig(options);
  const time = { lastTime: null as number | null, lastDt: 0 };
  let p: Point | null = null;
  let vx = 0;
  let vy = 0;
  return {
    filter(point, timeMs) {
      const x = px(point);
      const y = py(point);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return p ? { x: p.x, y: p.y } : { x, y };
      const dt = stepSeconds(time, timeMs, cfg.fallbackDt);
      if (p === null) {
        p = { x, y };
        vx = 0;
        vy = 0;
        return { x, y };
      }
      const ad = alpha(cfg.dCutoff, dt);
      vx += ad * ((x - p.x) / dt - vx);
      vy += ad * ((y - p.y) / dt - vy);
      const cutoff = cfg.minCutoff + cfg.beta * Math.hypot(vx, vy);
      const a = alpha(cutoff, dt);
      p = { x: p.x + a * (x - p.x), y: p.y + a * (y - p.y) };
      return { x: p.x, y: p.y };
    },
    reset() {
      p = null;
      vx = 0;
      vy = 0;
      time.lastTime = null;
      time.lastDt = 0;
    },
  };
}
