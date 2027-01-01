/**
 * Text as GPU-ready pixels for raw WebGL2 (`@/portfolios/kit/shader`) and three.js alike: a label
 * atlas (many short labels packed into one canvas, a UV rect each), a text band (a long ordered
 * run laid along one strip, with every entry's span for raycast or UV lookup) and a heightfield
 * (text rasterised into one blurred channel for embossing, raking light and normal maps). It
 * returns canvases and byte arrays plus metadata, never three.js objects, so it carries no npm
 * dependency and either renderer can upload the result.
 *
 * Import by path (`@/portfolios/kit/text-texture`); it is not in the kit index.
 *
 * Client only at call time. Importing touches nothing; every builder creates or draws a canvas, so
 * call it from an effect, a handler or a dynamically imported scene module, never during render.
 *
 * Fonts. A font is a canvas font string, an element (its computed font, via `canvasFontOf`) or
 * CSS values (`{ fontFamily: display.style.fontFamily, fontWeight: 600 }`, next/font families as
 * is). Build inside `onFontsReady` (kit) and rebuild when it fires again: every result reports
 * `fontsReady`, false when a face was still loading at draw time (the fallback face was drawn).
 *
 *   useEffect(() => onFontsReady(() => {
 *     const atlas = createLabelAtlas(labels, { font: { fontFamily: mono.style.fontFamily, fontSize: 14 }, dpr: 2 });
 *     scene.setLabels(atlas);                   // e.g. new CanvasTexture(atlas.canvas)
 *   }), [labels]);
 *
 * Uploading. Canvases keep the top row first; both three.js (`CanvasTexture`, `flipY` true) and
 * the shader stage (`setTexture(name, canvas)`, `flipY` true by default) put that top row at v = 1,
 * which is the convention of every UV this module returns (v1 > v0, v1 is the top edge). Redrawing
 * into the same canvas (`canvas` option) needs `texture.needsUpdate = true` in three.js, or another
 * `setTexture` call; when the canvas size changed, three.js needs `texture.dispose()` first (WebGL2
 * texture storage is immutable). Glyph edges are antialiased alpha over a transparent background
 * unless `background` is set: draw white text and tint in the material or shader to avoid
 * dark fringes.
 *
 * Limits. `maxSide` caps each texture side (default 4096, clamped to 64–16384); raise it only to a
 * value the GPU reports (`renderer.capabilities.maxTextureSize`, `gl.MAX_TEXTURE_SIZE`; WebGL2
 * guarantees 2048, phones commonly 4096–8192). `dpr` is clamped to `maxDpr` (default 2, at most 4)
 * and lowered further when the content would exceed `maxSide`; the effective value is reported.
 * Memory is 4 bytes per texel for each canvas (a 4096² atlas is 64 MB until released) plus the GPU
 * copy. Cleanup: release a canvas you no longer draw from with `releaseTextTexture` (sets it to
 * 0 × 0 so the browser frees the backing store at once), after disposing the GPU texture.
 */
import { canvasFontOf, ellipsize, wrapCanvasText, type CanvasFontValues, type CanvasText2D } from "./canvas-text";
import { round } from "./geometry";

/* ── Shared types and limits ─────────────────────────────────────────── */

/** A font: a canvas font string, an element (computed style) or CSS values (see `canvasFontOf`). */
export type TextureFont = string | Element | CanvasFontValues;

/** A canvas this module draws into: a DOM canvas, or an `OffscreenCanvas` (workers). */
export type TextureCanvas = HTMLCanvasElement | OffscreenCanvas;

/** Defaults and hard limits shared by every builder in this module. */
export const TEXT_TEXTURE_LIMITS = {
  /** Default `maxSide`, texels. */
  maxSide: 4096,
  /** `maxSide` is clamped to [minSide, hardMaxSide]. */
  minSide: 64,
  hardMaxSide: 16384,
  /** Default `maxDpr`. */
  maxDpr: 2,
  /** `maxDpr` is clamped to at most this. */
  hardMaxDpr: 4,
} as const;

/** Options every builder shares. */
export interface TextTextureBaseOptions {
  /** Texels per CSS px wanted. Default 1; clamped to `maxDpr`, lowered to fit `maxSide`. */
  dpr?: number;
  /** Upper bound for `dpr`. Default 2, at most 4. */
  maxDpr?: number;
  /** Largest texture side in texels. Default 4096, clamped to 64–16384. */
  maxSide?: number;
  /** Draw into this canvas (resized and cleared) instead of a new one; keeps one GPU texture source. */
  canvas?: TextureCanvas;
}

const UV_DIGITS = 6;

function finitePositive(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

function sideCap(maxSide: number | undefined): number {
  const side = Math.floor(finitePositive(maxSide, TEXT_TEXTURE_LIMITS.maxSide));
  return Math.min(TEXT_TEXTURE_LIMITS.hardMaxSide, Math.max(TEXT_TEXTURE_LIMITS.minSide, side));
}

function dprCap(dpr: number | undefined, maxDpr: number | undefined): number {
  const cap = Math.min(TEXT_TEXTURE_LIMITS.hardMaxDpr, finitePositive(maxDpr, TEXT_TEXTURE_LIMITS.maxDpr));
  return Math.min(cap, finitePositive(dpr, 1));
}

function resolveFont(font: TextureFont, fontSize?: number): string {
  if (typeof font === "string") return font;
  return canvasFontOf(font, fontSize !== undefined && Number.isFinite(fontSize) && fontSize > 0 ? fontSize : undefined);
}

function makeCanvas(width: number, height: number, reuse?: TextureCanvas): TextureCanvas {
  const canvas: TextureCanvas | null =
    reuse ??
    (typeof document !== "undefined"
      ? document.createElement("canvas")
      : typeof OffscreenCanvas !== "undefined"
        ? new OffscreenCanvas(1, 1)
        : null);
  if (!canvas) throw new Error("text-texture: no canvas available. Build textures in effects or handlers, not during render.");
  // Assigning a size (even the same one) resets the bitmap and the context state.
  canvas.width = Math.max(1, width);
  canvas.height = Math.max(1, height);
  return canvas;
}

function context2d(canvas: TextureCanvas, willReadFrequently = false): CanvasText2D {
  const context = canvas.getContext("2d", { willReadFrequently }) as CanvasText2D | null;
  if (!context) throw new Error("text-texture: the canvas has no 2D context (is it already used for WebGL?).");
  return context;
}

/** A throwaway 1 × 1 context for measuring before the real canvas is sized. */
function measuringContext(): CanvasText2D {
  return context2d(makeCanvas(1, 1));
}

interface FontMetrics {
  /** Font size in CSS px (parsed from the font string, else ascent + descent). */
  size: number;
  ascent: number;
  descent: number;
}

const PX_SIZE = /(?:^|\s)(\d*\.?\d+(?:e[+-]?\d+)?)px\b/i;

function metricsOf(context: CanvasText2D, font: string): FontMetrics {
  context.font = font;
  const probe = context.measureText("Hg");
  const parsed = PX_SIZE.exec(font);
  let ascent = probe.fontBoundingBoxAscent;
  let descent = probe.fontBoundingBoxDescent;
  const fromString = parsed ? Number(parsed[1]) : NaN;
  if (!Number.isFinite(ascent) || !Number.isFinite(descent) || ascent + descent <= 0) {
    const size = Number.isFinite(fromString) && fromString > 0 ? fromString : 16;
    ascent = size * 0.8;
    descent = size * 0.2;
  }
  const size = Number.isFinite(fromString) && fromString > 0 ? fromString : ascent + descent;
  return { size, ascent, descent };
}

/** True when every (font, text) pair's faces are loaded (or nothing can tell). */
function fontsLoaded(pairs: Iterable<readonly [string, string]>): boolean {
  if (typeof document === "undefined" || !document.fonts) return true;
  for (const [font, text] of pairs) {
    try {
      if (!document.fonts.check(font, text || " ")) return false;
    } catch {
      // An invalid font string: nothing will load, the canvas used its default.
    }
  }
  return true;
}

/** Adds `text` to the sample kept for `font` (fonts.check looks at the characters it needs). */
function sampleText(samples: Map<string, string>, font: string, text: string): void {
  const previous = samples.get(font) ?? "";
  if (previous.length < 512) samples.set(font, previous + text.slice(0, 512 - previous.length));
}

function nextPowerOfTwo(value: number): number {
  let side = 1;
  while (side < value) side *= 2;
  return side;
}

/**
 * Shrinks a canvas you no longer draw from to 0 × 0 so the browser frees its backing store now
 * rather than at garbage collection (Safari keeps canvas memory for a long time otherwise).
 * Dispose the GPU texture made from it first. Idempotent; the canvas can be reused afterwards.
 *
 *   texture.dispose(); releaseTextTexture(atlas);
 */
export function releaseTextTexture(texture: { readonly canvas: TextureCanvas }): void {
  texture.canvas.width = 0;
  texture.canvas.height = 0;
}

/* ── Shelf packing ───────────────────────────────────────────────────── */

/** Result of `shelfPack`. */
export interface ShelfPacking {
  /** Top-left of each input box, in input order; null when it did not fit. */
  positions: ({ x: number; y: number } | null)[];
  /** Right edge of the widest shelf. */
  width: number;
  /** Bottom edge of the last shelf. */
  height: number;
}

/**
 * Packs boxes into shelves (rows) of at most `width`, tallest boxes first (ties keep input order),
 * each box left to right on the current shelf and a new shelf when it would overflow; a shelf is as
 * tall as its first box. A box wider than `width`, or one that would end below `maxHeight`, is not
 * placed (`null`). Deterministic and pure; integers in, integers out. Good for text, whose boxes
 * share a height (the algorithm behind glyph atlases such as étagère; potpack does the same for
 * mixed sprites).
 *
 *   const { positions, height } = shelfPack([{ width: 90, height: 18 }, { width: 40, height: 18 }], 128);
 */
export function shelfPack(
  sizes: readonly { readonly width: number; readonly height: number }[],
  width: number,
  maxHeight = Number.POSITIVE_INFINITY,
): ShelfPacking {
  const order = sizes.map((_, index) => index);
  order.sort((a, b) => sizes[b].height - sizes[a].height || a - b);
  const positions: ({ x: number; y: number } | null)[] = sizes.map(() => null);
  let shelfY = 0;
  let shelfHeight = 0;
  let cursor = 0;
  let usedWidth = 0;
  let usedHeight = 0;
  for (const index of order) {
    const box = sizes[index];
    const w = Math.max(0, Math.ceil(box.width));
    const h = Math.max(0, Math.ceil(box.height));
    if (w > width) continue;
    if (cursor + w > width) {
      shelfY += shelfHeight;
      shelfHeight = 0;
      cursor = 0;
    }
    if (shelfHeight === 0) shelfHeight = h;
    if (shelfY + h > maxHeight) continue;
    positions[index] = { x: cursor, y: shelfY };
    cursor += w;
    usedWidth = Math.max(usedWidth, cursor);
    usedHeight = Math.max(usedHeight, shelfY + h);
  }
  return { positions, width: usedWidth, height: usedHeight };
}

/* ── Label atlas ─────────────────────────────────────────────────────── */

/** One label of `createLabelAtlas`. */
export interface AtlasLabel {
  /** Unique key: `byId` keeps the first label with a given id. */
  id: string;
  text: string;
  /** Overrides the atlas font. */
  font?: TextureFont;
  /** Size in CSS px for an element or CSS-values font. */
  fontSize?: number;
  /** Fill colour. Default the atlas `color`. */
  color?: string;
  /** Overrides the atlas `maxWidth` (CSS px). */
  maxWidth?: number;
  /** Overrides the atlas `maxLines`. */
  maxLines?: number;
}

/** Options of `createLabelAtlas`. */
export interface LabelAtlasOptions extends TextTextureBaseOptions {
  /** Default font of every label. */
  font: TextureFont;
  /** Size in CSS px for an element or CSS-values font (a font string carries its own). */
  fontSize?: number;
  /** Fill colour. Default "#fff" (tint in the material). */
  color?: string;
  /** Fills the whole canvas first (opaque cells, no alpha fringes). Default transparent. */
  background?: string;
  /** Line box height as a multiple of the font size. Default 1.25. */
  lineHeight?: number;
  /** Empty space inside each cell around the text, CSS px (room for overhangs). Default 2. */
  padding?: number;
  /** Empty texels between cells, so linear filtering and the first mip levels don't bleed. Default 4. */
  gutter?: number;
  /** Wrap (maxLines > 1) or ellipsize (1 line) text wider than this, CSS px. Default no limit. */
  maxWidth?: number;
  /** Lines a label may wrap to; the last kept line is ellipsized. Default 1. */
  maxLines?: number;
  /** Alignment of the lines inside a multi-line cell. Default "left". */
  align?: "left" | "center" | "right";
  /** Round both sides up to a power of two. Default true. */
  powerOfTwo?: boolean;
  /**
   * Lowest dpr the atlas may shrink to before labels go to `overflow`. Default the smaller of
   * 1 and the requested dpr.
   */
  minDpr?: number;
}

/** Where one label sits in the atlas. */
export interface AtlasEntry {
  id: string;
  /** The lines as drawn (wrapped or ellipsized). */
  lines: string[];
  /** True when the text was ellipsized to fit `maxWidth` / `maxLines`. */
  truncated: boolean;
  /** Cell in texels, top-left origin, integers (padding included, gutter excluded). */
  x: number;
  y: number;
  width: number;
  height: number;
  /** The cell's size in CSS px (width / dpr), 2 decimals: size a quad with it to keep the aspect. */
  cssWidth: number;
  cssHeight: number;
  /** Texture coordinates of the cell, v up (v1 is the top edge), 6 decimals. */
  u0: number;
  v0: number;
  u1: number;
  v1: number;
}

/** Result of `createLabelAtlas`. */
export interface LabelAtlas {
  canvas: TextureCanvas;
  /** Canvas size in texels. */
  width: number;
  height: number;
  /** Effective texels per CSS px (may be below the requested dpr when shrunk to fit). */
  dpr: number;
  /** Placed labels, in input order. */
  entries: AtlasEntry[];
  byId: ReadonlyMap<string, AtlasEntry>;
  /** Ids that did not fit even at `minDpr`: build a second atlas from them. */
  overflow: string[];
  /** False when a face was still loading at draw time: rebuild on the next `onFontsReady`. */
  fontsReady: boolean;
}

interface MeasuredLabel {
  label: AtlasLabel;
  font: string;
  color: string;
  lines: string[];
  truncated: boolean;
  metrics: FontMetrics;
  /** CSS px, padding included. */
  width: number;
  height: number;
}

function layoutLines(
  context: CanvasText2D,
  text: string,
  maxWidth: number | undefined,
  maxLines: number,
): { lines: string[]; truncated: boolean } {
  const limit = maxWidth !== undefined && Number.isFinite(maxWidth) && maxWidth > 0 ? maxWidth : Number.POSITIVE_INFINITY;
  if (maxLines > 1) {
    const all = wrapCanvasText(context, text, limit);
    if (all.length <= maxLines) return { lines: all, truncated: false };
    return { lines: wrapCanvasText(context, text, limit, { maxLines }), truncated: true };
  }
  const single = text.replace(/\s+/g, " ").trim();
  if (limit === Number.POSITIVE_INFINITY) return { lines: [single], truncated: false };
  const clipped = ellipsize(context, single, limit);
  return { lines: [clipped], truncated: clipped !== single };
}

/**
 * Packs many short labels into one canvas (shelf packing, power-of-two sides by default) drawn at
 * `dpr` texels per CSS px, and returns each label's cell in texels and UVs. Labels wider than
 * `maxWidth` wrap to `maxLines` or are ellipsized (grapheme-safe, via canvas-text). When the labels
 * don't fit `maxSide` × `maxSide`, the dpr is lowered (down to `minDpr`); what still doesn't fit is
 * listed in `overflow` (build a second atlas from those ids). Deterministic for the same fonts.
 *
 * Client only: draws a canvas; call it in an effect, after `onFontsReady`. Release with
 * `releaseTextTexture` once its GPU texture is disposed.
 *
 *   const atlas = createLabelAtlas(
 *     profile.projects.map((p) => ({ id: p.id, text: p.title })),
 *     { font: { fontFamily: display.style.fontFamily, fontWeight: 600 }, fontSize: 18, dpr: stage.size.dpr, maxWidth: 220 },
 *   );
 *   const texture = new CanvasTexture(atlas.canvas);       // or shader.setTexture("uAtlas", atlas.canvas)
 *   const cell = atlas.byId.get(project.id)!;              // uv: (cell.u0, cell.v0) – (cell.u1, cell.v1)
 *   plane.scale.set(cell.cssWidth * unitsPerPx, cell.cssHeight * unitsPerPx, 1);
 */
export function createLabelAtlas(labels: readonly AtlasLabel[], options: LabelAtlasOptions): LabelAtlas {
  const {
    font: baseFont,
    fontSize,
    color = "#fff",
    background,
    lineHeight = 1.25,
    padding = 2,
    gutter = 4,
    maxWidth,
    maxLines = 1,
    align = "left",
    powerOfTwo = true,
  } = options;
  const maxSide = sideCap(options.maxSide);
  const wanted = dprCap(options.dpr, options.maxDpr);
  const floor = Math.min(wanted, finitePositive(options.minDpr, Math.min(1, wanted)));
  const pad = Math.max(0, Number.isFinite(padding) ? padding : 0);
  const gap = Math.max(0, Math.round(Number.isFinite(gutter) ? gutter : 0));
  const leading = finitePositive(lineHeight, 1.25);

  const measure = measuringContext();
  const defaultFont = resolveFont(baseFont, fontSize);
  const metricsCache = new Map<string, FontMetrics>();
  const samples = new Map<string, string>();
  const measured: MeasuredLabel[] = labels.map((label) => {
    const font = label.font !== undefined || label.fontSize !== undefined ? resolveFont(label.font ?? baseFont, label.fontSize ?? fontSize) : defaultFont;
    let metrics = metricsCache.get(font);
    if (!metrics) {
      metrics = metricsOf(measure, font);
      metricsCache.set(font, metrics);
    }
    measure.font = font;
    const lineLimit = Math.max(1, Math.floor(finitePositive(label.maxLines ?? maxLines, 1)));
    const { lines, truncated } = layoutLines(measure, label.text, label.maxWidth ?? maxWidth, lineLimit);
    sampleText(samples, font, lines.join(""));
    let widest = 0;
    for (const line of lines) widest = Math.max(widest, line ? measure.measureText(line).width : 0);
    return {
      label,
      font,
      color: label.color ?? color,
      lines,
      truncated,
      metrics,
      width: widest + pad * 2,
      height: lines.length * leading * metrics.size + pad * 2,
    };
  });

  // Find a dpr and a canvas size that hold every label, shrinking toward `floor`.
  const boxesAt = (dpr: number) =>
    measured.map((item) => ({ width: Math.ceil(item.width * dpr) + gap, height: Math.ceil(item.height * dpr) + gap }));
  const fitAt = (dpr: number) => {
    const boxes = boxesAt(dpr);
    let area = 0;
    let widest = 0;
    for (const box of boxes) {
      area += box.width * box.height;
      widest = Math.max(widest, box.width);
    }
    let best: { width: number; height: number; packing: ShelfPacking } | null = null;
    const start = Math.max(widest, Math.ceil(Math.sqrt(area)), 1);
    const candidates: number[] = [];
    if (powerOfTwo) for (let side = nextPowerOfTwo(start); side <= maxSide; side *= 2) candidates.push(side);
    else for (let side = start; side <= maxSide; side = Math.ceil(side * 1.25)) candidates.push(side);
    if (candidates.length === 0 || candidates[candidates.length - 1] !== maxSide) candidates.push(maxSide);
    for (const side of candidates) {
      if (side < widest) continue;
      const packing = shelfPack(boxes, side);
      const width = powerOfTwo ? nextPowerOfTwo(Math.max(1, packing.width)) : Math.max(1, packing.width);
      const height = powerOfTwo ? nextPowerOfTwo(Math.max(1, packing.height)) : Math.max(1, packing.height);
      if (width > maxSide || height > maxSide) continue;
      if (!best || width * height < best.width * best.height) best = { width, height, packing };
    }
    return { boxes, area, best };
  };

  let dpr = wanted;
  let attempt = fitAt(dpr);
  for (let tries = 0; !attempt.best && dpr > floor && tries < 24; tries++) {
    const ratio = Math.sqrt((maxSide * maxSide * 0.8) / Math.max(1, attempt.area));
    dpr = Math.max(floor, Math.min(dpr * 0.9, dpr * ratio));
    attempt = fitAt(dpr);
  }

  let width: number;
  let height: number;
  let positions: ({ x: number; y: number } | null)[];
  if (attempt.best) {
    ({ width, height } = attempt.best);
    positions = attempt.best.packing.positions;
  } else {
    // Even `floor` is too big: fill one square and report the rest. With `powerOfTwo` the square
    // is the largest power of two not above maxSide (≥ 64), so rounding up never passes the cap.
    const square = powerOfTwo ? 2 ** Math.floor(Math.log2(maxSide)) : maxSide;
    const packing = shelfPack(attempt.boxes, square, square);
    positions = packing.positions;
    width = powerOfTwo ? nextPowerOfTwo(Math.max(1, packing.width)) : Math.max(1, packing.width);
    height = powerOfTwo ? nextPowerOfTwo(Math.max(1, packing.height)) : Math.max(1, packing.height);
  }

  const canvas = makeCanvas(width, height, options.canvas);
  const context = context2d(canvas);
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, width, height);
  if (background) {
    context.fillStyle = background;
    context.fillRect(0, 0, width, height);
  }
  context.textBaseline = "alphabetic";

  const half = Math.floor(gap / 2);
  const entries: AtlasEntry[] = [];
  const byId = new Map<string, AtlasEntry>();
  const overflow: string[] = [];
  measured.forEach((item, index) => {
    const position = positions[index];
    if (!position) {
      overflow.push(item.label.id);
      return;
    }
    const box = attempt.boxes[index];
    const x = position.x + half;
    const y = position.y + half;
    const cellWidth = Math.max(0, box.width - gap);
    const cellHeight = Math.max(0, box.height - gap);
    const cssWidth = cellWidth / dpr;
    const lineBox = leading * item.metrics.size;
    const baselineOffset = (lineBox - (item.metrics.ascent + item.metrics.descent)) / 2 + item.metrics.ascent;

    context.save();
    context.beginPath();
    context.rect(x, y, cellWidth, cellHeight);
    context.clip();
    context.setTransform(dpr, 0, 0, dpr, x, y);
    context.font = item.font;
    context.fillStyle = item.color;
    context.textAlign = align;
    const lineX = align === "center" ? cssWidth / 2 : align === "right" ? cssWidth - pad : pad;
    item.lines.forEach((line, lineIndex) => {
      if (line) context.fillText(line, lineX, pad + lineIndex * lineBox + baselineOffset);
    });
    context.restore();

    const entry: AtlasEntry = {
      id: item.label.id,
      lines: item.lines,
      truncated: item.truncated,
      x,
      y,
      width: cellWidth,
      height: cellHeight,
      cssWidth: round(cssWidth, 2),
      cssHeight: round(cellHeight / dpr, 2),
      u0: round(x / width, UV_DIGITS),
      v0: round(1 - (y + cellHeight) / height, UV_DIGITS),
      u1: round((x + cellWidth) / width, UV_DIGITS),
      v1: round(1 - y / height, UV_DIGITS),
    };
    entries.push(entry);
    if (!byId.has(entry.id)) byId.set(entry.id, entry);
  });

  return {
    canvas,
    width,
    height,
    dpr: round(dpr, 4),
    entries,
    byId,
    overflow,
    fontsReady: fontsLoaded(samples),
  };
}

/* ── Text band ───────────────────────────────────────────────────────── */

/** One entry of a text band. */
export interface BandEntry {
  /** Returned with its span; need not be unique. */
  id: string;
  text: string;
  /** Overrides the band font. */
  font?: TextureFont;
  /** Size in CSS px for an element or CSS-values font. */
  fontSize?: number;
  /** Fill colour. Default the band `color`. */
  color?: string;
}

/** A consecutive part of the band (e.g. one loop of a Möbius strip) with its own spacing. */
export interface BandRun {
  entries: readonly BandEntry[];
  /** Share of `length` relative to the other runs. Default 1. Ignored without `length`. */
  weight?: number;
}

/** Options of `createTextBand`. */
export interface TextBandOptions extends TextTextureBaseOptions {
  font: TextureFont;
  /** Size in CSS px for an element or CSS-values font. */
  fontSize?: number;
  /** Fill colour. Default "#fff". */
  color?: string;
  /** Fills the band first. Default transparent. */
  background?: string;
  /** Band thickness, CSS px (the texture's height / dpr). */
  thickness: number;
  /**
   * Band length, CSS px (the texture's width / dpr), shared by the runs by `weight`. Default the
   * natural length (entries plus gaps). A run whose natural length exceeds its share is scaled down
   * uniformly (text and gaps; reported as the run's `scale`).
   */
  length?: number;
  /** Space after every entry, CSS px. Default the font size. */
  gap?: number;
  /** Drawn centred in every gap (e.g. "·"); not part of any span. Default none. */
  separator?: string;
  /** Spare length in a run: spread over the gaps ("justify", default), after the entries ("start") or both ends ("center"). */
  distribute?: "justify" | "start" | "center";
}

/** One entry's extent along the band. */
export interface BandSpan {
  id: string;
  /** Index of the run it belongs to. */
  run: number;
  /** Position in the whole band, in order. */
  index: number;
  /** The text as drawn. */
  text: string;
  /** Extent along the band, CSS px, 2 decimals. */
  start: number;
  end: number;
  /** The same extent as u (0 at the band's start, 1 at its end), 6 decimals. */
  u0: number;
  u1: number;
}

/** A run's extent and scale. */
export interface BandRunExtent {
  start: number;
  end: number;
  u0: number;
  u1: number;
  /** 1, or below 1 when the run was shrunk to fit its share. 4 decimals. */
  scale: number;
}

/** Result of `createTextBand`. */
export interface TextBand {
  canvas: TextureCanvas;
  /** Canvas size in texels. */
  width: number;
  height: number;
  /** Effective texels per CSS px along the band. */
  dpr: number;
  /** CSS px. */
  length: number;
  thickness: number;
  /** Every entry in order (u ascending). */
  spans: BandSpan[];
  runs: BandRunExtent[];
  /** False when a face was still loading at draw time: rebuild on the next `onFontsReady`. */
  fontsReady: boolean;
}

/**
 * Lays an ordered run of entries along one long strip, left to right (u = 0 → 1), each centred in
 * the band's thickness, and returns every entry's span in CSS px and u, so a raycast hit's
 * `uv.x` (or a shader's u) maps back to an entry with `bandSpanAt`. Several runs share the strip
 * by weight, each with its own spacing; each entry is followed by one gap, so a band that wraps
 * end to start keeps an even rhythm across the seam. Texture size is length × thickness at the
 * effective dpr, capped by `maxSide` on both sides (not a power of two: WebGL2 and three.js handle
 * that; use clamp or repeat wrapping, and mipmaps only along a generous `gap`).
 *
 * Client only: draws a canvas; call it in an effect, after `onFontsReady`.
 *
 *   const band = createTextBand([{ entries: loopOne }, { entries: loopTwo }], {
 *     font: { fontFamily: sans.style.fontFamily, fontWeight: 500 }, fontSize: 28,
 *     thickness: 64, length: 4096, dpr: 2, maxSide: renderer.capabilities.maxTextureSize, separator: "·",
 *   });
 *   const hit = raycaster.intersectObject(strip)[0];
 *   const span = hit?.uv ? bandSpanAt(band, hit.uv.x, { wrap: true }) : null;
 */
export function createTextBand(runs: readonly BandRun[], options: TextBandOptions): TextBand {
  const { font: baseFont, fontSize, color = "#fff", background, separator, distribute = "justify" } = options;
  const maxSide = sideCap(options.maxSide);
  const measure = measuringContext();
  const defaultFont = resolveFont(baseFont, fontSize);
  const defaultMetrics = metricsOf(measure, defaultFont);
  const gap = Math.max(0, options.gap !== undefined && Number.isFinite(options.gap) ? options.gap : defaultMetrics.size);
  const thickness = finitePositive(options.thickness, defaultMetrics.size * 2);
  const samples = new Map<string, string>();
  const metricsCache = new Map<string, FontMetrics>([[defaultFont, defaultMetrics]]);

  const laid = runs.map((run) => {
    const items = run.entries.map((entry) => {
      const font = entry.font !== undefined || entry.fontSize !== undefined ? resolveFont(entry.font ?? baseFont, entry.fontSize ?? fontSize) : defaultFont;
      let metrics = metricsCache.get(font);
      if (!metrics) {
        metrics = metricsOf(measure, font);
        metricsCache.set(font, metrics);
      }
      measure.font = font;
      const text = entry.text.replace(/\s+/g, " ").trim();
      sampleText(samples, font, text);
      return { entry, font, metrics, text, width: text ? measure.measureText(text).width : 0 };
    });
    let textLength = 0;
    for (const item of items) textLength += item.width;
    return { items, textLength, natural: textLength + gap * items.length, weight: finitePositive(run.weight, 1) };
  });

  let total = 0;
  for (const run of laid) total += run.natural;
  const length = finitePositive(options.length, Math.max(1, total));
  let weights = 0;
  for (const run of laid) weights += run.weight;

  const dpr = Math.min(dprCap(options.dpr, options.maxDpr), maxSide / length, maxSide / thickness);
  const width = Math.max(1, Math.min(maxSide, Math.round(length * dpr)));
  const height = Math.max(1, Math.min(maxSide, Math.round(thickness * dpr)));
  const scaleX = width / length;
  const scaleY = height / thickness;

  const canvas = makeCanvas(width, height, options.canvas);
  const context = context2d(canvas);
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, width, height);
  if (background) {
    context.fillStyle = background;
    context.fillRect(0, 0, width, height);
  }
  context.textBaseline = "alphabetic";
  context.textAlign = "left";

  const spans: BandSpan[] = [];
  const extents: BandRunExtent[] = [];
  const u = (x: number) => round(x / length, UV_DIGITS);
  let runStart = 0;
  let index = 0;
  laid.forEach((run, runIndex) => {
    const share = options.length !== undefined && Number.isFinite(options.length) && options.length > 0 ? (length * run.weight) / weights : run.natural;
    const scale = run.natural > share && run.natural > 0 ? share / run.natural : 1;
    const count = run.items.length;
    const spare = Math.max(0, share - run.natural * scale);
    let runGap = gap * scale;
    let lead = 0;
    if (count > 0) {
      if (distribute === "justify") runGap += spare / count;
      else if (distribute === "center") lead = spare / 2;
    }
    let cursor = runStart + lead + runGap / 2;
    for (const item of run.items) {
      const itemWidth = item.width * scale;
      const start = cursor;
      const end = cursor + itemWidth;
      if (item.text) {
        const lift = (item.metrics.ascent - item.metrics.descent) / 2;
        context.setTransform(scaleX * scale, 0, 0, scaleY * scale, start * scaleX, (thickness / 2) * scaleY);
        context.font = item.font;
        context.fillStyle = item.entry.color ?? color;
        context.fillText(item.text, 0, lift);
      }
      if (separator) {
        const mark = (end + runGap / 2) * scaleX;
        context.setTransform(scaleX * scale, 0, 0, scaleY * scale, mark, (thickness / 2) * scaleY);
        context.font = defaultFont;
        context.fillStyle = color;
        context.textAlign = "center";
        context.fillText(separator, 0, (defaultMetrics.ascent - defaultMetrics.descent) / 2);
        context.textAlign = "left";
      }
      spans.push({
        id: item.entry.id,
        run: runIndex,
        index: index++,
        text: item.text,
        start: round(start, 2),
        end: round(end, 2),
        u0: u(start),
        u1: u(end),
      });
      cursor = end + runGap;
    }
    extents.push({ start: round(runStart, 2), end: round(runStart + share, 2), u0: u(runStart), u1: u(runStart + share), scale: round(scale, 4) });
    runStart += share;
  });
  if (separator) sampleText(samples, defaultFont, separator);
  context.setTransform(1, 0, 0, 1, 0, 0);

  return {
    canvas,
    width,
    height,
    dpr: round(scaleX, 4),
    length: round(length, 2),
    thickness: round(thickness, 2),
    spans,
    runs: extents,
    fontsReady: fontsLoaded(samples),
  };
}

/** Options of `bandSpanAt`. */
export interface BandLookupOptions {
  /** Read u modulo 1 (a repeating band, or the double cover of a Möbius strip). Default false. */
  wrap?: boolean;
  /** In a gap, return the nearest span instead of null. Default false. */
  nearest?: boolean;
}

/**
 * The span at `u` along a band (binary search over `spans`, which `createTextBand` returns in u
 * order), or null in a gap, outside [0, 1] without `wrap`, or for NaN. Pure.
 *
 *   const span = bandSpanAt(band, hit.uv.x, { wrap: true });
 *   if (span) announce(entries[span.index]);
 */
export function bandSpanAt(
  band: { readonly spans: readonly BandSpan[] },
  u: number,
  { wrap = false, nearest = false }: BandLookupOptions = {},
): BandSpan | null {
  const spans = band.spans;
  if (!Number.isFinite(u) || spans.length === 0) return null;
  let at = u;
  if (wrap) at = ((at % 1) + 1) % 1;
  else if (at < 0 || at > 1) return null;
  let low = 0;
  let high = spans.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (spans[mid].u0 <= at) low = mid;
    else high = mid - 1;
  }
  const span = spans[low];
  if (at >= span.u0 && at <= span.u1) return span;
  if (!nearest) return null;
  const candidates: BandSpan[] = [span];
  if (low + 1 < spans.length) candidates.push(spans[low + 1]);
  if (wrap) candidates.push(spans[0], spans[spans.length - 1]);
  let best = span;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    let distance = Math.min(Math.abs(at - candidate.u0), Math.abs(at - candidate.u1));
    if (at >= candidate.u0 && at <= candidate.u1) distance = 0;
    if (wrap) distance = Math.min(distance, 1 - Math.abs(at - candidate.u0), 1 - Math.abs(at - candidate.u1));
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }
  return best;
}

/* ── Heightfield ─────────────────────────────────────────────────────── */

/**
 * Box sizes of the three-box approximation of a Gaussian with standard deviation `sigma` (px), as
 * the Filter Effects spec defines it for feGaussianBlur and CSS `blur()`:
 * d = floor(sigma · 3·√(2π)/4 + 0.5); odd d → three boxes of d centred; even d → two boxes of d
 * (offset left, then right) and one of d + 1 centred. Each entry is [size, offset of the window's
 * first sample relative to the output pixel].
 */
function boxPasses(sigma: number): [number, number][] {
  const d = Math.floor(sigma * ((3 * Math.sqrt(2 * Math.PI)) / 4) + 0.5);
  if (d < 1) return [];
  if (d % 2 === 1) {
    const offset = -(d - 1) / 2;
    return [
      [d, offset],
      [d, offset],
      [d, offset],
    ];
  }
  return [
    [d, -d / 2],
    [d, -d / 2 + 1],
    [d + 1, -d / 2],
  ];
}

/** One box pass along rows (stride 1) or columns (stride width), clamping at the edges. */
function boxPass(
  source: Float32Array,
  target: Float32Array,
  lines: number,
  span: number,
  step: number,
  lineStep: number,
  size: number,
  offset: number,
): void {
  const last = span - 1;
  const at = (base: number, i: number) => source[base + Math.min(last, Math.max(0, i)) * step];
  for (let line = 0; line < lines; line++) {
    const base = line * lineStep;
    let sum = 0;
    for (let i = offset; i < offset + size; i++) sum += at(base, i);
    for (let i = 0; i < span; i++) {
      target[base + i * step] = sum / size;
      sum += at(base, i + offset + size) - at(base, i + offset);
    }
  }
}

/**
 * A Gaussian blur of one channel (`width` × `height`, row-major), standard deviation `sigma` in
 * pixels, by the Filter Effects spec's three box blurs per axis (within about 3 % of a true
 * Gaussian, the same approximation browsers use for CSS `blur()` and feGaussianBlur). Edges clamp
 * (no darkening at the border), so a constant field stays constant. Returns a new array of the same
 * type (Uint8Array values are rounded); sigma below about 0.4 px returns a copy. O(pixels). Pure.
 *
 *   const soft = blurChannel(heights, 512, 256, 1.5 * dpr);
 */
export function blurChannel<T extends Uint8Array | Float32Array>(data: T, width: number, height: number, sigma: number): T {
  const w = Math.max(0, Math.floor(width));
  const h = Math.max(0, Math.floor(height));
  const passes = Number.isFinite(sigma) && sigma > 0 ? boxPasses(sigma) : [];
  const out = (data instanceof Uint8Array ? new Uint8Array(data.length) : new Float32Array(data.length)) as T;
  if (passes.length === 0 || w === 0 || h === 0 || data.length < w * h) {
    out.set(data);
    return out;
  }
  let a = Float32Array.from(data.subarray(0, w * h));
  let b = new Float32Array(w * h);
  for (const [size, offset] of passes) {
    boxPass(a, b, h, w, 1, w, size, offset);
    [a, b] = [b, a];
  }
  for (const [size, offset] of passes) {
    boxPass(a, b, w, h, w, 1, size, offset);
    [a, b] = [b, a];
  }
  if (out instanceof Uint8Array) for (let i = 0; i < w * h; i++) out[i] = Math.min(255, Math.max(0, Math.round(a[i])));
  else out.set(a);
  if (data.length > w * h) out.set(data.subarray(w * h), w * h);
  return out;
}

/** One line of text for `createTextHeightfield`, positioned in the field's CSS px. */
export interface HeightRun {
  text: string;
  /** Anchor x, CSS px from the field's left (see `align`). */
  x: number;
  /** Anchor y, CSS px from the field's top (see `baseline`). */
  y: number;
  /** Overrides the field font. */
  font?: TextureFont;
  /** Size in CSS px for an element or CSS-values font. */
  fontSize?: number;
  /** Relief of this run, 0–1 (e.g. from font weight). Default 1. Overlaps keep the higher value. */
  depth?: number;
  /** Default "left". */
  align?: "left" | "center" | "right";
  /** What `y` refers to. Default "alphabetic" (the baseline, as a DOM line's measured baseline). */
  baseline?: "alphabetic" | "top" | "middle" | "bottom";
}

/** Options of `createTextHeightfield`. */
export interface TextHeightfieldOptions extends TextTextureBaseOptions {
  /** Field size, CSS px (e.g. the measured card the DOM text sits in). */
  width: number;
  height: number;
  /** Default font of every run. */
  font: TextureFont;
  /** Size in CSS px for an element or CSS-values font. */
  fontSize?: number;
  /** Blur standard deviation in CSS px (as CSS `blur()`); scaled by dpr. Default 1. 0 = sharp. */
  blur?: number;
  /** Height of the empty field, 0–1. Default 0. */
  base?: number;
}

/** Result of `createTextHeightfield`. */
export interface TextHeightfield {
  /** Opaque grayscale copy of `data` (R = G = B = height), ready for `CanvasTexture` or `setTexture`. */
  canvas: TextureCanvas;
  /** Size in texels. */
  width: number;
  height: number;
  /** Effective texels per CSS px. */
  dpr: number;
  /** Field size, CSS px. */
  cssWidth: number;
  cssHeight: number;
  /** One byte per texel, rows top first: 0 = base level, 255 = full relief. */
  data: Uint8Array;
  /** Blur actually applied, texels (standard deviation). */
  blur: number;
  /** False when a face was still loading at draw time: rebuild on the next `onFontsReady`. */
  fontsReady: boolean;
}

/**
 * Rasterises positioned text into a single-channel height image (each run filled at its `depth`,
 * the higher value winning where runs overlap), then blurs it by `blur` CSS px with `blurChannel`,
 * so glyph edges slope for embossing, raking light and normal maps. Lay the runs out exactly as the
 * DOM does (the same font, size and line breaks, e.g. `wrapCanvasText` on the measured width, with
 * each line's baseline) so canvas and DOM text coincide. Returns the bytes (`data`) and an opaque
 * grayscale `canvas` of the same pixels.
 *
 * Uploading: the canvas works everywhere (`setTexture("uHeight", field.canvas)`, sample `.r`;
 * `new CanvasTexture(field.canvas)`). For an R8 upload of `data` in three.js use
 * `new DataTexture(field.data, field.width, field.height, RedFormat)` with `flipY = true` and
 * `unpackAlignment = 1` (rows are top first and not 4-byte aligned).
 *
 * Client only: draws a canvas and reads it back; call it in an effect, after `onFontsReady`. Cost
 * grows with texels (a 2048 × 1024 field takes a few tens of ms); keep `dpr` modest.
 *
 *   const lines = wrapCanvasText(font, summary, cardWidth - 48);
 *   const field = createTextHeightfield(
 *     lines.map((text, i) => ({ text, x: 24, y: 40 + i * 26, depth: 0.8 })),
 *     { width: cardWidth, height: cardHeight, font, blur: 1.5, dpr: Math.min(2, stage.size.dpr) },
 *   );
 *   shader.setTexture("uHeight", field.canvas);
 */
export function createTextHeightfield(runs: readonly HeightRun[], options: TextHeightfieldOptions): TextHeightfield {
  const { font: baseFont, fontSize, blur = 1, base = 0 } = options;
  const maxSide = sideCap(options.maxSide);
  const cssWidth = finitePositive(options.width, 1);
  const cssHeight = finitePositive(options.height, 1);
  const dpr = Math.min(dprCap(options.dpr, options.maxDpr), maxSide / cssWidth, maxSide / cssHeight);
  const width = Math.max(1, Math.min(maxSide, Math.round(cssWidth * dpr)));
  const height = Math.max(1, Math.min(maxSide, Math.round(cssHeight * dpr)));
  const level = (value: number) => Math.round(Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0)) * 255);

  const canvas = makeCanvas(width, height, options.canvas);
  const context = context2d(canvas, true);
  context.setTransform(1, 0, 0, 1, 0, 0);
  const ground = level(base);
  context.fillStyle = `rgb(${ground}, ${ground}, ${ground})`;
  context.fillRect(0, 0, width, height);
  context.globalCompositeOperation = "lighten";
  context.setTransform(width / cssWidth, 0, 0, height / cssHeight, 0, 0);

  const defaultFont = resolveFont(baseFont, fontSize);
  const samples = new Map<string, string>();
  for (const run of runs) {
    if (!run.text) continue;
    const font = run.font !== undefined || run.fontSize !== undefined ? resolveFont(run.font ?? baseFont, run.fontSize ?? fontSize) : defaultFont;
    const value = level(run.depth ?? 1);
    context.font = font;
    context.fillStyle = `rgb(${value}, ${value}, ${value})`;
    context.textAlign = run.align ?? "left";
    context.textBaseline = run.baseline ?? "alphabetic";
    context.fillText(run.text, run.x, run.y);
    sampleText(samples, font, run.text);
  }
  context.globalCompositeOperation = "source-over";
  context.setTransform(1, 0, 0, 1, 0, 0);

  const image = context.getImageData(0, 0, width, height);
  const sharp = new Uint8Array(width * height);
  for (let i = 0; i < sharp.length; i++) sharp[i] = image.data[i * 4];
  const sigma = Math.max(0, Number.isFinite(blur) ? blur : 0) * (width / cssWidth);
  const data = blurChannel(sharp, width, height, sigma);
  for (let i = 0; i < data.length; i++) {
    const offset = i * 4;
    image.data[offset] = data[i];
    image.data[offset + 1] = data[i];
    image.data[offset + 2] = data[i];
    image.data[offset + 3] = 255;
  }
  context.putImageData(image, 0, 0);

  return {
    canvas,
    width,
    height,
    dpr: round(width / cssWidth, 4),
    cssWidth: round(cssWidth, 2),
    cssHeight: round(cssHeight, 2),
    data,
    blur: round(sigma, 3),
    fontsReady: fontsLoaded(samples),
  };
}

/** The parts of a heightfield the pure helpers read (a `TextHeightfield` fits). */
export interface HeightfieldData {
  readonly width: number;
  readonly height: number;
  /** Texels per CSS px. */
  readonly dpr: number;
  /** One byte per texel, rows top first. */
  readonly data: Uint8Array;
}

/**
 * The height (0–1) at CSS px (`x`, `y`) of a heightfield, bilinear between texel centres and
 * clamped at the edges; 0 for an empty field or NaN. Unrounded. Pure: hit-test or shade on the CPU
 * (an SVG fallback, a cursor that rides the relief).
 *
 *   const h = heightAt(field, event.offsetX, event.offsetY);
 */
export function heightAt(field: HeightfieldData, x: number, y: number): number {
  const { width, height, data } = field;
  if (width < 1 || height < 1 || data.length < width * height || !Number.isFinite(x) || !Number.isFinite(y)) return 0;
  const scale = finitePositive(field.dpr, 1);
  const fx = Math.min(width - 1, Math.max(0, x * scale - 0.5));
  const fy = Math.min(height - 1, Math.max(0, y * scale - 0.5));
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;
  const top = data[y0 * width + x0] * (1 - tx) + data[y0 * width + x1] * tx;
  const bottom = data[y1 * width + x0] * (1 - tx) + data[y1 * width + x1] * tx;
  return (top * (1 - ty) + bottom * ty) / 255;
}

/** Options of `heightfieldNormals`. */
export interface HeightfieldNormalOptions {
  /** Relief of a full-height texel, CSS px (the slope scale). Default 2. Negative debosses. */
  depth?: number;
}

/**
 * A tangent-space normal map (RGBA bytes, rows top first, alpha 255) from a heightfield, by
 * central differences in CSS px: n = normalize(−depth·∂h/∂x, depth·∂h/∂y_down, 1), encoded as
 * n · 0.5 + 0.5. That is the OpenGL / three.js convention (green up) once the rows are uploaded top
 * at v = 1 (`flipY` true). A flat field gives (128, 128, 255). Pure; returns
 * `{ width, height, data }`, which `setTexture` takes as is (pass `{ flipY: true }`), or
 * `new ImageData(new Uint8ClampedArray(map.data.buffer), map.width)` for a canvas.
 *
 *   const normals = heightfieldNormals(field, { depth: 3 });
 *   shader.setTexture("uNormal", normals, { flipY: true });
 */
export function heightfieldNormals(
  field: HeightfieldData,
  { depth = 2 }: HeightfieldNormalOptions = {},
): { width: number; height: number; data: Uint8Array } {
  const { width, height, data } = field;
  const out = new Uint8Array(Math.max(0, width * height * 4));
  if (width < 1 || height < 1 || data.length < width * height) return { width: Math.max(0, width), height: Math.max(0, height), data: out };
  const scale = finitePositive(field.dpr, 1);
  const relief = Number.isFinite(depth) ? depth : 2;
  const at = (x: number, y: number) => data[Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x))] / 255;
  const encode = (value: number) => Math.min(255, Math.max(0, Math.round((value * 0.5 + 0.5) * 255)));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // Height per CSS px: texel differences over the CSS distance between the samples.
      const dx = x === 0 || x === width - 1 ? 1 : 2;
      const dy = y === 0 || y === height - 1 ? 1 : 2;
      const gx = ((at(x + 1, y) - at(x - 1, y)) / (width === 1 ? 1 : dx)) * scale;
      const gy = ((at(x, y + 1) - at(x, y - 1)) / (height === 1 ? 1 : dy)) * scale;
      let nx = -relief * gx;
      let ny = relief * gy;
      let nz = 1;
      const length = Math.hypot(nx, ny, nz);
      nx /= length;
      ny /= length;
      nz /= length;
      const offset = (y * width + x) * 4;
      out[offset] = encode(nx);
      out[offset + 1] = encode(ny);
      out[offset + 2] = encode(nz);
      out[offset + 3] = 255;
    }
  }
  return { width, height, data: out };
}
