/**
 * Set similarity and clustering for small collections (tens to a few hundred items):
 * Jaccard similarity and distance matrices, agglomerative clustering (single, complete and
 * average linkage) as a merge list with heights, cutting the tree at a height, dendrogram
 * leaf order, and classical multidimensional scaling with a deterministic eigen solver.
 * Pure: no React, no DOM, no clock, no randomness. Import by path:
 *
 *   import { jaccardDistances, agglomerate, cutTree, dendrogramOrder, classicalMDS } from "@/portfolios/kit/cluster";
 *   const tags = profile.projects.map((p) => p.tags.map(canonicalTag));
 *   const d = jaccardDistances(tags);            // 0 = same tags, 1 = none shared
 *   const merges = agglomerate(d, "average");     // n − 1 merges, heights non-decreasing
 *   cutTree(merges, 0.6)                          // groups of project indices
 *   dendrogramOrder(merges)                       // leaf order with no crossing branches
 *   classicalMDS(d)                               // [[x, y], …] in distance units
 *
 * Determinism: only +, −, ×, ÷ and `Math.sqrt` (IEEE exact rounding), no trig or
 * randomness, so Node and every browser produce the same bits and the results can be computed
 * at module scope or during render. Ties have stated winners (lower leaf index first). Heights
 * and coordinates are data in distance units: round them (geometry.ts `round`) or map them
 * through a scale before they reach markup.
 *
 * Honesty: a Jaccard value is a ratio of real counts (shared tags ÷ tags in either); a
 * cluster or an MDS position is a computed arrangement, not a fact about the record. Say so
 * where it is shown ("grouped by shared tags", "placed by tag overlap").
 *
 * Sections: Jaccard · agglomerative clustering · cutting and ordering · eigen solver and MDS.
 */

/* ────────────────────────────────────────────────────────────────────────
 * Jaccard
 * ──────────────────────────────────────────────────────────────────────── */

/** Options of `jaccard` and `jaccardDistances`. */
export interface JaccardOptions {
  /** Similarity of two empty sets (undefined in theory). Default 1: they are identical. */
  empty?: number;
}

function toSet<T>(items: Iterable<T>): ReadonlySet<T> {
  return items instanceof Set ? (items as ReadonlySet<T>) : new Set(items);
}

function jaccardOfSets<T>(a: ReadonlySet<T>, b: ReadonlySet<T>, empty: number): number {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let shared = 0;
  for (const item of small) if (large.has(item)) shared += 1;
  const union = a.size + b.size - shared;
  return union === 0 ? empty : shared / union;
}

/**
 * Jaccard similarity |A ∩ B| / |A ∪ B| of two collections (duplicates ignored; items
 * compared with `===`, so canonicalise strings first). 1 = same items, 0 = nothing shared.
 * `jaccard(["Next.js", "Hono"], ["Hono", "Stripe"]) → 1/3`.
 */
export function jaccard<T>(a: Iterable<T>, b: Iterable<T>, options: JaccardOptions = {}): number {
  return jaccardOfSets(toSet(a), toSet(b), options.empty ?? 1);
}

/**
 * The n × n Jaccard distance matrix (1 − similarity): symmetric, 0 on the diagonal, values in
 * [0, 1]. Each collection is turned into a Set once. Feed it to `agglomerate` or `classicalMDS`.
 */
export function jaccardDistances<T>(collections: readonly Iterable<T>[], options: JaccardOptions = {}): number[][] {
  const sets = collections.map(toSet);
  const empty = options.empty ?? 1;
  const n = sets.length;
  const matrix = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      const d = 1 - jaccardOfSets(sets[i], sets[j], empty);
      matrix[i][j] = d;
      matrix[j][i] = d;
    }
  }
  return matrix;
}

/* ────────────────────────────────────────────────────────────────────────
 * Agglomerative clustering
 * ──────────────────────────────────────────────────────────────────────── */

/**
 * How the distance between two groups is measured. "single": closest pair (chains form);
 * "complete": farthest pair (tight groups); "average": mean of all pairs (UPGMA).
 */
export type Linkage = "single" | "complete" | "average";

/** One merge of `agglomerate`, in the convention of SciPy's linkage matrix. */
export interface Merge {
  /** Id of the new cluster: `n + k` for the k-th merge (leaves are 0…n−1). */
  id: number;
  /** Ids of the two clusters joined; `left` holds the lower leaf index. */
  left: number;
  right: number;
  /** Linkage distance at which they join (non-decreasing along the list for these linkages). */
  height: number;
  /** Leaves in the new cluster. */
  size: number;
}

/**
 * Agglomerative (bottom-up) clustering of n items from a distance matrix: repeatedly joins
 * the two closest clusters under `linkage` (default "average") until one is left, returning
 * the `n − 1` merges in order. Ties go to the pair whose lower leaf index is smallest, then to
 * the second cluster's lower leaf index, so the tree is the same on every run. Only the upper
 * triangle `distances[i][j]` (i < j) is read. Naive O(n³): about 5 ms for 61 items.
 *
 *   const merges = agglomerate(jaccardDistances(tags), "complete");
 *   merges.at(-1)?.height    // the root's height
 */
export function agglomerate(distances: readonly (readonly number[])[], linkage: Linkage = "average"): Merge[] {
  const n = distances.length;
  if (n < 2) return [];
  // Slot i holds the cluster whose lowest leaf is i (the merged cluster keeps the lower slot).
  const d = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i === j ? 0 : i < j ? distances[i][j] : distances[j][i])),
  );
  const active = new Array<boolean>(n).fill(true);
  const id = Array.from({ length: n }, (_, i) => i);
  const size = new Array<number>(n).fill(1);
  const merges: Merge[] = [];
  for (let k = 0; k < n - 1; k += 1) {
    let bi = -1;
    let bj = -1;
    let best = Infinity;
    for (let i = 0; i < n; i += 1) {
      if (!active[i]) continue;
      for (let j = i + 1; j < n; j += 1) {
        if (!active[j]) continue;
        const v = d[i][j];
        if (bi === -1 || v < best) {
          best = v;
          bi = i;
          bj = j;
        }
      }
    }
    const merged = n + k;
    merges.push({ id: merged, left: id[bi], right: id[bj], height: best, size: size[bi] + size[bj] });
    for (let m = 0; m < n; m += 1) {
      if (!active[m] || m === bi || m === bj) continue;
      const a = d[m][bi];
      const b = d[m][bj];
      const v =
        linkage === "single"
          ? Math.min(a, b)
          : linkage === "complete"
            ? Math.max(a, b)
            : (size[bi] * a + size[bj] * b) / (size[bi] + size[bj]);
      d[m][bi] = v;
      d[bi][m] = v;
    }
    active[bj] = false;
    size[bi] += size[bj];
    id[bi] = merged;
  }
  return merges;
}

/* ────────────────────────────────────────────────────────────────────────
 * Cutting and ordering
 * ──────────────────────────────────────────────────────────────────────── */

function leafCountOf(merges: readonly Merge[], leafCount?: number): number {
  return leafCount === undefined ? merges.length + 1 : Math.max(0, Math.trunc(leafCount));
}

/**
 * The groups left when the tree is cut at `height`: every merge at or below it (with a
 * 1e-9 tolerance, so a cut set to a merge height includes that merge) is applied. Returns the
 * groups as arrays of leaf indices, each ascending, groups ordered by their lowest leaf.
 * `cutTree(merges, -1)` → every leaf alone; `cutTree(merges, Infinity)` → one group.
 * `leafCount` defaults to `merges.length + 1` (a full tree).
 *
 *   const groups = cutTree(merges, cut);
 *   `cut at ${round(cut)}: ${groups.length} groups, ${groups.filter((g) => g.length === 1).length} of them single`
 */
export function cutTree(merges: readonly Merge[], height: number, leafCount?: number): number[][] {
  const n = leafCountOf(merges, leafCount);
  const parent = Array.from({ length: n + merges.length }, (_, i) => i);
  const find = (x: number): number => {
    let root = x;
    while (parent[root] !== root) root = parent[root];
    while (parent[x] !== root) {
      const next = parent[x];
      parent[x] = root;
      x = next;
    }
    return root;
  };
  const limit = height + 1e-9 * Math.max(1, Math.abs(height));
  for (const merge of merges) {
    if (!(merge.height <= limit)) continue;
    const a = find(merge.left);
    const b = find(merge.right);
    parent[a] = merge.id;
    parent[b] = merge.id;
  }
  const groups = new Map<number, number[]>();
  for (let leaf = 0; leaf < n; leaf += 1) {
    const root = find(leaf);
    const group = groups.get(root);
    if (group) group.push(leaf);
    else groups.set(root, [leaf]);
  }
  return [...groups.values()];
}

/**
 * Leaf indices in dendrogram order: an in-order walk from the root, `left` branch first, so
 * drawing leaves in this order gives a tree with no crossing branches (each cluster's leaves
 * are contiguous). With an incomplete merge list, the remaining roots follow one another by
 * lowest leaf. `dendrogramOrder([]) → [0]` (one leaf).
 */
export function dendrogramOrder(merges: readonly Merge[], leafCount?: number): number[] {
  const n = leafCountOf(merges, leafCount);
  const children = new Map<number, [number, number]>();
  const used = new Set<number>();
  for (const merge of merges) {
    children.set(merge.id, [merge.left, merge.right]);
    used.add(merge.left);
    used.add(merge.right);
  }
  const lowest = new Map<number, number>();
  const lowOf = (node: number): number => {
    if (node < n) return node;
    const cached = lowest.get(node);
    if (cached !== undefined) return cached;
    const [l, r] = children.get(node) ?? [node, node];
    const v = Math.min(lowOf(l), lowOf(r));
    lowest.set(node, v);
    return v;
  };
  const roots: number[] = [];
  for (let leaf = 0; leaf < n; leaf += 1) if (!used.has(leaf)) roots.push(leaf);
  for (const merge of merges) if (!used.has(merge.id)) roots.push(merge.id);
  roots.sort((a, b) => lowOf(a) - lowOf(b));
  const order: number[] = [];
  for (const root of roots) {
    const stack = [root];
    while (stack.length > 0) {
      const node = stack.pop() ?? 0;
      const pair = children.get(node);
      if (!pair) {
        order.push(node);
        continue;
      }
      stack.push(pair[1], pair[0]); // left is popped first
    }
  }
  return order;
}

/* ────────────────────────────────────────────────────────────────────────
 * Eigen solver and MDS
 * ──────────────────────────────────────────────────────────────────────── */

/** Eigen decomposition of a symmetric matrix. */
export interface SymmetricEigen {
  /** Eigenvalues, largest first. */
  values: number[];
  /** `vectors[k]` is the unit eigenvector of `values[k]`, signed so its largest-magnitude entry is positive. */
  vectors: number[][];
}

/**
 * Eigenvalues and eigenvectors of a real symmetric matrix by the cyclic Jacobi method
 * (rotations until the off-diagonal part vanishes; Numerical Recipes §11.1). Deterministic:
 * a fixed sweep order and arithmetic plus `Math.sqrt` only, so every engine gives the same
 * bits, and each vector's sign is fixed (largest-magnitude entry positive; the first on a
 * tie). Equal eigenvalues keep the order of their diagonal positions. Only the upper
 * triangle is read. O(n³) per sweep, usually under 10 sweeps; fine up to a few hundred rows.
 *
 *   symmetricEigen([[2, 1], [1, 2]]) → { values: [3, 1], vectors: [[0.707…, 0.707…], [0.707…, -0.707…]] }
 */
export function symmetricEigen(matrix: readonly (readonly number[])[]): SymmetricEigen {
  const n = matrix.length;
  const a = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i <= j ? matrix[i][j] : matrix[j][i])),
  );
  const v = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j): number => (i === j ? 1 : 0)));
  for (let sweep = 0; sweep < 100; sweep += 1) {
    let off = 0;
    for (let p = 0; p < n; p += 1) for (let q = p + 1; q < n; q += 1) off += Math.abs(a[p][q]);
    if (off === 0) break;
    const threshold = sweep < 3 ? (0.2 * off) / (n * n) : 0;
    for (let p = 0; p < n - 1; p += 1) {
      for (let q = p + 1; q < n; q += 1) {
        const apq = a[p][q];
        const g = 100 * Math.abs(apq);
        if (sweep > 3 && Math.abs(a[p][p]) + g === Math.abs(a[p][p]) && Math.abs(a[q][q]) + g === Math.abs(a[q][q])) {
          a[p][q] = 0;
          a[q][p] = 0;
          continue;
        }
        if (Math.abs(apq) <= threshold) continue;
        const diff = a[q][q] - a[p][p];
        let t: number;
        if (Math.abs(diff) + g === Math.abs(diff)) {
          t = apq / diff;
        } else {
          const theta = (0.5 * diff) / apq;
          t = 1 / (Math.abs(theta) + Math.sqrt(1 + theta * theta));
          if (theta < 0) t = -t;
        }
        const c = 1 / Math.sqrt(1 + t * t);
        const s = t * c;
        const tau = s / (1 + c);
        const h = t * apq;
        a[p][p] -= h;
        a[q][q] += h;
        a[p][q] = 0;
        a[q][p] = 0;
        for (let j = 0; j < n; j += 1) {
          if (j !== p && j !== q) {
            const ajp = a[j][p];
            const ajq = a[j][q];
            const np = ajp - s * (ajq + ajp * tau);
            const nq = ajq + s * (ajp - ajq * tau);
            a[j][p] = np;
            a[p][j] = np;
            a[j][q] = nq;
            a[q][j] = nq;
          }
          const vjp = v[j][p];
          const vjq = v[j][q];
          v[j][p] = vjp - s * (vjq + vjp * tau);
          v[j][q] = vjq + s * (vjp - vjq * tau);
        }
      }
    }
  }
  const order = Array.from({ length: n }, (_, i) => i).sort((x, y) => a[y][y] - a[x][x] || x - y);
  const vectors = order.map((k) => {
    const vec = v.map((row) => row[k]);
    let big = 0;
    for (let i = 1; i < n; i += 1) if (Math.abs(vec[i]) > Math.abs(vec[big])) big = i;
    return n > 0 && vec[big] < 0 ? vec.map((x) => -x + 0) : vec.map((x) => x + 0);
  });
  return { values: order.map((k) => a[k][k]), vectors };
}

/**
 * Classical (Torgerson) multidimensional scaling: positions in `dimensions` (default 2)
 * whose Euclidean distances best match `distances` (double-centred squared distances, top
 * eigenvectors scaled by √eigenvalue). Returns n points as `[x, y, …]` in distance units,
 * centred on 0, the first axis carrying the most spread. Non-Euclidean inputs such as Jaccard
 * distances give some negative eigenvalues; those axes are 0. The solver is
 * `symmetricEigen`, so the layout is identical on server and client; signs are fixed by its
 * rule, so axes may be mirrored relative to another tool (both are valid). Scale and round
 * before markup; MDS often stacks identical items on one point, so a collision pass
 * (d3-force `forceCollide`) usually follows.
 *
 *   const xy = classicalMDS(jaccardDistances(tags));   // [[0.31, -0.12], …]
 */
export function classicalMDS(distances: readonly (readonly number[])[], dimensions = 2): number[][] {
  const n = distances.length;
  const dims = Math.max(0, Math.trunc(dimensions));
  if (n === 0) return [];
  const sq = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => {
      const d = i === j ? 0 : i < j ? distances[i][j] : distances[j][i];
      return d * d;
    }),
  );
  const rowMean = sq.map((row) => row.reduce((sum, x) => sum + x, 0) / n);
  const grand = rowMean.reduce((sum, x) => sum + x, 0) / n;
  const b = sq.map((row, i) => row.map((x, j) => -0.5 * (x - rowMean[i] - rowMean[j] + grand)));
  const { values, vectors } = symmetricEigen(b);
  return Array.from({ length: n }, (_, i) =>
    Array.from({ length: dims }, (_, k) => {
      const value = values[k] ?? 0;
      // Eigenvalues within float noise of 0 (relative to the largest) count as 0.
      if (!(value > 1e-12 * Math.max(1, Math.abs(values[0] ?? 0)))) return 0;
      return vectors[k][i] * Math.sqrt(value) + 0;
    }),
  );
}
