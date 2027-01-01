/**
 * Small graph algorithms for routes and networks: adjacency from an edge list, breadth-first
 * shortest paths, Dijkstra (with optional turn costs and an A* heuristic), A* on implicit
 * graphs and on grids with a pluggable cost, a minimum spanning tree over points (Prim),
 * a nearest-neighbour tour improved by 2-opt that keeps every round for step-through
 * animation, and a polyline helper with an arc-length sampler. Pure: no React, no DOM, no
 * clock, no randomness. Import by path:
 *
 *   import { buildGraph, bfsPath, dijkstra, minimumSpanningTree, tourRounds } from "@/portfolios/kit/graph";
 *   const g = buildGraph([{ from: "hall", to: "a" }, { from: "a", to: "b", weight: 2 }]);
 *   bfsPath(g, "hall", "b")              // ["hall", "a", "b"]
 *   dijkstra(g, "hall", "b")?.cost       // 3
 *
 * Determinism: every tie has a stated winner (edge-list order, then lower index), and
 * distances between points use `Math.sqrt(dx·dx + dy·dy)`, never `Math.hypot` or trig, so
 * the server and every browser build the same route bit for bit. Use integer or
 * exactly-representable costs when ties matter: 0.1 + 0.2 ≠ 0.3 in floating point.
 * Costs, lengths and sampler positions are data (not rounded); round what reaches markup
 * (geometry.ts `round`). `routePolyline` rounds its points.
 *
 * Sections: graphs · breadth-first · Dijkstra and A* · grids · spanning tree · tours ·
 * polylines.
 */
import { round, type Point } from "./geometry";

/** Anything with x and y in user units. */
export interface XY {
  x: number;
  y: number;
}

function dist(a: XY, b: XY): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

/* ────────────────────────────────────────────────────────────────────────
 * Graphs
 * ──────────────────────────────────────────────────────────────────────── */

/** One edge of an edge list. Node ids are any value usable as a Map key (string, number…). */
export interface GraphEdge<K> {
  from: K;
  to: K;
  /** Non-negative cost. Default 1. */
  weight?: number;
}

/** An edge as seen from the node it leaves. */
export interface Adjacent<K> {
  /** The node it reaches. */
  to: K;
  weight: number;
  /** Index of the edge in the list given to `buildGraph`. */
  edge: number;
}

/** Adjacency lists built by `buildGraph`. Read-only by convention; build a new one to change it. */
export interface Graph<K> {
  /** Every node, in order of first appearance (`options.nodes` first, then the edges). */
  nodes: K[];
  /** The edges as given (weights defaulted to 1). */
  edges: Required<GraphEdge<K>>[];
  /** Outgoing edges of each node, in edge-list order. Undirected edges appear on both ends. */
  adjacency: Map<K, Adjacent<K>[]>;
  directed: boolean;
}

/** Options of `buildGraph`. */
export interface BuildGraphOptions<K> {
  /** Default false: every edge can be walked both ways. */
  directed?: boolean;
  /** Nodes to include even without edges, and the order nodes are listed in. */
  nodes?: readonly K[];
}

/**
 * Adjacency lists from an edge list. Neighbour order is edge-list order, which is the
 * tie-break of every search here: list the edges you want preferred first. Parallel edges are
 * kept (searches use the cheapest). A negative or non-finite weight throws a TypeError, since
 * shortest paths need weights ≥ 0.
 *
 *   const plan = buildGraph(corridors.map((c) => ({ from: c.a, to: c.b, weight: c.length })));
 */
export function buildGraph<K>(edges: readonly GraphEdge<K>[], options: BuildGraphOptions<K> = {}): Graph<K> {
  const directed = options.directed ?? false;
  const adjacency = new Map<K, Adjacent<K>[]>();
  const nodes: K[] = [];
  const add = (node: K) => {
    if (adjacency.has(node)) return;
    adjacency.set(node, []);
    nodes.push(node);
  };
  for (const node of options.nodes ?? []) add(node);
  const list = edges.map((edge, index) => {
    const weight = edge.weight ?? 1;
    if (!(weight >= 0) || !Number.isFinite(weight)) {
      throw new TypeError(`buildGraph: edge ${index} has weight ${weight}; weights must be finite and ≥ 0`);
    }
    add(edge.from);
    add(edge.to);
    return { from: edge.from, to: edge.to, weight };
  });
  list.forEach((edge, index) => {
    adjacency.get(edge.from)?.push({ to: edge.to, weight: edge.weight, edge: index });
    if (!directed && edge.from !== edge.to) adjacency.get(edge.to)?.push({ to: edge.from, weight: edge.weight, edge: index });
  });
  return { nodes, edges: list, adjacency, directed };
}

/* ────────────────────────────────────────────────────────────────────────
 * Breadth-first
 * ──────────────────────────────────────────────────────────────────────── */

/** Result of `bfs`: hop counts and the tree of first discoveries. */
export interface BfsTree<K> {
  /** Hops from the source to every reachable node (source 0). */
  distance: Map<K, number>;
  /** The node each reachable node was first reached from (source → null). */
  previous: Map<K, K | null>;
  /** The edge index each node was reached by (source → -1). */
  via: Map<K, number>;
  /** Reachable nodes in visiting order. */
  order: K[];
}

/**
 * Breadth-first search from `source`: fewest-edge distances and a shortest-path tree. Ties go
 * to the neighbour listed first. Weights are ignored. Unknown source → only the source.
 *
 *   const tree = bfs(plan, "foyer");
 *   tree.distance.get("5.49")            // doors to pass
 *   pathFromTree(tree, "5.49")           // ["foyer", …, "5.49"]
 */
export function bfs<K>(graph: Graph<K>, source: K): BfsTree<K> {
  const distance = new Map<K, number>([[source, 0]]);
  const previous = new Map<K, K | null>([[source, null]]);
  const via = new Map<K, number>([[source, -1]]);
  const order: K[] = [source];
  for (let head = 0; head < order.length; head += 1) {
    const node = order[head];
    const d = distance.get(node) ?? 0;
    for (const step of graph.adjacency.get(node) ?? []) {
      if (distance.has(step.to)) continue;
      distance.set(step.to, d + 1);
      previous.set(step.to, node);
      via.set(step.to, step.edge);
      order.push(step.to);
    }
  }
  return { distance, previous, via, order };
}

/** The path source → `target` in a `bfs` tree (or any `previous` map); null when unreachable. */
export function pathFromTree<K>(tree: Pick<BfsTree<K>, "previous">, target: K): K[] | null {
  if (!tree.previous.has(target)) return null;
  const path: K[] = [];
  let at: K | null | undefined = target;
  while (at !== null && at !== undefined) {
    path.push(at);
    at = tree.previous.get(at);
    if (path.length > tree.previous.size) return null; // defensive: never loops on a valid tree
  }
  return path.reverse();
}

/**
 * The fewest-edge path from `from` to `to` (both included), or null when unreachable.
 * `[from]` when they are equal. Ties go to the neighbour listed first.
 */
export function bfsPath<K>(graph: Graph<K>, from: K, to: K): K[] | null {
  if (from === to) return [from];
  return pathFromTree(bfs(graph, from), to);
}

/* ────────────────────────────────────────────────────────────────────────
 * Dijkstra and A*
 * ──────────────────────────────────────────────────────────────────────── */

interface HeapItem {
  f: number;
  h: number;
  seq: number;
  state: number;
}

/** Min-heap on (f, h, seq): lowest estimate first, then the nearer-to-goal, then first pushed. */
class MinHeap {
  private items: HeapItem[] = [];
  get size(): number {
    return this.items.length;
  }
  private less(a: HeapItem, b: HeapItem): boolean {
    return a.f < b.f || (a.f === b.f && (a.h < b.h || (a.h === b.h && a.seq < b.seq)));
  }
  push(item: HeapItem): void {
    const items = this.items;
    items.push(item);
    let i = items.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!this.less(items[i], items[parent])) break;
      [items[i], items[parent]] = [items[parent], items[i]];
      i = parent;
    }
  }
  pop(): HeapItem | undefined {
    const items = this.items;
    const top = items[0];
    const last = items.pop();
    if (items.length > 0 && last) {
      items[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < items.length && this.less(items[l], items[m])) m = l;
        if (r < items.length && this.less(items[r], items[m])) m = r;
        if (m === i) break;
        [items[i], items[m]] = [items[m], items[i]];
        i = m;
      }
    }
    return top;
  }
}

/** A found route. */
export interface Route<K> {
  /** Nodes from start to goal, both included. */
  nodes: K[];
  /** Edge indices walked (into `graph.edges`), one per step; empty for implicit graphs (`astar`). */
  edges: number[];
  /** Total cost (edge weights plus turn costs). */
  cost: number;
}

/** Options of `dijkstra`. */
export interface DijkstraOptions<K> {
  /** Cost of walking an edge (default: its weight). Return Infinity to forbid it. Must be ≥ 0. */
  cost?: (edge: Required<GraphEdge<K>>, index: number, from: K) => number;
  /**
   * Extra cost of arriving by edge `previous` and leaving by edge `next` at `node` (≥ 0), e.g.
   * a penalty for changing roads. Makes the search run over (node, arriving edge) states, so
   * it stays exact. Not called at the start.
   */
  turnCost?: (previous: number, next: number, node: K) => number;
  /** A lower bound of the remaining cost from a node to the goal (≥ 0, never overestimating): turns Dijkstra into A*. */
  heuristic?: (node: K) => number;
}

/**
 * The cheapest route from `from` to `to`, or null when unreachable. Among equal-cost routes
 * the one found first wins (heap ties go to the lower heuristic, then the earlier push, and
 * neighbours are pushed in edge-list order), so the answer is the same on every run.
 *
 *   // 1 per segment plus 3 for every change of road:
 *   dijkstra(roads, a, b, { turnCost: (p, n) => (roadOf[p] === roadOf[n] ? 0 : 3) })
 *   → { nodes, edges, cost }
 */
export function dijkstra<K>(graph: Graph<K>, from: K, to: K, options: DijkstraOptions<K> = {}): Route<K> | null {
  if (!graph.adjacency.has(from)) return from === to ? { nodes: [from], edges: [], cost: 0 } : null;
  const index = new Map<K, number>();
  graph.nodes.forEach((node, i) => index.set(node, i));
  const turns = options.turnCost;
  // State: node index, or with turn costs node·(E + 1) + (arriving edge + 1).
  const stride = turns ? graph.edges.length + 1 : 1;
  const nodeOf = (state: number) => Math.floor(state / stride);
  const edgeOf = (state: number) => (turns ? (state % stride) - 1 : -1);
  const best = new Map<number, number>();
  const parent = new Map<number, number>();
  const parentEdge = new Map<number, number>();
  const closed = new Set<number>();
  const heap = new MinHeap();
  const h = (node: K) => Math.max(0, options.heuristic?.(node) ?? 0);
  const start = (index.get(from) ?? 0) * stride;
  const goal = index.get(to);
  best.set(start, 0);
  let seq = 0;
  heap.push({ f: h(from), h: h(from), seq: seq++, state: start });
  while (heap.size > 0) {
    const item = heap.pop();
    if (!item || closed.has(item.state)) continue;
    closed.add(item.state);
    const node = nodeOf(item.state);
    const g = best.get(item.state) ?? 0;
    if (node === goal) {
      const nodes: K[] = [];
      const edges: number[] = [];
      let state: number | undefined = item.state;
      while (state !== undefined) {
        nodes.push(graph.nodes[nodeOf(state)]);
        const e = parentEdge.get(state);
        if (e !== undefined) edges.push(e);
        state = parent.get(state);
      }
      return { nodes: nodes.reverse(), edges: edges.reverse(), cost: g };
    }
    const key = graph.nodes[node];
    const arriving = edgeOf(item.state);
    for (const step of graph.adjacency.get(key) ?? []) {
      const edge = graph.edges[step.edge];
      let c = options.cost ? options.cost(edge, step.edge, key) : step.weight;
      if (turns && arriving >= 0) c += turns(arriving, step.edge, key);
      if (!(c >= 0) || c === Infinity) continue;
      const target = index.get(step.to) ?? 0;
      const nextState = turns ? target * stride + step.edge + 1 : target;
      if (closed.has(nextState)) continue;
      const ng = g + c;
      const known = best.get(nextState);
      if (known !== undefined && known <= ng) continue;
      best.set(nextState, ng);
      parent.set(nextState, item.state);
      parentEdge.set(nextState, step.edge);
      const hn = h(step.to);
      heap.push({ f: ng + hn, h: hn, seq: seq++, state: nextState });
    }
  }
  return null;
}

/** Options of `astar`: an implicit graph given by functions. */
export interface AStarOptions<N> {
  start: N;
  /** The goal node, or a test for any acceptable goal. */
  goal: N | ((node: N) => boolean);
  /** Outgoing steps of a node, in preference order. A cost must be ≥ 0; Infinity forbids the step. */
  neighbors: (node: N) => Iterable<{ node: N; cost: number }>;
  /** Lower bound of the remaining cost (≥ 0, admissible). Default 0 (plain Dijkstra). */
  heuristic?: (node: N) => number;
  /** Identity of a node (default: the node itself), so object nodes can be compared. */
  key?: (node: N) => string | number;
  /** Stop after expanding this many nodes and return null. Default 100 000. */
  maxExpanded?: number;
}

/**
 * A* over a graph you describe with functions (nodes can be anything: grid cells, corners of
 * laid-out panels, states). Returns the cheapest route or null. With an admissible heuristic
 * the route is optimal; ties go to the lower heuristic, then to the step listed first.
 * `edges` is empty in the result (an implicit graph has no edge list).
 *
 *   astar({
 *     start: seedCorner, goal: (c) => targets.has(c.id),
 *     neighbors: (c) => joints.get(c.id) ?? [],
 *     heuristic: (c) => Math.abs(c.x - goalX) + Math.abs(c.y - goalY),
 *     key: (c) => c.id,
 *   })
 */
export function astar<N>(options: AStarOptions<N>): Route<N> | null {
  const keyOf = options.key ?? ((node: N) => node as unknown as string | number);
  const isGoal =
    typeof options.goal === "function"
      ? (options.goal as (node: N) => boolean)
      : (() => {
          const goalKey = keyOf(options.goal as N);
          return (node: N) => keyOf(node) === goalKey;
        })();
  const h = (node: N) => Math.max(0, options.heuristic?.(node) ?? 0);
  const ids = new Map<string | number, number>();
  const nodes: N[] = [];
  const idOf = (node: N) => {
    const k = keyOf(node);
    let id = ids.get(k);
    if (id === undefined) {
      id = nodes.length;
      ids.set(k, id);
      nodes.push(node);
    }
    return id;
  };
  const best: number[] = [];
  const parent: number[] = [];
  const closed: boolean[] = [];
  const heap = new MinHeap();
  const start = idOf(options.start);
  best[start] = 0;
  parent[start] = -1;
  let seq = 0;
  const h0 = h(options.start);
  heap.push({ f: h0, h: h0, seq: seq++, state: start });
  const cap = options.maxExpanded ?? 100_000;
  let expanded = 0;
  while (heap.size > 0) {
    const item = heap.pop();
    if (!item || closed[item.state]) continue;
    closed[item.state] = true;
    const node = nodes[item.state];
    const g = best[item.state];
    if (isGoal(node)) {
      const path: N[] = [];
      for (let at = item.state; at !== -1; at = parent[at]) path.push(nodes[at]);
      return { nodes: path.reverse(), edges: [], cost: g };
    }
    expanded += 1;
    if (expanded > cap) return null;
    for (const step of options.neighbors(node)) {
      if (!(step.cost >= 0) || step.cost === Infinity) continue;
      const id = idOf(step.node);
      if (closed[id]) continue;
      const ng = g + step.cost;
      if (best[id] !== undefined && best[id] <= ng) continue;
      best[id] = ng;
      parent[id] = item.state;
      const hn = h(step.node);
      heap.push({ f: ng + hn, h: hn, seq: seq++, state: id });
    }
  }
  return null;
}

/* ────────────────────────────────────────────────────────────────────────
 * Grids
 * ──────────────────────────────────────────────────────────────────────── */

/** A grid cell, column x and row y (integers). */
export interface GridCell {
  x: number;
  y: number;
}

/** Options of `gridPath`. */
export interface GridPathOptions {
  /**
   * Cost of stepping from `from` into `to` (a neighbouring cell). Return Infinity (or a
   * negative number) to block it. Default 1 per step (diagonals √2 with `diagonal`). A custom
   * cost prices diagonals itself; keep them ≥ √2 · `minStepCost` so the octile heuristic
   * stays admissible.
   */
  cost?: (to: GridCell, from: GridCell) => number;
  /** Allow 8-way moves. Default false (4-way). Diagonals never cut a blocked corner. */
  diagonal?: boolean;
  /**
   * The smallest cost of one straight step, which scales the heuristic (Manhattan, or octile
   * with `diagonal`) so it never overestimates. Default 1; set it lower when `cost` can
   * return less than 1, or 0 to search without a heuristic.
   */
  minStepCost?: number;
}

const STEPS_4: readonly (readonly [number, number])[] = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
];
const STEPS_8: readonly (readonly [number, number])[] = [...STEPS_4, [1, 1], [-1, 1], [-1, -1], [1, -1]];

/**
 * A* across a `width × height` grid from `start` to `goal`: the cells walked (both ends
 * included) and the total cost, or null when blocked or out of bounds. Neighbours are tried
 * right, down, left, up (then the diagonals), which settles ties.
 *
 *   gridPath(40, 30, { x: 1, y: 1 }, { x: 30, y: 20 }, {
 *     cost: (to) => (walls.has(to.y * 40 + to.x) ? Infinity : 1),
 *   })?.nodes
 */
export function gridPath(
  width: number,
  height: number,
  start: GridCell,
  goal: GridCell,
  options: GridPathOptions = {},
): Route<GridCell> | null {
  const w = Math.trunc(width);
  const hgt = Math.trunc(height);
  const inside = (c: GridCell) => c.x >= 0 && c.y >= 0 && c.x < w && c.y < hgt;
  if (!inside(start) || !inside(goal)) return null;
  const diagonal = options.diagonal ?? false;
  const steps = diagonal ? STEPS_8 : STEPS_4;
  const unit = Math.max(0, options.minStepCost ?? 1);
  const cost = options.cost;
  const blocked = (to: GridCell, from: GridCell) => {
    const c = cost ? cost(to, from) : 1;
    return !(c >= 0) || c === Infinity;
  };
  return astar<GridCell>({
    start: { x: Math.trunc(start.x), y: Math.trunc(start.y) },
    goal: (c) => c.x === goal.x && c.y === goal.y,
    key: (c) => c.y * w + c.x,
    heuristic: (c) => {
      const dx = Math.abs(c.x - goal.x);
      const dy = Math.abs(c.y - goal.y);
      if (!diagonal) return unit * (dx + dy);
      return unit * (Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy));
    },
    neighbors: (c) => {
      const out: { node: GridCell; cost: number }[] = [];
      for (const [dx, dy] of steps) {
        const to = { x: c.x + dx, y: c.y + dy };
        if (!inside(to)) continue;
        if (dx !== 0 && dy !== 0) {
          // No corner cutting: both orthogonal cells must be enterable.
          if (blocked({ x: c.x + dx, y: c.y }, c) || blocked({ x: c.x, y: c.y + dy }, c)) continue;
        }
        const base = cost ? cost(to, c) : 1;
        out.push({ node: to, cost: dx !== 0 && dy !== 0 && !cost ? Math.SQRT2 : base });
      }
      return out;
    },
  });
}

/* ────────────────────────────────────────────────────────────────────────
 * Spanning tree
 * ──────────────────────────────────────────────────────────────────────── */

/** One edge of a spanning tree: point indices and its length. */
export interface SpanningEdge {
  /** The point already in the tree. */
  from: number;
  /** The point it brings in. */
  to: number;
  /** Euclidean length (or your `distance`), not rounded. */
  length: number;
}

/**
 * Minimum spanning tree over points (Prim, O(n²), fine for a few hundred points): `n − 1`
 * edges in the order they join, starting from point `start` (default 0). Ties go to the lower
 * index. A custom `distance(i, j)` (symmetric, ≥ 0; Infinity = no edge) gives an MST of any
 * complete graph; disconnected parts are then left out, so check `edges.length`.
 *
 *   minimumSpanningTree(sites).map((e) => [sites[e.from], sites[e.to]])
 */
export function minimumSpanningTree(
  points: readonly XY[],
  options: { start?: number; distance?: (i: number, j: number) => number } = {},
): SpanningEdge[] {
  const n = points.length;
  if (n < 2) return [];
  const measure = options.distance ?? ((i: number, j: number) => dist(points[i], points[j]));
  const start = Math.min(n - 1, Math.max(0, Math.trunc(options.start ?? 0)));
  const inTree = new Array<boolean>(n).fill(false);
  const bestLength = new Array<number>(n).fill(Infinity);
  const bestFrom = new Array<number>(n).fill(-1);
  const edges: SpanningEdge[] = [];
  let current = start;
  inTree[current] = true;
  for (let added = 1; added < n; added += 1) {
    for (let j = 0; j < n; j += 1) {
      if (inTree[j]) continue;
      const d = measure(current, j);
      if (d < bestLength[j] || (d === bestLength[j] && current < bestFrom[j])) {
        bestLength[j] = d;
        bestFrom[j] = current;
      }
    }
    let next = -1;
    for (let j = 0; j < n; j += 1) {
      if (inTree[j] || bestLength[j] === Infinity) continue;
      if (next === -1 || bestLength[j] < bestLength[next]) next = j;
    }
    if (next === -1) break;
    inTree[next] = true;
    edges.push({ from: bestFrom[next], to: next, length: bestLength[next] });
    current = next;
  }
  return edges;
}

/* ────────────────────────────────────────────────────────────────────────
 * Tours
 * ──────────────────────────────────────────────────────────────────────── */

/** One round of `tourRounds`. */
export interface TourRound {
  /** 0 for the nearest-neighbour tour, then 1, 2… for each 2-opt pass. */
  round: number;
  /** Point indices in visiting order, starting at `start` (a closed tour returns to it implicitly). */
  order: number[];
  /** Total length (closing leg included when closed), not rounded. */
  length: number;
  /**
   * The 2-opt moves applied in this round, in order: each `[i, j]` reverses positions `i…j`
   * of the order left by the move before it (the previous round's order for the first).
   * Empty for round 0.
   */
  swaps: [number, number][];
  /** True on the last round when a further pass found no shortening move (the route is "learned"). */
  learned: boolean;
}

/** Options of `tourRounds`. */
export interface TourOptions {
  /** Index of the first point. Default 0. */
  start?: number;
  /** Return to the start (a loop). Default true; false gives an open path from `start`. */
  closed?: boolean;
  /** At most this many 2-opt rounds. Default 50. */
  maxRounds?: number;
  /** Distance between points i and j (symmetric, ≥ 0). Default Euclidean. */
  distance?: (i: number, j: number) => number;
}

/**
 * A route through every point: round 0 is the nearest-neighbour tour from `start` (ties to
 * the lower index), and each later round is one full 2-opt pass (first improvement, positions
 * scanned in order) that strictly shortens it. The last round has `learned: true` when no
 * 2-opt move can shorten it any more (false only if `maxRounds` stopped the search first).
 * Every round is returned so a page can replay the improvement; the start stays first
 * throughout. About 2 ms for 61 points.
 *
 *   const rounds = tourRounds(flowers);
 *   const learned = rounds[rounds.length - 1].order;
 *   rounds[3].swaps.length            // moves in round 3
 *   tourCrossings(flowers, rounds[2].order) - tourCrossings(flowers, rounds[3].order)
 */
export function tourRounds(points: readonly XY[], options: TourOptions = {}): TourRound[] {
  const n = points.length;
  const closed = options.closed ?? true;
  const d = options.distance ?? ((i: number, j: number) => dist(points[i], points[j]));
  if (n === 0) return [{ round: 0, order: [], length: 0, swaps: [], learned: true }];
  const start = Math.min(n - 1, Math.max(0, Math.trunc(options.start ?? 0)));
  // Nearest neighbour.
  const order = [start];
  const visited = new Array<boolean>(n).fill(false);
  visited[start] = true;
  for (let k = 1; k < n; k += 1) {
    const last = order[order.length - 1];
    let next = -1;
    let bestD = Infinity;
    for (let j = 0; j < n; j += 1) {
      if (visited[j]) continue;
      const dj = d(last, j);
      if (next === -1 || dj < bestD) {
        next = j;
        bestD = dj;
      }
    }
    visited[next] = true;
    order.push(next);
  }
  const lengthOf = (o: number[]) => {
    let total = 0;
    for (let i = 1; i < o.length; i += 1) total += d(o[i - 1], o[i]);
    if (closed && o.length > 1) total += d(o[o.length - 1], o[0]);
    return total;
  };
  const rounds: TourRound[] = [{ round: 0, order: [...order], length: lengthOf(order), swaps: [], learned: false }];
  const maxRounds = Math.max(0, Math.trunc(options.maxRounds ?? 50));
  const current = [...order];
  // A move must save more than this to count, so float noise never loops.
  const epsilon = 1e-9 * Math.max(1, rounds[0].length);
  let learned = false;
  // One pass beyond maxRounds may run to discover that the last kept round is learned.
  for (let r = 1; r <= maxRounds + 1; r += 1) {
    const swaps: [number, number][] = [];
    for (let i = 1; i < n - 1; i += 1) {
      for (let j = i + 1; j < n; j += 1) {
        const a = current[i - 1];
        const b = current[i];
        const c = current[j];
        const hasNext = j + 1 < n || closed;
        const e = current[(j + 1) % n];
        const before = d(a, b) + (hasNext ? d(c, e) : 0);
        const after = d(a, c) + (hasNext ? d(b, e) : 0);
        if (after < before - epsilon) {
          for (let lo = i, hi = j; lo < hi; lo += 1, hi -= 1) [current[lo], current[hi]] = [current[hi], current[lo]];
          swaps.push([i, j]);
        }
      }
    }
    if (swaps.length === 0) {
      learned = true;
      break;
    }
    if (r > maxRounds) break;
    rounds.push({ round: r, order: [...current], length: lengthOf(current), swaps, learned: false });
  }
  rounds[rounds.length - 1].learned = learned;
  return rounds;
}

function segmentsCross(p1: XY, p2: XY, p3: XY, p4: XY): boolean {
  const orient = (a: XY, b: XY, c: XY) => {
    const v = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    return v > 0 ? 1 : v < 0 ? -1 : 0;
  };
  const o1 = orient(p1, p2, p3);
  const o2 = orient(p1, p2, p4);
  const o3 = orient(p3, p4, p1);
  const o4 = orient(p3, p4, p2);
  return o1 * o2 < 0 && o3 * o4 < 0;
}

/**
 * How many pairs of a route's legs properly cross (touching ends and collinear overlaps do
 * not count). Legs sharing a point are skipped. With `closed` (default true) the closing leg
 * counts too. O(n²). `tourCrossings(points, rounds[0].order)`.
 */
export function tourCrossings(points: readonly XY[], order: readonly number[], closed = true): number {
  const legs: [number, number][] = [];
  for (let i = 1; i < order.length; i += 1) legs.push([order[i - 1], order[i]]);
  if (closed && order.length > 2) legs.push([order[order.length - 1], order[0]]);
  let count = 0;
  for (let i = 0; i < legs.length; i += 1) {
    for (let j = i + 1; j < legs.length; j += 1) {
      const [a, b] = legs[i];
      const [c, e] = legs[j];
      if (a === c || a === e || b === c || b === e) continue;
      if (segmentsCross(points[a], points[b], points[c], points[e])) count += 1;
    }
  }
  return count;
}

/* ────────────────────────────────────────────────────────────────────────
 * Polylines
 * ──────────────────────────────────────────────────────────────────────── */

/**
 * The points of a route, rounded (`digits`, default 2), with consecutive duplicates dropped:
 * ready for `<polyline points>` or a motion path.
 *
 *   const line = routePolyline(route.nodes, (id) => doors.get(id)!);
 *   <polyline points={line.map((p) => `${p.x},${p.y}`).join(" ")} />
 */
export function routePolyline<K>(path: readonly K[], position: (node: K) => XY, options: { digits?: number } = {}): Point[] {
  const out: Point[] = [];
  for (const node of path) {
    const p = position(node);
    const q = { x: round(p.x, options.digits), y: round(p.y, options.digits) };
    const last = out[out.length - 1];
    if (!last || last.x !== q.x || last.y !== q.y) out.push(q);
  }
  return out;
}

/** A point found by arc length. */
export interface PolylineSample {
  x: number;
  y: number;
  /** Direction of travel in radians (0 = +x, clockwise on screen); 0 for a single point. */
  angle: number;
  /** Index of the segment the point is on (points[segment] → points[segment + 1]). */
  segment: number;
  /** Arc length from the start, clamped to [0, length]. */
  distance: number;
}

/** Arc-length access to a polyline. */
export interface PolylineSampler {
  /** Total length. */
  length: number;
  /** Arc length at each point (first 0, last `length`). */
  cumulative: number[];
  /** The point `distance` along the line (clamped). */
  at(distance: number): PolylineSample;
  /** The point at fraction `t` (0–1, clamped) of the length. */
  atFraction(t: number): PolylineSample;
  /** `count` (≥ 2) points evenly spaced by arc length, both ends included. */
  resample(count: number): PolylineSample[];
}

/**
 * Arc-length sampler for a polyline: constant-speed travel along a route (`at(speed · t)`),
 * durations from `length`, evenly spaced markers. Results are not rounded (animation data;
 * round before markup) and `angle` uses `Math.atan2`, so keep it out of server markup or round
 * it. An empty line samples as (0, 0).
 *
 *   const s = polylineSampler(line);
 *   const ms = Math.min(1200, (s.length / speed) * 1000);
 *   const p = s.atFraction(progress);     // marker position this frame
 */
export function polylineSampler(points: readonly XY[]): PolylineSampler {
  const cumulative: number[] = [];
  let total = 0;
  points.forEach((p, i) => {
    if (i > 0) total += dist(points[i - 1], p);
    cumulative.push(total);
  });
  const angleOf = (i: number) => {
    if (points.length < 2) return 0;
    const a = points[Math.min(i, points.length - 2)];
    const b = points[Math.min(i, points.length - 2) + 1];
    return Math.atan2(b.y - a.y, b.x - a.x);
  };
  const at = (distance: number): PolylineSample => {
    if (points.length === 0) return { x: 0, y: 0, angle: 0, segment: 0, distance: 0 };
    const target = Math.min(total, Math.max(0, Number.isFinite(distance) ? distance : 0));
    if (points.length === 1) return { x: points[0].x, y: points[0].y, angle: 0, segment: 0, distance: 0 };
    // Binary search for the segment whose end reaches the target.
    let lo = 1;
    let hi = points.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cumulative[mid] < target) lo = mid + 1;
      else hi = mid;
    }
    // Skip zero-length segments so the angle is meaningful.
    let seg = lo - 1;
    while (seg < points.length - 2 && cumulative[seg + 1] === cumulative[seg]) seg += 1;
    const a = points[seg];
    const b = points[seg + 1];
    const span = cumulative[seg + 1] - cumulative[seg];
    const t = span > 0 ? (target - cumulative[seg]) / span : 0;
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, angle: angleOf(seg), segment: seg, distance: target };
  };
  return {
    length: total,
    cumulative,
    at,
    atFraction: (t) => at((Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 0) * total),
    resample: (count) => {
      const k = Math.max(2, Math.trunc(count));
      return Array.from({ length: k }, (_, i) => at((total * i) / (k - 1)));
    },
  };
}
