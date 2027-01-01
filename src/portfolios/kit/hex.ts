/**
 * Hexagonal grids: axial and cube coordinates, neighbours, distance, rings and spirals, pixel
 * conversion for pointy- and flat-topped hexes, cell polygons, flood fill, connected clusters
 * and their traced outlines, a count × columns lattice and an outward-and-down fill order.
 * Pure: no React, no DOM, no clock, no randomness. Import by path:
 *
 *   import { hexToPixel, hexPolygon, hexSpiral, hexOutlinePath } from "@/portfolios/kit/hex";
 *   const layout = { orientation: "pointy", size: 20, origin: { x: 160, y: 120 } } as const;
 *   hexSpiral({ q: 0, r: 0 }, 2).map((h) => hexPolygon(h, layout, { gap: 2 }))  // 19 cells
 *   hexOutlinePath(territory, layout)   // one SVG path around a cluster (holes included)
 *
 * Coordinates follow Red Blob Games ("Hexagonal Grids", Amit Patel): axial `{ q, r }`, cube
 * `{ q, r, s }` with q + r + s = 0, screen y pointing down. Direction 0 is +q; the six
 * directions turn counter-clockwise on screen (see `HEX_DIRECTIONS`). Corners turn clockwise.
 *
 * Hydration: no trigonometry. Positions use only +, −, ×, ÷ and `Math.sqrt(3)` (IEEE exact
 * rounding), so Node and every browser compute the same bits, and everything returned for
 * markup (`hexToPixel`, `hexCorners`, `hexPolygon`, outlines, lattice positions) is rounded
 * with geometry.ts `round` (2 decimals by default, `digits` to change). Hex coordinates are
 * integers. Orders (rings, spirals, flood fill, clusters, fill order) are fully determined by
 * the inputs, so they can run at module scope or during render.
 *
 * Sections: coordinates · neighbours and distance · rings and spirals · pixels and polygons ·
 * flood fill and clusters · outlines · lattice and fill order.
 */
import { round, type Point } from "./geometry";

/* ────────────────────────────────────────────────────────────────────────
 * Coordinates
 * ──────────────────────────────────────────────────────────────────────── */

/** Axial hex coordinates (integers). The third cube coordinate is `s = -q - r`. */
export interface Hex {
  q: number;
  r: number;
}

/** Cube hex coordinates, q + r + s = 0. */
export interface Cube {
  q: number;
  r: number;
  s: number;
}

/** "pointy": a corner at the top (rows are straight). "flat": an edge at the top (columns are straight). */
export type HexOrientation = "pointy" | "flat";

/** How hexes map to pixels. */
export interface HexLayout {
  orientation: HexOrientation;
  /** Circumradius in user units: centre to corner. Edge to edge (pointy: width) is `size · √3`. */
  size: number;
  /** Pixel position of hex (0, 0). Default { x: 0, y: 0 }. */
  origin?: Point;
}

/** Shared rounding option. */
export interface HexDigitsOptions {
  /** Decimals of the returned coordinates. Default 2. */
  digits?: number;
}

const SQRT3 = Math.sqrt(3);

/** `{ q, r }` with -0 turned into 0. `hex(2, -1) → { q: 2, r: -1 }`. */
export function hex(q: number, r: number): Hex {
  return { q: q + 0, r: r + 0 };
}

/**
 * A stable string key, "q,r", for Maps and Sets (`hexKey({ q: 2, r: -1 }) → "2,-1"`).
 * `parseHexKey` reverses it (null for anything else).
 */
export function hexKey(h: Hex): string {
  return `${h.q + 0},${h.r + 0}`;
}

/** The hex of a `hexKey` string, or null when it is not one. `parseHexKey("2,-1") → { q: 2, r: -1 }`. */
export function parseHexKey(key: string): Hex | null {
  const match = /^(-?\d+),(-?\d+)$/.exec(key);
  return match ? hex(Number(match[1]), Number(match[2])) : null;
}

/** Cube coordinates of an axial hex. `toCube({ q: 1, r: 2 }) → { q: 1, r: 2, s: -3 }`. */
export function toCube(h: Hex): Cube {
  return { q: h.q + 0, r: h.r + 0, s: -h.q - h.r + 0 };
}

/** Axial coordinates of a cube hex (drops `s`). */
export function fromCube(c: Cube): Hex {
  return hex(c.q, c.r);
}

/**
 * The hex containing fractional axial coordinates (cube rounding: round all three, then fix
 * the one with the largest rounding error). `hexRound({ q: 0.4, r: 0.4 }) → { q: 0, r: 1 }`.
 */
export function hexRound(fractional: Hex): Hex {
  const s = -fractional.q - fractional.r;
  let q = Math.round(fractional.q);
  let r = Math.round(fractional.r);
  const rs = Math.round(s);
  const dq = Math.abs(q - fractional.q);
  const dr = Math.abs(r - fractional.r);
  const ds = Math.abs(rs - s);
  if (dq > dr && dq > ds) q = -r - rs;
  else if (dr > ds) r = -q - rs;
  return hex(q, r);
}

/** True when both hexes have the same coordinates. */
export function hexEquals(a: Hex, b: Hex): boolean {
  return a.q === b.q && a.r === b.r;
}

/** `a + b`, componentwise. */
export function hexAdd(a: Hex, b: Hex): Hex {
  return hex(a.q + b.q, a.r + b.r);
}

/** `a − b`, componentwise. */
export function hexSubtract(a: Hex, b: Hex): Hex {
  return hex(a.q - b.q, a.r - b.r);
}

/** `h × k`, componentwise (k an integer to stay on the grid). */
export function hexScale(h: Hex, k: number): Hex {
  return hex(h.q * k, h.r * k);
}

/* ────────────────────────────────────────────────────────────────────────
 * Neighbours and distance
 * ──────────────────────────────────────────────────────────────────────── */

/**
 * The six unit steps, index 0–5, turning counter-clockwise on screen (y down):
 * pointy tops: 0 east, 1 north-east, 2 north-west, 3 west, 4 south-west, 5 south-east;
 * flat tops:   0 south-east, 1 north-east, 2 north, 3 north-west, 4 south-west, 5 south.
 * Direction `d` and `(d + 3) % 6` are opposite.
 */
export const HEX_DIRECTIONS: readonly Hex[] = Object.freeze([
  hex(1, 0),
  hex(1, -1),
  hex(0, -1),
  hex(-1, 0),
  hex(-1, 1),
  hex(0, 1),
]);

function direction(d: number): Hex {
  return HEX_DIRECTIONS[((Math.trunc(d) % 6) + 6) % 6];
}

/** The neighbour of `h` in direction `d` (0–5, wraps). `hexNeighbor({ q: 0, r: 0 }, 0) → { q: 1, r: 0 }`. */
export function hexNeighbor(h: Hex, d: number): Hex {
  return hexAdd(h, direction(d));
}

/** The six neighbours of `h` in direction order 0–5. */
export function hexNeighbors(h: Hex): Hex[] {
  return HEX_DIRECTIONS.map((d) => hexAdd(h, d));
}

/** Steps between two hexes (cube distance). `hexDistance({ q: 0, r: 0 }, { q: 2, r: -1 }) → 2`. */
export function hexDistance(a: Hex, b: Hex): number {
  const dq = a.q - b.q;
  const dr = a.r - b.r;
  return (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
}

/* ────────────────────────────────────────────────────────────────────────
 * Rings and spirals
 * ──────────────────────────────────────────────────────────────────────── */

/**
 * The `6 · radius` hexes exactly `radius` steps from `center` (just `[center]` for radius 0,
 * `[]` for a negative radius). Starts at `center + radius · direction 4` and walks the ring
 * through directions 0…5, so with pointy tops it starts bottom-left and goes round
 * counter-clockwise on screen.
 */
export function hexRing(center: Hex, radius: number): Hex[] {
  const n = Math.trunc(radius);
  if (n < 0) return [];
  if (n === 0) return [hex(center.q, center.r)];
  const ring: Hex[] = [];
  let cell = hexAdd(center, hexScale(HEX_DIRECTIONS[4], n));
  for (let side = 0; side < 6; side += 1) {
    for (let step = 0; step < n; step += 1) {
      ring.push(cell);
      cell = hexNeighbor(cell, side);
    }
  }
  return ring;
}

/**
 * `center`, then rings 1…radius (`1 + 3·radius·(radius + 1)` hexes): every hex within
 * `radius` steps, nearest first. `hexSpiral({ q: 0, r: 0 }, 1).length → 7`.
 */
export function hexSpiral(center: Hex, radius: number): Hex[] {
  const cells: Hex[] = [];
  for (let k = 0; k <= Math.trunc(radius); k += 1) cells.push(...hexRing(center, k));
  return cells;
}

/* ────────────────────────────────────────────────────────────────────────
 * Pixels and polygons
 * ──────────────────────────────────────────────────────────────────────── */

/** Unit corner offsets, index 0–5 clockwise on screen. Pointy: from the upper-right corner. Flat: from the right corner. */
const CORNERS: Readonly<Record<HexOrientation, readonly (readonly [number, number])[]>> = {
  pointy: [
    [SQRT3 / 2, -0.5],
    [SQRT3 / 2, 0.5],
    [0, 1],
    [-SQRT3 / 2, 0.5],
    [-SQRT3 / 2, -0.5],
    [0, -1],
  ],
  flat: [
    [1, 0],
    [0.5, SQRT3 / 2],
    [-0.5, SQRT3 / 2],
    [-1, 0],
    [-0.5, -SQRT3 / 2],
    [0.5, -SQRT3 / 2],
  ],
};

function centerOf(h: Hex, layout: HexLayout): [number, number] {
  const { size } = layout;
  const ox = layout.origin?.x ?? 0;
  const oy = layout.origin?.y ?? 0;
  if (layout.orientation === "flat") {
    return [ox + size * 1.5 * h.q, oy + size * (SQRT3 / 2) * (h.q + 2 * h.r)];
  }
  return [ox + size * (SQRT3 / 2) * (2 * h.q + h.r), oy + size * 1.5 * h.r];
}

/**
 * Pixel centre of a hex, rounded. Pointy: x = size·√3·(q + r/2), y = size·1.5·r; flat:
 * x = size·1.5·q, y = size·√3·(r + q/2); plus `origin`.
 * `hexToPixel({ q: 1, r: 0 }, { orientation: "pointy", size: 10 }) → { x: 17.32, y: 0 }`.
 */
export function hexToPixel(h: Hex, layout: HexLayout, options: HexDigitsOptions = {}): Point {
  const [x, y] = centerOf(h, layout);
  return { x: round(x, options.digits), y: round(y, options.digits) };
}

/**
 * The hex under a pixel (inverse of `hexToPixel`, then `hexRound`): hit-testing a pointer.
 * A point exactly on a shared edge goes to one of the two cells deterministically.
 * `pixelToHex({ x: 17, y: 1 }, { orientation: "pointy", size: 10 }) → { q: 1, r: 0 }`.
 */
export function pixelToHex(point: Point, layout: HexLayout): Hex {
  const x = point.x - (layout.origin?.x ?? 0);
  const y = point.y - (layout.origin?.y ?? 0);
  const { size } = layout;
  if (!(size > 0)) return hex(0, 0);
  if (layout.orientation === "flat") {
    return hexRound({ q: ((2 / 3) * x) / size, r: ((-1 / 3) * x + (SQRT3 / 3) * y) / size });
  }
  return hexRound({ q: ((SQRT3 / 3) * x - (1 / 3) * y) / size, r: ((2 / 3) * y) / size });
}

/**
 * Width, height and centre-to-centre spacing of one hex in a layout (not rounded: they are
 * the inputs of your own sums; round what reaches markup). Pointy: width = √3·size,
 * height = 2·size, columns √3·size apart, rows 1.5·size apart. Flat: the same, transposed.
 */
export function hexMetrics(layout: Pick<HexLayout, "orientation" | "size">): {
  width: number;
  height: number;
  /** Horizontal distance between neighbouring columns' centres. */
  colStep: number;
  /** Vertical distance between neighbouring rows' centres. */
  rowStep: number;
} {
  const { size } = layout;
  return layout.orientation === "flat"
    ? { width: 2 * size, height: SQRT3 * size, colStep: 1.5 * size, rowStep: SQRT3 * size }
    : { width: SQRT3 * size, height: 2 * size, colStep: SQRT3 * size, rowStep: 1.5 * size };
}

/** Options of `hexCorners` and `hexPolygon`. */
export interface HexPolygonOptions extends HexDigitsOptions {
  /**
   * Edge-to-edge gap between neighbouring cells, in user units (each cell shrinks by half of it
   * on every side, its circumradius by gap/√3). Default 0. Matches `hexLattice`'s `gap`.
   */
  gap?: number;
}

/**
 * The six corners of a hex, rounded, clockwise on screen (pointy: from the upper-right
 * corner; flat: from the right corner).
 */
export function hexCorners(h: Hex, layout: HexLayout, options: HexPolygonOptions = {}): Point[] {
  const [cx, cy] = centerOf(h, layout);
  const radius = Math.max(0, layout.size - (options.gap ?? 0) / SQRT3);
  return CORNERS[layout.orientation].map(([ux, uy]) => ({
    x: round(cx + ux * radius, options.digits),
    y: round(cy + uy * radius, options.digits),
  }));
}

/**
 * The `points` attribute of a hex's `<polygon>`: "x,y x,y …", rounded.
 *
 *   <polygon points={hexPolygon(cell, layout, { gap: 2 })} />
 */
export function hexPolygon(h: Hex, layout: HexLayout, options: HexPolygonOptions = {}): string {
  return hexCorners(h, layout, options)
    .map((p) => `${p.x},${p.y}`)
    .join(" ");
}

/* ────────────────────────────────────────────────────────────────────────
 * Flood fill and clusters
 * ──────────────────────────────────────────────────────────────────────── */

/** Options of `hexFloodFill`. */
export interface HexFloodFillOptions {
  /** Which hexes may be entered (the start is always included). Required: the grid is infinite. */
  isOpen: (h: Hex) => boolean;
  /** Stop after this many cells. Default 10 000 (a safety cap for unbounded `isOpen`). */
  limit?: number;
}

/**
 * Breadth-first flood fill from `start` through open hexes: the cells in order of path
 * distance, ties in neighbour-direction order. Its first `n` cells are the most compact
 * region of `n` open cells grown from `start`, which is how to claim a territory of a given
 * size on a partly taken grid.
 *
 *   const taken = new Set(claimed.map(hexKey));
 *   const free = (h: Hex) => inBounds(h) && !taken.has(hexKey(h));
 *   const territory = hexFloodFill(seed, { isOpen: free, limit: host.links.length });
 */
export function hexFloodFill(start: Hex, options: HexFloodFillOptions): Hex[] {
  const limit = Math.max(0, Math.trunc(options.limit ?? 10_000));
  if (limit === 0) return [];
  const origin = hex(start.q, start.r);
  const seen = new Set<string>([hexKey(origin)]);
  const out: Hex[] = [origin];
  for (let head = 0; head < out.length && out.length < limit; head += 1) {
    for (const next of hexNeighbors(out[head])) {
      const key = hexKey(next);
      if (seen.has(key)) continue;
      seen.add(key);
      if (!options.isOpen(next)) continue;
      out.push(next);
      if (out.length >= limit) break;
    }
  }
  return out;
}

/**
 * The hex nearest `center` (by hex distance, then ring order) that `accept` takes, searching
 * out to `maxRadius` (default 64); null when none. "Nearest free cell" for snapping a point
 * onto a partly filled grid.
 */
export function nearestHex(center: Hex, accept: (h: Hex) => boolean, maxRadius = 64): Hex | null {
  for (let k = 0; k <= Math.trunc(maxRadius); k += 1) {
    for (const cell of hexRing(center, k)) if (accept(cell)) return cell;
  }
  return null;
}

/**
 * Splits hexes into connected clusters (edge-adjacent cells). With `sameGroup`, two adjacent
 * cells join only when it returns true (e.g. same territory). Clusters come in the order of
 * their first cell in `cells`; each cluster lists its cells in breadth-first order from that
 * cell. Duplicates are ignored.
 *
 *   hexClusters(cells, (a, b) => owner.get(hexKey(a)) === owner.get(hexKey(b)))
 */
export function hexClusters(cells: Iterable<Hex>, sameGroup?: (a: Hex, b: Hex) => boolean): Hex[][] {
  const byKey = new Map<string, Hex>();
  for (const cell of cells) {
    const key = hexKey(cell);
    if (!byKey.has(key)) byKey.set(key, hex(cell.q, cell.r));
  }
  const done = new Set<string>();
  const clusters: Hex[][] = [];
  for (const [key, first] of byKey) {
    if (done.has(key)) continue;
    done.add(key);
    const cluster: Hex[] = [first];
    for (let head = 0; head < cluster.length; head += 1) {
      const cell = cluster[head];
      for (const next of hexNeighbors(cell)) {
        const nextKey = hexKey(next);
        const member = byKey.get(nextKey);
        if (!member || done.has(nextKey)) continue;
        if (sameGroup && !sameGroup(cell, member)) continue;
        done.add(nextKey);
        cluster.push(member);
      }
    }
    clusters.push(cluster);
  }
  return clusters;
}

/* ────────────────────────────────────────────────────────────────────────
 * Outlines
 * ──────────────────────────────────────────────────────────────────────── */

/** One closed loop of a cluster's outline. */
export interface HexOutlineLoop {
  /** Corners in order, rounded; the loop closes back to the first. */
  points: Point[];
  /** True for the rim of a hole (wound counter-clockwise on screen); outer rims wind clockwise. */
  hole: boolean;
}

/**
 * Corner positions on an integer lattice, so shared corners of neighbouring cells get equal
 * keys. Pointy: x in units of size·√3/2, y in units of size/2. Flat: transposed.
 */
const LATTICE_CORNERS: Readonly<Record<HexOrientation, readonly (readonly [number, number])[]>> = {
  pointy: [
    [1, -1],
    [1, 1],
    [0, 2],
    [-1, 1],
    [-1, -1],
    [0, -2],
  ],
  flat: [
    [2, 0],
    [1, 1],
    [-1, 1],
    [-2, 0],
    [-1, -1],
    [1, -1],
  ],
};

function latticeCenter(h: Hex, orientation: HexOrientation): [number, number] {
  return orientation === "flat" ? [3 * h.q, h.q + 2 * h.r] : [2 * h.q + h.r, 3 * h.r];
}

function latticeToPixel(ix: number, iy: number, layout: HexLayout, digits: number | undefined): Point {
  const { size } = layout;
  const ox = layout.origin?.x ?? 0;
  const oy = layout.origin?.y ?? 0;
  const [x, y] =
    layout.orientation === "flat"
      ? [ox + ix * (size / 2), oy + iy * (size * (SQRT3 / 2))]
      : [ox + ix * (size * (SQRT3 / 2)), oy + iy * (size / 2)];
  return { x: round(x, digits), y: round(y, digits) };
}

/**
 * The outline of a set of hexes as closed loops of corners: the outer rim of every connected
 * cluster, plus the rim of every hole. Hex grids have no pinch points, so each loop is a
 * simple polygon. Loops are ordered outer rims first, then holes, each group top to bottom
 * (then left to right) by its topmost-leftmost corner, which is also where each loop starts.
 * Edges are whole hex edges (no merging needed: consecutive edges always turn).
 *
 *   hexOutline(territory, layout).filter((loop) => !loop.hole)[0].points  // the main rim
 */
export function hexOutline(cells: Iterable<Hex>, layout: HexLayout, options: HexDigitsOptions = {}): HexOutlineLoop[] {
  const set = new Set<string>();
  const list: Hex[] = [];
  for (const cell of cells) {
    const key = hexKey(cell);
    if (set.has(key)) continue;
    set.add(key);
    list.push(cell);
  }
  const corners = LATTICE_CORNERS[layout.orientation];
  // Boundary edges, from corner i to corner i + 1 (clockwise), keyed by their start corner.
  const next = new Map<string, [number, number]>();
  const starts: [number, number][] = [];
  const key2 = (x: number, y: number) => `${x},${y}`;
  for (const cell of list) {
    const [cx, cy] = latticeCenter(cell, layout.orientation);
    for (let i = 0; i < 6; i += 1) {
      // The edge between corners i and i + 1 faces direction (6 − i) mod 6.
      const neighbour = hexNeighbor(cell, (6 - i) % 6);
      if (set.has(hexKey(neighbour))) continue;
      const a: [number, number] = [cx + corners[i][0], cy + corners[i][1]];
      const b: [number, number] = [cx + corners[(i + 1) % 6][0], cy + corners[(i + 1) % 6][1]];
      next.set(key2(a[0], a[1]), b);
      starts.push(a);
    }
  }
  const used = new Set<string>();
  const loops: { lattice: [number, number][]; area: number }[] = [];
  for (const start of starts) {
    if (used.has(key2(start[0], start[1]))) continue;
    const lattice: [number, number][] = [];
    let at: [number, number] | undefined = start;
    while (at && !used.has(key2(at[0], at[1]))) {
      used.add(key2(at[0], at[1]));
      lattice.push(at);
      at = next.get(key2(at[0], at[1]));
    }
    // Rotate to the topmost-leftmost corner so the start does not depend on input order.
    let best = 0;
    for (let i = 1; i < lattice.length; i += 1) {
      const [x, y] = lattice[i];
      const [bx, by] = lattice[best];
      if (y < by || (y === by && x < bx)) best = i;
    }
    const rotated = lattice.slice(best).concat(lattice.slice(0, best));
    // Signed area in screen space (y down): positive = clockwise on screen.
    const sx = layout.orientation === "flat" ? 1 : SQRT3;
    const sy = layout.orientation === "flat" ? SQRT3 : 1;
    let area = 0;
    for (let i = 0; i < rotated.length; i += 1) {
      const [x1, y1] = rotated[i];
      const [x2, y2] = rotated[(i + 1) % rotated.length];
      area += x1 * sx * (y2 * sy) - x2 * sx * (y1 * sy);
    }
    loops.push({ lattice: rotated, area });
  }
  loops.sort((a, b) => {
    const holeA = a.area < 0 ? 1 : 0;
    const holeB = b.area < 0 ? 1 : 0;
    if (holeA !== holeB) return holeA - holeB;
    const [ax, ay] = a.lattice[0];
    const [bx, by] = b.lattice[0];
    return ay - by || ax - bx;
  });
  return loops.map(({ lattice, area }) => ({
    points: lattice.map(([x, y]) => latticeToPixel(x, y, layout, options.digits)),
    hole: area < 0,
  }));
}

/**
 * `hexOutline` as one SVG path `d` ("M x y L … Z" per loop). Holes wind the other way, so
 * both `fill-rule` values render them as holes. "" for no cells.
 *
 *   <path d={hexOutlinePath(cluster, layout)} />
 */
export function hexOutlinePath(cells: Iterable<Hex>, layout: HexLayout, options: HexDigitsOptions = {}): string {
  return hexOutline(cells, layout, options)
    .map((loop) => `M${loop.points.map((p) => `${p.x} ${p.y}`).join("L")}Z`)
    .join("");
}

/* ────────────────────────────────────────────────────────────────────────
 * Lattice and fill order
 * ──────────────────────────────────────────────────────────────────────── */

/** One placed cell of a lattice or fill order. */
export interface HexCell {
  /** Position in the returned list (reading order for `hexLattice`, fill order for `hexFillOrder`). */
  index: number;
  /** Axial coordinates, so `hexNeighbors`/`hexDistance` work across rows. */
  hex: Hex;
  /** Offset column and row (pointy: rows are straight; flat: columns are straight). */
  col: number;
  row: number;
  /** Centre in user units, rounded, inside `bounds` (top-left of the lattice's box at `origin`). */
  x: number;
  y: number;
}

/** A lattice or fill order with its box. */
export interface HexLatticeResult {
  cells: HexCell[];
  /** Box of all drawn hexes (circumradius `size`; no gap around the edge), rounded. 0 × 0 for no cells. */
  width: number;
  height: number;
  /** Layout whose `hexToPixel` reproduces each cell's x/y from its `hex` (use it with `hexPolygon` + `gap`). */
  layout: HexLayout;
}

/** Options of `hexLattice` and `hexFillOrder`. */
export interface HexLatticeOptions extends HexDigitsOptions {
  /** Number of columns (cells across), at least 1. */
  columns: number;
  /** Drawn circumradius of each hex in user units. Default 20. */
  size?: number;
  /** Edge-to-edge gap between neighbouring hexes. Default 0. Draw with `hexPolygon(h, layout, { gap })`. */
  gap?: number;
  /** Default "pointy". */
  orientation?: HexOrientation;
  /** Which offset rows (pointy, pushed right) or columns (flat, pushed down) move half a step: "odd" (default) or "even". */
  shift?: "odd" | "even";
  /** Top-left of the lattice's box. Default { x: 0, y: 0 }. */
  origin?: Point;
}

function offsetToAxial(major: number, minor: number, orientation: HexOrientation, shift: "odd" | "even"): Hex {
  // pointy: major = row, minor = col (odd-r / even-r); flat: major = col, minor = row (odd-q / even-q).
  const parity = major & 1;
  const half = shift === "odd" ? (major - parity) / 2 : (major + parity) / 2;
  return orientation === "flat" ? hex(major, minor - half) : hex(minor - half, major);
}

function placeCells(
  items: { col: number; row: number; hex: Hex }[],
  options: HexLatticeOptions,
): HexLatticeResult {
  const orientation = options.orientation ?? "pointy";
  const size = Math.max(0, options.size ?? 20);
  const gap = Math.max(0, options.gap ?? 0);
  const pitch = size + gap / SQRT3; // circumradius of the spacing lattice
  const ox = options.origin?.x ?? 0;
  const oy = options.origin?.y ?? 0;
  const base: HexLayout = { orientation, size: pitch };
  if (items.length === 0) {
    return { cells: [], width: 0, height: 0, layout: { orientation, size: pitch, origin: { x: ox, y: oy } } };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const item of items) {
    const [lx, ly] = latticeCenter(item.hex, orientation);
    minX = Math.min(minX, lx);
    minY = Math.min(minY, ly);
    maxX = Math.max(maxX, lx);
    maxY = Math.max(maxY, ly);
  }
  const { width: cellW, height: cellH } = hexMetrics({ orientation, size });
  // Pixel offset so the box of drawn hexes starts at the origin.
  const [minPx, minPy] = centerOf(fromLattice(minX, minY, orientation), base);
  const originX = ox + cellW / 2 - minPx;
  const originY = oy + cellH / 2 - minPy;
  const layout: HexLayout = { orientation, size: pitch, origin: { x: originX, y: originY } };
  const [maxPx, maxPy] = centerOf(fromLattice(maxX, maxY, orientation), base);
  const cells = items.map((item, index) => {
    const p = hexToPixel(item.hex, layout, options);
    return { index, hex: item.hex, col: item.col, row: item.row, x: p.x, y: p.y };
  });
  return {
    cells,
    width: round(maxPx - minPx + cellW, options.digits),
    height: round(maxPy - minPy + cellH, options.digits),
    layout,
  };
}

/** A fractional axial "hex" whose centre sits at lattice point (lx, ly); only used for pixel offsets. */
function fromLattice(lx: number, ly: number, orientation: HexOrientation): Hex {
  return orientation === "flat" ? { q: lx / 3, r: (ly - lx / 3) / 2 } : { q: (lx - ly / 3) / 2, r: ly / 3 };
}

/**
 * `count` hexes in reading order (left to right, then down) on a `columns`-wide offset
 * lattice. Pointy tops: straight rows, odd rows pushed half a step right ("odd-r"). Flat tops:
 * straight columns, odd columns pushed half a step down ("odd-q"), so a row zigzags.
 * Positions are rounded and the lattice's box starts at `origin`.
 *
 *   const { cells, width, height, layout } = hexLattice(stations.length, { columns: 4, size: 22, gap: 6 });
 *   <svg viewBox={`0 0 ${width} ${height}`}>
 *     {cells.map((c) => <polygon key={c.index} points={hexPolygon(c.hex, layout, { gap: 6 })} />)}
 */
export function hexLattice(count: number, options: HexLatticeOptions): HexLatticeResult {
  const n = Math.max(0, Math.trunc(count));
  const columns = Math.max(1, Math.trunc(options.columns));
  const orientation = options.orientation ?? "pointy";
  const shift = options.shift ?? "odd";
  const items: { col: number; row: number; hex: Hex }[] = [];
  for (let i = 0; i < n; i += 1) {
    const row = Math.floor(i / columns);
    const col = i % columns;
    const h = orientation === "flat" ? offsetToAxial(col, row, orientation, shift) : offsetToAxial(row, col, orientation, shift);
    items.push({ col, row, hex: h });
  }
  return placeCells(items, options);
}

/**
 * The first `count` cells of a comb hanging from a bar: on a `columns`-wide lattice that is
 * unbounded downwards, cells in order of distance from the centre of the top row, so the
 * comb grows outward and downward in arcs and, once it spans the width, row by row. Ties
 * (mirror-image cells) go to the upper, then the left cell. Distances are compared exactly
 * (integer lattice), and the order of `hexFillOrder(n)` is a prefix of `hexFillOrder(n + 1)`,
 * so adding a cell never moves the others. `cells[i].index` is the fill order; `col`/`row`
 * say where it sits. Pointy and flat tops both grow downward.
 *
 *   const comb = hexFillOrder(kept.length, { columns: 7, size: 34, gap: 4 });
 *   kept.map((record, i) => ({ record, cell: comb.cells[i] }))
 */
export function hexFillOrder(count: number, options: HexLatticeOptions): HexLatticeResult {
  const n = Math.max(0, Math.trunc(count));
  const columns = Math.max(1, Math.trunc(options.columns));
  const orientation = options.orientation ?? "pointy";
  const shift = options.shift ?? "odd";
  // Lattice units: pointy dx in √3/2, dy in 1/2 → d² ∝ 3dx² + dy². Flat: dx in 1/2, dy in √3/2 → dx² + 3dy².
  const wx = orientation === "flat" ? 1 : 3;
  const wy = orientation === "flat" ? 3 : 1;
  const candidate = (col: number, row: number) => {
    const h = orientation === "flat" ? offsetToAxial(col, row, orientation, shift) : offsetToAxial(row, col, orientation, shift);
    const [lx, ly] = latticeCenter(h, orientation);
    return { col, row, hex: h, lx, ly };
  };
  // Anchor: horizontal centre of the field, vertical centre of the top row (in lattice units).
  const rowZero = Array.from({ length: columns }, (_, c) => candidate(c, 0));
  let minX = Infinity;
  let maxX = -Infinity;
  let topY = Infinity;
  for (const c of rowZero) {
    minX = Math.min(minX, c.lx);
    maxX = Math.max(maxX, c.lx);
    topY = Math.min(topY, c.ly);
  }
  // Doubled so a half-unit centre stays an integer.
  const ax2 = minX + maxX;
  const ay2 = 2 * topY;
  const distance2 = (c: { lx: number; ly: number }) => wx * (2 * c.lx - ax2) ** 2 + wy * (2 * c.ly - ay2) ** 2;
  // One unit step of row depth, doubled, in the distance metric: rows are 3 units apart (pointy, y in 1/2)
  // or 2 units apart (flat, y in √3/2), so a cell in row R is at least (rowStep·R − 1)·2 below the anchor.
  const rowStep = orientation === "flat" ? 2 : 3;
  let rows = Math.max(1, Math.ceil(n / columns));
  let sorted: (ReturnType<typeof candidate> & { d2: number })[] = [];
  for (;;) {
    sorted = [];
    for (let row = 0; row < rows; row += 1) {
      for (let col = 0; col < columns; col += 1) {
        const c = candidate(col, row);
        sorted.push({ ...c, d2: distance2(c) });
      }
    }
    sorted.sort((a, b) => a.d2 - b.d2 || a.ly - b.ly || a.lx - b.lx);
    if (n === 0) break;
    const worst = sorted[n - 1].d2;
    // Smallest possible distance of any cell in the next row: purely vertical offset.
    const nextRowMin = wy * Math.max(0, 2 * (rowStep * rows - 1)) ** 2;
    if (nextRowMin > worst) break;
    rows += 1;
  }
  return placeCells(sorted.slice(0, n), options);
}
