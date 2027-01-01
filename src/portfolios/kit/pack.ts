/**
 * Ordered packing: cut a list that must keep its order into runs (columns,
 * pages, panels, faces) so the runs come out even. Pure: no React, no DOM, so
 * it runs during render with estimated sizes (SSR-safe, deterministic) and
 * again after mount with measured ones (see `useMeasuredLayout` in ./layout).
 *
 * Four entry points, one engine:
 *
 * | Input           | Exactly `columns` runs    | Fewest runs within `capacity` |
 * |-----------------|---------------------------|-------------------------------|
 * | flat sizes      | `partitionOrdered`        | `paginateOrdered`             |
 * | groups of items | `partitionGroups`         | `paginateGroups`              |
 *
 * The balanced ones first make the tallest run as short as possible, then,
 * among the cuts that reach it, pick the evenest (least sum of squared run
 * sizes). Ties resolve the same way every time. Sizes are in any one unit
 * (px, lines, rows); only their ratios matter. Negative, NaN and infinite
 * sizes count as 0. The results are indices and plain numbers, not rounded:
 * round anything you write into markup.
 *
 * Cost: O(n² · runs) for n items (O(n² · runs²) with a `splitPenalty`), a few
 * milliseconds for the few hundred items a portfolio has.
 */

/* ── Engine ──────────────────────────────────────────────────────────── */

/** The atoms (items) to cut and how a run's size is counted. Internal. */
interface Plan {
  n: number;
  /** Atom indices where a run may start (always 0 first), then `n`. */
  pos: number[];
  /** Prefix sums of atom weight (size, plus the group head on a group's first atom). */
  prefix: Float64Array;
  /** Prefix counts of group starts. */
  starts: Int32Array;
  /** Atom continues a group (a run opening on it opens mid-group). */
  mid: Uint8Array;
  /** Size added to a run that opens on this atom mid-group. */
  carryHead: Float64Array;
  /** Size added to a run that ends just before an atom that continues its group. */
  carryFoot: number;
  /** Size added between two groups in one run (between two items for the flat packers). */
  gap: number;
  /** Size added to the first run. */
  lead: number;
  /** A run holds at least this many atoms (unless it is the only run). */
  minAtoms: number;
  /** Comparison tolerance for float sums. */
  tol: number;
}

/** A size as the packers read it: finite and ≥ 0, anything else counts as 0. */
const clean = (value: number | undefined): number =>
  value !== undefined && Number.isFinite(value) && value > 0 ? value : 0;

/** A count option: an integer ≥ 1 (NaN and smaller values become 1). */
const count = (value: number | undefined, fallback: number): number => {
  const v = value ?? fallback;
  return Number.isFinite(v) && v >= 1 ? Math.floor(v) : v === Infinity ? Number.MAX_SAFE_INTEGER : 1;
};

interface AtomSpec {
  size: number;
  /** Opens a group (the flat packers: every atom). */
  groupStart: boolean;
  /** A run may start here (ignored for atom 0). */
  breakable: boolean;
  /** Group head, counted on a group's first atom. */
  head: number;
  /** Size of the "continued" head when a run opens here mid-group. */
  carryHead: number;
}

function makePlan(
  atoms: readonly AtomSpec[],
  settings: { gap: number; lead: number; carryFoot: number; minAtoms: number },
): Plan {
  const n = atoms.length;
  const prefix = new Float64Array(n + 1);
  const starts = new Int32Array(n + 1);
  const mid = new Uint8Array(n);
  const carryHead = new Float64Array(n);
  const pos: number[] = [0];
  atoms.forEach((atom, i) => {
    prefix[i + 1] = prefix[i] + atom.size + (atom.groupStart ? atom.head : 0);
    starts[i + 1] = starts[i] + (atom.groupStart ? 1 : 0);
    mid[i] = atom.groupStart ? 0 : 1;
    carryHead[i] = atom.carryHead;
    if (i > 0 && atom.breakable) pos.push(i);
  });
  pos.push(n);
  const scale = prefix[n] + settings.gap * n + settings.lead + settings.carryFoot * n;
  return { n, pos, prefix, starts, mid, carryHead, ...settings, tol: 1e-9 * Math.max(1, scale) };
}

/** Size of the run holding atoms [a, b). */
function runSize(p: Plan, a: number, b: number): number {
  let size = p.prefix[b] - p.prefix[a] + p.gap * (p.starts[b] - p.starts[a + 1]);
  if (p.mid[a]) size += p.carryHead[a];
  if (b < p.n && p.mid[b]) size += p.carryFoot;
  if (a === 0) size += p.lead;
  return size;
}

/**
 * Whether atoms [pos[qa], pos[qb]) may form one run. With a capacity, a run
 * that holds no break position (one unbreakable unit) may overflow it alone.
 */
function allowed(p: Plan, qa: number, qb: number, cap: number | null): boolean {
  const a = p.pos[qa];
  const b = p.pos[qb];
  if (b - a < p.minAtoms && !(a === 0 && b === p.n)) return false;
  return cap === null || qb === qa + 1 || runSize(p, a, b) <= cap + p.tol;
}

/** The fewest runs that keep every run within `cap` (units that cannot fit overflow alone). */
function fewestRuns(p: Plan, cap: number): number {
  const m = p.pos.length;
  const fewest = new Array<number>(m).fill(Infinity);
  fewest[0] = 0;
  for (let q = 1; q < m; q++) {
    for (let a = q - 1; a >= 0; a--) {
      if (a < q - 1 && p.prefix[p.pos[q]] - p.prefix[p.pos[a]] > cap + p.tol) break;
      if (fewest[a] + 1 < fewest[q] && allowed(p, a, q, cap)) fewest[q] = fewest[a] + 1;
    }
  }
  return Number.isFinite(fewest[m - 1]) ? fewest[m - 1] : m - 1;
}

/**
 * The best cut into exactly `runs` runs (start atom indices), every run within
 * `cap` when given. Phase 1 finds the lowest tallest run for each number of
 * splits inside groups and picks the splits whose saving beats `penalty` each;
 * phase 2 picks the evenest cut (least sum of squares) that keeps that tallest.
 */
function solve(p: Plan, requested: number, cap: number | null, penalty: number): number[] {
  const m = p.pos.length;
  if (p.n === 0) return [];
  const runs = Math.max(1, Math.min(requested, m - 1, Math.floor(p.n / p.minAtoms) || 1));
  if (runs === 1) return [0];

  const splitAt = (q: number) => (q > 0 && q < m - 1 && p.mid[p.pos[q]] ? 1 : 0);
  let splitPositions = 0;
  for (let q = 1; q < m - 1; q++) splitPositions += splitAt(q);
  const counted = penalty > 0 && splitPositions > 0;
  const S = counted ? Math.min(runs - 1, splitPositions) : 0;
  const S1 = S + 1;
  const index = (j: number, q: number, s: number) => (j * m + q) * S1 + s;

  const table = (combine: (previous: number, size: number) => number, bound: number | null, only: number | null) => {
    const best = new Float64Array((runs + 1) * m * S1).fill(Infinity);
    const from = new Int32Array((runs + 1) * m * S1).fill(-1);
    best[index(0, 0, 0)] = 0;
    for (let j = 1; j <= runs; j++) {
      const qFirst = j === runs ? m - 1 : j;
      const qLast = m - 1 - (runs - j);
      for (let q = qFirst; q <= qLast; q++) {
        const end = p.pos[q];
        for (let a = q - 1; a >= j - 1; a--) {
          const raw = p.prefix[end] - p.prefix[p.pos[a]];
          if (a < q - 1 && cap !== null && raw > cap + p.tol) break;
          if (bound !== null && raw > bound + p.tol) break;
          if (!allowed(p, a, q, cap)) continue;
          const size = runSize(p, p.pos[a], end);
          if (bound !== null && size > bound + p.tol) continue;
          const sa = counted ? splitAt(a) : 0;
          for (let s = sa; s <= S; s++) {
            if (only !== null && j === runs && s !== only) continue;
            const previous = best[index(j - 1, a, s - sa)];
            if (previous === Infinity) continue;
            const value = combine(previous, size);
            const at = index(j, q, s);
            if (value < best[at]) {
              best[at] = value;
              from[at] = a;
            }
          }
        }
      }
    }
    return { best, from };
  };

  // Phase 1: the lowest tallest run per split count, then the split count worth its penalty.
  const tallest = table(Math.max, null, null).best;
  let pickS = -1;
  let pickScore = Infinity;
  for (let s = 0; s <= S; s++) {
    const value = tallest[index(runs, m - 1, s)];
    if (value === Infinity) continue;
    const score = value + penalty * s;
    if (score < pickScore - p.tol) {
      pickScore = score;
      pickS = s;
    }
  }
  if (pickS < 0) return [0];
  const bound = tallest[index(runs, m - 1, pickS)];

  // Phase 2: the evenest cut that keeps that tallest run (and split count).
  const { best, from } = table((previous, size) => previous + size * size, bound, counted ? pickS : null);
  if (best[index(runs, m - 1, pickS)] === Infinity) return [0];
  const cuts: number[] = [];
  let q = m - 1;
  let s = pickS;
  for (let j = runs; j > 0; j--) {
    const a = from[index(j, q, s)];
    if (a < 0) return [0];
    cuts.push(p.pos[a]);
    s -= counted ? splitAt(a) : 0;
    q = a;
  }
  return cuts.reverse();
}

/* ── Flat lists ──────────────────────────────────────────────────────── */

export interface PartitionOptions {
  /** Size added between two neighbouring items in the same run (a CSS `gap`, a rule). Default 0. */
  gap?: number;
  /** Every run holds at least this many items (fewer runs are used when there are too few). Default 1. */
  minItems?: number;
}

/**
 * Cuts an ordered list of sizes into `columns` contiguous runs so the tallest
 * run is as short as possible; among cuts that reach it, the evenest one.
 * Returns the start index of each run (the first is 0). Uses fewer runs only
 * when there are too few items (`n / minItems`); an empty list gives `[]`.
 * Pure and deterministic, so it is safe during render.
 *
 *   partitionOrdered([3, 1, 1, 2, 3], 2)            // → [0, 3]: [3, 1, 1] | [2, 3]
 *   partitionOrdered(heights, 3, { gap: 16 })        // columns of measured cards
 *   sliceRuns(cards, partitionOrdered(heights, 3))   // → the cards per column
 */
export function partitionOrdered(sizes: readonly number[], columns: number, options: PartitionOptions = {}): number[] {
  const atoms = sizes.map((size) => ({ size: clean(size), groupStart: true, breakable: true, head: 0, carryHead: 0 }));
  const plan = makePlan(atoms, {
    gap: clean(options.gap),
    lead: 0,
    carryFoot: 0,
    minAtoms: count(options.minItems, 1),
  });
  return solve(plan, count(columns, 1), null, 0);
}

export interface PaginateOptions {
  /** Size added between two neighbouring items on the same page. Default 0. */
  gap?: number;
  /**
   * True for an item that must not end a page (a heading, a slugline, a label):
   * it moves to the next page with the item it introduces. Chains of them move together.
   */
  keepWithNext?: (index: number) => boolean;
  /**
   * false (default): fill each page in turn, like a printed book (only the last
   * page runs short). true: the same fewest number of pages, sized as evenly as
   * possible (panels, faces, cards).
   */
  balance?: boolean;
}

/**
 * Cuts an ordered list of sizes into the fewest pages that keep every page
 * within `capacity`. Returns the start index of each page (the first is 0).
 * Never fails: an item, or a `keepWithNext` chain with its item, larger than
 * a page gets a page of its own and overflows it. An empty list gives `[]`.
 * A `capacity` of `Infinity` means no limit: one page (`[0]`). A capacity of
 * 0, below 0 or NaN fits nothing, so every unit gets its own page: when the
 * capacity comes from a measurement (`useMeasuredLayout`), don't paginate
 * until a real height has arrived. Pure and deterministic.
 *
 *   paginateOrdered([40, 300, 280, 120], 600)                        // → [0, 2]
 *   paginateOrdered(heights, pageHeight, { keepWithNext: (i) => blocks[i].kind === "heading" })
 */
export function paginateOrdered(sizes: readonly number[], capacity: number, options: PaginateOptions = {}): number[] {
  const { keepWithNext, balance = false } = options;
  const gap = clean(options.gap);
  const cap = clean(capacity);
  const n = sizes.length;
  if (n === 0) return [];
  if (capacity === Infinity) return [0];
  const keep = (i: number) => i < n - 1 && keepWithNext !== undefined && keepWithNext(i);
  const keeps = sizes.map((_, i) => keep(i));
  const values = sizes.map(clean);

  if (balance) {
    const atoms = values.map((size, i) => ({
      size,
      groupStart: true,
      breakable: i === 0 || !keeps[i - 1],
      head: 0,
      carryHead: 0,
    }));
    const plan = makePlan(atoms, { gap, lead: 0, carryFoot: 0, minAtoms: 1 });
    return solve(plan, fewestRuns(plan, cap), cap, 0);
  }

  const starts = [0];
  let used = values[0];
  for (let i = 1; i < n; i++) {
    // The chain this item opens: it and every keep-with-next item after it, plus the item they introduce.
    let need = values[i];
    for (let k = i; keeps[k] && k + 1 < n; k++) need += gap + values[k + 1];
    if (!keeps[i - 1] && used + gap + need > cap + 1e-9 * Math.max(1, cap)) {
      starts.push(i);
      used = values[i];
    } else {
      used += gap + values[i];
    }
  }
  return starts;
}

/**
 * The runs themselves, from start indices as the packers return them.
 *
 *   sliceRuns(["a", "b", "c", "d"], [0, 3]) // → [["a", "b", "c"], ["d"]]
 */
export function sliceRuns<T>(items: readonly T[], starts: readonly number[]): T[][] {
  return starts.map((start, i) => items.slice(start, starts[i + 1] ?? items.length));
}

/* ── Groups ──────────────────────────────────────────────────────────── */

export interface GroupPackOptions {
  /** Size of a group's heading, counted in the run that holds its first item. Default 0. */
  head?: number | ((group: number) => number);
  /** Size added between two groups in the same run (not above a run's first group). Default 0. */
  gap?: number;
  /** The "continued" heading on top of a run that opens inside a group. Default: `head`. */
  carryHead?: number | ((group: number) => number);
  /** A "continued on" note under a run that ends inside a group. Default 0. */
  carryFoot?: number;
  /** Size added to the first run (an intro or lede above the first group). Default 0. */
  lead?: number;
  /** A split inside a group keeps at least this many items on each side. Default 2. */
  minRun?: number;
  /**
   * Which groups may break across runs. "oversize" (default): only a group
   * larger than a run (larger than `capacity`, or with `columns`, than the
   * mean column); every other group stays whole. "any": every group, when
   * that evens the runs out. "never": groups always stay whole.
   */
  split?: "oversize" | "any" | "never";
  /**
   * A split inside a group has to lower the tallest run by more than this
   * (same unit as the sizes), so nearly level runs keep their groups whole.
   * Default 0. About one and a half rows is a good value with `split: "any"`.
   */
  splitPenalty?: number;
}

/** One group's share of a run: items `from` to `to` (exclusive) of group `group`. */
export interface GroupSlice {
  /** Index into the `groups` passed in. */
  group: number;
  /** First item index in the group (inclusive). */
  from: number;
  /** Item index in the group where this slice ends (exclusive). */
  to: number;
  /** The slice opens mid-group: show a "continued" heading. Same as `from > 0`. */
  continued: boolean;
  /** The group goes on in the next run: show a "continued on" note. */
  continues: boolean;
}

export interface GroupPartition {
  /** Each run (column, page, face) as its group slices, in order. */
  runs: GroupSlice[][];
  /** Each run's size as counted (items, heads, gaps, carries, lead). Not rounded. */
  sizes: number[];
}

/** A per-group size option as a function. */
const perGroup = (value: number | ((group: number) => number) | undefined, fallback: (group: number) => number) =>
  value === undefined ? fallback : typeof value === "number" ? () => clean(value) : (group: number) => clean(value(group));

/** Atoms for grouped input; `limit(total)` is the size above which an "oversize" group may split. */
function groupPlan(groups: readonly (readonly number[])[], limit: (total: number) => number, options: GroupPackOptions) {
  const head = perGroup(options.head, () => 0);
  const carryHead = perGroup(options.carryHead, head);
  const gap = clean(options.gap);
  const lead = clean(options.lead);
  const minRun = count(options.minRun, 2);
  const policy = options.split ?? "oversize";

  const wholes = groups.map((items, g) => items.reduce((sum, size) => sum + clean(size), head(g)) + (g === 0 ? lead : 0));
  const total = wholes.reduce((sum, size) => sum + size, 0) + gap * Math.max(0, groups.length - 1);
  const room = limit(total);

  const atoms: AtomSpec[] = [];
  const owner: Array<{ group: number; item: number }> = [];
  groups.forEach((items, g) => {
    const splittable =
      policy === "any" || (policy === "oversize" && wholes[g] > room + 1e-9 * Math.max(1, room));
    const length = items.length;
    if (length === 0) {
      atoms.push({ size: 0, groupStart: true, breakable: true, head: head(g), carryHead: 0 });
      owner.push({ group: g, item: 0 });
      return;
    }
    items.forEach((size, i) => {
      atoms.push({
        size: clean(size),
        groupStart: i === 0,
        breakable: i === 0 || (splittable && i >= minRun && length - i >= minRun),
        head: head(g),
        carryHead: carryHead(g),
      });
      owner.push({ group: g, item: i });
    });
  });
  const plan = makePlan(atoms, { gap, lead, carryFoot: clean(options.carryFoot), minAtoms: 1 });
  return { plan, owner };
}

function toPartition(
  groups: readonly (readonly number[])[],
  plan: Plan,
  owner: ReadonlyArray<{ group: number; item: number }>,
  cuts: readonly number[],
): GroupPartition {
  const runs: GroupSlice[][] = [];
  const sizes: number[] = [];
  cuts.forEach((start, r) => {
    const end = cuts[r + 1] ?? plan.n;
    const slices: GroupSlice[] = [];
    for (let k = start; k < end; k++) {
      const { group, item } = owner[k];
      const last = slices.at(-1);
      if (last && last.group === group) {
        last.to = item + 1;
        continue;
      }
      slices.push({ group, from: item, to: Math.min(item + 1, groups[group].length), continued: item > 0, continues: false });
    }
    for (const slice of slices) slice.continues = slice.to < groups[slice.group].length;
    runs.push(slices);
    sizes.push(runSize(plan, start, end));
  });
  return { runs, sizes };
}

/**
 * Cuts ordered groups of items (skill groups, cases, boxes) into `columns`
 * runs, as level as possible, for forced column breaks: the tallest column as
 * short as it can be, then the evenest. `groups[g][i]` is the size of item
 * `i` of group `g`. Groups stay whole unless `split` allows a break inside
 * one (by default only a group larger than the mean column), keeping
 * `minRun` items on each side; a run that opens mid-group counts `carryHead`.
 * Uses fewer runs only when there are fewer places to break. Never fails;
 * empty groups take their head only. Pure and deterministic.
 *
 *   const { runs } = partitionGroups(
 *     profile.skillGroups.map((group) => group.skills.map(() => 28)),
 *     3,
 *     { head: 40, gap: 24, split: "any", splitPenalty: 42 },
 *   );
 *   // runs[c] → [{ group: 1, from: 4, to: 9, continued: true, continues: false }, …]
 */
export function partitionGroups(
  groups: readonly (readonly number[])[],
  columns: number,
  options: GroupPackOptions = {},
): GroupPartition {
  const k = count(columns, 1);
  const { plan, owner } = groupPlan(groups, (total) => total / k, options);
  return toPartition(groups, plan, owner, solve(plan, k, null, clean(options.splitPenalty)));
}

/**
 * Cuts ordered groups of items into the fewest pages (faces, panels) that
 * keep every page within `capacity`, then sizes them as evenly as possible
 * (the tallest page as short as it can be, then the evenest). Same options and
 * result as `partitionGroups`; with the default `split: "oversize"` only a
 * group larger than a page breaks. Never fails: a unit that cannot fit (an
 * item, or a group that may not split) gets a page of its own and overflows
 * it; compare `sizes` with `capacity` to find those. A `capacity` of
 * `Infinity` means no limit: one run holding every group. A capacity of 0,
 * below 0 or NaN gives one page per unit, so wait for a measured height
 * before paginating. Pure and deterministic.
 *
 *   const pages = paginateGroups(lineCounts, 16, { head: 1.5, carryFoot: 1, lead: 2, split: "any", minRun: 3 });
 */
export function paginateGroups(
  groups: readonly (readonly number[])[],
  capacity: number,
  options: GroupPackOptions = {},
): GroupPartition {
  const cap = capacity === Infinity ? Infinity : clean(capacity);
  const { plan, owner } = groupPlan(groups, () => cap, options);
  const runs = cap === Infinity ? 1 : fewestRuns(plan, cap);
  return toPartition(groups, plan, owner, solve(plan, runs, cap, clean(options.splitPenalty)));
}
