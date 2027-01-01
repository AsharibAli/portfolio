/**
 * Seeded, deterministic noise for canvas, SVG and shaders. Pure: no React, no DOM.
 *
 *   import { createSimplexNoise2D, fbm2D, createCurlNoise2D } from "@/portfolios/kit";
 *
 *   const simplex = createSimplexNoise2D("p231:paper");     // seed: number or string
 *   const grain = fbm2D(simplex, { octaves: 5 });           // a Noise2D too
 *   const flow = createCurlNoise2D(grain);                  // divergence-free field
 *   const v = flow(x * 0.004, y * 0.004);                   // { x, y }
 *
 * - Every noise function returns a value in [-1, 1] (simplex is clamped to it);
 *   `n * 0.5 + 0.5` maps it to [0, 1].
 * - The same seed gives the same field on the server and the client (integer
 *   hashing and plain arithmetic, no `Math.random`, no trig), so it is safe
 *   during render. Round what reaches markup (`round` from the kit), as with
 *   any computed number.
 * - Seeds go through the kit's `createRng` (a string seed through `hashString`),
 *   so `createValueNoise2D("p130:patina")` follows the same convention as
 *   `createRng("p130:patina")`.
 * - Frequencies are in lattice cells per unit: noise(x * 0.01, y * 0.01) has
 *   features about 100 units apart.
 *
 * GLSL: `GLSL_HASH`, `GLSL_VALUE_NOISE`, `GLSL_SIMPLEX_NOISE`, `GLSL_FBM` (and
 * `GLSL_NOISE`, all of them) are source chunks to paste into a fragment shader
 * with a template string. Each one carries its dependencies behind include
 * guards, so any combination can be concatenated. They follow the same
 * conventions ([-1, 1], quintic fade, rotated octaves) but use a float hash, so
 * their values do not match the JS functions bit for bit. Seed them by
 * offsetting the input with `glslNoiseSeed(seed)`.
 */
import { createRng } from "./utils";

/* ── Types ───────────────────────────────────────────────────────────── */

/** A 2D scalar field in [-1, 1]. */
export type Noise2D = (x: number, y: number) => number;
/** A 3D scalar field in [-1, 1]. Use z as time for an evolving 2D field. */
export type Noise3D = (x: number, y: number, z: number) => number;

/** A flow vector. Mutable so a hot loop can reuse one object (see `createCurlNoise2D`). */
export interface FlowVector {
  x: number;
  y: number;
}

/** Fractal (fBm) layering. */
export interface FbmOptions {
  /** Layers summed, an integer 1–12. Default 4. Each octave costs one noise call. */
  octaves?: number;
  /** Frequency multiplier per octave. Default 2. */
  lacunarity?: number;
  /**
   * Amplitude multiplier per octave (persistence). Default 0.5. Lower is smoother. A
   * negative gain alternates the octaves' signs; the result is normalised by the sum of
   * absolute amplitudes, so it stays in [-1, 1] for any gain. Clamped to [-16, 16];
   * NaN or ±Infinity falls back to 0.5.
   */
  gain?: number;
}

/** Curl-noise sampling. */
export interface CurlNoiseOptions {
  /** Finite-difference step, in the potential's input units. Default 0.001. */
  epsilon?: number;
}

/* ── Seeding and hashing ─────────────────────────────────────────────── */

/** A uint32 seed drawn from the kit's RNG, so number and string seeds behave as in `createRng`. */
function seedWord(seed: number | string): number {
  return Math.floor(createRng(seed).next() * 4294967296) >>> 0;
}

/** Integer lattice hash (murmur3-style finaliser) → uint32. Exact on every JS engine. */
function hashLattice(seed: number, x: number, y: number, z: number): number {
  let h = (seed + Math.imul(x | 0, 0x9e3779b1)) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = (h + Math.imul(y | 0, 0xc2b2ae35)) | 0;
  h = Math.imul(h ^ (h >>> 13), 0x27d4eb2f);
  h = (h + Math.imul(z | 0, 0x165667b1)) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

const toSigned = (word: number) => (word / 4294967296) * 2 - 1;
/** Quintic fade 6t⁵ − 15t⁴ + 10t³: C2-continuous, so derivatives (curl) have no creases. */
const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);

/* ── Value noise ─────────────────────────────────────────────────────── */

/**
 * Seeded 2D value noise in [-1, 1]: random values on the integer lattice,
 * blended with a quintic fade. Infinite and non-repeating (hashed, no table),
 * cheap, slightly blocky; layer it with `fbm2D`. Replaces the hand-rolled
 * `makeNoise(seed)` lattice helpers (for a [0, 1] result use `n * 0.5 + 0.5`).
 *
 *   const patina = createValueNoise2D("p130:patina");
 *   const v = patina(x * 6, y * 6) * 0.5 + 0.5;
 */
export function createValueNoise2D(seed: number | string = 0): Noise2D {
  const s = seedWord(seed);
  return (x, y) => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const u = fade(x - ix);
    const v = fade(y - iy);
    const a = toSigned(hashLattice(s, ix, iy, 0));
    const b = toSigned(hashLattice(s, ix + 1, iy, 0));
    const c = toSigned(hashLattice(s, ix, iy + 1, 0));
    const d = toSigned(hashLattice(s, ix + 1, iy + 1, 0));
    const top = a + (b - a) * u;
    return top + (c + (d - c) * u - top) * v;
  };
}

/**
 * Seeded 3D value noise in [-1, 1] (8 lattice corners, quintic fade). Use z as
 * time to animate a 2D value field.
 */
export function createValueNoise3D(seed: number | string = 0): Noise3D {
  const s = seedWord(seed);
  return (x, y, z) => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const iz = Math.floor(z);
    const u = fade(x - ix);
    const v = fade(y - iy);
    const w = fade(z - iz);
    const corner = (dx: number, dy: number, dz: number) => toSigned(hashLattice(s, ix + dx, iy + dy, iz + dz));
    const lerpX = (dy: number, dz: number) => {
      const a = corner(0, dy, dz);
      return a + (corner(1, dy, dz) - a) * u;
    };
    const near = lerpX(0, 0) + (lerpX(1, 0) - lerpX(0, 0)) * v;
    const far = lerpX(0, 1) + (lerpX(1, 1) - lerpX(0, 1)) * v;
    return near + (far - near) * w;
  };
}

/* ── Simplex noise ───────────────────────────────────────────────────── */
/* Stefan Gustavson's simplex algorithm ("Simplex noise demystified", 2005),
 * written for this kit with a permutation table shuffled by `createRng`. */

const GRAD3 = [
  [1, 1, 0], [-1, 1, 0], [1, -1, 0], [-1, -1, 0],
  [1, 0, 1], [-1, 0, 1], [1, 0, -1], [-1, 0, -1],
  [0, 1, 1], [0, -1, 1], [0, 1, -1], [0, -1, -1],
] as const;
const GX = Int8Array.from(GRAD3, (g) => g[0]);
const GY = Int8Array.from(GRAD3, (g) => g[1]);
const GZ = Int8Array.from(GRAD3, (g) => g[2]);

/** 512 entries: a seeded shuffle of 0–255, twice, so lookups never need `& 255` twice. */
function permutation(seed: number | string): Uint8Array {
  const order = createRng(seed).shuffle(Array.from({ length: 256 }, (_, i) => i));
  const perm = new Uint8Array(512);
  for (let i = 0; i < 512; i += 1) perm[i] = order[i & 255] ?? 0;
  return perm;
}

const clampUnit = (value: number) => (value > 1 ? 1 : value < -1 ? -1 : value);

const F2 = 0.5 * (Math.sqrt(3) - 1);
const G2 = (3 - Math.sqrt(3)) / 6;

/**
 * Seeded 2D simplex noise in [-1, 1]: smoother and less grid-aligned than value
 * noise, at about twice the cost. Replaces `simplex-noise` and three's
 * `SimplexNoise` for 2D canvas pages.
 *
 *   const n = createSimplexNoise2D(`dunes-${seed}`);
 *   ctx.lineTo(x, baseline + n(x * 0.01, row) * 20);
 */
export function createSimplexNoise2D(seed: number | string = 0): Noise2D {
  const perm = permutation(seed);
  const corner = (gi: number, x: number, y: number) => {
    const t = 0.5 - x * x - y * y;
    if (t <= 0) return 0;
    const t2 = t * t;
    return t2 * t2 * (GX[gi]! * x + GY[gi]! * y);
  };
  return (x, y) => {
    const s = (x + y) * F2;
    const i = Math.floor(x + s);
    const j = Math.floor(y + s);
    const t = (i + j) * G2;
    const x0 = x - (i - t);
    const y0 = y - (j - t);
    const i1 = x0 > y0 ? 1 : 0;
    const j1 = 1 - i1;
    const x1 = x0 - i1 + G2;
    const y1 = y0 - j1 + G2;
    const x2 = x0 - 1 + 2 * G2;
    const y2 = y0 - 1 + 2 * G2;
    const ii = i & 255;
    const jj = j & 255;
    const g0 = perm[ii + perm[jj]!]! % 12;
    const g1 = perm[ii + i1 + perm[jj + j1]!]! % 12;
    const g2 = perm[ii + 1 + perm[jj + 1]!]! % 12;
    return clampUnit(70 * (corner(g0, x0, y0) + corner(g1, x1, y1) + corner(g2, x2, y2)));
  };
}

const F3 = 1 / 3;
const G3 = 1 / 6;
/** Maps the 0.5-radius 3D kernel sum to about [-1, 1] (measured max ≈ 0.99; clamped anyway). */
const SIMPLEX3_SCALE = 76;

/**
 * Seeded 3D simplex noise in [-1, 1]. Use z as time for a 2D field that evolves
 * smoothly (`n(x, y, t * 0.1)`), or for volumes. Uses the 0.5 kernel radius, so
 * it is continuous everywhere.
 */
export function createSimplexNoise3D(seed: number | string = 0): Noise3D {
  const perm = permutation(seed);
  const corner = (gi: number, x: number, y: number, z: number) => {
    const t = 0.5 - x * x - y * y - z * z;
    if (t <= 0) return 0;
    const t2 = t * t;
    return t2 * t2 * (GX[gi]! * x + GY[gi]! * y + GZ[gi]! * z);
  };
  return (x, y, z) => {
    const s = (x + y + z) * F3;
    const i = Math.floor(x + s);
    const j = Math.floor(y + s);
    const k = Math.floor(z + s);
    const t = (i + j + k) * G3;
    const x0 = x - (i - t);
    const y0 = y - (j - t);
    const z0 = z - (k - t);
    // Which of the six simplices: order the offsets.
    let i1: number, j1: number, k1: number, i2: number, j2: number, k2: number;
    if (x0 >= y0) {
      if (y0 >= z0) [i1, j1, k1, i2, j2, k2] = [1, 0, 0, 1, 1, 0];
      else if (x0 >= z0) [i1, j1, k1, i2, j2, k2] = [1, 0, 0, 1, 0, 1];
      else [i1, j1, k1, i2, j2, k2] = [0, 0, 1, 1, 0, 1];
    } else if (y0 < z0) [i1, j1, k1, i2, j2, k2] = [0, 0, 1, 0, 1, 1];
    else if (x0 < z0) [i1, j1, k1, i2, j2, k2] = [0, 1, 0, 0, 1, 1];
    else [i1, j1, k1, i2, j2, k2] = [0, 1, 0, 1, 1, 0];
    const x1 = x0 - i1 + G3;
    const y1 = y0 - j1 + G3;
    const z1 = z0 - k1 + G3;
    const x2 = x0 - i2 + 2 * G3;
    const y2 = y0 - j2 + 2 * G3;
    const z2 = z0 - k2 + 2 * G3;
    const x3 = x0 - 1 + 3 * G3;
    const y3 = y0 - 1 + 3 * G3;
    const z3 = z0 - 1 + 3 * G3;
    const ii = i & 255;
    const jj = j & 255;
    const kk = k & 255;
    const g0 = perm[ii + perm[jj + perm[kk]!]!]! % 12;
    const g1 = perm[ii + i1 + perm[jj + j1 + perm[kk + k1]!]!]! % 12;
    const g2 = perm[ii + i2 + perm[jj + j2 + perm[kk + k2]!]!]! % 12;
    const g3 = perm[ii + 1 + perm[jj + 1 + perm[kk + 1]!]!]! % 12;
    const sum = corner(g0, x0, y0, z0) + corner(g1, x1, y1, z1) + corner(g2, x2, y2, z2) + corner(g3, x3, y3, z3);
    return clampUnit(SIMPLEX3_SCALE * sum);
  };
}

/* ── Fractal layering ────────────────────────────────────────────────── */

function fbmSettings({ octaves = 4, lacunarity = 2, gain: gainOption = 0.5 }: FbmOptions) {
  const count = Number.isFinite(octaves) ? Math.min(12, Math.max(1, Math.round(octaves))) : 4;
  const gain = Number.isFinite(gainOption) ? Math.min(16, Math.max(-16, gainOption)) : 0.5;
  let amplitude = 1;
  let total = 0;
  for (let i = 0; i < count; i += 1) {
    // Absolute amplitudes: a negative gain must not shrink the normaliser below the peak.
    total += Math.abs(amplitude);
    amplitude *= gain;
  }
  return { count, lacunarity, gain, norm: total > 0 ? 1 / total : 1 };
}

/**
 * Fractal Brownian motion over a 2D noise: `octaves` layers, each `lacunarity`×
 * the frequency and `gain`× the amplitude of the last, normalised so the result
 * stays in [-1, 1]. Each octave is rotated (the 0.8/0.6 matrix) and offset, which
 * hides the lattice's axis-aligned streaks and the shared origin. Returns a
 * `Noise2D`, so it composes (`createCurlNoise2D(fbm2D(n))`, domain warping).
 *
 *   const terrain = fbm2D(createValueNoise2D("p166"), { octaves: 5, gain: 0.55 });
 */
export function fbm2D(noise: Noise2D, options: FbmOptions = {}): Noise2D {
  const { count, lacunarity, gain, norm } = fbmSettings(options);
  return (x, y) => {
    let sum = 0;
    let amplitude = 1;
    let px = x;
    let py = y;
    for (let i = 0; i < count; i += 1) {
      sum += amplitude * noise(px, py);
      const rx = 0.8 * px - 0.6 * py;
      const ry = 0.6 * px + 0.8 * py;
      px = rx * lacunarity + 17.31;
      py = ry * lacunarity + 5.79;
      amplitude *= gain;
    }
    return sum * norm;
  };
}

/** Fractal Brownian motion over a 3D noise; see `fbm2D`. Octaves are rotated by a fixed 3D rotation. */
export function fbm3D(noise: Noise3D, options: FbmOptions = {}): Noise3D {
  const { count, lacunarity, gain, norm } = fbmSettings(options);
  return (x, y, z) => {
    let sum = 0;
    let amplitude = 1;
    let px = x;
    let py = y;
    let pz = z;
    for (let i = 0; i < count; i += 1) {
      sum += amplitude * noise(px, py, pz);
      const rx = 0.4926 * px - 0.6365 * py + 0.5935 * pz;
      const ry = 0.7926 * px + 0.6097 * py - 0.004 * pz;
      const rz = -0.3593 * px + 0.4724 * py + 0.8049 * pz;
      px = rx * lacunarity + 17.31;
      py = ry * lacunarity + 5.79;
      pz = rz * lacunarity + 11.13;
      amplitude *= gain;
    }
    return sum * norm;
  };
}

/* ── Flow fields ─────────────────────────────────────────────────────── */

/**
 * Curl noise for flow fields: treats `potential` as a stream function ψ and
 * returns v = (∂ψ/∂y, −∂ψ/∂x) by central differences. The field is
 * divergence-free, so particles swirl without bunching into sinks or leaving
 * holes. Speed is unnormalised (proportional to the potential's frequency):
 * scale it to taste. Pass `out` to reuse one object in a hot loop.
 *
 * For a field that evolves, close over a 3D noise and a time you update each
 * frame; with reduced motion, keep `time` fixed.
 *
 *   const simplex = createSimplexNoise3D("p240:flow");
 *   let time = 0;
 *   const flow = createCurlNoise2D((x, y) => simplex(x, y, time));
 *   const v: FlowVector = { x: 0, y: 0 };
 *   for (const p of particles) {
 *     flow(p.x * 0.003, p.y * 0.003, v);
 *     p.x += v.x * speed * dt;
 *     p.y += v.y * speed * dt;
 *   }
 */
export function createCurlNoise2D(
  potential: Noise2D,
  { epsilon = 0.001 }: CurlNoiseOptions = {},
): (x: number, y: number, out?: FlowVector) => FlowVector {
  const e = epsilon > 0 && Number.isFinite(epsilon) ? epsilon : 0.001;
  const inv = 1 / (2 * e);
  return (x, y, out = { x: 0, y: 0 }) => {
    const dPdx = (potential(x + e, y) - potential(x - e, y)) * inv;
    const dPdy = (potential(x, y + e) - potential(x, y - e)) * inv;
    out.x = dPdy;
    out.y = -dPdx;
    return out;
  };
}

/* ── GLSL chunks ─────────────────────────────────────────────────────── */

/**
 * A seed for the GLSL chunks: an offset in [0, 256) per axis, from the kit's RNG.
 * Add it to the noise input so each portfolio (or layer) gets its own field.
 * Deterministic, so it is also safe during render.
 *
 *   stage.setUniform("uSeed", glslNoiseSeed("p233"));
 *   // GLSL: uniform vec3 uSeed;  …  simplexNoise(p + uSeed.xy)
 */
export function glslNoiseSeed(seed: number | string): [number, number, number] {
  const rng = createRng(seed);
  // Whole-ish numbers keep the float hash well inside highp precision.
  return [Math.floor(rng.range(0, 256) * 8) / 8, Math.floor(rng.range(0, 256) * 8) / 8, Math.floor(rng.range(0, 256) * 8) / 8];
}

/**
 * GLSL hashes (valid in GLSL ES 1.00 and 3.00; needs `highp`, which WebGL2 fragment
 * shaders always have): `float hash12(vec2)`, `float hash13(vec3)`, `vec2 hash22(vec2)`,
 * `vec3 hash33(vec3)`, all in [0, 1). "Hash without Sine", which does not band on
 * mobile GPUs the way `fract(sin(…) * 43758.5)` does.
 * MIT License, Copyright (c) 2014 David Hoskins (https://www.shadertoy.com/view/4djSRW).
 */
export const GLSL_HASH = /* glsl */ `
#ifndef KIT_GLSL_HASH
#define KIT_GLSL_HASH
// Hash without Sine. MIT License, Copyright (c) 2014 David Hoskins.
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float hash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}
vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
vec3 hash33(vec3 p3) {
  p3 = fract(p3 * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.xxy + p3.yxx) * p3.zyx);
}
#endif
`;

/**
 * GLSL value noise in [-1, 1]: `float valueNoise(vec2)` and `float valueNoise(vec3)`,
 * quintic fade. Includes `GLSL_HASH`. Replaces the per-folder `hash` + `noise`
 * pairs (for their [0, 1] range use `valueNoise(p) * 0.5 + 0.5`).
 */
export const GLSL_VALUE_NOISE = /* glsl */ `${GLSL_HASH}
#ifndef KIT_GLSL_VALUE_NOISE
#define KIT_GLSL_VALUE_NOISE
float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = hash12(i);
  float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0));
  float d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y) * 2.0 - 1.0;
}
float valueNoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float n000 = hash13(i);
  float n100 = hash13(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash13(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash13(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash13(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash13(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash13(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash13(i + vec3(1.0, 1.0, 1.0));
  float near = mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y);
  float far = mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y);
  return mix(near, far, u.z) * 2.0 - 1.0;
}
#endif
`;

/**
 * GLSL simplex noise in [-1, 1]: `float simplexNoise(vec2)` and `float simplexNoise(vec3)`.
 * Gradients come from `GLSL_HASH` (included), so there is no permutation table or
 * texture. Written for this kit (not ported from webgl-noise).
 */
export const GLSL_SIMPLEX_NOISE = /* glsl */ `${GLSL_HASH}
#ifndef KIT_GLSL_SIMPLEX_NOISE
#define KIT_GLSL_SIMPLEX_NOISE
vec2 kitSimplexGrad(vec2 cell) {
  float a = hash12(cell) * 6.28318531;
  return vec2(cos(a), sin(a));
}
vec3 kitSimplexGrad(vec3 cell) {
  vec3 h = hash33(cell);
  float z = h.x * 2.0 - 1.0;
  float r = sqrt(max(0.0, 1.0 - z * z));
  float a = h.y * 6.28318531;
  return vec3(r * cos(a), r * sin(a), z);
}
float simplexNoise(vec2 p) {
  const float F2 = 0.36602540378;
  const float G2 = 0.21132486541;
  vec2 i = floor(p + dot(p, vec2(F2)));
  vec2 x0 = p - i + dot(i, vec2(G2));
  vec2 o = x0.x > x0.y ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec2 x1 = x0 - o + G2;
  vec2 x2 = x0 - 1.0 + 2.0 * G2;
  vec3 t = max(0.5 - vec3(dot(x0, x0), dot(x1, x1), dot(x2, x2)), 0.0);
  t = t * t;
  t = t * t;
  vec3 g = vec3(dot(kitSimplexGrad(i), x0), dot(kitSimplexGrad(i + o), x1), dot(kitSimplexGrad(i + 1.0), x2));
  return clamp(99.0 * dot(t, g), -1.0, 1.0);
}
float simplexNoise(vec3 p) {
  const float F3 = 0.33333333333;
  const float G3 = 0.16666666667;
  vec3 i = floor(p + dot(p, vec3(F3)));
  vec3 x0 = p - i + dot(i, vec3(G3));
  // Which of the six simplices: the corners step along the axes in order of size.
  vec3 i1;
  vec3 i2;
  if (x0.x >= x0.y) {
    if (x0.y >= x0.z) { i1 = vec3(1.0, 0.0, 0.0); i2 = vec3(1.0, 1.0, 0.0); }
    else if (x0.x >= x0.z) { i1 = vec3(1.0, 0.0, 0.0); i2 = vec3(1.0, 0.0, 1.0); }
    else { i1 = vec3(0.0, 0.0, 1.0); i2 = vec3(1.0, 0.0, 1.0); }
  } else {
    if (x0.y < x0.z) { i1 = vec3(0.0, 0.0, 1.0); i2 = vec3(0.0, 1.0, 1.0); }
    else if (x0.x < x0.z) { i1 = vec3(0.0, 1.0, 0.0); i2 = vec3(0.0, 1.0, 1.0); }
    else { i1 = vec3(0.0, 1.0, 0.0); i2 = vec3(1.0, 1.0, 0.0); }
  }
  vec3 x1 = x0 - i1 + G3;
  vec3 x2 = x0 - i2 + 2.0 * G3;
  vec3 x3 = x0 - 1.0 + 3.0 * G3;
  vec4 t = max(0.5 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  t = t * t;
  t = t * t;
  vec4 d = vec4(
    dot(kitSimplexGrad(i), x0),
    dot(kitSimplexGrad(i + i1), x1),
    dot(kitSimplexGrad(i + i2), x2),
    dot(kitSimplexGrad(i + 1.0), x3)
  );
  return clamp(106.0 * dot(t, d), -1.0, 1.0);
}
#endif
`;

/**
 * GLSL fBm: `float fbm(vec2)` and `float fbm(vec3)`, normalised to [-1, 1], with
 * rotated, offset octaves (the same matrices as `fbm2D`/`fbm3D`). Tune it with
 * `#define`s placed before the chunk: `FBM_OCTAVES` (default 4), `FBM_LACUNARITY`
 * (2.0), `FBM_GAIN` (0.5) and `FBM_NOISE` (`valueNoise`, included; for
 * `simplexNoise` also paste `GLSL_SIMPLEX_NOISE`).
 *
 *   const fragment = `#version 300 es
 *   precision highp float;
 *   #define FBM_OCTAVES 5
 *   #define FBM_NOISE simplexNoise
 *   ${GLSL_SIMPLEX_NOISE}
 *   ${GLSL_FBM}
 *   …`;
 */
export const GLSL_FBM = /* glsl */ `${GLSL_VALUE_NOISE}
#ifndef KIT_GLSL_FBM
#define KIT_GLSL_FBM
#ifndef FBM_OCTAVES
#define FBM_OCTAVES 4
#endif
#ifndef FBM_LACUNARITY
#define FBM_LACUNARITY 2.0
#endif
#ifndef FBM_GAIN
#define FBM_GAIN 0.5
#endif
#ifndef FBM_NOISE
#define FBM_NOISE valueNoise
#endif
float fbm(vec2 p) {
  const mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  float sum = 0.0;
  float amp = 1.0;
  float norm = 0.0;
  for (int k = 0; k < FBM_OCTAVES; k++) {
    sum += amp * FBM_NOISE(p);
    norm += amp;
    p = rot * p * FBM_LACUNARITY + vec2(17.31, 5.79);
    amp *= FBM_GAIN;
  }
  return sum / norm;
}
float fbm(vec3 p) {
  const mat3 rot = mat3(0.4926, 0.7926, -0.3593, -0.6365, 0.6097, 0.4724, 0.5935, -0.004, 0.8049);
  float sum = 0.0;
  float amp = 1.0;
  float norm = 0.0;
  for (int k = 0; k < FBM_OCTAVES; k++) {
    sum += amp * FBM_NOISE(p);
    norm += amp;
    p = rot * p * FBM_LACUNARITY + vec3(17.31, 5.79, 11.13);
    amp *= FBM_GAIN;
  }
  return sum / norm;
}
#endif
`;

/** Every GLSL noise chunk at once: hashes, `valueNoise`, `simplexNoise` and `fbm`. */
export const GLSL_NOISE = `${GLSL_SIMPLEX_NOISE}${GLSL_FBM}`;
