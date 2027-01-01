/**
 * A small, deterministic 2D Verlet world for things that hang: ropes, chains,
 * strings, bunting cords, kite tails and cloth. Pure: no React, no DOM, no
 * randomness, so the same calls give the same numbers on the server and the
 * client. Rendering stays with the portfolio (SVG path, canvas 2D or three).
 *
 * Units: positions in user units (SVG/CSS px), time in ms for `step`,
 * gravity and wind in units/s², speeds in units/s. y points down, as in SVG
 * and canvas, so gravity `{ x: 0, y: 1800 }` pulls down.
 *
 * Points and distance constraints live in typed arrays, solved in insertion
 * order (Gauss–Seidel) with a fixed timestep. A slow frame never explodes the
 * simulation: `step(deltaMs)` banks time in an accumulator and runs at most
 * `maxSubsteps` substeps per call, dropping the rest.
 *
 * First paint and reduced motion: build the same world during render (or at
 * module scope), `settle()` it and render the rounded rest pose with `path()`
 * or `point()`; every number they return is rounded (`round` from
 * ./geometry), so server HTML and the first client render agree. Settling is
 * cheap for ropes (about 1 ms); a 48×28 cloth takes ~50 ms on a desktop, which
 * is long-task territory on phones, so for cloth paint a static or baked drape
 * first and settle inside the effect (never during every render).
 *
 *   const rest = useMemo(() => {
 *     const world = createVerletWorld({ gravity: { x: 0, y: 1800 } });
 *     const cord = buildRope(world, { points: [{ x: 20, y: 40 }, { x: 380, y: 40 }], segments: 18, slack: 1.12 });
 *     world.settle();
 *     return world.path(cord.indices, { smooth: true });
 *   }, []);
 *   <path ref={pathRef} d={rest} />
 *
 * Live motion pairs with `createFrameLoop` from ./loop. Build a fresh world in
 * the effect (never mutate the one made during render), step it with the
 * frame's delta, write attributes directly (not React state), and return
 * false once settled so the loop sleeps; `wake()` it after any input that
 * moves things (`grab`/`drag`/`release`, `nudge`, `moveTo`, `setWind`).
 * Reduced motion (`prefersReducedMotion()` from ./a11y): keep the settled pose.
 *
 *   useEffect(() => {
 *     const svg = svgRef.current, el = pathRef.current;
 *     if (!svg || !el || prefersReducedMotion()) return;
 *     const world = createVerletWorld({ gravity: { x: 0, y: 1800 } });
 *     const cord = buildRope(world, { points: [a, b], segments: 18, slack: 1.12 });
 *     world.settle();
 *     const loop = createFrameLoop((_, dt) => {
 *       world.step(dt);
 *       el.setAttribute("d", world.path(cord.indices, { smooth: true }));
 *       return !world.isSettled();
 *     }, { target: svg });
 *     // Client px → world (viewBox) units, whatever the SVG's rendered size.
 *     const toWorld = (e: PointerEvent) => {
 *       const m = svg.getScreenCTM();
 *       return m ? new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse()) : null;
 *     };
 *     const down = (e: PointerEvent) => {
 *       const p = toWorld(e);
 *       if (p && world.grab(p.x, p.y, 24) >= 0) { svg.setPointerCapture(e.pointerId); loop.wake(); }
 *     };
 *     const move = (e: PointerEvent) => { const p = toWorld(e); if (p && world.drag(p.x, p.y)) loop.wake(); };
 *     const up = () => { if (world.release()) loop.wake(); };
 *     svg.addEventListener("pointerdown", down);
 *     svg.addEventListener("pointermove", move);
 *     svg.addEventListener("pointerup", up);
 *     svg.addEventListener("pointercancel", up);
 *     loop.start();
 *     return () => {
 *       loop.destroy();
 *       svg.removeEventListener("pointerdown", down);
 *       svg.removeEventListener("pointermove", move);
 *       svg.removeEventListener("pointerup", up);
 *       svg.removeEventListener("pointercancel", up);
 *     };
 *   }, []);
 *
 * Give the dragged surface `touch-action: none` so touch drags are not taken
 * by scrolling. The simulation is decoration: keep the drawn string
 * `aria-hidden`, put the content in real buttons/links, and give keyboard
 * users the same effect through a control (e.g. a "tug" button calling
 * `nudge(...)` then `loop.wake()`). To freeze motion on focus, stop the loop;
 * `start()` later resumes from the same state.
 *
 * Determinism: the same sequence of calls gives identical numbers, in every
 * engine: the solver uses only + − × ÷ and sqrt (no Math.pow/exp/hypot), so
 * the server's settled pose matches the client's bit for bit. A live run
 * depends on the deltas you feed `step`, so it is not replayable across
 * machines, but build + `settle()` is.
 *
 * Canvas and three read the raw arrays instead (`world.x[i]`, `world.y[i]`,
 * index `cloth.index(col, row)`); they never reach markup, so need no rounding.
 */
import { round, type Point } from "./geometry";

/* ── Types ───────────────────────────────────────────────────────────── */

/** A 2D vector in user units or units/s². */
export interface Vec2 {
  x: number;
  y: number;
}

/** Axis-aligned walls. Missing sides are open. `bounce` and `friction` are 0–1. */
export interface VerletBounds {
  minX?: number;
  minY?: number;
  maxX?: number;
  maxY?: number;
  /** Share of the normal speed kept on contact, reflected. Default 0 (stops dead). */
  bounce?: number;
  /** Share of the tangential speed removed on contact. Default 0.2. */
  friction?: number;
}

/** Options of `createVerletWorld`; every field is optional and non-finite values fall back to the default. */
export interface VerletOptions {
  /** Acceleration on every free point, units/s². Default `{ x: 0, y: 1800 }`. */
  gravity?: Vec2;
  /** Force on every free point, units/s² per unit mass (heavier points drift less). Default none. */
  wind?: Vec2;
  /** Share of velocity lost per second, 0–1. Default 0.6. Frame-rate independent. */
  damping?: number;
  /** Constraint passes per substep: more is stiffer and costlier. Default 8. */
  iterations?: number;
  /** Fixed substep, ms. Default 1000/60. */
  stepMs?: number;
  /** Most substeps one `step()` call may run; extra time is dropped. Default 4. */
  maxSubsteps?: number;
  /** Walls; see `VerletBounds`. Default none. */
  bounds?: VerletBounds | null;
  /**
   * Rest threshold, units/s. `isSettled()` and `settle()` call the world at rest when every free
   * point is slower than this and would stay so for the next 0.5 s at its current acceleration
   * (so a chain at the top of a swing is not "at rest"). Default 2.
   */
  restSpeed?: number;
}

/** Options of `world.addPoint`. */
export interface AddPointOptions {
  /** Pinned points never integrate; only `place`/`moveTo`/`unpin` move them. Default false. */
  pinned?: boolean;
  /** Positive mass. Heavier points yield less to constraints and wind. Default 1. */
  mass?: number;
}

/** "rod" holds its length both ways; "rope" only resists stretching (it can go slack). */
export type ConstraintKind = "rod" | "rope";

/** Options of `world.addConstraint`. */
export interface AddConstraintOptions {
  /** Rest length in units. Default: the points' current distance. */
  length?: number;
  /** Share of the error corrected per pass, 0–1. Default 1. */
  stiffness?: number;
  /** Default "rod". */
  kind?: ConstraintKind;
}

/** Options of `world.grab`. */
export interface GrabOptions {
  /** Also grab pinned points (dragging then moves the anchor). Default false. */
  includePinned?: boolean;
}

/** Options of `world.point`. Output is rounded with `round` from ./geometry. */
export interface ReadOptions {
  /** Decimals kept. Default 2. */
  digits?: number;
  /**
   * Blend from the previous substep by the leftover accumulator time, smoothing
   * motion on displays faster than the step rate (up to one substep behind).
   * Default false.
   */
  interpolate?: boolean;
}

/** Options of `world.path`. */
export interface PathOptions extends ReadOptions {
  /** Quadratic curves through segment midpoints instead of straight segments. Default false. */
  smooth?: boolean;
}

/** Options of `world.settle`. */
export interface SettleOptions {
  /** Damping used while settling (the rest pose does not depend on it). Default max(world damping, 0.95). */
  damping?: number;
  /** Rest threshold in units/s, as in `isSettled`. Default the world's `restSpeed`. */
  restSpeed?: number;
}

/** A Verlet world. Create with `createVerletWorld`. Indices are dense, from 0. */
export interface VerletWorld {
  /** Live x positions. Replaced when the world grows, so re-read after adding points. Valid below `pointCount`. */
  readonly x: Float64Array;
  /** Live y positions; see `x`. */
  readonly y: Float64Array;
  readonly pointCount: number;
  readonly constraintCount: number;
  /** Leftover accumulator time as a share of a substep, 0 ≤ alpha < 1. */
  readonly alpha: number;
  /** The grabbed point's index, or -1. */
  readonly grabbed: number;
  /** Current gravity, units/s² (a copy). */
  readonly gravity: Vec2;
  /** Current wind, units/s² per unit mass (a copy). */
  readonly wind: Vec2;

  /** Adds a point at rest and returns its index. Non-finite coordinates become 0. */
  addPoint(x: number, y: number, options?: AddPointOptions): number;
  /** Links two distinct points and returns the constraint index. Throws RangeError on bad indices. */
  addConstraint(a: number, b: number, options?: AddConstraintOptions): number;
  /** Rest length of constraint `c` (NaN when out of range). */
  getLength(c: number): number;
  /**
   * Sets constraint `c`'s rest length (≥ 0), e.g. to reel a string in. Change it
   * gradually (a few % per frame): a sudden jump becomes velocity and can fling
   * the rope. False when out of range or non-finite.
   */
  setLength(c: number, length: number): boolean;

  /** Pins point `i` where it is. False when out of range. */
  pin(i: number): boolean;
  /** Frees point `i`; it keeps the velocity of its last substep. False when out of range or grabbed. */
  unpin(i: number): boolean;
  isPinned(i: number): boolean;
  /** Teleports point `i` to (x, y) at rest (no velocity, pending `moveTo` dropped). False when out of range. */
  place(i: number, x: number, y: number): boolean;
  /**
   * Drives pinned point `i` to (x, y) over the next `step()` call, spread across
   * its substeps, so neighbours feel the motion. Ignored for free points (false).
   */
  moveTo(i: number, x: number, y: number): boolean;

  setGravity(x: number, y: number): void;
  setWind(x: number, y: number): void;
  setBounds(bounds: VerletBounds | null): void;
  /**
   * Adds velocity (vx, vy units/s) to free points within `radius` of (x, y),
   * fading linearly to 0 at the edge: a brush or a gust. Returns how many moved.
   */
  nudge(x: number, y: number, radius: number, vx: number, vy: number): number;

  /**
   * Grabs the nearest point within `radius` of (x, y) (ties: lowest index) and
   * holds it like a pin. Returns its index, or -1. Replaces any earlier grab.
   */
  grab(x: number, y: number, radius: number, options?: GrabOptions): number;
  /** Moves the grabbed point toward (x, y) over the next step. False when nothing is grabbed. */
  drag(x: number, y: number): boolean;
  /**
   * Lets go. A free point keeps the speed it was dragged at, or takes
   * `velocity` (units/s) when given; a grabbed pinned point stays pinned where
   * it is. False when nothing was grabbed.
   */
  release(velocity?: Vec2): boolean;

  /**
   * Advances by `deltaMs` with a fixed substep: banks the time, runs whole
   * substeps (at most `maxSubsteps`, extra time dropped) and returns how many
   * ran. Non-finite or negative deltas run nothing.
   */
  step(deltaMs: number): number;
  /**
   * Runs substeps until the world is at rest (see `isSettled`) or `maxSteps`
   * (default 600) have run, then zeroes every velocity and the accumulator, so
   * the result is a still rest pose. Returns the substeps run.
   */
  settle(maxSteps?: number, options?: SettleOptions): number;
  /** Kinetic energy of free points, Σ ½·m·v², in mass·units²/s². 0 at rest. */
  energy(): number;
  /** Peak speed of a free point over the last substep, units/s. */
  maxSpeed(): number;
  /**
   * True when at rest: no `moveTo` pending, no change (points, lengths, pins, gravity, wind,
   * bounds, nudge, grab, release) since the last substep, and every free point slower than
   * `restSpeed` (default the world's) and not accelerating past it within 0.5 s.
   */
  isSettled(restSpeed?: number): boolean;

  /** Point `i`, rounded (default 2 decimals). `{ x: NaN, y: NaN }` when out of range. */
  point(i: number, options?: ReadOptions): Point;
  /**
   * SVG path data through the given points, every number rounded (default 2
   * decimals): `M x y L …`, or with `smooth` quadratic curves through midpoints.
   * Out-of-range indices are skipped; fewer than one valid point gives "".
   */
  path(indices: ArrayLike<number>, options?: PathOptions): string;
  /** Removes every point and constraint and ends any grab. Settings are kept. */
  clear(): void;
}

/* ── World ───────────────────────────────────────────────────────────── */

const DEFAULT_STEP_MS = 1000 / 60;

function finiteOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

/** sqrt, not Math.hypot: IEEE-exact, so every engine gets the same bits. */
function distance(ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  return Math.sqrt(dx * dx + dy * dy);
}

function unit(value: number | undefined, fallback: number): number {
  return Math.min(1, Math.max(0, finiteOr(value, fallback)));
}

const LN2 = 0.6931471805599453;

/**
 * base^exponent for 0 ≤ base ≤ 1 and exponent ≥ 0 using only + − × ÷, so it
 * gives the same bits in every engine (Math.pow may differ in the last bit
 * between V8 on the server and another engine on the client).
 */
function exactPow(base: number, exponent: number): number {
  if (base >= 1 || exponent === 0) return 1;
  if (base <= 0) return 0;
  // ln(base) = ln(m) − k·ln2 with m in [0.5, 1); ln(m) = 2·atanh((m − 1)/(m + 1)).
  let m = base;
  let k = 0;
  while (m < 0.5) {
    m *= 2;
    k += 1;
  }
  const z = (m - 1) / (m + 1);
  const z2 = z * z;
  let term = z;
  let ln = 0;
  for (let n = 1; n < 64; n += 2) {
    ln += term / n;
    term *= z2;
  }
  // exp(x) for x ≤ 0: halve into [−0.5, 0], Taylor series, square back.
  let x = exponent * (2 * ln - k * LN2);
  let halvings = 0;
  while (x < -0.5) {
    x /= 2;
    halvings += 1;
  }
  let sum = 1;
  let power = 1;
  for (let n = 1; n < 24; n += 1) {
    power = (power * x) / n;
    sum += power;
  }
  for (let h = 0; h < halvings; h += 1) sum *= sum;
  return sum;
}

/** Retention per substep for a per-second loss share: (1 − damping)^(dt in s). */
function retention(damping: number, stepMs: number): number {
  return exactPow(1 - damping, stepMs / 1000);
}

/**
 * A world is at rest when every free point is slower than `restSpeed` and its
 * acceleration would not take it past `restSpeed` within this many seconds.
 * Speed alone would call a swinging chain "settled" at the turning point of
 * each swing, freezing it off-plumb.
 */
const REST_HORIZON_S = 0.5;

interface ResolvedBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  bounce: number;
  friction: number;
}

function resolveBounds(bounds: VerletBounds | null | undefined): ResolvedBounds | null {
  if (!bounds) return null;
  return {
    minX: finiteOr(bounds.minX, -Infinity),
    minY: finiteOr(bounds.minY, -Infinity),
    maxX: finiteOr(bounds.maxX, Infinity),
    maxY: finiteOr(bounds.maxY, Infinity),
    bounce: unit(bounds.bounce, 0),
    friction: unit(bounds.friction, 0.2),
  };
}

function grow<T extends Float64Array | Int32Array | Uint8Array>(array: T, size: number, make: (n: number) => T): T {
  const next = make(size);
  next.set(array);
  return next;
}

const f64 = (n: number) => new Float64Array(n);
const i32 = (n: number) => new Int32Array(n);
const u8 = (n: number) => new Uint8Array(n);

const PINNED = 1;
const TARGET = 2;

/**
 * Creates an empty Verlet world (see the module comment for units and the
 * createFrameLoop pairing). Storage grows as points are added. Deterministic:
 * the same sequence of calls with the same arguments gives identical numbers.
 *
 *   const world = createVerletWorld({ gravity: { x: 0, y: 1800 }, damping: 0.5, bounds: { maxY: 600 } });
 *   const tail = buildRope(world, { points: [kite, { x: kite.x, y: kite.y + 120 }], segments: 6, pinEnd: false });
 *   world.setWind(400, 0);
 *   world.step(16.7);
 */
export function createVerletWorld(options: VerletOptions = {}): VerletWorld {
  const stepMs = Math.max(1, finiteOr(options.stepMs, DEFAULT_STEP_MS));
  const dt = stepMs / 1000;
  const dt2 = dt * dt;
  const maxSubsteps = Math.max(1, Math.trunc(finiteOr(options.maxSubsteps, 4)));
  const iterations = Math.max(1, Math.trunc(finiteOr(options.iterations, 8)));
  const restSpeedDefault = Math.max(0, finiteOr(options.restSpeed, 2));
  const keep = retention(unit(options.damping, 0.6), stepMs);

  let gx = finiteOr(options.gravity?.x, 0);
  let gy = finiteOr(options.gravity?.y, 1800);
  let wx = finiteOr(options.wind?.x, 0);
  let wy = finiteOr(options.wind?.y, 0);
  let bounds = resolveBounds(options.bounds);

  // Points.
  let capacity = 0;
  let count = 0;
  let px = f64(0);
  let py = f64(0);
  let ox = f64(0); // previous positions
  let oy = f64(0);
  let tx = f64(0); // moveTo targets
  let ty = f64(0);
  let invMass = f64(0); // of the free point; pinned points are treated as 0
  let vx0 = f64(0); // velocity at the start of the last substep (units/substep)
  let vy0 = f64(0);
  let flags = u8(0);
  let pendingTargets = 0;
  // Peak squared change of velocity over the last substep, (units/substep)².
  let peakDvSq = 0;
  // Set by any call that can change the motion; cleared when a substep runs.
  let disturbed = false;

  // Constraints.
  let cCapacity = 0;
  let cCount = 0;
  let ca = i32(0);
  let cb = i32(0);
  let rest = f64(0);
  let stiff = f64(0);
  let ropeOnly = u8(0);

  let accumulator = 0;
  let grabbed = -1;
  let grabWasPinned = false;

  const inRange = (i: number) => Number.isInteger(i) && i >= 0 && i < count;
  const isFree = (i: number) => (flags[i] & PINNED) === 0;

  function ensurePoints(size: number): void {
    if (size <= capacity) return;
    const next = Math.max(16, capacity * 2, size);
    px = grow(px, next, f64);
    py = grow(py, next, f64);
    ox = grow(ox, next, f64);
    oy = grow(oy, next, f64);
    tx = grow(tx, next, f64);
    ty = grow(ty, next, f64);
    invMass = grow(invMass, next, f64);
    vx0 = grow(vx0, next, f64);
    vy0 = grow(vy0, next, f64);
    flags = grow(flags, next, u8);
    capacity = next;
  }

  function ensureConstraints(size: number): void {
    if (size <= cCapacity) return;
    const next = Math.max(16, cCapacity * 2, size);
    ca = grow(ca, next, i32);
    cb = grow(cb, next, i32);
    rest = grow(rest, next, f64);
    stiff = grow(stiff, next, f64);
    ropeOnly = grow(ropeOnly, next, u8);
    cCapacity = next;
  }

  function clearTarget(i: number): void {
    if (flags[i] & TARGET) {
      flags[i] &= ~TARGET;
      pendingTargets -= 1;
    }
  }

  function setTarget(i: number, x: number, y: number): void {
    if (!(flags[i] & TARGET)) pendingTargets += 1;
    flags[i] |= TARGET;
    tx[i] = x;
    ty[i] = y;
  }

  /** One fixed substep. `share` is the fraction of the remaining way to each moveTo target. */
  function substep(retain: number, share: number, last: boolean): void {
    for (let i = 0; i < count; i += 1) {
      const x = px[i];
      const y = py[i];
      if (flags[i] & PINNED) {
        ox[i] = x;
        oy[i] = y;
        if (flags[i] & TARGET) {
          px[i] = x + (tx[i] - x) * share;
          py[i] = y + (ty[i] - y) * share;
          if (last) {
            px[i] = tx[i];
            py[i] = ty[i];
            clearTarget(i);
          }
        }
        continue;
      }
      const m = invMass[i];
      const vx = x - ox[i];
      const vy = y - oy[i];
      vx0[i] = vx;
      vy0[i] = vy;
      px[i] = x + vx * retain + (gx + wx * m) * dt2;
      py[i] = y + vy * retain + (gy + wy * m) * dt2;
      ox[i] = x;
      oy[i] = y;
    }

    for (let pass = 0; pass < iterations; pass += 1) {
      for (let c = 0; c < cCount; c += 1) {
        const a = ca[c];
        const b = cb[c];
        const wa = flags[a] & PINNED ? 0 : invMass[a];
        const wb = flags[b] & PINNED ? 0 : invMass[b];
        const w = wa + wb;
        if (w === 0) continue;
        const dx = px[b] - px[a];
        const dy = py[b] - py[a];
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist === 0) continue;
        const target = rest[c];
        if (ropeOnly[c] && dist <= target) continue;
        const k = ((dist - target) / (dist * w)) * stiff[c];
        px[a] += dx * k * wa;
        py[a] += dy * k * wa;
        px[b] -= dx * k * wb;
        py[b] -= dy * k * wb;
      }
    }

    if (bounds) collide(bounds);

    let peak = 0;
    for (let i = 0; i < count; i += 1) {
      if (!isFree(i)) continue;
      const ax = px[i] - ox[i] - vx0[i];
      const ay = py[i] - oy[i] - vy0[i];
      const a = ax * ax + ay * ay;
      if (a > peak) peak = a;
    }
    peakDvSq = peak;
    disturbed = false;
  }

  function collide(b: ResolvedBounds): void {
    const slide = 1 - b.friction;
    for (let i = 0; i < count; i += 1) {
      if (!isFree(i)) continue;
      let x = px[i];
      let y = py[i];
      const vx = x - ox[i];
      const vy = y - oy[i];
      let hitX = false;
      let hitY = false;
      if (x < b.minX) {
        x = b.minX;
        hitX = true;
      } else if (x > b.maxX) {
        x = b.maxX;
        hitX = true;
      }
      if (y < b.minY) {
        y = b.minY;
        hitY = true;
      } else if (y > b.maxY) {
        y = b.maxY;
        hitY = true;
      }
      if (!hitX && !hitY) continue;
      px[i] = x;
      py[i] = y;
      // Previous position chosen so next substep's velocity is the bounced/slid one.
      ox[i] = x - (hitX ? -vx * b.bounce : vx * (hitY ? slide : 1));
      oy[i] = y - (hitY ? -vy * b.bounce : vy * (hitX ? slide : 1));
    }
  }

  function run(steps: number, retain: number): void {
    for (let s = 0; s < steps; s += 1) substep(retain, 1 / (steps - s), s === steps - 1);
  }

  function peakSpeedSq(): number {
    let peak = 0;
    for (let i = 0; i < count; i += 1) {
      if (!isFree(i)) continue;
      const vx = px[i] - ox[i];
      const vy = py[i] - oy[i];
      const v = vx * vx + vy * vy;
      if (v > peak) peak = v;
    }
    return peak / dt2;
  }

  /** Slower than `restSpeed` and not accelerating past it within REST_HORIZON_S. */
  function atRest(restSpeed: number): boolean {
    const r = Math.max(0, finiteOr(restSpeed, restSpeedDefault));
    const r2 = r * r;
    const accelSq = peakDvSq / (dt2 * dt2);
    return peakSpeedSq() < r2 && accelSq * REST_HORIZON_S * REST_HORIZON_S < r2;
  }

  const world: VerletWorld = {
    get x() {
      return px;
    },
    get y() {
      return py;
    },
    get pointCount() {
      return count;
    },
    get constraintCount() {
      return cCount;
    },
    get alpha() {
      return accumulator / stepMs;
    },
    get grabbed() {
      return grabbed;
    },
    get gravity() {
      return { x: gx, y: gy };
    },
    get wind() {
      return { x: wx, y: wy };
    },

    addPoint(x, y, { pinned = false, mass = 1 } = {}) {
      ensurePoints(count + 1);
      const i = count;
      const fx = finiteOr(x, 0);
      const fy = finiteOr(y, 0);
      px[i] = fx;
      py[i] = fy;
      ox[i] = fx;
      oy[i] = fy;
      tx[i] = fx;
      ty[i] = fy;
      const inverse = 1 / mass;
      invMass[i] = inverse > 0 && Number.isFinite(inverse) ? inverse : 1;
      vx0[i] = 0;
      vy0[i] = 0;
      flags[i] = pinned ? PINNED : 0;
      count += 1;
      disturbed = true;
      return i;
    },

    addConstraint(a, b, { length, stiffness = 1, kind = "rod" } = {}) {
      if (!inRange(a) || !inRange(b) || a === b) {
        throw new RangeError(`addConstraint: bad point pair ${a}, ${b} (have ${count} points)`);
      }
      ensureConstraints(cCount + 1);
      const c = cCount;
      const natural = distance(px[a], py[a], px[b], py[b]);
      ca[c] = a;
      cb[c] = b;
      rest[c] = Math.max(0, finiteOr(length, natural));
      stiff[c] = unit(stiffness, 1);
      ropeOnly[c] = kind === "rope" ? 1 : 0;
      cCount += 1;
      disturbed = true;
      return c;
    },

    getLength(c) {
      return Number.isInteger(c) && c >= 0 && c < cCount ? rest[c] : NaN;
    },

    setLength(c, length) {
      if (!(Number.isInteger(c) && c >= 0 && c < cCount) || !Number.isFinite(length)) return false;
      rest[c] = Math.max(0, length);
      disturbed = true;
      return true;
    },

    pin(i) {
      if (!inRange(i)) return false;
      if (i === grabbed) grabWasPinned = true;
      flags[i] |= PINNED;
      disturbed = true;
      return true;
    },

    unpin(i) {
      if (!inRange(i) || i === grabbed) return false;
      clearTarget(i);
      flags[i] &= ~PINNED;
      disturbed = true;
      return true;
    },

    isPinned(i) {
      return inRange(i) && !isFree(i);
    },

    place(i, x, y) {
      if (!inRange(i) || !Number.isFinite(x) || !Number.isFinite(y)) return false;
      clearTarget(i);
      px[i] = x;
      py[i] = y;
      ox[i] = x;
      oy[i] = y;
      disturbed = true;
      return true;
    },

    moveTo(i, x, y) {
      if (!inRange(i) || isFree(i) || !Number.isFinite(x) || !Number.isFinite(y)) return false;
      setTarget(i, x, y);
      return true;
    },

    setGravity(x, y) {
      gx = finiteOr(x, 0);
      gy = finiteOr(y, 0);
      disturbed = true;
    },

    setWind(x, y) {
      wx = finiteOr(x, 0);
      wy = finiteOr(y, 0);
      disturbed = true;
    },

    setBounds(next) {
      bounds = resolveBounds(next);
      disturbed = true;
    },

    nudge(x, y, radius, vx, vy) {
      if (!(radius > 0) || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(vx) || !Number.isFinite(vy)) {
        return 0;
      }
      let moved = 0;
      const r2 = radius * radius;
      for (let i = 0; i < count; i += 1) {
        if (!isFree(i)) continue;
        const dx = px[i] - x;
        const dy = py[i] - y;
        const d2 = dx * dx + dy * dy;
        if (d2 >= r2) continue;
        const falloff = 1 - Math.sqrt(d2) / radius;
        ox[i] -= vx * dt * falloff;
        oy[i] -= vy * dt * falloff;
        moved += 1;
      }
      if (moved > 0) disturbed = true;
      return moved;
    },

    grab(x, y, radius, { includePinned = false } = {}) {
      world.release();
      if (!(radius >= 0) || !Number.isFinite(x) || !Number.isFinite(y)) return -1;
      let best = -1;
      let bestD2 = radius * radius;
      for (let i = 0; i < count; i += 1) {
        if (!includePinned && !isFree(i)) continue;
        const dx = px[i] - x;
        const dy = py[i] - y;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestD2 || (best === -1 && d2 === bestD2)) {
          best = i;
          bestD2 = d2;
        }
      }
      if (best === -1) return -1;
      grabbed = best;
      grabWasPinned = !isFree(best);
      flags[best] |= PINNED;
      disturbed = true;
      return best;
    },

    drag(x, y) {
      if (grabbed === -1) return false;
      return world.moveTo(grabbed, x, y);
    },

    release(velocity) {
      if (grabbed === -1) return false;
      const i = grabbed;
      grabbed = -1;
      disturbed = true;
      if (grabWasPinned) return true;
      clearTarget(i);
      flags[i] &= ~PINNED;
      if (velocity && Number.isFinite(velocity.x) && Number.isFinite(velocity.y)) {
        ox[i] = px[i] - velocity.x * dt;
        oy[i] = py[i] - velocity.y * dt;
      }
      return true;
    },

    step(deltaMs) {
      if (!(deltaMs > 0) || deltaMs === Infinity) return 0;
      accumulator += Math.min(deltaMs, stepMs * maxSubsteps);
      const steps = Math.min(maxSubsteps, Math.floor(accumulator / stepMs));
      accumulator = Math.max(0, accumulator - steps * stepMs);
      if (accumulator >= stepMs) accumulator %= stepMs;
      run(steps, keep);
      return steps;
    },

    settle(maxSteps = 600, { damping, restSpeed = restSpeedDefault } = {}) {
      const limit = Math.max(0, Math.trunc(finiteOr(maxSteps, 600)));
      const retain = damping === undefined ? Math.min(keep, retention(0.95, stepMs)) : retention(unit(damping, 0.95), stepMs);
      let ran = 0;
      if (pendingTargets > 0 && limit > 0) {
        run(1, retain); // snap moveTo targets in one substep
        ran = 1;
      }
      while (ran < limit) {
        substep(retain, 1, true);
        ran += 1;
        if (atRest(restSpeed)) break;
      }
      ox.set(px.subarray(0, count));
      oy.set(py.subarray(0, count));
      accumulator = 0;
      peakDvSq = 0;
      disturbed = false;
      return ran;
    },

    energy() {
      let sum = 0;
      for (let i = 0; i < count; i += 1) {
        if (!isFree(i)) continue;
        const vx = px[i] - ox[i];
        const vy = py[i] - oy[i];
        sum += (vx * vx + vy * vy) / invMass[i];
      }
      return (0.5 * sum) / dt2;
    },

    maxSpeed() {
      return Math.sqrt(peakSpeedSq());
    },

    isSettled(restSpeed = restSpeedDefault) {
      return !disturbed && pendingTargets === 0 && atRest(restSpeed);
    },

    point(i, { digits = 2, interpolate = false } = {}) {
      if (!inRange(i)) return { x: NaN, y: NaN };
      const t = interpolate ? accumulator / stepMs : 1;
      return {
        x: round(ox[i] + (px[i] - ox[i]) * t, digits),
        y: round(oy[i] + (py[i] - oy[i]) * t, digits),
      };
    },

    path(indices, { digits = 2, interpolate = false, smooth = false } = {}) {
      const pts: Point[] = [];
      for (let k = 0; k < indices.length; k += 1) {
        const i = indices[k];
        if (inRange(i)) pts.push(world.point(i, { digits, interpolate }));
      }
      const first = pts[0];
      if (!first) return "";
      let d = `M ${first.x} ${first.y}`;
      if (!smooth || pts.length < 3) {
        for (let k = 1; k < pts.length; k += 1) d += ` L ${pts[k].x} ${pts[k].y}`;
        return d;
      }
      for (let k = 1; k < pts.length - 1; k += 1) {
        const p = pts[k];
        const q = pts[k + 1];
        d += ` Q ${p.x} ${p.y} ${round((p.x + q.x) / 2, digits)} ${round((p.y + q.y) / 2, digits)}`;
      }
      const end = pts[pts.length - 1];
      return `${d} L ${end.x} ${end.y}`;
    },

    clear() {
      count = 0;
      cCount = 0;
      pendingTargets = 0;
      accumulator = 0;
      grabbed = -1;
      grabWasPinned = false;
      peakDvSq = 0;
      disturbed = false;
    },
  };

  return world;
}

/* ── Builders ────────────────────────────────────────────────────────── */

/** Options of `buildRope`. */
export interface RopeOptions {
  /** The line to hang: two points (ends) or a drawn polyline, resampled evenly by length. At least one point. */
  points: readonly Vec2[];
  /** Segments (points − 1), an integer ≥ 1. */
  segments: number;
  /**
   * Rope length ÷ drawn length. 1 is taut, 1.15 sags. Default 1. With exactly
   * two `points`, the rope starts in a parabola of that length (sagging toward
   * gravity), so it begins close to its rest pose.
   */
  slack?: number;
  /** Pin the first point. Default true. */
  pinStart?: boolean;
  /** Pin the last point. Default true; false for a tail or a pendant. */
  pinEnd?: boolean;
  /** Mass per point. Default 1. */
  mass?: number;
  /** Share of each link's error corrected per pass, 0–1. Default 1. */
  stiffness?: number;
  /** "rod" (default) for chains and cords; "rope" lets links go slack. */
  kind?: ConstraintKind;
}

/** Points and constraints added by `buildRope`; both are contiguous ranges. */
export interface Rope {
  /** Point indices from start to end, ready for `world.path`. */
  readonly indices: readonly number[];
  readonly first: number;
  readonly last: number;
  /** First constraint index; segment k is constraint `firstConstraint + k`. */
  readonly firstConstraint: number;
  readonly segments: number;
  /** Rest length of each segment, units. */
  readonly segmentLength: number;
}

function resample(points: readonly Vec2[], segments: number): { pts: Vec2[]; length: number } {
  const cumulative = [0];
  for (let k = 1; k < points.length; k += 1) {
    const a = points[k - 1];
    const b = points[k];
    cumulative.push(cumulative[k - 1] + distance(a.x, a.y, b.x, b.y));
  }
  const length = cumulative[cumulative.length - 1];
  const pts: Vec2[] = [];
  let seg = 1;
  for (let s = 0; s <= segments; s += 1) {
    const at = (length * s) / segments;
    while (seg < points.length - 1 && cumulative[seg] < at) seg += 1;
    const a = points[seg - 1] ?? points[0];
    const b = points[seg] ?? a;
    const span = cumulative[seg] - cumulative[seg - 1];
    const t = span > 0 ? Math.min(1, Math.max(0, (at - cumulative[seg - 1]) / span)) : 0;
    pts.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  }
  return { pts, length };
}

/**
 * Adds a rope or chain of `segments` equal links along `points` and returns
 * its indices. Rest length per link = drawn length × slack ÷ segments.
 * Non-finite input coordinates become 0. Throws RangeError for no points or
 * segments < 1.
 *
 *   const cord = buildRope(world, { points: [{ x: 0, y: 0 }, { x: 300, y: 0 }], segments: 16, slack: 1.1 });
 *   const chain = buildRope(world, { points: [hook, { x: hook.x, y: hook.y + 80 }], segments: 8, pinEnd: false });
 *   const drawn = buildRope(world, { points: strokePoints, segments: 24, slack: 1.05 });
 */
export function buildRope(world: VerletWorld, options: RopeOptions): Rope {
  const { points, pinStart = true, pinEnd = true, mass = 1, stiffness = 1, kind = "rod" } = options;
  const segments = Math.trunc(options.segments);
  if (points.length === 0 || !(segments >= 1) || !Number.isFinite(segments)) {
    throw new RangeError("buildRope: needs at least one point and segments ≥ 1");
  }
  const slack = Math.max(0, finiteOr(options.slack, 1));
  const clean = points.map((p) => ({ x: finiteOr(p.x, 0), y: finiteOr(p.y, 0) }));
  const { pts, length } = resample(clean, segments);
  const segmentLength = (length * slack) / segments;

  // Two ends and slack: start on a parabola of about the rope's length (L ≈ d + 8s²/3d).
  const start = clean[0];
  const end = clean[clean.length - 1];
  if (clean.length === 2 && slack > 1 && length > 0) {
    const sag = Math.sqrt((3 * length * (length * slack - length)) / 8);
    // Unit normal of the chord, turned toward gravity (straight down when gravity is 0 or along the chord).
    const chord = distance(start.x, start.y, end.x, end.y);
    let nx = chord > 0 ? -(end.y - start.y) / chord : 0;
    let ny = chord > 0 ? (end.x - start.x) / chord : 1;
    const { x: gx, y: gy } = world.gravity;
    const toward = nx * gx + ny * gy;
    if (toward < 0 || (toward === 0 && (ny < 0 || (ny === 0 && nx < 0)))) {
      nx = -nx;
      ny = -ny;
    }
    for (let s = 1; s < segments; s += 1) {
      const t = s / segments;
      const offset = 4 * sag * t * (1 - t);
      pts[s] = { x: pts[s].x + nx * offset, y: pts[s].y + ny * offset };
    }
  }

  const indices: number[] = [];
  for (let s = 0; s <= segments; s += 1) {
    const pinned = (s === 0 && pinStart) || (s === segments && pinEnd);
    indices.push(world.addPoint(pts[s].x, pts[s].y, { pinned, mass }));
  }
  let firstConstraint = -1;
  for (let s = 0; s < segments; s += 1) {
    const c = world.addConstraint(indices[s], indices[s + 1], { length: segmentLength, stiffness, kind });
    if (s === 0) firstConstraint = c;
  }
  return {
    indices,
    first: indices[0],
    last: indices[indices.length - 1],
    firstConstraint,
    segments,
    segmentLength,
  };
}

/** Which cloth points start pinned. */
export type ClothPin = "top" | "none" | ((col: number, row: number) => boolean);

/** Options of `buildCloth`. */
export interface ClothOptions {
  /** Top-left corner, units. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Points per row, an integer ≥ 1 (48 for a 48×28 curtain). */
  cols: number;
  /** Points per column, an integer ≥ 1. */
  rows: number;
  /** Default "top": the whole top row, like a curtain rail. */
  pin?: ClothPin;
  /** Add diagonal links too, so it resists shearing (stiffer, ~2× the cost). Default false. */
  shear?: boolean;
  /** Mass per point. Default 1. */
  mass?: number;
  /** Share of each link's error corrected per pass, 0–1. Default 1. */
  stiffness?: number;
}

/** Points and constraints added by `buildCloth`, row-major and contiguous. */
export interface Cloth {
  readonly first: number;
  readonly cols: number;
  readonly rows: number;
  readonly count: number;
  readonly firstConstraint: number;
  readonly constraintCount: number;
  /** Point index of (col, row), or -1 outside the grid. */
  index(col: number, row: number): number;
  /** Point indices of one row, left to right (empty outside the grid), for `world.path`. */
  row(row: number): number[];
}

/**
 * Adds a cols × rows grid of points spanning the rectangle, linked to their
 * right and lower neighbours (plus diagonals with `shear`), and returns how to
 * address them. Point (col, row) is `first + row × cols + col`, which matches
 * a three.js PlaneGeometry with `cols − 1` × `rows − 1` segments. Throws
 * RangeError when cols or rows < 1.
 *
 *   const curtain = buildCloth(world, { x: 0, y: 0, width: 960, height: 560, cols: 48, rows: 28 });
 *   const hem = world.path(curtain.row(curtain.rows - 1), { smooth: true });
 */
export function buildCloth(world: VerletWorld, options: ClothOptions): Cloth {
  const { pin = "top", shear = false, mass = 1, stiffness = 1 } = options;
  const cols = Math.trunc(options.cols);
  const rows = Math.trunc(options.rows);
  if (!(cols >= 1 && rows >= 1) || !Number.isFinite(cols * rows)) throw new RangeError("buildCloth: cols and rows must be ≥ 1");
  const x0 = finiteOr(options.x, 0);
  const y0 = finiteOr(options.y, 0);
  const stepX = cols > 1 ? finiteOr(options.width, 0) / (cols - 1) : 0;
  const stepY = rows > 1 ? finiteOr(options.height, 0) / (rows - 1) : 0;
  const pinned = (col: number, row: number) =>
    pin === "top" ? row === 0 : pin === "none" ? false : pin(col, row);

  let first = -1;
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const i = world.addPoint(x0 + col * stepX, y0 + row * stepY, { pinned: pinned(col, row), mass });
      if (first === -1) first = i;
    }
  }
  const at = (col: number, row: number) => first + row * cols + col;

  const firstConstraint = world.constraintCount;
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      if (col + 1 < cols) world.addConstraint(at(col, row), at(col + 1, row), { stiffness });
      if (row + 1 < rows) world.addConstraint(at(col, row), at(col, row + 1), { stiffness });
      if (shear && col + 1 < cols && row + 1 < rows) {
        world.addConstraint(at(col, row), at(col + 1, row + 1), { stiffness });
        world.addConstraint(at(col + 1, row), at(col, row + 1), { stiffness });
      }
    }
  }

  return {
    first,
    cols,
    rows,
    count: cols * rows,
    firstConstraint,
    constraintCount: world.constraintCount - firstConstraint,
    index(col, row) {
      return Number.isInteger(col) && Number.isInteger(row) && col >= 0 && col < cols && row >= 0 && row < rows
        ? at(col, row)
        : -1;
    },
    row(row) {
      if (!Number.isInteger(row) || row < 0 || row >= rows) return [];
      return Array.from({ length: cols }, (_, col) => at(col, row));
    },
  };
}
