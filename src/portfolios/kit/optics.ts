/**
 * Thin-lens photography maths: circle of confusion, hyperfocal distance,
 * depth-of-field limits, field of view, magnification, dioptre scales and the
 * screen-space blur a circle of confusion becomes. Pure: no React, no DOM.
 *
 * Units, everywhere in this module:
 * - focal length, sensor size and circle of confusion (CoC): millimetres;
 * - subject, focus and depth-of-field distances: metres, measured from the lens
 *   (thin lens; for distances much longer than the focal length this is the
 *   sensor-plane distance a lens barrel engraves);
 * - aperture: the f-number N (2.8 for f/2.8);
 * - angles: degrees (multiply by `DEG` from ./geometry for radians);
 * - dioptres: 1 / metres (0 is infinity).
 *
 * Degenerate inputs never throw: a non-finite, zero or negative focal length,
 * f-number, CoC or sensor size gives `NaN`; a subject or focus distance at or
 * inside the focal length (no real image) gives `Infinity` blur. `Infinity` is
 * a valid distance (focus at infinity, a far limit past the hyperfocal).
 *
 * Results are unrounded maths: round them (`round` from ./geometry) before they
 * reach server-rendered markup. `blurRadiusPx` is the exception and rounds to
 * 0.01 px, because its result goes straight into a style.
 *
 * Formulas (Greenleaf, *Photographic Optics*, 1950; the same as the common DOF
 * calculators): H = f²/(N·c) + f; near = s·f² / (f² + N·c·(s − f));
 * far = s·f² / (f² − N·c·(s − f)), infinite once s ≥ H;
 * blur circle of a subject at x when focused at s: c = f²·|x − s| / (N·x·(s − f)).
 *
 *   const dof = dofLimits(50, 2.8, 3, 0.03); // { near: 2.73, far: 3.33, total: 0.6, … } (m)
 *   hyperfocal(50, 2.8, 0.03);              // 29.81 (m)
 */
import { round } from "./geometry";

/* ── Constants ───────────────────────────────────────────────────────── */

/** A sensor or film gate: `width` and `height` in mm, `coc` the conventional acceptable circle of confusion in mm. */
export interface SensorFormat {
  readonly width: number;
  readonly height: number;
  readonly coc: number;
}

/**
 * Common capture formats with the CoC limits DOF tables conventionally use.
 * `SENSOR_FORMATS.fullFrame.coc` is 0.03 mm, Super 35's 0.025 mm.
 */
export const SENSOR_FORMATS = Object.freeze({
  fullFrame: Object.freeze({ width: 36, height: 24, coc: 0.03 }),
  apsC: Object.freeze({ width: 23.6, height: 15.6, coc: 0.02 }),
  super35: Object.freeze({ width: 24.89, height: 18.66, coc: 0.025 }),
  mediumFormat6x6: Object.freeze({ width: 56, height: 56, coc: 0.05 }),
} satisfies Record<string, SensorFormat>);

/**
 * The nominal full-stop f-numbers engraved on aperture rings, f/1 to f/32.
 * Exact values are `fNumberAt(stop)` (√2 per stop); show these labels.
 */
export const F_STOPS: readonly number[] = Object.freeze([1, 1.4, 2, 2.8, 4, 5.6, 8, 11, 16, 22, 32]);

/** The exact f-number `stop` full stops from f/1: √2^stop (`fNumberAt(3)` → 2.83, engraved "2.8"). Fractions give third stops. */
export function fNumberAt(stop: number): number {
  return Number.isFinite(stop) ? 2 ** (stop / 2) : Number.NaN;
}

/* ── Guards ──────────────────────────────────────────────────────────── */

const positive = (value: number) => Number.isFinite(value) && value > 0;
/** A distance in metres: positive, Infinity allowed. */
const distance = (value: number) => value > 0 && !Number.isNaN(value);

/* ── Depth of field ──────────────────────────────────────────────────── */

/**
 * Diameter (mm, on the sensor) of the blur circle of a point at `subject`
 * metres when the lens is focused at `focus` metres. 0 when the subject is in
 * the focal plane. Either distance may be `Infinity`. `Infinity` when either
 * distance is at or inside the focal length (no real image); `NaN` for an
 * invalid focal length or f-number. Compare with the format's CoC limit: below
 * it the point looks sharp.
 *
 *   circleOfConfusion(28, 1.4, 1, 8); // ≈ 0.50 mm: a plane at 8 m while focused at 1 m
 */
export function circleOfConfusion(focalMm: number, fNumber: number, focus: number, subject: number): number {
  if (!positive(focalMm) || !positive(fNumber) || !distance(focus) || !distance(subject)) return Number.NaN;
  const f = focalMm;
  const s = focus * 1000;
  const x = subject * 1000;
  if (s <= f || x <= f) return Number.POSITIVE_INFINITY;
  if (s === x) return 0;
  if (s === Number.POSITIVE_INFINITY) return (f * f) / (fNumber * x);
  if (x === Number.POSITIVE_INFINITY) return (f * f) / (fNumber * (s - f));
  return (f * f * Math.abs(x - s)) / (fNumber * x * (s - f));
}

/**
 * Hyperfocal distance in metres: focus here and everything from half of it to
 * infinity is acceptably sharp. `NaN` for invalid inputs.
 *
 *   hyperfocal(50, 2.8, 0.03); // ≈ 29.81
 */
export function hyperfocal(focalMm: number, fNumber: number, cocMm: number): number {
  if (!positive(focalMm) || !positive(fNumber) || !positive(cocMm)) return Number.NaN;
  return ((focalMm * focalMm) / (fNumber * cocMm) + focalMm) / 1000;
}

/** Depth of field around a focus distance, all in metres. `far` and `total` may be `Infinity`. */
export interface DofLimits {
  /** Nearest acceptably sharp distance. */
  readonly near: number;
  /** Farthest acceptably sharp distance; `Infinity` once focus ≥ the hyperfocal distance. */
  readonly far: number;
  /** `far − near`. */
  readonly total: number;
  /** Sharp zone in front of the focus distance (`focus − near`). */
  readonly front: number;
  /** Sharp zone behind it (`far − focus`); `Infinity` past the hyperfocal. */
  readonly behind: number;
  /** The hyperfocal distance for these settings. */
  readonly hyperfocal: number;
}

const NAN_DOF: DofLimits = Object.freeze({
  near: Number.NaN,
  far: Number.NaN,
  total: Number.NaN,
  front: Number.NaN,
  behind: Number.NaN,
  hyperfocal: Number.NaN,
});

/**
 * Near and far limits of acceptable sharpness when focused at `focus` metres
 * (`Infinity` allowed: near is then H − f). Every field is `NaN` for invalid
 * inputs or a focus distance at or inside the focal length.
 *
 *   dofLimits(50, 2.8, 3, 0.03);         // near ≈ 2.73, far ≈ 3.33, total ≈ 0.60
 *   dofLimits(28, 16, 1.99, 0.025).far;  // Infinity (focused at the hyperfocal)
 */
export function dofLimits(focalMm: number, fNumber: number, focus: number, cocMm: number): DofLimits {
  const h = hyperfocal(focalMm, fNumber, cocMm);
  if (Number.isNaN(h) || !distance(focus) || focus * 1000 <= focalMm) return NAN_DOF;
  const f = focalMm;
  const blur = fNumber * cocMm; // N·c, mm
  let near: number;
  let far: number;
  if (focus === Number.POSITIVE_INFINITY) {
    near = (f * f) / blur / 1000;
    far = Number.POSITIVE_INFINITY;
  } else {
    const s = focus * 1000;
    near = (s * f * f) / (f * f + blur * (s - f)) / 1000;
    const denominator = f * f - blur * (s - f);
    far = denominator <= 0 ? Number.POSITIVE_INFINITY : (s * f * f) / denominator / 1000;
  }
  const behind = far === Number.POSITIVE_INFINITY ? far : far - focus; // ∞ − ∞ would be NaN
  return { near, far, total: far - near, front: focus - near, behind, hyperfocal: h };
}

/* ── Angles and magnification ────────────────────────────────────────── */

/**
 * Angle of view in degrees across `sensorMm` (pass the width, height or
 * diagonal for the matching angle) for a lens of `focalMm`. Focused closer
 * than infinity, the image distance grows and the angle narrows ("focus
 * breathing"); pass `focus` in metres to include it. `NaN` for invalid inputs
 * or a focus inside the focal length.
 *
 *   fovFromFocal(50, 36);       // ≈ 39.6 (horizontal, full frame)
 *   fovFromFocal(28, 24.89, 1); // a little under the infinity value
 */
export function fovFromFocal(focalMm: number, sensorMm: number, focus = Number.POSITIVE_INFINITY): number {
  if (!positive(focalMm) || !positive(sensorMm) || !distance(focus)) return Number.NaN;
  const s = focus * 1000;
  if (s <= focalMm) return Number.NaN;
  // Image distance v = f·s/(s − f), f at infinity.
  const image = s === Number.POSITIVE_INFINITY ? focalMm : (focalMm * s) / (s - focalMm);
  return (2 * Math.atan(sensorMm / (2 * image)) * 180) / Math.PI;
}

/**
 * Lateral magnification (image size / subject size) of a subject `distance`
 * metres from a lens of `focalMm`: f / (d − f). 1 is life size (macro); a
 * 50 mm lens at 3 m gives ≈ 0.017. 0 at infinity, `Infinity` at or inside the
 * focal length, `NaN` for invalid inputs.
 */
export function magnification(focalMm: number, distanceM: number): number {
  if (!positive(focalMm) || !distance(distanceM)) return Number.NaN;
  if (distanceM === Number.POSITIVE_INFINITY) return 0;
  const d = distanceM * 1000;
  return d <= focalMm ? Number.POSITIVE_INFINITY : focalMm / (d - focalMm);
}

/** Options of `loupeMagnification` and `loupeFocalLength`. */
export interface LoupeOptions {
  /** Near point of the eye in mm, the reference viewing distance. Default 250. */
  nearPointMm?: number;
  /** "relaxed" (default): image at infinity, M = 250/f, the rating loupes are sold by. "near": image at the near point, M = 1 + 250/f. */
  viewing?: "relaxed" | "near";
}

/**
 * Angular magnification of a simple magnifier (loupe) of `focalMm`: 250/f, so
 * a 62.5 mm loupe is "4x". `NaN` for an invalid focal length.
 *
 *   loupeMagnification(62.5);                     // 4
 *   loupeMagnification(62.5, { viewing: "near" }); // 5
 */
export function loupeMagnification(focalMm: number, { nearPointMm = 250, viewing = "relaxed" }: LoupeOptions = {}): number {
  if (!positive(focalMm) || !positive(nearPointMm)) return Number.NaN;
  const power = nearPointMm / focalMm;
  return viewing === "near" ? power + 1 : power;
}

/** The focal length in mm a loupe needs for `power` (inverse of `loupeMagnification`): `loupeFocalLength(4)` → 62.5. `NaN` when no lens gives it. */
export function loupeFocalLength(power: number, { nearPointMm = 250, viewing = "relaxed" }: LoupeOptions = {}): number {
  if (!positive(power) || !positive(nearPointMm)) return Number.NaN;
  const lens = viewing === "near" ? power - 1 : power;
  return lens > 0 ? nearPointMm / lens : Number.NaN;
}

/* ── Dioptres ────────────────────────────────────────────────────────── */

/** Dioptres of a distance in metres (1/d): `dioptres(Infinity)` → 0, `dioptres(0.5)` → 2. `NaN` for d ≤ 0. */
export function dioptres(distanceM: number): number {
  return distance(distanceM) ? 1 / distanceM : Number.NaN;
}

/** Metres of a dioptre value (1/D): `fromDioptres(0)` → Infinity. `NaN` for negative or non-finite values. */
export function fromDioptres(value: number): number {
  if (!Number.isFinite(value) || value < 0) return Number.NaN;
  return value === 0 ? Number.POSITIVE_INFINITY : 1 / value;
}

/**
 * How far out of focus a subject is, in dioptres: |1/focus − 1/subject|.
 * Proportional to its blur circle for a given lens and aperture, so it drives
 * a split-image offset or a "near focus" meter. `NaN` for invalid distances.
 */
export function defocusDioptres(focus: number, subject: number): number {
  return Math.abs(dioptres(focus) - dioptres(subject));
}

/** A focus scale linear in dioptres, the way focus rings are engraved. Distances in metres. */
export interface DioptreScale {
  /** The scale's near end (position 0). */
  readonly near: number;
  /** The far end (position 1); may be `Infinity`. */
  readonly far: number;
  /** Position 0…1 of a distance (clamped). `NaN` for a distance ≤ 0. */
  toUnit(distanceM: number): number;
  /** Distance at a position 0…1 (clamped); `Infinity` at 1 when `far` is. */
  toDistance(unit: number): number;
  /** `count` (≥ 2) distances in equal dioptre steps from near to far, both included. */
  stops(count: number): number[];
}

/**
 * A dioptre-linear scale from `near` to `far` metres (`far` defaults to
 * `Infinity`; the ends may be given in either order). `NaN`-returning methods
 * for an invalid near or a zero-length scale. Round the stops for labels.
 *
 *   const ring = dioptreScale(1);  // 1 m … ∞
 *   ring.stops(9);                 // [1, 1.14, 1.33, 1.6, 2, 2.67, 4, 8, Infinity] (unrounded)
 *   ring.toUnit(2);                // 0.5
 */
export function dioptreScale(near: number, far = Number.POSITIVE_INFINITY): DioptreScale {
  const nearD = dioptres(Math.min(near, far));
  const farD = dioptres(Math.max(near, far));
  const span = nearD - farD;
  const valid = Number.isFinite(nearD) && Number.isFinite(farD) && span > 0;
  const toDistance = (unit: number) => {
    if (!valid || Number.isNaN(unit)) return Number.NaN;
    const t = Math.min(1, Math.max(0, unit));
    return fromDioptres(nearD - t * span);
  };
  return {
    near: Math.min(near, far),
    far: Math.max(near, far),
    toUnit(distanceM) {
      const d = dioptres(distanceM);
      if (!valid || Number.isNaN(d)) return Number.NaN;
      return Math.min(1, Math.max(0, (nearD - d) / span));
    },
    toDistance,
    stops(count) {
      const n = Math.max(2, Math.trunc(Number.isFinite(count) ? count : 2));
      return Array.from({ length: n }, (_, i) => toDistance(i / (n - 1)));
    },
  };
}

/* ── Screen-space blur ───────────────────────────────────────────────── */

/** Options of `blurRadiusPx`. */
export interface BlurRadiusOptions {
  /** Sensor (or gate) width in mm that the frame shows. */
  sensorWidthMm: number;
  /** Rendered frame width in CSS px (or device px for a shader working in device pixels). */
  frameWidthPx: number;
  /** Blur circles smaller than this (mm) count as sharp and return 0, e.g. the format's CoC. Default 0. */
  sharpBelowMm?: number;
  /** Upper bound of the result in px. Default Infinity. */
  maxPx?: number;
  /**
   * "radius" (default): radius of the blur disc, for a shader's bokeh gather.
   * "css": the standard deviation for CSS `filter: blur()`, R/2: a Gaussian
   * with the same spread (second moment) as a uniform disc of radius R.
   */
  output?: "radius" | "css";
}

/**
 * Maps a blur circle on the sensor (mm, from `circleOfConfusion`) to screen
 * pixels: diameter × frameWidthPx / sensorWidthMm, halved for the radius.
 * Rounded to 0.01 px, so it can go straight into a style; 0 below
 * `sharpBelowMm`, capped at `maxPx` (an `Infinity` blur returns `maxPx`, or
 * `Infinity` when uncapped). `NaN` CoC or invalid sizes give 0 (draw it sharp).
 *
 *   const c = circleOfConfusion(28, 1.4, focus, plane.distance);
 *   const px = blurRadiusPx(c, { sensorWidthMm: 24.89, frameWidthPx: 1440, sharpBelowMm: 0.025, maxPx: 24, output: "css" });
 *   el.style.filter = px ? `blur(${px}px)` : "";
 */
export function blurRadiusPx(
  cocMm: number,
  { sensorWidthMm, frameWidthPx, sharpBelowMm = 0, maxPx = Number.POSITIVE_INFINITY, output = "radius" }: BlurRadiusOptions,
): number {
  if (Number.isNaN(cocMm) || cocMm <= 0 || !positive(sensorWidthMm) || !positive(frameWidthPx)) return 0;
  if (cocMm < sharpBelowMm) return 0;
  const radius = (cocMm * frameWidthPx) / sensorWidthMm / 2;
  const value = Math.min(output === "css" ? radius / 2 : radius, Math.max(0, Number.isNaN(maxPx) ? 0 : maxPx));
  return Number.isFinite(value) ? round(value) : value;
}
