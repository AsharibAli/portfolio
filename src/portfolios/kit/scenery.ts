/**
 * Generic scenery generators for weather-and-landscape pages: a procedural
 * sprite atlas, layered fbm ridgelines and an art-directed sky grade by sun
 * altitude. Parameterised, not a style: every look stays the page's own.
 *
 * Not re-exported from the kit index (it is niche). Import it by path:
 *
 *   import { createSpriteAtlas, ridgelines, skyGrade } from "@/portfolios/kit/scenery";
 *
 * Guarantees
 * - Deterministic: the same options and seed give the same frames, points and
 *   colours on the server and in every browser. No `Math.random`, no clock, no
 *   trig in `ridgelines` (integer hashing and plain arithmetic through
 *   ./noise). Seeds (number or string) go through the kit's `createRng`.
 * - `ridgelines` and `skyGrade` are pure (no React, no DOM), so they are safe
 *   during render and in Server Components; their numbers are rounded for
 *   markup. `skyGrade` uses `Math.cbrt` / `**` for colour conversion and then
 *   rounds each channel to an integer, which absorbs engine differences.
 * - `createSpriteAtlas` touches `document` (it creates a canvas): client only.
 *   Call it in an effect, a frame-loop setup or a handler, never during render,
 *   and `dispose()` it in the effect's cleanup. `spriteAtlasLayout` is its pure
 *   packing step.
 * - Nothing here animates by itself, so reduced motion is the caller's loop.
 */
import { oklabToRgb, parseHex, rgbToOklab, type Rgb } from "./color";
import { round, type Point } from "./geometry";
import { createSimplexNoise2D, fbm2D, type Noise2D } from "./noise";
import { createRng, hashString, type Rng } from "./utils";

/* ── Shared guards ───────────────────────────────────────────────────── */

const clampTo = (value: number, min: number, max: number) => (value < min ? min : value > max ? max : value);
/** A finite number, else `fallback`. */
const finite = (value: number | undefined, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;
const intIn = (value: number | undefined, fallback: number, min: number, max: number) =>
  clampTo(Math.round(finite(value, fallback)), min, max);

/** A value given for the whole stack, or as `[far, near]` and interpolated across the layers. */
export type DepthValue = number | readonly [far: number, near: number];

function atDepth(value: DepthValue | undefined, fallback: number, depth: number): number {
  if (value === undefined) return fallback;
  if (typeof value === "number") return finite(value, fallback);
  const far = finite(value[0], fallback);
  const near = finite(value[1], far);
  return far + (near - far) * depth;
}

/* ── Sprite atlas ────────────────────────────────────────────────────── */

/** A sprite cell size in CSS px. */
export interface SpriteSize {
  width: number;
  height: number;
}

/** What `draw` gets for each cell, besides the context. */
export interface SpriteCell<K> {
  /** The kind being drawn (one of `kinds`). */
  kind: K;
  /** Variant index, 0 to `variants - 1`. */
  variant: number;
  /** Variants per kind. */
  variants: number;
  /** Position of this frame in `atlas.frames` (kinds × variants, kind-major). */
  index: number;
  /** Cell size in CSS px: the context is translated to the cell's top-left, scaled and clipped to it. */
  width: number;
  height: number;
  /**
   * Seeded per sprite from `${seed}|${kind}|${variant}`, so a sprite's jitter never
   * depends on how many kinds or variants the atlas holds.
   */
  rng: Rng;
}

/** Packing options shared by `createSpriteAtlas` and `spriteAtlasLayout`. */
export interface SpriteLayoutOptions<K extends string | number> {
  /**
   * Cell size in CSS px: one number (square), a `{ width, height }`, or a function of
   * the kind for atlases that mix sizes (sheds and poles).
   */
  size: number | SpriteSize | ((kind: K) => number | SpriteSize);
  /** Jitter variants per kind, an integer 1–256. */
  variants: number;
  /** Sprite kinds (leaf shapes, shed types…). Default `["sprite"]`. */
  kinds?: readonly K[];
  /**
   * Backing pixels per CSS px, (0, 4]. Default 1. Pass the capped device pixel ratio
   * (`Math.min(devicePixelRatio, 2)`) for crisp sprites on dense screens.
   */
  scale?: number;
  /** Empty device px around every cell, 0–16, so smoothing never bleeds a neighbour in. Default 2. */
  padding?: number;
  /** Atlas width cap in device px, 64–8192. Default 2048. */
  maxWidth?: number;
}

/** One packed sprite. Source rect (`sx…sh`) in atlas device px; `width`/`height` in CSS px. */
export interface SpriteFrame<K> {
  kind: K;
  variant: number;
  index: number;
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  width: number;
  height: number;
}

/** The pure result of packing: atlas size in device px plus every frame. */
export interface SpriteLayout<K> {
  width: number;
  height: number;
  scale: number;
  frames: readonly SpriteFrame<K>[];
}

/** Largest atlas edge in device px; past it some mobile GPUs and canvases fail silently. */
const MAX_ATLAS_EDGE = 8192;

function sizeOf(value: number | SpriteSize): SpriteSize {
  if (typeof value === "number") return { width: value, height: value };
  return { width: value.width, height: value.height };
}

/**
 * Packs kinds × variants cells into shelves, tallest first (ties keep kinds order), and
 * returns integer device-px rects. Pure and deterministic: the frames a
 * `createSpriteAtlas` with the same options draws into. Throws a RangeError when a cell is
 * not a positive finite size, is wider than `maxWidth`, or the atlas would pass 8192 px.
 *
 *   const { width, height, frames } = spriteAtlasLayout({ size: 32, variants: 4, kinds: ["oak", "ash"] });
 */
export function spriteAtlasLayout<K extends string | number = "sprite">(
  options: SpriteLayoutOptions<K>,
): SpriteLayout<K> {
  // The default kind list matches K's default ("sprite"); a caller with other kinds passes them.
  const kinds = options.kinds ?? (["sprite"] as unknown as readonly K[]);
  const variants = intIn(options.variants, 1, 1, 256);
  const scale = clampTo(finite(options.scale, 1), 0.01, 4);
  const padding = intIn(options.padding, 2, 0, 16);
  const maxWidth = intIn(options.maxWidth, 2048, 64, MAX_ATLAS_EDGE);

  const cells: SpriteFrame<K>[] = [];
  kinds.forEach((kind) => {
    const raw = typeof options.size === "function" ? options.size(kind) : options.size;
    const { width, height } = sizeOf(raw);
    if (!(width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height))) {
      throw new RangeError(`spriteAtlasLayout: bad size for kind "${String(kind)}"`);
    }
    const sw = Math.max(1, Math.ceil(width * scale));
    const sh = Math.max(1, Math.ceil(height * scale));
    if (sw + padding * 2 > maxWidth) {
      throw new RangeError(`spriteAtlasLayout: "${String(kind)}" (${sw} px) is wider than maxWidth ${maxWidth}`);
    }
    for (let variant = 0; variant < variants; variant += 1) {
      cells.push({ kind, variant, index: cells.length, sx: 0, sy: 0, sw, sh, width, height });
    }
  });

  // Shelf next fit over cells sorted tallest first: equal sizes (the usual case) give a grid.
  const order = cells.map((_, i) => i).sort((a, b) => cells[b]!.sh - cells[a]!.sh || a - b);
  let x = padding;
  let y = padding;
  let shelf = 0;
  let used = 0;
  for (const i of order) {
    const cell = cells[i]!;
    if (x + cell.sw + padding > maxWidth && x > padding) {
      y += shelf + padding;
      x = padding;
      shelf = 0;
    }
    cell.sx = x;
    cell.sy = y;
    x += cell.sw + padding;
    shelf = Math.max(shelf, cell.sh);
    used = Math.max(used, x);
  }
  const width = Math.max(1, used);
  const height = Math.max(1, y + shelf + padding);
  if (height > MAX_ATLAS_EDGE) {
    throw new RangeError(`spriteAtlasLayout: atlas would be ${height} px tall (max ${MAX_ATLAS_EDGE}); lower scale or variants`);
  }
  return { width, height, scale, frames: cells };
}

/** Options for `createSpriteAtlas`: the packing plus the seed and the painter. */
export interface SpriteAtlasOptions<K extends string | number> extends SpriteLayoutOptions<K> {
  /** Seed for the per-sprite RNGs. Default 0. */
  seed?: number | string;
  /**
   * Paints one sprite in CSS px inside a `cell.width × cell.height` box at (0, 0). The
   * context is saved, translated, scaled by `scale` and clipped around each call and
   * restored after it, so state never leaks between sprites. Randomness must come
   * from `cell.rng` (never `Math.random`), so the atlas is the same on every visit.
   */
  draw: (ctx: CanvasRenderingContext2D, cell: SpriteCell<K>) => void;
}

/** Placement for `atlas.draw`. */
export interface SpriteDrawOptions {
  /** Anchor inside the sprite, 0–1 of its width/height, placed at (x, y). Default 0 (top-left); 0.5/1 stands it on a point. */
  anchorX?: number;
  anchorY?: number;
  /** Size multiplier on the CSS size. Default 1. */
  scale?: number;
  /** Rotation about the anchor, in radians. Default 0. */
  rotation?: number;
  /** Mirror horizontally about the anchor (a cheap extra variant). Default false. */
  flipX?: boolean;
  /** Opacity 0–1, multiplied with the context's current `globalAlpha`. Default 1. */
  alpha?: number;
}

/** A drawn atlas. `canvas` can also be uploaded as a WebGL texture (frames are in its pixels). */
export interface SpriteAtlas<K> extends SpriteLayout<K> {
  canvas: HTMLCanvasElement;
  /** The frame for `kind` and `variant` (wrapped into range). Throws a RangeError for an unknown kind. */
  frame(kind: K, variant?: number): SpriteFrame<K>;
  /** A stable variant index for a key (a record id): `hashString(String(key)) % variants`. */
  variantFor(key: string | number): number;
  /** Draws a frame onto `ctx` at (x, y) in the target's CSS px. Restores any state it changes. */
  draw(ctx: CanvasRenderingContext2D, kind: K, variant: number, x: number, y: number, options?: SpriteDrawOptions): void;
  /** Releases the backing store (0 × 0). Call it in the effect's cleanup; the atlas is unusable after. */
  dispose(): void;
}

/**
 * Draws every kind × variant of a procedural sprite into one canvas and returns the
 * frame rects, so a busy scene blits instead of re-tracing paths each frame. Each
 * sprite gets its own seeded `rng`, so the jitter of variant 2 of "oak" is the same
 * on every visit and does not change when kinds are added. Client only: it creates a
 * canvas, so call it in an effect or after `onFontsReady` (when sprites carry text),
 * never during render; `dispose()` it in the cleanup. Throws when no 2D context is
 * available or the layout is out of range (see `spriteAtlasLayout`).
 *
 * Cost: the painter's own work plus one save/clip/restore per sprite; 64 small path
 * sprites take a few ms. Build once per size or DPR change, not per frame.
 *
 *   useEffect(() => {
 *     const atlas = createSpriteAtlas({
 *       kinds: ["oak", "maple"], variants: 4, size: 28, seed: "p336:leaves", scale: dpr,
 *       draw: (ctx, { kind, width, height, rng }) => paintLeaf(ctx, kind, width, height, rng.jitter(0.2)),
 *     });
 *     atlasRef.current = atlas;
 *     return () => atlas.dispose();
 *   }, [dpr]);
 *   // in the frame loop:
 *   atlas.draw(ctx, "oak", atlas.variantFor(leaf.id), leaf.x, leaf.y, { anchorX: 0.5, anchorY: 0.5, rotation: leaf.angle });
 */
export function createSpriteAtlas<K extends string | number = "sprite">(options: SpriteAtlasOptions<K>): SpriteAtlas<K> {
  const layout = spriteAtlasLayout(options);
  const { scale, frames } = layout;
  const variants = intIn(options.variants, 1, 1, 256);
  const seed = String(options.seed ?? 0);

  const canvas = document.createElement("canvas");
  canvas.width = layout.width;
  canvas.height = layout.height;
  const atlasCtx = canvas.getContext("2d");
  if (!atlasCtx) throw new Error("createSpriteAtlas: 2D canvas context unavailable");

  for (const frame of frames) {
    atlasCtx.save();
    try {
      atlasCtx.beginPath();
      atlasCtx.rect(frame.sx, frame.sy, frame.sw, frame.sh);
      atlasCtx.clip();
      atlasCtx.translate(frame.sx, frame.sy);
      atlasCtx.scale(scale, scale);
      options.draw(atlasCtx, {
        kind: frame.kind,
        variant: frame.variant,
        variants,
        index: frame.index,
        width: frame.width,
        height: frame.height,
        rng: createRng(`${seed}|${String(frame.kind)}|${frame.variant}`),
      });
    } finally {
      atlasCtx.restore();
    }
  }

  const firstOfKind = new Map<K, number>();
  frames.forEach((frame, i) => {
    if (!firstOfKind.has(frame.kind)) firstOfKind.set(frame.kind, i);
  });

  const frame = (kind: K, variant = 0): SpriteFrame<K> => {
    const first = firstOfKind.get(kind);
    if (first === undefined) throw new RangeError(`createSpriteAtlas: unknown kind "${String(kind)}"`);
    const v = Number.isFinite(variant) ? ((Math.trunc(variant) % variants) + variants) % variants : 0;
    return frames[first + v]!;
  };

  return {
    ...layout,
    canvas,
    frame,
    variantFor(key) {
      return hashString(String(key)) % variants;
    },
    draw(ctx, kind, variant, x, y, drawOptions = {}) {
      const f = frame(kind, variant);
      const size = finite(drawOptions.scale, 1);
      const w = f.width * size;
      const h = f.height * size;
      const ax = finite(drawOptions.anchorX, 0) * w;
      const ay = finite(drawOptions.anchorY, 0) * h;
      const alpha = clampTo(finite(drawOptions.alpha, 1), 0, 1);
      const rotation = finite(drawOptions.rotation, 0);
      if (alpha <= 0 || w <= 0 || h <= 0) return;
      if (rotation === 0 && !drawOptions.flipX) {
        const previous = ctx.globalAlpha;
        ctx.globalAlpha = previous * alpha;
        ctx.drawImage(canvas, f.sx, f.sy, f.sw, f.sh, x - ax, y - ay, w, h);
        ctx.globalAlpha = previous;
        return;
      }
      ctx.save();
      ctx.globalAlpha *= alpha;
      ctx.translate(x, y);
      if (rotation !== 0) ctx.rotate(rotation);
      if (drawOptions.flipX) ctx.scale(-1, 1);
      ctx.drawImage(canvas, f.sx, f.sy, f.sw, f.sh, -ax, -ay, w, h);
      ctx.restore();
    },
    dispose() {
      canvas.width = 0;
      canvas.height = 0;
    },
  };
}

/* ── Ridgelines ──────────────────────────────────────────────────────── */

/** Options for `ridgelines`. Lengths are px (user units); y grows downwards. */
export interface RidgelineOptions {
  /** Strip width in px. Points run from x = 0 to x = width inclusive. */
  width: number;
  /** Mean y of each ridge: one value, or `[far, near]` (far layers usually sit higher, a smaller y). */
  baseline: DepthValue;
  /** Layers, an integer 1–12, returned far to near (paint order). Default 3. */
  layers?: number;
  /** Default 0. Layer i is seeded `${seed}|ridge|${i}`, so adding a layer never reshapes the others. */
  seed?: number | string;
  /** fBm octaves, 1–12. Default 5. More octaves give a rockier edge. */
  octaves?: number;
  /** Largest excursion above or below the baseline, px. Default 40; typical excursions are about half. */
  amplitude?: DepthValue;
  /** Distance between major hills, px. Default 320. */
  wavelength?: DepthValue;
  /** 0 rolling hills (plain fbm) … 1 sharp ridged peaks (1 − 2|fbm|). Default 0. */
  ridged?: DepthValue;
  /** fBm gain (persistence), as in ./noise. Default 0.5. */
  gain?: number;
  /** fBm lacunarity, as in ./noise. Default 2. */
  lacunarity?: number;
  /** Sample spacing, px (≥ 1). Default 8. The last point always lands on x = width. */
  step?: number;
  /** World x of local x = 0, for tiles of one endless landscape (tile n: offset n × width). Default 0. */
  offset?: number;
  /**
   * Repeat every `period` px of world x, seamlessly: give `period: width` for a strip that
   * tiles. Uses a variance-preserving cross-fade, so there is no seam and no flat stretch.
   */
  period?: number;
  /** y where `area` closes. Default: the lowest point any layer can reach (max baseline + amplitude). */
  bottom?: number;
  /** Decimals for points and paths. Default 2. */
  digits?: number;
}

/** One ridge of the stack. */
export interface RidgeLayer {
  /** 0 = farthest. */
  index: number;
  /** 0 far … 1 near (0.5 when there is one layer): drive haze, colour and parallax with it. */
  depth: number;
  baseline: number;
  amplitude: number;
  /** Rounded points along the ridge, x ascending in local px. */
  points: Point[];
  /** Open polyline `M…L…` along the ridge (for a stroke). */
  line: string;
  /** Closed silhouette down to `bottom` (for a fill, or `new Path2D(area)`). */
  area: string;
  /** Highest point (smallest y) of this ridge, for clipping or label clearance. */
  top: number;
}

const MAX_RIDGE_POINTS = 20000;

/**
 * Layered fbm ridges and hills as rounded polylines, far to near, built on the kit's
 * seeded simplex noise. Pure and deterministic (no trig, no clock), so it is safe during
 * render, in an SVG or pre-rendered into a canvas strip. Seamless tiles with `period`,
 * endless tiles with `offset`.
 *
 *   const hills = ridgelines({ width: 1200, layers: 3, seed: "p332:hills", baseline: [180, 260],
 *                              amplitude: [30, 55], wavelength: [220, 420], ridged: [0.6, 0], bottom: 320 });
 *   hills.map((layer) => <path key={layer.index} d={layer.area} fill={hazeAt(layer.depth)} />);
 */
export function ridgelines(options: RidgelineOptions): RidgeLayer[] {
  const width = Math.max(0, finite(options.width, 0));
  const layers = intIn(options.layers, 3, 1, 12);
  const octaves = intIn(options.octaves, 5, 1, 12);
  const step = Math.max(1, finite(options.step, 8), width / (MAX_RIDGE_POINTS - 1));
  const offset = finite(options.offset, 0);
  const period = options.period !== undefined && options.period > 0 && Number.isFinite(options.period) ? options.period : 0;
  const digits = intIn(options.digits, 2, 0, 6);
  const seed = String(options.seed ?? 0);
  const fbmOptions = { octaves, gain: finite(options.gain, 0.5), lacunarity: finite(options.lacunarity, 2) };

  const count = width > 0 ? Math.ceil(width / step) + 1 : 1;
  const specs = Array.from({ length: layers }, (_, index) => {
    const depth = layers === 1 ? 0.5 : index / (layers - 1);
    return {
      index,
      depth,
      baseline: atDepth(options.baseline, 0, depth),
      amplitude: Math.max(0, atDepth(options.amplitude, 40, depth)),
      wavelength: Math.max(1, atDepth(options.wavelength, 320, depth)),
      ridged: clampTo(atDepth(options.ridged, 0, depth), 0, 1),
    };
  });
  const bottom = finite(
    options.bottom,
    specs.reduce((low, spec) => Math.max(low, spec.baseline + spec.amplitude), Number.NEGATIVE_INFINITY),
  );
  const bottomY = round(bottom, digits);

  return specs.map((spec) => {
    const field: Noise2D = fbm2D(createSimplexNoise2D(`${seed}|ridge|${spec.index}`), fbmOptions);
    // Row 0.5 keeps samples off the lattice line, where simplex noise is near zero.
    const sample = (worldX: number) => field(worldX / spec.wavelength, 0.5);
    const height = (worldX: number) => {
      if (!period) return sample(worldX);
      const u = ((worldX % period) + period) % period;
      const t = u / period;
      // Blend the field with its copy one period back, normalised so the variance stays even.
      const mixed = sample(u) * (1 - t) + sample(u - period) * t;
      return mixed / Math.sqrt((1 - t) * (1 - t) + t * t);
    };
    const points: Point[] = [];
    let top = Number.POSITIVE_INFINITY;
    for (let i = 0; i < count; i += 1) {
      const x = Math.min(i * step, width);
      const h = clampTo(height(offset + x), -1, 1);
      const shaped = h + (1 - 2 * Math.abs(h) - h) * spec.ridged;
      const point = { x: round(x, digits), y: round(spec.baseline - spec.amplitude * shaped, digits) };
      top = Math.min(top, point.y);
      points.push(point);
    }
    const line = points.map((p, i) => `${i === 0 ? "M" : "L"}${p.x} ${p.y}`).join("");
    const last = points[points.length - 1]!;
    const area = `${line}L${last.x} ${bottomY}L${points[0]!.x} ${bottomY}Z`;
    return {
      index: spec.index,
      depth: round(spec.depth, 3),
      baseline: round(spec.baseline, digits),
      amplitude: round(spec.amplitude, digits),
      points,
      line,
      area,
      top,
    };
  });
}

/* ── Sky grade ───────────────────────────────────────────────────────── */

/**
 * One art-directed keyframe of the sky at a sun altitude. Colours are `#rrggbb`.
 * `sunIntensity` is 0–1; `tint` is the multiply colour for the lit scene.
 */
export interface SkyKeyframe {
  /** Sun altitude in degrees above the horizon (negative below it). */
  altitude: number;
  zenith: string;
  /** The band about 60% of the way down, where the twilight glow meets the blue. */
  mid: string;
  horizon: string;
  /** Direct sunlight colour. */
  sun: string;
  sunIntensity: number;
  /** Scene light as a multiply colour (white = untouched). */
  tint: string;
}

/**
 * The default keyframes, deep night to high day, ascending by altitude. An art
 * approximation tuned by eye against clear-sky photographs, not a physical sky model
 * (no Rayleigh/Mie scattering, no latitude, no weather). Pass your own table to
 * `skyGrade(…, { keyframes })` for another palette.
 */
export const SKY_KEYFRAMES: readonly Readonly<SkyKeyframe>[] = Object.freeze(([
  { altitude: -18, zenith: "#04060d", mid: "#070a16", horizon: "#0b1020", sun: "#000000", sunIntensity: 0, tint: "#1c2236" },
  { altitude: -12, zenith: "#060a1c", mid: "#0c1430", horizon: "#16203f", sun: "#000000", sunIntensity: 0, tint: "#232c4a" },
  { altitude: -6, zenith: "#0c1840", mid: "#1d3068", horizon: "#3a4a80", sun: "#000000", sunIntensity: 0, tint: "#3a4670" },
  { altitude: -4, zenith: "#142656", mid: "#33477e", horizon: "#76648c", sun: "#000000", sunIntensity: 0, tint: "#4f5a86" },
  { altitude: -1, zenith: "#22407a", mid: "#6a6f9c", horizon: "#e2865a", sun: "#ff6a2e", sunIntensity: 0.1, tint: "#8a7a92" },
  { altitude: 2, zenith: "#36609e", mid: "#a2a4be", horizon: "#f4a25c", sun: "#ff8a3c", sunIntensity: 0.4, tint: "#d4a888" },
  { altitude: 6, zenith: "#4878b8", mid: "#b6c4d8", horizon: "#f2c48c", sun: "#ffb468", sunIntensity: 0.65, tint: "#f0cfaa" },
  { altitude: 15, zenith: "#3f7cc8", mid: "#86b0e0", horizon: "#c2d8ea", sun: "#ffe2b8", sunIntensity: 0.85, tint: "#fbeedd" },
  { altitude: 30, zenith: "#2f6fc4", mid: "#74a6dc", horizon: "#aecdea", sun: "#fff3e0", sunIntensity: 0.95, tint: "#fffaf2" },
  { altitude: 90, zenith: "#2862ba", mid: "#6a9cd6", horizon: "#a2c6e8", sun: "#fffaf2", sunIntensity: 1, tint: "#ffffff" },
] satisfies SkyKeyframe[]).map((k) => Object.freeze(k)));

/** The light phase of a sun altitude (photographers' common demarcations, in degrees). */
export type SkyPhase = "night" | "astronomical twilight" | "nautical twilight" | "blue hour" | "golden hour" | "day";

/**
 * Lower altitude bound of each phase, ascending: night below −18°, astronomical twilight
 * −18° to −12°, nautical −12° to −6°, blue hour −6° to −4°, golden hour −4° to 6°, day
 * from 6°. Blue and golden hour are conventions, not standards; they are the usual ones.
 */
export const SKY_PHASES: readonly (readonly [phase: SkyPhase, from: number])[] = Object.freeze([
  ["night", -90],
  ["astronomical twilight", -18],
  ["nautical twilight", -12],
  ["blue hour", -6],
  ["golden hour", -4],
  ["day", 6],
] as const);

/** A colour from `skyGrade`: hex for CSS and SVG, and integer 0–255 channels for canvas or maths. */
export interface SkyColor {
  color: string;
  rgb: readonly [r: number, g: number, b: number];
}

/** One gradient stop: `offset` 0 (zenith, top) … 1 (horizon, bottom), 3 decimals. */
export interface SkyStop extends SkyColor {
  offset: number;
}

/** Options for `skyGrade`. */
export interface SkyGradeOptions {
  /** Gradient stops from zenith to horizon, an integer 2–16. Default 5. */
  stops?: number;
  /**
   * Chroma multiplier in OKLab, 0 (grey) – 1 (as tabled). Default 1. Use about 0.6 for a
   * muted, overcast or print-like sky; every output colour (sun and tint too) follows it.
   */
  saturation?: number;
  /** Keyframes ascending by altitude. Default `SKY_KEYFRAMES`. */
  keyframes?: readonly SkyKeyframe[];
}

/** The sky and scene light for one sun altitude. */
export interface SkyGrade {
  /** The altitude used, clamped to −90…90 and rounded to 2 decimals. */
  altitude: number;
  phase: SkyPhase;
  /** Zenith-to-horizon stops for a vertical gradient (canvas `addColorStop`, SVG `<stop>`). */
  stops: SkyStop[];
  /** `linear-gradient(to bottom, …)` of the stops, for a CSS background. */
  css: string;
  zenith: SkyColor;
  horizon: SkyColor;
  /** Direct sunlight colour and its strength 0–1 (0 once the sun is down), 2 decimals. */
  sun: SkyColor & { intensity: number };
  /**
   * Scene light as per-channel multipliers 0–1 (3 decimals): multiply a daylight
   * palette by it (canvas `multiply` fill, or the diagonal of an SVG feColorMatrix).
   */
  tint: SkyColor & { factors: readonly [r: number, g: number, b: number] };
}

type Lab = readonly [number, number, number];

const BLACK: Rgb = { r: 0, g: 0, b: 0 };

/** `#rgb` / `#rrggbb` → OKLab through ./color (Ottosson's matrices). Invalid input reads as black. */
function hexToLab(hex: string): Lab {
  const { l, a, b } = rgbToOklab(parseHex(hex) ?? BLACK);
  return [l, a, b];
}

/** OKLab → integer sRGB channels, clipped to the gamut. */
function labToRgb([l, a, b]: Lab): [number, number, number] {
  const rgb = oklabToRgb({ l, a, b });
  const channel = (value: number) => Math.round(clampTo(value, 0, 1) * 255);
  return [channel(rgb.r), channel(rgb.g), channel(rgb.b)];
}

const mixLab = (a: Lab, b: Lab, t: number): Lab => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const hex2 = (v: number) => v.toString(16).padStart(2, "0");

function skyColor(lab: Lab, saturation: number): SkyColor {
  const rgb = labToRgb([lab[0], lab[1] * saturation, lab[2] * saturation]);
  return { color: `#${hex2(rgb[0])}${hex2(rgb[1])}${hex2(rgb[2])}`, rgb };
}

interface ParsedKeyframe {
  altitude: number;
  zenith: Lab;
  mid: Lab;
  horizon: Lab;
  sun: Lab;
  sunIntensity: number;
  tint: Lab;
}

const parsedTables = new WeakMap<readonly SkyKeyframe[], ParsedKeyframe[]>();

function parseKeyframes(table: readonly SkyKeyframe[]): ParsedKeyframe[] {
  const cached = parsedTables.get(table);
  if (cached) return cached;
  const parsed = table
    .filter((k) => Number.isFinite(k.altitude))
    .map((k) => ({
      altitude: k.altitude,
      zenith: hexToLab(k.zenith),
      mid: hexToLab(k.mid),
      horizon: hexToLab(k.horizon),
      sun: hexToLab(k.sun),
      sunIntensity: clampTo(finite(k.sunIntensity, 0), 0, 1),
      tint: hexToLab(k.tint),
    }))
    .sort((a, b) => a.altitude - b.altitude);
  parsedTables.set(table, parsed);
  return parsed;
}

/** Offset of the `mid` band between zenith (0) and horizon (1). */
const MID_AT = 0.6;

/**
 * Zenith-to-horizon sky colours for a sun altitude in degrees: deep night (≤ −18°)
 * through astronomical and nautical twilight, blue hour (−6° to −4°), golden hour
 * (−4° to 6°) and day, plus the sunlight colour and a scene tint. Keyframes are blended
 * in OKLab with a smoothstep between neighbours, so a slowly moving sun never bands or
 * passes through grey. An art approximation (see `SKY_KEYFRAMES`), the same for
 * sunrise and sunset, with no azimuth: the sun-side glow is the horizon colour.
 *
 * Pure and deterministic; safe during render. Colours are integer channels; offsets,
 * factors and intensity are rounded. NaN reads as deep night, ±Infinity as ∓90°/90°.
 *
 *   const sky = skyGrade(-5, { stops: 6, saturation: 0.7 });  // phase "blue hour"
 *   <div style={{ background: sky.css }} />
 *   const g = ctx.createLinearGradient(0, 0, 0, h);
 *   sky.stops.forEach((s) => g.addColorStop(s.offset, s.color));
 */
export function skyGrade(sunAltitudeDegrees: number, options: SkyGradeOptions = {}): SkyGrade {
  const altitude = Number.isNaN(sunAltitudeDegrees) ? -90 : clampTo(sunAltitudeDegrees, -90, 90);
  const saturation = clampTo(finite(options.saturation, 1), 0, 1);
  const stopCount = intIn(options.stops, 5, 2, 16);
  const table = parseKeyframes(options.keyframes ?? SKY_KEYFRAMES);
  const frames = table.length > 0 ? table : parseKeyframes(SKY_KEYFRAMES);

  // Bracketing keyframes, eased with smoothstep.
  let lo = frames[0]!;
  let hi = lo;
  let t = 0;
  if (altitude >= frames[frames.length - 1]!.altitude) {
    lo = hi = frames[frames.length - 1]!;
  } else if (altitude > lo.altitude) {
    let i = 0;
    while (i < frames.length - 2 && altitude > frames[i + 1]!.altitude) i += 1;
    lo = frames[i]!;
    hi = frames[i + 1]!;
    const span = hi.altitude - lo.altitude;
    const u = span > 0 ? clampTo((altitude - lo.altitude) / span, 0, 1) : 1;
    t = u * u * (3 - 2 * u);
  }
  const zenith = mixLab(lo.zenith, hi.zenith, t);
  const mid = mixLab(lo.mid, hi.mid, t);
  const horizon = mixLab(lo.horizon, hi.horizon, t);
  const sunLab = mixLab(lo.sun, hi.sun, t);
  const tintLab = mixLab(lo.tint, hi.tint, t);
  const intensity = lo.sunIntensity + (hi.sunIntensity - lo.sunIntensity) * t;

  const stops: SkyStop[] = [];
  for (let i = 0; i < stopCount; i += 1) {
    const offset = i / (stopCount - 1);
    let lab: Lab;
    if (offset <= MID_AT) {
      const u = offset / MID_AT;
      lab = mixLab(zenith, mid, u * u * (3 - 2 * u));
    } else {
      lab = mixLab(mid, horizon, (offset - MID_AT) / (1 - MID_AT));
    }
    stops.push({ offset: round(offset, 3), ...skyColor(lab, saturation) });
  }

  let phase: SkyPhase = "night";
  for (const [name, from] of SKY_PHASES) if (altitude >= from) phase = name;

  const tint = skyColor(tintLab, saturation);
  return {
    altitude: round(altitude, 2),
    phase,
    stops,
    css: `linear-gradient(to bottom, ${stops.map((s) => `${s.color} ${round(s.offset * 100, 1)}%`).join(", ")})`,
    zenith: skyColor(zenith, saturation),
    horizon: skyColor(horizon, saturation),
    sun: { ...skyColor(sunLab, saturation), intensity: round(intensity, 2) },
    tint: { ...tint, factors: [round(tint.rgb[0] / 255, 3), round(tint.rgb[1] / 255, 3), round(tint.rgb[2] / 255, 3)] },
  };
}
