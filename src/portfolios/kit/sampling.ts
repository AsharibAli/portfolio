/**
 * Point sampling and scalar fields: seeded Poisson-disc (blue-noise) points in
 * a rectangle or polygon, a Gaussian kernel-density grid, and marching-squares
 * isolines joined into polylines. Pure: no React, no DOM. Import by path:
 *
 *   import { poissonDisc, kernelDensityGrid, marchingSquares } from "@/portfolios/kit/sampling";
 *
 * Coordinates are user units with y down, as in ./polygon (points in, `{ x, y }`
 * out). Point and line outputs are rounded to `digits` decimals (default 2;
 * `digits: null` keeps raw numbers); grid values are unrounded data.
 *
 * Hydration: `poissonDisc` is bit-for-bit identical on every engine (seeded
 * `createRng`, only + − × ÷ and √, which IEEE 754 rounds exactly; its candidate
 * directions come from a table rounded to 6 decimals), so it is safe to call
 * during render. `kernelDensityGrid` uses `Math.exp`, whose last bit may differ
 * between engines; the rounded contours it feeds only differ if a value lands
 * exactly on a rounding boundary. Compute fields at module scope or in a memo
 * with fixed inputs, as with any trig-derived markup.
 *
 * Sources: Bridson, "Fast Poisson Disk Sampling in Arbitrary Dimensions"
 * (SIGGRAPH 2007 sketch) with M. Roberts' 2019 refinement (candidates on the
 * r-circle at evenly spaced angles, as in kchapelier/fast-2d-poisson-disk-
 * sampling, MIT; written from the descriptions); marching squares with the
 * asymptotic-decider-style centre test for saddles, joined by grid-edge keys
 * (d3-contour, ISC, joins fragments by start/end in the same spirit).
 */
import { round, type Point, type Rect } from "./geometry";
import { polygonBounds, type PointLike, type Polygon } from "./polygon";
import { createRng, type Rng } from "./utils";

/* ── Poisson-disc sampling ───────────────────────────────────────────── */

/** Where `poissonDisc` places points: an axis-aligned rect or a simple polygon. */
export type SampleRegion = Rect | Polygon;

/** Options of `poissonDisc`. */
export interface PoissonDiscOptions {
  /**
   * Directions tried around each active point before it retires, 1–200 (default
   * 20). Fewer is faster and slightly sparser (10: about 7% fewer points, twice
   * as fast); 30 packs about 3% more points for 1.6× the time.
   */
  tries?: number;
  /** Stop after this many points (default 50 000). */
  maxPoints?: number;
  /** The first point, when it lies inside the region (default: a seeded random one). */
  start?: PointLike;
  /** Decimals kept (integer 0–12, default 2); `null` for raw numbers. */
  digits?: number | null;
}

const DIRECTIONS = 360;
let directionTable: Float64Array | null = null;

/** Unit directions every degree, rounded to 6 decimals so every engine reads the same table. */
function directions(): Float64Array {
  if (directionTable) return directionTable;
  const table = new Float64Array(DIRECTIONS * 2);
  for (let i = 0; i < DIRECTIONS; i += 1) {
    const a = (i / DIRECTIONS) * Math.PI * 2;
    table[i * 2] = round(Math.cos(a), 6);
    table[i * 2 + 1] = round(Math.sin(a), 6);
  }
  directionTable = table;
  return table;
}

/**
 * The 5 × 5 cells around a cell minus its four corners (the cells that can hold a
 * point closer than r when cells are r/√2 wide), as dx, dy pairs, nearest first.
 */
const NEIGHBOURS = Int8Array.from([
  0, 0, 1, 0, -1, 0, 0, 1, 0, -1, 1, 1, -1, 1, 1, -1, -1, -1,
  2, 0, -2, 0, 0, 2, 0, -2, 2, 1, 2, -1, -2, 1, -2, -1, 1, 2, -1, 2, 1, -2, -1, -2,
]);

/** `null` stays raw; anything else becomes an integer 0–12 (default 2), as `round` reads it. */
function digitsOf(digits: number | null | undefined): number | null {
  if (digits === null) return null;
  if (digits === undefined || !Number.isFinite(digits)) return 2;
  return Math.min(12, Math.max(0, Math.trunc(digits)));
}

function isRect(region: SampleRegion): region is Rect {
  return !Array.isArray(region);
}

function coord(p: PointLike, axis: 0 | 1): number {
  if ("x" in p) return axis === 0 ? p.x : p.y;
  return p[axis];
}

/**
 * Seeded Poisson-disc ("blue noise") points filling `region`, no two closer
 * than `radius` user units: Bridson's grid-accelerated algorithm with Roberts'
 * tighter candidate ring, then seeded darts to fill pockets the growth front
 * could not reach (concave polygons, narrow necks). `region` is a `Rect` or a
 * simple polygon (even-odd rule). The same `seed` (number, string, or an `Rng`
 * from `createRng`, which it advances) gives the same points on the server and
 * the client. Points are in generation order, rounded (`digits`, default 2)
 * and still at least `radius` apart after rounding; they lie inside the region
 * up to the rounding (half a unit of the last decimal: a rect's right and
 * bottom edges are inclusive, a polygon edge may be crossed by 0.005). `[]` for a
 * non-positive radius or an empty region; throws a RangeError past 16 million
 * grid cells (a radius far too small for the region). Cost is linear in the
 * points: a 1440 × 900 rect at radius 12 gives about 7 800 points in 3–7 ms
 * (Node 24, warm); a 1 600-point polygon fill takes 1–4 ms.
 *
 *   const spread = poissonDisc({ x: 0, y: 0, width: 1440, height: 900 }, 12, "projects");
 *   const dots = poissonDisc(pebble, 7, createRng(hashString(field.id)));
 */
export function poissonDisc(region: SampleRegion, radius: number, seed: number | string | Rng, options: PoissonDiscOptions = {}): Point[] {
  if (!Number.isFinite(radius) || radius <= 0) return [];
  const digits = digitsOf(options.digits);
  const tries = Math.max(1, Math.min(200, Math.round(Number.isFinite(options.tries) ? (options.tries as number) : 20)));
  const maxPoints = Math.max(0, Math.trunc(Number.isFinite(options.maxPoints) ? (options.maxPoints as number) : 50_000));
  const rng: Rng = typeof seed === "object" ? seed : createRng(seed);

  // Region bounds and containment.
  let x0: number;
  let y0: number;
  let x1: number;
  let y1: number;
  let polyX: Float64Array | null = null;
  let polyY: Float64Array | null = null;
  if (isRect(region)) {
    const { x, y, width, height } = region;
    if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return [];
    x0 = Math.min(x, x + width);
    y0 = Math.min(y, y + height);
    x1 = Math.max(x, x + width);
    y1 = Math.max(y, y + height);
  } else {
    const finite = region.filter((p) => Number.isFinite(coord(p, 0)) && Number.isFinite(coord(p, 1)));
    const bounds = polygonBounds(finite, { digits: null });
    if (!bounds || finite.length < 3 || bounds.width <= 0 || bounds.height <= 0) return [];
    x0 = bounds.x;
    y0 = bounds.y;
    x1 = bounds.x + bounds.width;
    y1 = bounds.y + bounds.height;
    polyX = Float64Array.from(finite, (p) => coord(p, 0));
    polyY = Float64Array.from(finite, (p) => coord(p, 1));
  }
  // Sample at a radius padded by the rounding error so rounded points keep `radius`.
  let scale = 1; // 10^digits by multiplication: exact, unlike pow on some engines
  for (let d = 0; digits !== null && d < digits; d += 1) scale *= 10;
  const guard = digits === null ? 0 : 1.5 / scale;
  const r = radius + guard;
  const r2 = r * r;
  const step = r * (1 + 1e-5); // candidates just outside the parent's disc
  const cell = r * Math.SQRT1_2;
  const cols = Math.max(1, Math.ceil((x1 - x0) / cell));
  const rows = Math.max(1, Math.ceil((y1 - y0) / cell));
  if (cols * rows > 16_000_000) throw new RangeError(`poissonDisc: radius ${radius} is too small for the region (${cols}×${rows} cells)`);
  const capacity = Math.min(maxPoints, cols * rows); // at most one point per cell
  const grid = new Int32Array(cols * rows); // point index + 1, 0 = empty
  const xs = new Float64Array(capacity);
  const ys = new Float64Array(capacity);
  const angle = new Float64Array(capacity); // next direction (table units) each active point tries
  const tried = new Int32Array(capacity);
  const active = new Int32Array(capacity);
  let count = 0;
  let activeCount = 0;

  // Polygon edges bucketed by grid row: the crossing test only visits edges that span the row.
  const rowEdges: number[][] = [];
  if (polyX !== null && polyY !== null) {
    for (let row = 0; row < rows; row += 1) rowEdges.push([]);
    const n = polyX.length;
    for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
      const lo = Math.max(0, Math.floor((Math.min(polyY[i], polyY[j]) - y0) / cell));
      const hi = Math.min(rows - 1, Math.floor((Math.max(polyY[i], polyY[j]) - y0) / cell));
      for (let row = lo; row <= hi; row += 1) rowEdges[row].push(i, j);
    }
  }

  /** Adds (x, y) when it is inside the region and at least r from every point; true when added. */
  const accept = (x: number, y: number): boolean => {
    if (!(x >= x0 && x < x1 && y >= y0 && y < y1) || count >= capacity) return false;
    const cx = Math.min(cols - 1, Math.floor((x - x0) / cell));
    const cy = Math.min(rows - 1, Math.floor((y - y0) / cell));
    if (grid[cy * cols + cx] !== 0) return false;
    if (polyX !== null && polyY !== null) {
      const edges = rowEdges[cy];
      let inside = false;
      for (let e = 0; e < edges.length; e += 2) {
        const i = edges[e];
        const j = edges[e + 1];
        const yi = polyY[i];
        const yj = polyY[j];
        if (yi > y !== yj > y && x < ((polyX[j] - polyX[i]) * (y - yi)) / (yj - yi) + polyX[i]) inside = !inside;
      }
      if (!inside) return false;
    }
    // Nearest cells first: most rejections come from the parent's neighbourhood.
    for (let o = 0; o < NEIGHBOURS.length; o += 2) {
      const nx = cx + NEIGHBOURS[o];
      const ny = cy + NEIGHBOURS[o + 1];
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
      const k = grid[ny * cols + nx];
      if (k === 0) continue;
      const ex = xs[k - 1] - x;
      const ey = ys[k - 1] - y;
      if (ex * ex + ey * ey < r2) return false;
    }
    xs[count] = x;
    ys[count] = y;
    angle[count] = rng.next() * DIRECTIONS;
    tried[count] = 0;
    grid[cy * cols + cx] = count + 1;
    active[activeCount] = count;
    activeCount += 1;
    count += 1;
    return true;
  };

  if (options.start && maxPoints > 0) accept(coord(options.start, 0), coord(options.start, 1));
  const table = directions();
  const spread = DIRECTIONS / tries;
  // After a success the next try skips the 60° arc the new point now blocks (Roberts / kchapelier).
  const skip = DIRECTIONS / 6;
  const skipTries = Math.ceil(skip / spread);
  while (count < capacity) {
    if (activeCount === 0) {
      // Darts: seed the first point, then any pocket the front never reached.
      const darts = count === 0 ? 256 : 2 * tries;
      let hit = false;
      for (let d = 0; d < darts && !hit; d += 1) hit = accept(x0 + (x1 - x0) * rng.next(), y0 + (y1 - y0) * rng.next());
      if (!hit) break;
      continue;
    }
    const slot = Math.floor(rng.next() * activeCount);
    const parent = active[slot];
    const px = xs[parent];
    const py = ys[parent];
    let a = angle[parent];
    let placed = false;
    let t = tried[parent];
    for (; t < tries; t += 1) {
      const i = Math.floor(a) % DIRECTIONS;
      if (accept(px + table[i * 2] * step, py + table[i * 2 + 1] * step)) {
        placed = true;
        break;
      }
      a += spread;
    }
    if (placed) {
      angle[parent] = a + skip + rng.next() * spread;
      tried[parent] = t + skipTries;
    } else {
      activeCount -= 1;
      active[slot] = active[activeCount];
    }
  }

  const points: Point[] = new Array(count);
  for (let i = 0; i < count; i += 1) {
    points[i] = digits === null ? { x: xs[i], y: ys[i] } : { x: round(xs[i], digits), y: round(ys[i], digits) };
  }
  return points;
}

/* ── Scalar grids ────────────────────────────────────────────────────── */

/**
 * Values sampled on a regular lattice of nodes, row-major: node (i, j) sits at
 * `(x + i·cellWidth, y + j·cellHeight)` and holds `values[j·cols + i]`. A
 * `kernelDensityGrid` is one; so is a distance field read back from a canvas.
 * NaN values count as below every level.
 */
export interface ScalarGrid {
  cols: number;
  rows: number;
  values: ArrayLike<number>;
  /** Left edge of node column 0 (default 0). */
  x?: number;
  /** Top edge of node row 0 (default 0). */
  y?: number;
  /** Distance between node columns (default 1). */
  cellWidth?: number;
  /** Distance between node rows (default 1). */
  cellHeight?: number;
}

/** A `kernelDensityGrid` result: a `ScalarGrid` with its placement filled in and its range. */
export interface DensityGrid extends ScalarGrid {
  values: Float64Array;
  x: number;
  y: number;
  cellWidth: number;
  cellHeight: number;
  /** Largest value (0 for an empty grid). */
  max: number;
}

/** A point for `kernelDensityGrid`: `{ x, y, weight? }` or `[x, y]`. */
export type DensityPoint = PointLike | { x: number; y: number; weight?: number };

/** Options of `kernelDensityGrid`. */
export interface KernelDensityOptions {
  /** The area to cover (default: the points' bounds grown by `cutoff · bandwidth`). */
  rect?: Rect;
  /** Kernel radius in bandwidths beyond which a point adds nothing (default 3). */
  cutoff?: number;
}

/**
 * A Gaussian kernel-density field of `points` on a lattice of nodes `cell`
 * user units apart: each node holds Σ weight · exp(−d² / 2h²) with h =
 * `bandwidth` (user units), so one lone point peaks at its weight (default 1)
 * and a level of 0.5 means "half a point's worth". Nodes cover `options.rect`
 * (or the points' padded bounds) from its top-left corner; the last column and
 * row may reach up to one cell past it. Values are unrounded data; trace them
 * with `marchingSquares`. Empty grid (0 × 0) for no points and no rect, or a
 * non-positive `bandwidth` or `cell`; throws a RangeError past 4 million nodes.
 *
 *   const field = kernelDensityGrid(soundings, 48, 16, { rect: bay });
 *   const levels = [0.25, 0.5, 1, 2].map((f) => f * field.max / 2);
 */
export function kernelDensityGrid(
  points: readonly DensityPoint[],
  bandwidth: number,
  cell: number,
  options: KernelDensityOptions = {},
): DensityGrid {
  const empty = (x = 0, y = 0): DensityGrid => ({ cols: 0, rows: 0, values: new Float64Array(0), x, y, cellWidth: cell, cellHeight: cell, max: 0 });
  if (!Number.isFinite(bandwidth) || bandwidth <= 0 || !Number.isFinite(cell) || cell <= 0) return empty();
  const cutoff = Number.isFinite(options.cutoff) && (options.cutoff as number) > 0 ? (options.cutoff as number) : 3;
  const reach = cutoff * bandwidth;

  const pts: { x: number; y: number; w: number }[] = [];
  for (const p of points) {
    const x = "x" in p ? p.x : p[0];
    const y = "x" in p ? p.y : p[1];
    const w = "weight" in p && p.weight !== undefined ? p.weight : 1;
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(w)) pts.push({ x, y, w });
  }

  let rect: Rect;
  if (options.rect) {
    rect = options.rect;
    if (![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) || rect.width < 0 || rect.height < 0) return empty();
  } else {
    if (pts.length === 0) return empty();
    let ax = Infinity;
    let ay = Infinity;
    let bx = -Infinity;
    let by = -Infinity;
    for (const p of pts) {
      ax = Math.min(ax, p.x);
      ay = Math.min(ay, p.y);
      bx = Math.max(bx, p.x);
      by = Math.max(by, p.y);
    }
    rect = { x: ax - reach, y: ay - reach, width: bx - ax + 2 * reach, height: by - ay + 2 * reach };
  }
  const cols = Math.ceil(rect.width / cell - 1e-9) + 1;
  const rows = Math.ceil(rect.height / cell - 1e-9) + 1;
  if (cols * rows > 4_000_000) throw new RangeError(`kernelDensityGrid: ${cols}×${rows} nodes; use a larger cell`);
  const values = new Float64Array(cols * rows);
  const inv = 1 / (2 * bandwidth * bandwidth);
  const wx = new Float64Array(cols);
  const wy = new Float64Array(rows);
  for (const p of pts) {
    const i0 = Math.max(0, Math.ceil((p.x - reach - rect.x) / cell));
    const i1 = Math.min(cols - 1, Math.floor((p.x + reach - rect.x) / cell));
    const j0 = Math.max(0, Math.ceil((p.y - reach - rect.y) / cell));
    const j1 = Math.min(rows - 1, Math.floor((p.y + reach - rect.y) / cell));
    if (i0 > i1 || j0 > j1) continue;
    // The Gaussian is separable: one exp per column and per row, not per node.
    for (let i = i0; i <= i1; i += 1) {
      const d = rect.x + i * cell - p.x;
      wx[i] = Math.exp(-d * d * inv);
    }
    for (let j = j0; j <= j1; j += 1) {
      const d = rect.y + j * cell - p.y;
      wy[j] = Math.exp(-d * d * inv) * p.w;
    }
    for (let j = j0; j <= j1; j += 1) {
      const row = j * cols;
      const fy = wy[j];
      for (let i = i0; i <= i1; i += 1) values[row + i] += wx[i] * fy;
    }
  }
  let max = 0;
  for (let k = 0; k < values.length; k += 1) if (values[k] > max) max = values[k];
  return { cols, rows, values, x: rect.x, y: rect.y, cellWidth: cell, cellHeight: cell, max };
}

/* ── Marching squares ────────────────────────────────────────────────── */

/** One traced contour: a closed ring or an open line that ends at the grid's border. */
export interface Isoline {
  points: Point[];
  closed: boolean;
}

/** All contours of one level. */
export interface IsolineLevel {
  level: number;
  lines: Isoline[];
}

/** Options of `marchingSquares`. */
export interface MarchingSquaresOptions {
  /** Decimals kept (integer 0–12, default 2); `null` for raw numbers. */
  digits?: number | null;
  /**
   * Treat everything outside the grid as below every level (default false), so
   * every contour closes, running along the border where the field is cut off
   * (d3-contour's behaviour). Leave it off for open lines that stop at the edge.
   */
  closeAtBorder?: boolean;
}

/**
 * Traces the isolines of `grid` at each of `levels` (marching squares with
 * linear interpolation along cell edges) and joins the cell segments into
 * polylines. A node counts as inside when its value is ≥ the level. Saddle
 * cells are resolved by the cell's centre value (the mean of its corners), so
 * contours never cross. Closed rings run clockwise on screen around regions
 * ≥ level (`signedArea > 0`) and counter-clockwise around holes; open lines
 * keep the region on their right. Open lines come first, then rings, each in
 * scan order (deterministic). Points are rounded (`digits`, default 2) with
 * consecutive duplicates removed; a NaN level gives no lines. Cost
 * O(cols × rows) per level (a 512 × 192 grid at 7 levels: 10–25 ms warm; a
 * 64 × 40 density grid at 4 levels: under 1 ms).
 *
 *   const contours = marchingSquares(field, [0.2, 0.4, 0.8], { closeAtBorder: true });
 *   contours.map(({ level, lines }) => lines.map((l) => <path key={…} d={polygonPath(l.points, { closed: l.closed })} />));
 */
export function marchingSquares(grid: ScalarGrid, levels: number | readonly number[], options: MarchingSquaresOptions = {}): IsolineLevel[] {
  const list = typeof levels === "number" ? [levels] : levels;
  return list.map((level) => ({ level, lines: traceLevel(grid, level, options) }));
}

function traceLevel(grid: ScalarGrid, level: number, options: MarchingSquaresOptions): Isoline[] {
  const cols = Math.trunc(grid.cols);
  const rows = Math.trunc(grid.rows);
  if (!Number.isFinite(level) || !(cols >= 1) || !(rows >= 1) || grid.values.length < cols * rows) return [];
  const close = options.closeAtBorder ?? false;
  const digits = digitsOf(options.digits);
  const gx = grid.x ?? 0;
  const gy = grid.y ?? 0;
  const cw = grid.cellWidth ?? 1;
  const ch = grid.cellHeight ?? 1;
  const values = grid.values;
  // Node values padded by a ring of −∞ (outside the grid), NaN read as −∞; node (i, j)
  // lives at (j + 1)·W + (i + 1).
  const W = cols + 2;
  const H = rows + 2;
  const field = new Float64Array(W * H).fill(-Infinity);
  for (let j = 0; j < rows; j += 1) {
    for (let i = 0; i < cols; i += 1) {
      const value = values[j * cols + i];
      if (!Number.isNaN(value)) field[(j + 1) * W + i + 1] = value;
    }
  }
  // Edge keys: 2·node for the horizontal edge to the right of a node, 2·node + 1 for the
  // vertical edge below it.
  const keyCount = W * H * 2;
  const startOf = new Int32Array(keyCount).fill(-1); // start key → segment
  const isEnd = new Uint8Array(keyCount);
  const segStart: number[] = [];
  const segEnd: number[] = [];
  const from = close ? 0 : 1; // padded index of the first cell's top-left node
  const iTo = close ? cols : cols - 1; // inclusive, padded
  const jTo = close ? rows : rows - 1;
  const v = new Float64Array(4);
  const keys = new Int32Array(4);
  const crossing = new Uint8Array(4);
  const leaving = new Uint8Array(4);

  for (let J = from; J <= jTo; J += 1) {
    for (let I = from; I <= iTo; I += 1) {
      // Corners clockwise on screen: tl, tr, br, bl. Edge k runs from corner k to corner k + 1.
      const tl = J * W + I;
      v[0] = field[tl];
      v[1] = field[tl + 1];
      v[2] = field[tl + W + 1];
      v[3] = field[tl + W];
      let count = 0;
      for (let k = 0; k < 4; k += 1) {
        const a = v[k] >= level;
        const b = v[(k + 1) & 3] >= level;
        crossing[k] = a !== b ? 1 : 0;
        leaving[k] = a && !b ? 1 : 0;
        if (a !== b) count += 1;
      }
      if (count === 0) continue;
      keys[0] = tl * 2;
      keys[1] = (tl + 1) * 2 + 1;
      keys[2] = (tl + W) * 2;
      keys[3] = tl * 2 + 1;
      // Each segment runs from a leaving crossing to an entering one, which keeps the
      // inside on its right. In a saddle (four crossings) the centre decides the pairing.
      const connected = count === 4 && (v[0] + v[1] + v[2] + v[3]) / 4 >= level;
      for (let k = 0; k < 4; k += 1) {
        if (!leaving[k]) continue;
        let e: number;
        if (count === 2) {
          e = (k + 1) & 3;
          while (!crossing[e]) e = (e + 1) & 3;
        } else {
          e = connected ? (k + 1) & 3 : (k + 3) & 3;
        }
        startOf[keys[k]] = segStart.length;
        isEnd[keys[e]] = 1;
        segStart.push(keys[k]);
        segEnd.push(keys[e]);
      }
    }
  }

  const pointOf = (key: number): Point => {
    const a = key >>> 1;
    const b = key & 1 ? a + W : a + 1;
    const va = field[a];
    const vb = field[b];
    let t: number;
    if (va === -Infinity) t = 1;
    else if (vb === -Infinity) t = 0;
    else t = vb === va ? 0.5 : Math.min(1, Math.max(0, (level - va) / (vb - va)));
    const i = (a % W) - 1;
    const j = (a - (a % W)) / W - 1;
    return key & 1 ? { x: gx + i * cw, y: gy + (j + t) * ch } : { x: gx + (i + t) * cw, y: gy + j * ch };
  };

  const used = new Uint8Array(segStart.length);
  const lines: Isoline[] = [];
  const emit = (first: number, closed: boolean): void => {
    const raw: Point[] = [pointOf(segStart[first])];
    let s = first;
    while (s !== -1 && !used[s]) {
      used[s] = 1;
      raw.push(pointOf(segEnd[s]));
      s = startOf[segEnd[s]];
    }
    const pts: Point[] = [];
    for (const p of raw) {
      const q = digits === null ? { x: p.x, y: p.y } : { x: round(p.x, digits), y: round(p.y, digits) };
      const last = pts[pts.length - 1];
      if (!last || last.x !== q.x || last.y !== q.y) pts.push(q);
    }
    if (closed && pts.length > 1) {
      const a = pts[0];
      const b = pts[pts.length - 1];
      if (a.x === b.x && a.y === b.y) pts.pop();
    }
    if (closed ? pts.length >= 3 : pts.length >= 2) lines.push({ points: pts, closed });
  };
  // Open lines start where no segment ends; whatever remains forms closed rings.
  for (let s = 0; s < segStart.length; s += 1) if (!used[s] && !isEnd[segStart[s]]) emit(s, false);
  for (let s = 0; s < segStart.length; s += 1) if (!used[s]) emit(s, true);
  return lines;
}
