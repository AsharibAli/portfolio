/**
 * Motion maths for drawn characters: limbs, skeletons, pose timelines, planted
 * walks, squash, follow-through and hose limbs. Pure: no React, no DOM, no
 * randomness, no npm imports, so the same calls give the same numbers on the
 * server and the client. The kit supplies motion, never a look: strokes,
 * shapes, colours and proportions stay with each portfolio.
 *
 * Conventions (shared with ./geometry):
 * - Positions are in user units (SVG/CSS px, or world units in three.js).
 * - y points down. A ground at y = 0 has the figure above it, at negative y.
 * - Angles are radians; 0 points along +x and positive turns clockwise on
 *   screen, so π/2 points straight down.
 * - Times are in ms where a function says so; pose timelines use whatever
 *   unit their keys use.
 * - Nothing here is rounded. Round with `round` or `svgPath` from ./geometry
 *   before a number reaches markup (SVG attributes, path data, inline styles);
 *   canvas and three.js take the raw numbers. `squashAbout(...).transform` is
 *   the one ready-made (rounded) string.
 *
 * Map:
 * - Limbs:    solveTwoBone (soft-limited two-bone IK), bendSide, curveLimb (hose limbs)
 * - Skeleton: defineSkeleton, forwardKinematics, segmentDistance (capsule tests)
 * - Poses:    mixPoses, mixPoints, createPoseSpring
 * - Timing:   createTimeline, createPoseTimeline, beat, bump, steppedTime, drawingIndex
 * - Walks:    createWalk, gaitPreset, mixGait, gaitForSpeed, treadGround
 * - Bodies:   squashAbout, applySquash, createSpringChain
 * - QA:       lintMotion (joint jumps and planted-foot slides, for tests)
 *
 * Determinism and frame rate: everything except `createPoseSpring` and
 * `createSpringChain` is a pure function of its inputs (pose = f(time),
 * walk = f(distance)), so it is seekable and frame-rate independent by
 * construction. The two springs use the exact solution in `springStep`
 * (./geometry) and fixed substeps, so 8 ms and 33 ms frames agree.
 *
 * The approaches (soft reach, hint-side bend, distance-driven planted gait,
 * Hermite swing) were studied in nilbuild/stick-scene (MIT) and
 * loktar00/sprite-stack-animation (MIT); this file is written from the maths,
 * with no code copied.
 */
import { angleDelta, ease, round, springStep, type Easing, type Point, type SpringOptions, type SpringState } from "./geometry";

/* ── Internal helpers ────────────────────────────────────────────────── */

const HALF_PI = Math.PI / 2;

const clamp01 = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
/** Cubic Hermite with zero end slopes (smoothstep): leaves and lands at rest. */
const smooth = (t: number): number => {
  const k = clamp01(t);
  return k * k * (3 - 2 * k);
};
/** A length option: finite and ≥ 0; anything else counts as 0. */
const size = (value: number | undefined): number => (value !== undefined && Number.isFinite(value) && value > 0 ? value : 0);
const finiteOr = (value: number | undefined, fallback: number): number =>
  value !== undefined && Number.isFinite(value) ? value : fallback;
const pt = (x: number, y: number): Point => ({ x, y });
const finitePoint = (p: Point): boolean => Number.isFinite(p.x) && Number.isFinite(p.y);

/* ── Limbs: two-bone IK ──────────────────────────────────────────────── */

/** Options of `solveTwoBone`. */
export interface TwoBoneOptions {
  /**
   * Which side the middle joint bends to: 1 is the side reached by turning
   * clockwise (on screen) from the root→target line, -1 the other. For a
   * figure facing right (+x): knees -1 (forward), elbows 1 (back); mirror
   * both when it faces left. `bendSide` picks it from a hint point.
   */
  bend: 1 | -1;
  /**
   * Where the soft limit starts, as a fraction of full reach (0.5–1, default
   * 0.96). Past it the reach eases toward full extension (only a target far
   * beyond reach straightens the limb fully), so the joint never snaps
   * straight. 1 is a hard clamp.
   */
  soft?: number;
  /** Direction (radians) used when the target sits on the root. Default π/2 (down). */
  direction?: number;
}

/** What `solveTwoBone` returns. Unrounded. */
export interface TwoBoneSolution {
  /** The middle joint (knee, elbow). */
  joint: Point;
  /** The tip (foot, hand): the target, or the nearest point the limb reaches toward it. */
  end: Point;
  /** How extended the limb is: |end − root| / (lengthA + lengthB), 0–1 (0 for a zero-length limb). */
  reach: number;
  /** True when `end` lands on the target (within 0.1% of the limb length). */
  reached: boolean;
  /** World angle of the first bone (root → joint), radians. */
  angleA: number;
  /** World angle of the second bone (joint → end), radians. */
  angleB: number;
}

/** Applies the soft reach limit to a root→target distance. */
function softReach(distance: number, full: number, soft: number): number {
  if (soft >= 1) return Math.min(distance, full);
  const start = soft * full;
  if (distance <= start) return distance;
  const band = full - start;
  // Continuous in value and slope at `start`; approaches `full` without reaching it.
  return start + band * (1 - Math.exp(-(distance - start) / band));
}

/**
 * Analytic two-bone IK in 2D (law of cosines): places the middle joint of a
 * limb rooted at `root`, with bones `lengthA` then `lengthB`, so its tip
 * reaches `target`. Exact, cheap and stateless: call it every frame. Store
 * targets in the right space (planted feet in world space, a hand on a crank
 * in the prop's space) and the limb follows without sliding.
 *
 *   const leg = solveTwoBone(hip, foot, 30, 30, { bend: -1 });
 *   ctx.moveTo(hip.x, hip.y); ctx.lineTo(leg.joint.x, leg.joint.y); ctx.lineTo(leg.end.x, leg.end.y);
 *
 * - Soft limit: past `soft` × full reach the distance eases toward full
 *   extension, continuous in position and speed, so a target sweeping out of
 *   reach never snaps the joint straight; `end` then points at the target.
 * - Too close (nearer than |lengthA − lengthB|): the limb folds as far as it
 *   can, `end` on the line toward the target.
 * - Target on the root: uses `options.direction` (default down).
 * - Zero, negative or NaN lengths count as 0: one zero bone leaves a single
 *   straight bone; both zero returns the root everywhere. A non-finite target
 *   counts as the root. Not rounded.
 */
export function solveTwoBone(root: Point, target: Point, lengthA: number, lengthB: number, options: TwoBoneOptions): TwoBoneSolution {
  const a = size(lengthA);
  const b = size(lengthB);
  const full = a + b;
  const bend = options.bend < 0 ? -1 : 1;
  const soft = Math.min(1, Math.max(0.5, finiteOr(options.soft, 0.96)));
  const ok = finitePoint(target);
  const dx = ok ? target.x - root.x : 0;
  const dy = ok ? target.y - root.y : 0;
  const raw = Math.hypot(dx, dy);
  const tiny = 1e-9 * Math.max(1, full);
  const base = raw > tiny ? Math.atan2(dy, dx) : finiteOr(options.direction, HALF_PI);
  const ux = Math.cos(base);
  const uy = Math.sin(base);
  const done = (joint: Point, end: Point, angleA: number, angleB: number): TwoBoneSolution => {
    const extent = Math.hypot(end.x - root.x, end.y - root.y);
    const miss = Math.hypot(end.x - root.x - dx, end.y - root.y - dy);
    return { joint, end, reach: full > 0 ? Math.min(1, extent / full) : 0, reached: miss <= 1e-3 * Math.max(1, full), angleA, angleB };
  };
  if (full <= tiny) return done(pt(root.x, root.y), pt(root.x, root.y), base, base);

  const reach = softReach(raw, full, soft);
  if (a <= tiny || b <= tiny) {
    // A single straight bone of length `full`.
    const end = pt(root.x + ux * reach, root.y + uy * reach);
    return done(a <= tiny ? pt(root.x, root.y) : end, end, base, base);
  }
  const d = Math.max(reach, Math.abs(a - b), tiny);
  const cosA = Math.min(1, Math.max(-1, (a * a + d * d - b * b) / (2 * a * d)));
  const angleA = base + bend * Math.acos(cosA);
  const joint = pt(root.x + a * Math.cos(angleA), root.y + a * Math.sin(angleA));
  const end = pt(root.x + ux * d, root.y + uy * d);
  return done(joint, end, angleA, Math.atan2(end.y - joint.y, end.x - joint.x));
}

/**
 * The `bend` that puts a limb's middle joint on the same side of the
 * root→target line as `hint` (a knee or elbow "pole" point), by the sign of
 * the 2D cross product, never by distance (distances flip sides near full
 * extension). When the hint sits on the line it returns `previous`: pass last
 * frame's sign for continuity.
 *
 *   bend = bendSide(shoulder, hand, { x: shoulder.x - 20, y: shoulder.y + 10 }, bend);
 */
export function bendSide(root: Point, target: Point, hint: Point, previous: 1 | -1 = 1): 1 | -1 {
  const dx = target.x - root.x;
  const dy = target.y - root.y;
  const cross = dx * (hint.y - root.y) - dy * (hint.x - root.x);
  const scale = Math.hypot(dx, dy) * Math.hypot(hint.x - root.x, hint.y - root.y);
  if (!Number.isFinite(cross) || Math.abs(cross) <= 1e-9 * Math.max(1, scale)) return previous;
  return cross > 0 ? 1 : -1;
}

/* ── Limbs: hose / noodle curves ─────────────────────────────────────── */

/** What `curveLimb` returns: one curve as a quadratic and as a cubic Bézier. Unrounded. */
export interface CurveLimb {
  start: Point;
  /** Quadratic control point: `M start Q control end`. */
  control: Point;
  /** Cubic control points of the same curve: `M start C c1 c2 end`. */
  c1: Point;
  c2: Point;
  end: Point;
  /** Distance of `control` from the chord's midpoint (the bulge), ≥ 0; 0 when straight. */
  sag: number;
  /** True when start and end are farther apart than `length`: the limb is drawn straight (stretched). */
  stretched: boolean;
}

// 8-point Gauss–Legendre nodes and weights on [-1, 1] (symmetric halves).
const GL_X = [0.1834346424956498, 0.525532409916329, 0.7966664774136267, 0.9602898564975363];
const GL_W = [0.362683783378362, 0.3137066458778873, 0.2223810344533745, 0.1012285362903763];

/** Arc length of a quadratic Bézier, 8-point Gauss–Legendre on each half (relative error < 1e-6 for limb shapes). */
function quadLength(s: Point, c: Point, e: Point): number {
  const ax = c.x - s.x;
  const ay = c.y - s.y;
  const bx = e.x - c.x;
  const by = e.y - c.y;
  const speed = (t: number): number => 2 * Math.hypot(lerp(ax, bx, t), lerp(ay, by, t));
  let total = 0;
  for (const mid of [0.25, 0.75]) {
    for (let i = 0; i < GL_X.length; i += 1) {
      total += GL_W[i] * (speed(mid - 0.25 * GL_X[i]) + speed(mid + 0.25 * GL_X[i]));
    }
  }
  return total * 0.25;
}

/**
 * A rubber-hose limb from `start` to `end` whose drawn length stays about
 * `length`: a Bézier bowing to one side, more as the ends come closer. The arc
 * length matches `length` to 0.01%. `bend`'s sign picks the side, as in
 * `solveTwoBone` (positive: clockwise of start→end on screen); 0 counts as 1.
 *
 *   const arm = curveLimb(shoulder, hand, 46, -1);
 *   path.setAttribute("d", svgPath`M${arm.start.x} ${arm.start.y}Q${arm.control.x} ${arm.control.y} ${arm.end.x} ${arm.end.y}`);
 *
 * Ends farther apart than `length` give a straight line (`stretched: true`);
 * the caller decides whether to allow the stretch or pull the hand back.
 * Coincident ends bulge toward `direction`'s side (default: the chord is taken
 * as pointing down). Cost: about 30 bisection steps of a 16-point quadrature.
 */
export function curveLimb(start: Point, end: Point, length: number, bend: number, direction = HALF_PI): CurveLimb {
  const side = bend < 0 ? -1 : 1;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const chord = Math.hypot(dx, dy);
  const ux = chord > 1e-9 ? dx / chord : Math.cos(direction);
  const uy = chord > 1e-9 ? dy / chord : Math.sin(direction);
  // Clockwise normal on screen (y down): (−uy, ux).
  const nx = -uy * side;
  const ny = ux * side;
  const mx = (start.x + end.x) / 2;
  const my = (start.y + end.y) / 2;
  const target = size(length);
  const at = (h: number): Point => pt(mx + nx * h, my + ny * h);
  let sag = 0;
  if (target > chord + 1e-9) {
    // Arc length grows with the bulge h, and at h = length it is already ≥ length.
    let lo = 0;
    let hi = target;
    for (let i = 0; i < 40 && hi - lo > target * 1e-6; i += 1) {
      const h = (lo + hi) / 2;
      if (quadLength(start, at(h), end) < target) lo = h;
      else hi = h;
    }
    sag = (lo + hi) / 2;
  }
  const control = at(sag);
  return {
    start: pt(start.x, start.y),
    control,
    c1: pt(start.x + ((control.x - start.x) * 2) / 3, start.y + ((control.y - start.y) * 2) / 3),
    c2: pt(end.x + ((control.x - end.x) * 2) / 3, end.y + ((control.y - end.y) * 2) / 3),
    end: pt(end.x, end.y),
    sag,
    stretched: chord > target + 1e-9 * Math.max(1, target),
  };
}

/* ── Skeleton: bones and forward kinematics ──────────────────────────── */

/** One bone of a skeleton as authored for `defineSkeleton`. */
export interface BoneSpec<N extends string = string> {
  name: N;
  /** Parent bone's name; omit or null for a root (attached at the origin). */
  parent?: string | null;
  /** Length in user units (scaled by the origin's `scale`). Negative or NaN counts as 0. */
  length: number;
  /** Rest angle in radians, relative to the parent's direction (to the world for a root). Default 0. */
  angle?: number;
  /** Where on the parent it attaches: 0 its start, 1 its end (default). */
  at?: number;
}

/** A bone after `defineSkeleton`: cleaned values, parents always before children. */
export interface SkeletonBone<N extends string = string> {
  readonly name: N;
  readonly parent: N | null;
  readonly length: number;
  readonly angle: number;
  readonly at: number;
}

/** A validated bone tree. Build once (module scope or useMemo) and reuse. */
export interface Skeleton<N extends string = string> {
  /** Bones ordered so every parent comes before its children. */
  readonly bones: readonly SkeletonBone<N>[];
}

/**
 * A pose: each bone's turn away from its rest angle, in radians (positive is
 * clockwise on screen). A missing bone is 0, at rest, so `{}` is the rest pose.
 */
export type Pose<N extends string = string> = Readonly<Partial<Record<N, number>>>;

/**
 * Builds a skeleton from bones listed in any order. Names type the poses:
 *
 *   const FIGURE = defineSkeleton([
 *     { name: "spine", length: 34, angle: -Math.PI / 2 },              // hip up to the neck
 *     { name: "neck", parent: "spine", length: 8 },
 *     { name: "upperArm", parent: "spine", length: 18, angle: Math.PI * 0.9, at: 0.95 },
 *     { name: "forearm", parent: "upperArm", length: 18, angle: -0.4 },
 *   ] as const);
 *   const frame = forwardKinematics(FIGURE, { upperArm: -0.6 }, { x: 120, y: 80 });
 *
 * Throws on authoring errors (a duplicate name, an unknown parent, a cycle),
 * so a broken rig fails loudly at module load. Pure and deterministic.
 */
export function defineSkeleton<const B extends readonly BoneSpec[]>(bones: B): Skeleton<B[number]["name"]> {
  type N = B[number]["name"];
  const names = new Set<string>();
  for (const bone of bones) {
    if (names.has(bone.name)) throw new Error(`defineSkeleton: duplicate bone "${bone.name}"`);
    names.add(bone.name);
  }
  for (const bone of bones) {
    if (bone.parent != null && !names.has(bone.parent)) throw new Error(`defineSkeleton: bone "${bone.name}" has unknown parent "${bone.parent}"`);
  }
  const ordered: SkeletonBone<N>[] = [];
  const placed = new Set<string>();
  let pending: BoneSpec[] = [...bones];
  while (pending.length) {
    const next: BoneSpec[] = [];
    for (const bone of pending) {
      if (bone.parent != null && !placed.has(bone.parent)) {
        next.push(bone);
        continue;
      }
      ordered.push({
        name: bone.name as N,
        parent: (bone.parent ?? null) as N | null,
        length: size(bone.length),
        angle: finiteOr(bone.angle, 0),
        at: clamp01(finiteOr(bone.at, 1)),
      });
      placed.add(bone.name);
    }
    if (next.length === pending.length) throw new Error(`defineSkeleton: cycle among bones ${next.map((b) => `"${b.name}"`).join(", ")}`);
    pending = next;
  }
  return { bones: ordered };
}

/** Where a skeleton stands for `forwardKinematics`. */
export interface RigOrigin {
  /** Start of the root bones, in user units. */
  x: number;
  y: number;
  /** Extra rotation of the whole figure, radians. Default 0. */
  angle?: number;
  /** Multiplies every bone length. Default 1. */
  scale?: number;
  /** 1 as authored (default), -1 mirrored about x = origin.x (turn by snapping this, never by scaling through 0). */
  facing?: 1 | -1;
}

/** A bone placed in the world. Unrounded. */
export interface BoneFrame {
  start: Point;
  end: Point;
  /** World angle of the bone (start → end), radians, after mirroring. */
  angle: number;
}

/** Every bone of a skeleton placed in the world, by name. */
export type SkeletonFrame<N extends string = string> = Readonly<Record<N, BoneFrame>>;

/**
 * Places every bone for `pose` (radians away from rest; missing bones at rest)
 * with the roots at `origin`. A child starts at `at` along its parent and
 * points at parent angle + rest angle + pose angle. Facing -1 mirrors the
 * result about x = origin.x, angles included. Unrounded: round for markup.
 * Each bone is a capsule axis for hit tests and silhouettes (`segmentDistance`).
 */
export function forwardKinematics<N extends string>(skeleton: Skeleton<N>, pose: Pose<N>, origin: RigOrigin): SkeletonFrame<N> {
  const ox = origin.x;
  const oy = origin.y;
  const turn = finiteOr(origin.angle, 0);
  const scale = finiteOr(origin.scale, 1);
  const mirror = origin.facing === -1;
  const raw = new Map<string, BoneFrame>();
  const out = {} as Record<N, BoneFrame>;
  for (const bone of skeleton.bones) {
    const parent = bone.parent === null ? undefined : raw.get(bone.parent);
    const offset = finiteOr(pose[bone.name], 0);
    const angle = (parent ? parent.angle : turn) + bone.angle + offset;
    const sx = parent ? lerp(parent.start.x, parent.end.x, bone.at) : ox;
    const sy = parent ? lerp(parent.start.y, parent.end.y, bone.at) : oy;
    const length = bone.length * scale;
    const frame: BoneFrame = { start: pt(sx, sy), end: pt(sx + length * Math.cos(angle), sy + length * Math.sin(angle)), angle };
    raw.set(bone.name, frame);
    out[bone.name] = mirror
      ? {
          start: pt(2 * ox - frame.start.x, frame.start.y),
          end: pt(2 * ox - frame.end.x, frame.end.y),
          angle: Math.PI - angle,
        }
      : frame;
  }
  return out;
}

/**
 * Distance from `point` to the segment a→b (a capsule's axis), in user units.
 * A point is inside a capsule of radius r when the distance is ≤ r.
 * Coincident a and b measure to that point. Not rounded.
 */
export function segmentDistance(point: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq > 0 ? clamp01(((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSq) : 0;
  return Math.hypot(point.x - (a.x + dx * t), point.y - (a.y + dy * t));
}

/* ── Poses: mixing and springs ───────────────────────────────────────── */

/**
 * Blends two poses joint by joint the short way round (via `angleDelta`), so
 * 3 rad → -3 rad turns 0.28 rad through ±π, not 6 rad back. Missing joints
 * count as 0 (rest). `t` is not clamped, so overshooting easings (outBack)
 * overshoot the pose; t = 0 copies `a`, t = 1 lands on `b` (same angle, maybe
 * a different turn of 2π). Results are unwrapped and unrounded. A deliberate
 * turn of more than π needs an intermediate key.
 *
 *   const pose = mixPoses(IDLE, REACH, ease.inOutSine(k));
 */
export function mixPoses<N extends string>(a: Pose<N>, b: Pose<N>, t: number): Pose<N> {
  const out: Partial<Record<N, number>> = {};
  const keys = new Set<N>([...(Object.keys(a) as N[]), ...(Object.keys(b) as N[])]);
  for (const key of keys) {
    const from = finiteOr(a[key], 0);
    out[key] = from + angleDelta(from, finiteOr(b[key], 0)) * t;
  }
  return out;
}

/** A pose kept as named points (the 9-point stick-figure style: head, chest, hip, hands, feet…). */
export type PointPose<N extends string = string> = Readonly<Partial<Record<N, Point>>>;

/**
 * Blends two point poses linearly, point by point; a point missing on one
 * side is held from the other. `t` is not clamped. Unrounded. For hands that
 * travel a long way (hip to overhead), blend angles (`mixPoses`) instead, or
 * the hand cuts straight through the body.
 */
export function mixPoints<N extends string>(a: PointPose<N>, b: PointPose<N>, t: number): PointPose<N> {
  const out: Partial<Record<N, Point>> = {};
  const keys = new Set<N>([...(Object.keys(a) as N[]), ...(Object.keys(b) as N[])]);
  for (const key of keys) {
    const from = a[key] ?? b[key];
    const to = b[key] ?? a[key];
    if (from && to) out[key] = pt(lerp(from.x, to.x, t), lerp(from.y, to.y, t));
  }
  return out;
}

/** What a pose spring's `step` returns. */
export interface PoseSpringResult<N extends string = string> {
  pose: Pose<N>;
  /** True once every joint rests exactly on the target: stop the loop. */
  settled: boolean;
}

/** A pose that follows a target pose through one damped spring per joint. */
export interface PoseSpring<N extends string = string> {
  /** Advances `deltaMs` toward `target` (the short way round per joint). */
  step(target: Pose<N>, deltaMs: number): PoseSpringResult<N>;
  /** Jumps to `pose` at rest (no velocity). */
  set(pose: Pose<N>): void;
  /** The current pose. */
  pose(): Pose<N>;
}

/**
 * Springs between a few key poses instead of authoring every transition: one
 * `springStep` (./geometry) per joint, exact and frame-rate independent, with
 * shortest-arc targets. Retarget any time (an interruption just changes the
 * target). Defaults: frequency 3 Hz unless `stiffness` is set, damping ratio
 * 0.7 unless `damping` is set, tolerance 0.001 rad; cartoon follow-through is
 * about { stiffness: 260, damping: 26 }.
 *
 *   const spring = createPoseSpring<Joint>({ frequency: 2.5, dampingRatio: 0.55 });
 *   useFrameLoop((_, deltaMs) => {
 *     const { pose, settled } = spring.step(targetRef.current, deltaMs);
 *     draw(forwardKinematics(FIGURE, pose, origin));
 *     return !settled;
 *   }, { active: !reduced });
 *
 * State lives in the returned object: create it in an effect or a ref, not
 * during render. Under reduced motion `set` the target and draw once.
 */
export function createPoseSpring<N extends string = string>(options: SpringOptions = {}, initial?: Pose<N>): PoseSpring<N> {
  // Each default fills its pair only when the caller set neither form, so
  // { stiffness, damping } is honoured (springStep prefers frequency/dampingRatio).
  const springOptions: SpringOptions = {
    ...options,
    ...(options.frequency === undefined && options.stiffness === undefined ? { frequency: 3 } : {}),
    ...(options.dampingRatio === undefined && options.damping === undefined ? { dampingRatio: 0.7 } : {}),
  };
  const state = new Map<N, SpringState>();
  const snapshot = (): Pose<N> => {
    const out: Partial<Record<N, number>> = {};
    for (const [key, value] of state) out[key] = value.value;
    return out;
  };
  const set = (pose: Pose<N>): void => {
    state.clear();
    for (const key of Object.keys(pose) as N[]) state.set(key, { value: finiteOr(pose[key], 0), velocity: 0 });
  };
  if (initial) set(initial);
  return {
    step(target, deltaMs) {
      let settled = true;
      for (const key of Object.keys(target) as N[]) if (!state.has(key)) state.set(key, { value: 0, velocity: 0 });
      for (const [key, current] of state) {
        const goal = current.value + angleDelta(current.value, finiteOr(target[key], 0));
        const next = springStep(current, goal, deltaMs, springOptions);
        state.set(key, { value: next.value, velocity: next.velocity });
        if (!next.settled) settled = false;
      }
      return { pose: snapshot(), settled };
    },
    set,
    pose: snapshot,
  };
}

/* ── Timing: timelines, beats and stepped time ───────────────────────── */

/** A key of `createTimeline`: a value at time `t`, reached through `ease`. */
export interface TimelineKey<T> {
  t: number;
  value: T;
  /** Easing of the segment that arrives at this key. Default: the timeline's `ease`. */
  ease?: Easing;
}

/** Options of `createTimeline`. */
export interface TimelineOptions<T> {
  /** Blends two values; `k` is the eased progress (may leave [0, 1] with overshooting easings). */
  mix: (a: T, b: T, k: number) => T;
  /** Wrap time instead of clamping it. Default false. */
  loop?: boolean;
  /**
   * Period when looping (default: last key − first key). Longer than the keys
   * adds a segment from the last key back to the first, eased by the first
   * key's ease. Ignored when clamping.
   */
  duration?: number;
  /** Default easing per segment. Default `ease.inOutSine` (a soft cosine). */
  ease?: Easing;
}

/** A sampled timeline: value = f(time), seekable and frame-rate independent. */
export interface Timeline<T> {
  /** Time of the first key. */
  readonly start: number;
  /** Time of the last key (clamp) or start + period (loop). */
  readonly end: number;
  /** The value at `time` (non-finite time gives the first key's value). */
  sample(time: number): T;
}

/**
 * A keyframe track: `sample(time)` finds the segment around `time` and mixes
 * its two keys with the arriving key's easing. Keys may come in any order
 * (stable-sorted by `t`); two keys at the same `t` make an instant cut (the
 * later one wins from that time on), and a repeated value is a hold. Before
 * the first key it holds the first value, after the last it holds the last
 * (unless `loop`). Times are in any unit (seconds or ms), as long as keys and
 * `sample` agree. Throws on an empty key list.
 *
 *   const lift = createTimeline([{ t: 0, value: 0 }, { t: 0.4, value: 12, ease: ease.outBack }], { mix: lerp });
 */
export function createTimeline<T>(keys: readonly TimelineKey<T>[], options: TimelineOptions<T>): Timeline<T> {
  if (!keys.length) throw new Error("createTimeline: needs at least one key");
  const sorted = keys
    .map((key, index) => ({ key, index, t: finiteOr(key.t, 0) }))
    .sort((p, q) => p.t - q.t || p.index - q.index);
  const times = sorted.map((entry) => entry.t);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const fallbackEase = options.ease ?? ease.inOutSine;
  const span = last.t - first.t;
  const loop = options.loop === true;
  const period = loop ? Math.max(0, finiteOr(options.duration, span)) : span;
  const wrap = loop ? period - span : 0;
  const mixWith = (from: TimelineKey<T>, to: TimelineKey<T>, k: number): T => options.mix(from.value, to.value, (to.ease ?? fallbackEase)(k));

  return {
    start: first.t,
    end: first.t + period,
    sample(time) {
      if (!Number.isFinite(time)) return first.key.value;
      let local = time;
      if (loop) {
        if (period <= 0) return first.key.value;
        const r = (time - first.t) % period;
        local = first.t + (r < 0 ? r + period : r);
      }
      // Last key with t ≤ local.
      let lo = 0;
      let hi = times.length - 1;
      if (local < times[0]) return first.key.value;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (times[mid] <= local) lo = mid;
        else hi = mid - 1;
      }
      const from = sorted[lo];
      if (lo === sorted.length - 1) {
        if (wrap > 0 && local > last.t) return mixWith(last.key, first.key, (local - last.t) / wrap);
        return last.key.value;
      }
      const to = sorted[lo + 1];
      return mixWith(from.key, to.key, (local - from.t) / (to.t - from.t));
    },
  };
}

/** A key of `createPoseTimeline`. */
export interface PoseKey<N extends string = string> {
  t: number;
  pose: Pose<N>;
  /** Easing of the segment that arrives at this key. */
  ease?: Easing;
}

/**
 * A pose track: `createTimeline` over `mixPoses` (shortest-arc joints). An
 * action authored as keys is a pure function of time, so it can be seeked,
 * scrubbed, reversed and replayed; end on the idle pose so the last frame
 * equals the first idle frame.
 *
 *   const wave = createPoseTimeline<Joint>([
 *     { t: 0, pose: IDLE },
 *     { t: 0.3, pose: ANTICIPATE },
 *     { t: 0.9, pose: RAISED, ease: ease.outBack },
 *     { t: 1.6, pose: IDLE },
 *   ]);
 *   const pose = wave.sample(steppedTime(elapsedMs, 12) / 1000);
 */
export function createPoseTimeline<N extends string = string>(
  keys: readonly PoseKey<N>[],
  options: Omit<TimelineOptions<Pose<N>>, "mix"> = {},
): Timeline<Pose<N>> {
  return createTimeline<Pose<N>>(
    keys.map((key) => ({ t: key.t, value: key.pose, ease: key.ease })),
    { ...options, mix: mixPoses },
  );
}

/**
 * A beat window: eased progress 0 → 1 while `time` runs from `start` to
 * `end`, 0 before and 1 after. Chain beats in time order with
 * `pose = mixPoses(pose, X, beat(T, a, b))` instead of `if (T > x)` switches,
 * which snap. `end ≤ start` is a cut at `start`. Default easing `ease.inOutSine`.
 */
export function beat(time: number, start: number, end: number, easing: Easing = ease.inOutSine): number {
  if (!(end > start)) return time >= start ? 1 : 0;
  return easing(clamp01((time - start) / (end - start)));
}

/**
 * An in-hold-out bump: rises over [inStart, inEnd], holds 1, falls over
 * [outStart, outEnd]. The weight for a gesture inside an action, or for the
 * whole action (rise and fall over 7% of it each, so the first and last frames
 * are the idle pose): `bump(u, 0, 0.07, 0.93, 1)`.
 */
export function bump(time: number, inStart: number, inEnd: number, outStart: number, outEnd: number, easing: Easing = ease.inOutSine): number {
  return beat(time, inStart, inEnd, easing) * (1 - beat(time, outStart, outEnd, easing));
}

/**
 * Snaps a clock in ms down to whole drawings at `fps` (12 is "on twos" at
 * 24 fps; 8 is a boil): the time each held drawing shows. Feed it to pose
 * timelines for a hand-drawn cadence. fps ≤ 0 or NaN returns the time as is.
 *
 *   const shown = steppedTime(time, 12); // changes 12 times a second
 */
export function steppedTime(timeMs: number, fps: number): number {
  if (!(fps > 0) || !Number.isFinite(fps) || !Number.isFinite(timeMs)) return timeMs;
  return (Math.floor((timeMs * fps) / 1000 + 1e-9) * 1000) / fps;
}

/**
 * The index of the drawing showing at `timeMs` for `fps` drawings a second,
 * wrapped to `count` when given (non-negative, also for negative times): a
 * boil seed that changes 8 times a second is `drawingIndex(time, 8, 4)`.
 * fps ≤ 0 or a non-finite time gives 0.
 */
export function drawingIndex(timeMs: number, fps: number, count?: number): number {
  if (!(fps > 0) || !Number.isFinite(fps) || !Number.isFinite(timeMs)) return 0;
  const index = Math.floor((timeMs * fps) / 1000 + 1e-9);
  if (count === undefined || !(count >= 1)) return index;
  const n = Math.floor(count);
  return ((index % n) + n) % n;
}

/* ── Walks: planted gait ─────────────────────────────────────────────── */

/** Gait parameters, in user units unless noted. */
export interface Gait {
  /** Ground covered by one full cycle (two steps), > 0. */
  stride: number;
  /** Peak height of a swinging foot above its path. Use more than a tread's rise to climb. */
  lift: number;
  /** Hip height above the ground when standing. */
  hipHeight: number;
  /** Fraction of a cycle each foot is planted, 0.2–0.9. Above 0.5 walks (both feet down at times), below runs. */
  duty: number;
  /** Hip rise at mid-stance (twice a cycle). */
  bob: number;
}

/** Names of `gaitPreset`. */
export type GaitName = "walk" | "carry" | "climb" | "run";

const GAITS: Readonly<Record<GaitName, Gait>> = Object.freeze({
  // Proportions of leg length (thigh + shin). Starting points, not anatomy.
  walk: { stride: 1.2, lift: 0.14, hipHeight: 0.94, duty: 0.62, bob: 0.03 },
  carry: { stride: 0.8, lift: 0.1, hipHeight: 0.9, duty: 0.68, bob: 0.015 },
  climb: { stride: 1.0, lift: 0.3, hipHeight: 0.9, duty: 0.6, bob: 0.015 },
  run: { stride: 2.0, lift: 0.32, hipHeight: 0.9, duty: 0.38, bob: 0.05 },
});

/**
 * A starting gait for legs of `legLength` (thigh + shin), in the same units:
 * walk, carry (short careful steps, knees softer), climb (high lift; set
 * `stride` to two treads' run) or run (duty below 0.5, so both feet leave the
 * ground). Motion parameters only; tune freely.
 *
 *   const walk = createWalk({ ...gaitPreset("walk", 60), legLengths: [30, 30] });
 */
export function gaitPreset(name: GaitName, legLength: number): Gait {
  const preset = GAITS[name];
  const l = size(legLength);
  return { stride: preset.stride * l, lift: preset.lift * l, hipHeight: preset.hipHeight * l, duty: preset.duty, bob: preset.bob * l };
}

/** Blends two gaits field by field (`t` clamped to [0, 1]): `mixGait(walk, carry, crates / 4)`. */
export function mixGait(a: Gait, b: Gait, t: number): Gait {
  const k = clamp01(t);
  return {
    stride: lerp(a.stride, b.stride, k),
    lift: lerp(a.lift, b.lift, k),
    hipHeight: lerp(a.hipHeight, b.hipHeight, k),
    duty: lerp(a.duty, b.duty, k),
    bob: lerp(a.bob, b.bob, k),
  };
}

/**
 * The gait for travelling at `speed` (units per second) on legs of
 * `legLength`: a walk up to about 2 leg lengths a second, blending into a run
 * by 5.5, so a fast crossing takes longer strides rather than a scuttle. Also
 * returns `cadence`, the cycles per second (strides per second; steps per
 * second is twice that) the feet will show: speed = stride × cadence.
 *
 *   const gait = gaitForSpeed(distance / (durationMs / 1000), 60);
 *
 * Pick the gait once per trip: changing stride or duty mid-walk re-plants
 * the feet (see `createWalk`).
 */
export function gaitForSpeed(speed: number, legLength: number): Gait & { cadence: number } {
  const l = size(legLength);
  const v = Math.abs(finiteOr(speed, 0));
  const gait = mixGait(gaitPreset("walk", l), gaitPreset("run", l), l > 0 ? smooth((v / l - 2) / 3.5) : 0);
  return { ...gait, cadence: gait.stride > 0 ? v / gait.stride : 0 };
}

/** A tread (a stair, a ledge, a platform): ground height `y` from `x` to `x + width`. */
export interface Tread {
  x: number;
  width: number;
  y: number;
}

/**
 * A ground function for `createWalk` from treads at any heights (y down, so a
 * higher tread has a smaller y): inside a tread its y; in a gap the tread to
 * its left continues; left of every tread `base`. Overlaps take the highest
 * tread. Plant feet on tread centres with `firstPlant` and `stride` = 2 ×
 * tread spacing (one tread per step).
 *
 *   const ground = treadGround(items.map((_, k) => ({ x: 40 + k * 24, width: 24, y: -k * 9 })), 0);
 */
export function treadGround(treads: readonly Tread[], base = 0): (x: number) => number {
  const list = treads
    .filter((t) => Number.isFinite(t.x) && Number.isFinite(t.y) && Number.isFinite(t.width))
    .map((t) => ({ x0: Math.min(t.x, t.x + t.width), x1: Math.max(t.x, t.x + t.width), y: t.y }))
    .sort((p, q) => p.x0 - q.x0);
  return (x) => {
    let y = base;
    let inside = false;
    for (const t of list) {
      if (t.x0 > x) break;
      if (x <= t.x1) {
        y = inside ? Math.min(y, t.y) : t.y;
        inside = true;
      } else if (!inside) y = t.y;
    }
    return y;
  };
}

/** Options of `createWalk`: a gait plus the legs and where they walk. */
export interface WalkOptions extends Partial<Pick<Gait, "duty" | "bob">> {
  stride: number;
  lift: number;
  hipHeight: number;
  /** Thigh and shin lengths. */
  legLengths: readonly [number, number];
  /** Travel direction and knee side: 1 toward +x (default), -1 toward −x. */
  facing?: 1 | -1;
  /** The hip's x at distance 0, and the ground's y when there is no `ground`. Default (0, 0). */
  origin?: Point;
  /** Ground height (y) under a world x; default flat at origin.y. See `treadGround`. */
  ground?: (x: number) => number;
  /**
   * Track distance (along the travel direction from origin.x) where foot 0
   * plants; every other plant follows at half-stride spacing, alternating
   * feet. Default stride / 4, so at distance 0 the feet stand at ±stride/4.
   */
  firstPlant?: number;
  /** Gap between the feet in the rest pose blended in by `weight` < 1. Default stride / 2 (the walk's own pose at a rest distance). */
  stance?: number;
  /** IK soft-limit start passed to `solveTwoBone`. Default 0.96. */
  soft?: number;
}

/** One foot of a walk sample. Unrounded. */
export interface WalkFoot {
  /** The sole (IK target). */
  position: Point;
  /** The knee, from `solveTwoBone`, bending toward the travel direction. */
  knee: Point;
  /** True during stance: the foot is locked to its plant (exactly, at weight 1). */
  planted: boolean;
  /** This foot's cycle phase in [0, 1): stance from 0 to duty, then swing. */
  phase: number;
}

/** What a walk's `sample` returns. Unrounded. */
export interface WalkSample {
  hip: Point;
  /** Foot 0 and foot 1 (half a cycle apart). Which is drawn near or far is yours. */
  feet: readonly [WalkFoot, WalkFoot];
  /** Foot 0's phase in [0, 1). */
  phase: number;
  /**
   * Arm swing cue in [-1, 1]: cos of foot 0's phase, +1 as foot 0 lands ahead.
   * Swing the arm on foot 0's side by −swing (arms counter the legs).
   */
  swing: number;
  /** The distance and weight this sample was taken at. */
  distance: number;
  weight: number;
}

/** Options of `Walk.sample`. */
export interface WalkSampleOptions {
  /** 0 is the rest pose, 1 the full walk (default); fade it within half a stride of a trip's start and end. */
  weight?: number;
  /** Treadmill: keep the hip at origin.x and let the feet travel back (for a scrolling background). */
  inPlace?: boolean;
}

/** A planted walk. */
export interface Walk {
  readonly stride: number;
  readonly duty: number;
  /** The figure after travelling `distance` along the track (negative walks backwards, feet still planted). */
  sample(distance: number, options?: WalkSampleOptions): WalkSample;
}

/**
 * A walk that never skates: the step clock is the distance travelled, so the
 * feet are a pure function of `distance` (seekable, frame-rate independent,
 * the same on server and client). Each foot plants at fixed world positions
 * one stride apart; while planted it does not move at all, and its swing to the
 * next plant is a cubic Hermite with zero end speed (leaves and lands at rest)
 * under a sin² lift. The hip passes over each plant at mid-stance, bobs twice
 * a cycle, follows the mean ground height under the feet, and drops just
 * enough that both legs reach within the IK soft limit, so the drawn foot is
 * exactly the planted point. Knees come from `solveTwoBone`.
 *
 *   const walk = createWalk({ ...gaitPreset("walk", 60), legLengths: [30, 30], origin: { x: 40, y: 200 } });
 *   const trip = 3 * walk.stride; // whole strides
 *   const k = ease.inOutSine(progress), d = k * trip;
 *   const s = walk.sample(d, { weight: bump(d, 0, 9, trip - 9, trip, ease.linear) });
 *   // draw s.hip → s.feet[i].knee → s.feet[i].position, round() for SVG
 *
 * - Distance is in user units along the travel direction (`facing`); any
 *   easing of distance over time keeps the feet planted, and cadence follows
 *   speed by itself.
 * - `weight` < 1 blends toward a rest pose that stands still in the world:
 *   feet `stance` apart, centred on the nearest rest distance
 *   (`firstPlant` − stride/4 + k × stride; plain multiples of `stride` with
 *   the default `firstPlant`). Both ends of the blend are fixed while the
 *   distance stays within half a stride of one rest distance, so a weight
 *   fade there never moves a planted foot. At the defaults (`stance` =
 *   stride/2, duty ≥ 0.5) the rest pose is exactly the walk's pose at that
 *   rest distance, so a trip of whole strides starts and ends standing. A
 *   weight < 1 across a half-stride mark (between rest distances), or held
 *   for the whole trip, makes the feet jump.
 * - Stairs: pass `ground: treadGround(...)`, a `lift` above the rise, and
 *   `firstPlant` on a tread centre with `stride` = 2 × tread spacing.
 * - The gait is fixed per walk: to change stride mid-trip, start a new walk
 *   whose `origin`/`firstPlant` continue from the current plants.
 * - Reduced motion: draw `sample(destination, { weight: 0 })` once.
 */
export function createWalk(options: WalkOptions): Walk {
  const stride = size(options.stride) || 1;
  const duty = Math.min(0.9, Math.max(0.2, finiteOr(options.duty, 0.62)));
  const lift = size(options.lift);
  const bob = finiteOr(options.bob, 0);
  const hipHeight = size(options.hipHeight);
  const thigh = size(options.legLengths[0]);
  const shin = size(options.legLengths[1]);
  const facing = options.facing === -1 ? -1 : 1;
  const origin = options.origin ?? pt(0, 0);
  const ground = options.ground ?? ((): number => origin.y);
  const firstPlant = finiteOr(options.firstPlant, stride / 4);
  const stance = finiteOr(options.stance, stride / 2);
  // Distances where the default walk stands with its feet at ±stride/4 around the hip.
  const restOffset = firstPlant - stride / 4;
  const soft =Math.min(1, Math.max(0.5, finiteOr(options.soft, 0.96)));
  const reach = (thigh + shin) * soft * (1 - 1e-6);
  const bend: 1 | -1 = facing === 1 ? -1 : 1;
  const worldX = (track: number): number => origin.x + facing * track;
  const groundAt = (x: number): number => finiteOr(ground(x), origin.y);

  /** A foot on the track: position, the ground height it stands on (without lift), stance flag and phase. */
  const footAt = (foot: 0 | 1, distance: number) => {
    const plant0 = firstPlant - (foot === 1 ? stride / 2 : 0);
    const q = (distance - plant0 + (duty * stride) / 2) / stride;
    const n = Math.floor(q);
    const phase = q - n;
    const fromX = worldX(plant0 + n * stride);
    const fromY = groundAt(fromX);
    if (phase < duty) return { x: fromX, y: fromY, support: fromY, planted: true, phase };
    const u = (phase - duty) / (1 - duty);
    const toX = worldX(plant0 + (n + 1) * stride);
    const toY = groundAt(toX);
    // Rising feet go up early, falling feet come down late, so they clear tread edges.
    const yk = toY < fromY ? smooth(u / 0.6) : toY > fromY ? smooth((u - 0.4) / 0.6) : 0;
    const support = lerp(fromY, toY, yk);
    const up = Math.sin(Math.PI * u);
    return { x: lerp(fromX, toX, smooth(u)), y: support - lift * up * up, support, planted: false, phase };
  };

  return {
    stride,
    duty,
    sample(distance, sampleOptions = {}) {
      const d = finiteOr(distance, 0);
      const w = clamp01(finiteOr(sampleOptions.weight, 1));
      const hipX = worldX(d);
      const raw = [footAt(0, d), footAt(1, d)] as const;
      // The rest pose stands still in the world, centred on the nearest rest
      // distance (restOffset + k × stride), so a weight fade never drags a
      // planted foot along with the hip.
      const restCentre = worldX(restOffset + Math.round((d - restOffset) / stride) * stride);
      const feet = raw.map((f, i) => {
        const restX = restCentre + (i === 0 ? 0.5 : -0.5) * facing * stance;
        const restY = groundAt(restX);
        return { x: lerp(restX, f.x, w), y: lerp(restY, f.y, w), support: lerp(restY, f.support, w), planted: f.planted, phase: f.phase };
      });
      // Highest at each foot's mid-stance, lowest as a foot lands.
      const rise = (1 + Math.cos(4 * Math.PI * (raw[0].phase - duty / 2))) / 2;
      let hipY = (feet[0].support + feet[1].support) / 2 - hipHeight - bob * w * rise;
      for (const f of feet) {
        const dx = f.x - hipX;
        hipY = Math.max(hipY, f.y - Math.sqrt(Math.max(0, reach * reach - dx * dx)));
      }
      const shift = sampleOptions.inPlace ? hipX - origin.x : 0;
      const hip = pt(hipX - shift, hipY);
      const out = feet.map((f): WalkFoot => {
        const position = pt(f.x - shift, f.y);
        return { position, knee: solveTwoBone(hip, position, thigh, shin, { bend, soft }).joint, planted: f.planted, phase: f.phase };
      });
      return {
        hip,
        feet: [out[0], out[1]],
        phase: raw[0].phase,
        swing: Math.cos(2 * Math.PI * raw[0].phase),
        distance: d,
        weight: w,
      };
    },
  };
}

/* ── Bodies: squash and follow-through ───────────────────────────────── */

/** Options of `squashAbout`. */
export interface SquashOptions {
  /** Direction of the squash axis, radians. Default π/2 (vertical: standing on a floor). */
  angle?: number;
  /** "volume" (default): across = 1/√amount, like a 3D body. "area": across = 1/amount. */
  preserve?: "volume" | "area";
}

/** A scale about a contact point, as numbers for canvas, SVG or three.js. */
export interface Squash {
  /** Scale along the axis (the amount, clamped to 0.05–20). */
  sy: number;
  /** Scale across the axis. */
  sx: number;
  /** The contact point (stays fixed). */
  origin: Point;
  /** Affine matrix [a, b, c, d, e, f] for `ctx.transform(...m)` / SVG `matrix()`. Unrounded. */
  matrix: readonly [number, number, number, number, number, number];
  /** SVG `transform` attribute value, rounded (4 decimals for the scale, 2 for the offset). */
  transform: string;
}

/**
 * Squash and stretch that keeps the contact point (the ground under the feet,
 * the spot a body sits on) fixed and the body's volume about the same:
 * `amount` scales along the axis (1 none, 0.84 crouch, 1.14 take-off, 0.82
 * land) and across it by 1/√amount. Apply to the whole drawing, or to joints
 * with `applySquash`, so feet never leave the floor.
 *
 *   const s = squashAbout(feetMid, crouch);
 *   <g transform={s.transform}>…</g>         // or ctx.transform(...s.matrix)
 *   mesh.scale.set(s.sx, s.sy, s.sx);       // three.js about a pivot at the contact
 *
 * NaN counts as 1. The transform string is rounded and hydration-safe.
 */
export function squashAbout(contact: Point, amount: number, options: SquashOptions = {}): Squash {
  const sy = Math.min(20, Math.max(0.05, finiteOr(amount, 1)));
  const sx = options.preserve === "area" ? 1 / sy : 1 / Math.sqrt(sy);
  const angle = finiteOr(options.angle, HALF_PI);
  const nx = Math.cos(angle);
  const ny = Math.sin(angle);
  // M = sx·I + (sy − sx)·n·nᵀ, applied about the contact.
  const m11 = sx + (sy - sx) * nx * nx;
  const m12 = (sy - sx) * nx * ny;
  const m22 = sx + (sy - sx) * ny * ny;
  const e = contact.x - (m11 * contact.x + m12 * contact.y);
  const f = contact.y - (m12 * contact.x + m22 * contact.y);
  const matrix = [m11, m12, m12, m22, e, f] as const;
  const transform = `matrix(${round(m11, 4)} ${round(m12, 4)} ${round(m12, 4)} ${round(m22, 4)} ${round(e, 2)} ${round(f, 2)})`;
  return { sy, sx, origin: pt(contact.x, contact.y), matrix, transform };
}

/** Applies a squash to one point (a joint), for rigs drawn point by point. Unrounded. */
export function applySquash(squash: Squash, point: Point): Point {
  const [a, b, c, d, e, f] = squash.matrix;
  return pt(a * point.x + c * point.y + e, b * point.x + d * point.y + f);
}

/** Options of `createSpringChain`. */
export interface SpringChainOptions {
  /** Number of links (≥ 1). */
  links: number;
  /** Length of each link, or one per link. */
  length: number | readonly number[];
  /** Rest bend of each link relative to the one before (radians), or one per link. Default 0 (straight). */
  bend?: number | readonly number[];
  /** 0–1: how far each link's rest direction leans toward straight down (a scarf 0.6, a tail 0). Default 0. */
  hang?: number;
  /** 0–1: how much a link's tip stays where it was when its root moves (inertia). Default 0.6. */
  drag?: number;
  /** Spring frequency of the first link in Hz. Default 2.5. */
  frequency?: number;
  /** Damping ratio. Default 0.45 (one or two follow-through wobbles). */
  dampingRatio?: number;
  /** Each link's frequency × this, so the tip is looser. Default 0.85. */
  falloff?: number;
  /** Rest tolerance in radians. Default 0.002. */
  tolerance?: number;
}

/** A chain's state. Points are unrounded. */
export interface SpringChainState {
  /** links + 1 points: the anchor, then each link's tip. */
  points: readonly Point[];
  /** World angle of each link, radians. */
  angles: readonly number[];
  /** True once every link rests and the anchor has not moved: stop the loop. */
  settled: boolean;
}

/** Secondary motion that trails a moving joint. */
export interface SpringChain {
  /** Moves the anchor (and its direction, radians) and advances `deltaMs`. */
  step(anchor: Point, angle: number, deltaMs: number): SpringChainState;
  /** Jumps to rest at the anchor. */
  reset(anchor: Point, angle: number): SpringChainState;
  /** The current state, without stepping. */
  state(): SpringChainState;
}

const CHAIN_STEP_MS = 1000 / 120;
const CHAIN_MAX_MS = 1000;

/**
 * Follow-through for a tail, scarf, hose, tag string or hair tuft: a chain of
 * angular springs (`springStep`) where each link aims along the link before
 * it (plus its rest bend and `hang`), lags behind when its root moves (`drag`)
 * and wobbles to rest. Fixed 120 Hz substeps with the anchor interpolated
 * between calls make 8 ms, 33 ms and 250 ms frames trace the same motion; a
 * gap of 1 s or more (a tab coming back) lands at rest. Cheap: 8 links cost a
 * few microseconds a frame. For hanging cloth or ropes that collide, use
 * ./verlet instead.
 *
 *   const chain = createSpringChain({ x: 0, y: 0 }, Math.PI / 2, { links: 5, length: 6, hang: 0.5 });
 *   useFrameLoop((_, deltaMs) => {
 *     const s = chain.step(neckPoint(), torsoAngle(), deltaMs);
 *     scarf.setAttribute("d", svgPath`M${s.points[0].x} ${s.points[0].y}` + …);
 *     return !s.settled;
 *   }, { active: !reduced });
 *
 * Holds state: create it in an effect or a ref, not during render. Under
 * reduced motion call `reset` and draw once.
 */
export function createSpringChain(anchor: Point, angle: number, options: SpringChainOptions): SpringChain {
  const count = Math.max(1, Math.floor(finiteOr(options.links, 1)));
  const perLink = (value: number | readonly number[] | undefined, fallback: number): number[] =>
    Array.from({ length: count }, (_, i) => {
      const v = typeof value === "number" ? value : value?.[i];
      return finiteOr(v, fallback);
    });
  const lengths = perLink(options.length, 0).map((l) => Math.max(0, l));
  const bends = perLink(options.bend, 0);
  const hang = clamp01(finiteOr(options.hang, 0));
  const drag = clamp01(finiteOr(options.drag, 0.6));
  const falloff = Math.max(0.1, finiteOr(options.falloff, 0.85));
  const baseFrequency = Math.max(0.01, finiteOr(options.frequency, 2.5));
  const dampingRatio = Math.max(0, finiteOr(options.dampingRatio, 0.45));
  const tolerance = Math.max(1e-6, finiteOr(options.tolerance, 0.002));
  const springs: SpringOptions[] = lengths.map((_, i) => ({ frequency: baseFrequency * falloff ** i, dampingRatio, tolerance }));

  let at = pt(finiteOr(anchor.x, 0), finiteOr(anchor.y, 0));
  let heading = finiteOr(angle, 0);
  /** Anchor at the last substep (where `angles` were computed). */
  let subRoot = at;
  let carry = 0;
  let restful = true;
  const angles: SpringState[] = lengths.map(() => ({ value: 0, velocity: 0 }));

  /** Rest direction of link i given the direction it hangs from. */
  const restOf = (i: number, parent: number): number => {
    const own = parent + bends[i];
    return own + angleDelta(own, HALF_PI) * hang;
  };
  const pointsFrom = (root: Point): Point[] => {
    const points = [pt(root.x, root.y)];
    for (let i = 0; i < count; i += 1) {
      const prev = points[i];
      points.push(pt(prev.x + lengths[i] * Math.cos(angles[i].value), prev.y + lengths[i] * Math.sin(angles[i].value)));
    }
    return points;
  };
  const snapshot = (settled: boolean): SpringChainState => ({ points: pointsFrom(at), angles: angles.map((s) => s.value), settled });
  const reset = (to: Point, toAngle: number): SpringChainState => {
    at = pt(finiteOr(to.x, at.x), finiteOr(to.y, at.y));
    heading = finiteOr(toAngle, heading);
    subRoot = at;
    carry = 0;
    let parent = heading;
    for (let i = 0; i < count; i += 1) {
      parent = restOf(i, parent);
      angles[i] = { value: parent, velocity: 0 };
    }
    restful = true;
    return snapshot(true);
  };
  reset(at, heading);

  return {
    step(nextAnchor, nextAngle, deltaMs) {
      const to = pt(finiteOr(nextAnchor.x, at.x), finiteOr(nextAnchor.y, at.y));
      const toAngle = finiteOr(nextAngle, heading);
      const moved = Math.hypot(to.x - at.x, to.y - at.y) > 1e-9 || Math.abs(angleDelta(heading, toAngle)) > 1e-9;
      if (!(deltaMs > 0)) {
        // No time passed: the chain is carried rigidly.
        at = to;
        heading = toAngle;
        restful = restful && !moved;
        return snapshot(restful);
      }
      if (deltaMs >= CHAIN_MAX_MS) return reset(to, toAngle);
      if (restful && !moved) return snapshot(true);
      const steps = Math.floor((carry + deltaMs) / CHAIN_STEP_MS + 1e-9);
      // Substeps run on a fixed 120 Hz grid in absolute time; `carry` is how far the previous
      // call ran past the last substep. The anchor moves linearly between this call and the last.
      const from = at;
      const fromAngle = heading;
      const turn = angleDelta(fromAngle, toAngle);
      let points = pointsFrom(subRoot);
      let allSettled = true;
      for (let s = 1; s <= steps; s += 1) {
        const k = clamp01((s * CHAIN_STEP_MS - carry) / deltaMs);
        const root = pt(lerp(from.x, to.x, k), lerp(from.y, to.y, k));
        let parent = fromAngle + turn * k;
        let joint = root;
        allSettled = true;
        for (let i = 0; i < count; i += 1) {
          const tip = points[i + 1];
          const state = angles[i];
          // Inertia: the tip tries to stay where it was as its root moves.
          if (lengths[i] > 0 && (tip.x !== joint.x || tip.y !== joint.y)) {
            const lagging = Math.atan2(tip.y - joint.y, tip.x - joint.x);
            state.value += angleDelta(state.value, lagging) * drag;
          }
          const goal = restOf(i, parent);
          const next = springStep(state, state.value + angleDelta(state.value, goal), CHAIN_STEP_MS, springs[i]);
          angles[i] = { value: next.value, velocity: next.velocity };
          if (!next.settled) allSettled = false;
          parent = next.value;
          joint = pt(joint.x + lengths[i] * Math.cos(next.value), joint.y + lengths[i] * Math.sin(next.value));
        }
        points = pointsFrom(root);
        subRoot = root;
      }
      carry = carry + deltaMs - steps * CHAIN_STEP_MS;
      at = to;
      heading = toAngle;
      restful = steps > 0 ? allSettled && !moved : restful && !moved;
      return snapshot(restful);
    },
    reset,
    state: () => snapshot(restful),
  };
}

/* ── QA: motion lint ─────────────────────────────────────────────────── */

/** One recorded frame for `lintMotion`. */
export interface MotionFrame {
  /** Joint positions by name. */
  joints: Readonly<Record<string, Point>>;
  /** Joints that should be locked in place this frame (planted feet, a hand on a rail). */
  planted?: Readonly<Record<string, boolean>>;
}

/** A problem `lintMotion` found. */
export interface MotionIssue {
  /** Index of the frame where it shows. */
  frame: number;
  joint: string;
  /** "jump": moved more than `maxStep` in one frame (a snap). "slide": a planted joint drifted. */
  kind: "jump" | "slide";
  /** The step length or the drift, in user units. */
  amount: number;
}

/** Thresholds of `lintMotion`, in user units. */
export interface MotionLintOptions {
  /** Largest allowed move of any joint between consecutive frames. Default Infinity (off). */
  maxStep?: number;
  /** Largest allowed drift of a planted joint from where its plant began. Default 0.5. */
  slide?: number;
}

/**
 * Checks recorded frames for the snaps a still frame hides: joints that jump
 * more than `maxStep` between frames, and planted joints that drift more than
 * `slide` from where they were planted (skating feet). Reports each slide once
 * per planted run. For tests and scripts, not for the render path.
 *
 *   const frames = Array.from({ length: 600 }, (_, i) => {
 *     const s = walk.sample(i * 1.5);
 *     return { joints: { f0: s.feet[0].position, f1: s.feet[1].position }, planted: { f0: s.feet[0].planted, f1: s.feet[1].planted } };
 *   });
 *   lintMotion(frames, { maxStep: 8 }); // → []
 */
export function lintMotion(frames: readonly MotionFrame[], options: MotionLintOptions = {}): MotionIssue[] {
  const maxStep = options.maxStep ?? Infinity;
  const slide = options.slide ?? 0.5;
  const issues: MotionIssue[] = [];
  const plants = new Map<string, { at: Point; reported: boolean }>();
  frames.forEach((frame, index) => {
    const previous = index > 0 ? frames[index - 1] : undefined;
    for (const [joint, p] of Object.entries(frame.joints)) {
      const before = previous?.joints[joint];
      if (before) {
        const step = Math.hypot(p.x - before.x, p.y - before.y);
        if (step > maxStep) issues.push({ frame: index, joint, kind: "jump", amount: step });
      }
      if (frame.planted?.[joint]) {
        const plant = plants.get(joint);
        if (!plant) plants.set(joint, { at: p, reported: false });
        else if (!plant.reported) {
          const drift = Math.hypot(p.x - plant.at.x, p.y - plant.at.y);
          if (drift > slide) {
            issues.push({ frame: index, joint, kind: "slide", amount: drift });
            plant.reported = true;
          }
        }
      } else plants.delete(joint);
    }
  });
  return issues;
}
