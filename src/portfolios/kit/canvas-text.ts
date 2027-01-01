/**
 * Canvas text: font strings, cached measuring, grapheme-safe ellipsis, greedy
 * wrapping and font-size fitting. No React.
 *
 * Client only. Importing is free (nothing touches the DOM until a function
 * runs), but everything that measures needs a canvas, so call these from
 * effects, event handlers and frame loops, never while rendering: a width
 * measured on the client and rendered into markup would not match the server
 * HTML. `splitGraphemes`, and `ellipsize`/`wrapCanvasText` given a function
 * measurer, run anywhere.
 *
 * Widths are CSS px of the font's size, unrounded (a scaled context still
 * measures in font px, so a DPR transform does not change them). Round before
 * a width reaches markup. Letter-spacing is ignored by the shared context;
 * pass your own context as the measurer when it sets `letterSpacing`.
 *
 * Web fonts: measure after the font has loaded (`document.fonts.ready`, or the
 * kit's font-ready helper), or the fallback face's widths come back. The
 * cache never stores a width while `document.fonts.check` reports the face as
 * still loading, so an early call costs a re-measure, never a stale width.
 *
 *   const font = canvasFontOf(labelRef.current!);           // "600 15px '__Inter_x', …"
 *   ctx.font = font;
 *   ctx.fillText(ellipsize(ctx, title, 240), x, y);
 *   wrapCanvasText(ctx, blurb, 320, { maxLines: 3 }).forEach((line, i) => ctx.fillText(line, x, y + i * 20));
 *   const size = fitFontSize(name, width, { family: display.style.fontFamily, weight: 700, min: 18, max: 120 });
 */

/** Any 2D context: on-screen or offscreen. */
export type CanvasText2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/**
 * What measures a string: a 2D context (its current `font`, `letterSpacing`
 * etc.), a canvas font string (measured by `measureTextWidth`, cached) or a
 * function returning a width (any unit, e.g. a monospace estimate in tests).
 */
export type TextMeasurer = CanvasText2D | string | ((text: string) => number);

/**
 * CSS values for `canvasFontOf`. `fontFamily` can be a next/font family as is
 * (`display.style.fontFamily`), never a `var(--…)`: canvas cannot resolve
 * custom properties (pass the element instead).
 */
export interface CanvasFontValues {
  fontFamily: string;
  /** A number is px; a "NNpx" string is read as px; any other string is used verbatim. Default 16. */
  fontSize?: number | string;
  /** 1–1000, "normal", "bold", … Default normal. */
  fontWeight?: number | string;
  /** "normal" | "italic" | "oblique …". Default normal. */
  fontStyle?: string;
  /** Only "small-caps" survives: the font shorthand allows nothing else. */
  fontVariant?: string;
  /** A keyword ("condensed") or the percentage a computed style reports ("75%"). */
  fontStretch?: string;
}

/* ── Font strings ────────────────────────────────────────────────────── */

const GENERIC_FAMILIES = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-serif",
  "ui-sans-serif",
  "ui-monospace",
  "ui-rounded",
  "math",
  "emoji",
  "fangsong",
]);
/** One family name the shorthand accepts unquoted: identifiers separated by single spaces. */
const PLAIN_FAMILY = /^-?[A-Za-z_][\w-]*(?: -?[A-Za-z_][\w-]*)*$/;
const STRETCH_BY_PERCENT: Record<string, string> = {
  "50": "ultra-condensed",
  "62.5": "extra-condensed",
  "75": "condensed",
  "87.5": "semi-condensed",
  "112.5": "semi-expanded",
  "125": "expanded",
  "150": "extra-expanded",
  "200": "ultra-expanded",
};
const STRETCH_KEYWORDS = new Set(Object.values(STRETCH_BY_PERCENT));
const PX = /^(-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)px$/i;

const round2 = (value: number) => Math.round(value * 100) / 100 + 0;

/** Splits a family list on commas outside quotes and quotes the names that need it. */
function normalizeFamily(list: string): string {
  const names: string[] = [];
  let current = "";
  let quote = "";
  for (const char of list) {
    if (quote) {
      current += char;
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") {
      current += char;
      quote = char;
    } else if (char === ",") {
      names.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  names.push(current);
  const out: string[] = [];
  for (const raw of names) {
    const name = raw.trim().replace(/\s+/g, " ");
    if (!name) continue;
    const quoted = /^(["']).*\1$/.test(name);
    out.push(
      quoted || GENERIC_FAMILIES.has(name.toLowerCase()) || PLAIN_FAMILY.test(name)
        ? name
        : `"${name.replace(/["\\]/g, "\\$&")}"`,
    );
  }
  return out.length > 0 ? out.join(", ") : "sans-serif";
}

function sizeOf(fontSize: number | string | undefined, sizePx: number | undefined): string {
  if (sizePx !== undefined && Number.isFinite(sizePx) && sizePx > 0) return `${round2(sizePx)}px`;
  if (typeof fontSize === "number") return Number.isFinite(fontSize) && fontSize > 0 ? `${round2(fontSize)}px` : "16px";
  const text = fontSize?.trim();
  if (!text) return "16px";
  const px = PX.exec(text);
  return px ? `${round2(Number(px[1]))}px` : text;
}

function stretchOf(value: string | undefined): string {
  const text = value?.trim().toLowerCase();
  if (!text || text === "normal" || text === "100%") return "";
  if (STRETCH_KEYWORDS.has(text)) return text;
  return text.endsWith("%") ? (STRETCH_BY_PERCENT[String(Number(text.slice(0, -1)))] ?? "") : "";
}

function weightOf(value: number | string | undefined): string {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "";
    const weight = Math.min(1000, Math.max(1, Math.round(value)));
    return weight === 400 ? "" : String(weight);
  }
  const text = value?.trim().toLowerCase();
  return !text || text === "normal" || text === "400" ? "" : text;
}

function styleOf(value: string | undefined): string {
  const text = value?.trim().toLowerCase();
  if (text === "italic") return "italic";
  return text?.startsWith("oblique") ? "oblique" : "";
}

function isElement(source: Element | CanvasFontValues): source is Element {
  return typeof (source as Partial<Element>).nodeType === "number";
}

/**
 * The canvas `font` shorthand ("italic 600 15px 'Inter', sans-serif") for an
 * element's computed style or for plain CSS values, with `sizePx` overriding
 * the size. Normal values are left out and the size is rounded to 0.01 px, so
 * equal fonts give equal strings (good cache keys). Family names that need
 * quotes get them; a next/font family (`font.style.fontFamily`) works as is.
 * Line-height, letter-spacing and font-variant other than small-caps are not
 * part of the canvas shorthand and are dropped.
 *
 * Reads `getComputedStyle` when given an element: call it after mount (effect,
 * handler), never during render. Plain values touch nothing.
 *
 *   ctx.font = canvasFontOf(headingRef.current!, 48);
 *   ctx.font = canvasFontOf({ fontFamily: mono.style.fontFamily, fontWeight: 500, fontSize: 13 });
 */
export function canvasFontOf(source: Element | CanvasFontValues, sizePx?: number): string {
  let values: CanvasFontValues;
  if (isElement(source)) {
    const view = source.ownerDocument.defaultView;
    const style = view ? view.getComputedStyle(source) : getComputedStyle(source);
    values = {
      fontFamily: style.fontFamily,
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
      fontStyle: style.fontStyle,
      fontVariant: style.fontVariantCaps || style.fontVariant,
      fontStretch: style.fontStretch,
    };
  } else {
    values = source;
  }
  return [
    styleOf(values.fontStyle),
    values.fontVariant?.trim().toLowerCase() === "small-caps" ? "small-caps" : "",
    weightOf(values.fontWeight),
    stretchOf(values.fontStretch),
    sizeOf(values.fontSize, sizePx),
    normalizeFamily(values.fontFamily),
  ]
    .filter(Boolean)
    .join(" ");
}

/* ── Measuring ───────────────────────────────────────────────────────── */

const MAX_FONTS = 24;
const MAX_TEXTS_PER_FONT = 1024;

let sharedContext: CanvasText2D | null = null;
let sharedFont = "";
const widthCache = new Map<string, Map<string, number>>();

function measuringContext(): CanvasText2D {
  if (sharedContext) return sharedContext;
  let context: CanvasText2D | null = null;
  if (typeof document !== "undefined") context = document.createElement("canvas").getContext("2d");
  else if (typeof OffscreenCanvas !== "undefined") context = new OffscreenCanvas(1, 1).getContext("2d");
  if (!context) {
    throw new Error("canvas-text: no 2D canvas available. Measure in effects or handlers, not during render.");
  }
  sharedContext = context;
  return context;
}

/** Fonts with a `document.fonts.load()` in flight: one request per font, not one per call. */
const pendingFonts = new Set<string>();
/**
 * Fonts whose load finished without making `check()` true (offline, blocked, a network
 * error): the fallback face is what renders, so its widths are the right ones to cache.
 */
const failedFonts = new Set<string>();

/**
 * True once every face `font` needs for `text` has loaded, or its load has failed (the
 * fallback then renders), or nothing is pending.
 */
function fontSettled(font: string, text: string): boolean {
  if (typeof document === "undefined" || !document.fonts) return true;
  const fonts = document.fonts;
  try {
    if (fonts.check(font, text)) return true;
    if (failedFonts.has(font)) return true;
    if (!pendingFonts.has(font)) {
      // Ask for the face, so a later call can cache its real widths.
      pendingFonts.add(font);
      const settle = () => {
        pendingFonts.delete(font);
        let loaded = false;
        try {
          loaded = fonts.check(font, text);
        } catch {
          loaded = true;
        }
        if (!loaded) failedFonts.add(font);
      };
      fonts.load(font, text).then(settle, settle);
    }
    return false;
  } catch {
    // An invalid font string: canvas ignores it too, nothing will load.
    return true;
  }
}

/**
 * Width of `text` in `font` (a canvas font string, e.g. from `canvasFontOf`),
 * in CSS px, unrounded. One shared offscreen 2D context created on first use
 * and an LRU cache per font + text (24 fonts × 1024 strings); widths are only
 * cached once the font's faces have loaded, or once their load has failed (the
 * fallback face's widths are then cached; one load request per font, never one
 * per call). Ignores letter-spacing. Throws
 * where no canvas exists (on the server), so call it after mount.
 *
 *   const w = measureTextWidth("Asharib Ali", canvasFontOf(nameRef.current!));
 */
export function measureTextWidth(text: string, font: string): number {
  let texts = widthCache.get(font);
  const cached = texts?.get(text);
  if (texts && cached !== undefined) {
    // Refresh both entries' recency.
    widthCache.delete(font);
    widthCache.set(font, texts);
    texts.delete(text);
    texts.set(text, cached);
    return cached;
  }
  const context = measuringContext();
  if (sharedFont !== font) {
    context.font = font;
    sharedFont = font;
  }
  const width = text ? context.measureText(text).width : 0;
  if (!fontSettled(font, text || " ")) return width;
  if (!texts) {
    texts = new Map();
    widthCache.set(font, texts);
    if (widthCache.size > MAX_FONTS) widthCache.delete(widthCache.keys().next().value ?? "");
  }
  texts.set(text, width);
  if (texts.size > MAX_TEXTS_PER_FONT) texts.delete(texts.keys().next().value ?? "");
  return width;
}

/** Empties `measureTextWidth`'s cache (tests, or after swapping a font's faces). */
export function clearTextMeasureCache(): void {
  widthCache.clear();
  failedFonts.clear();
}

/** A width function for any measurer, memoized for one call's duration. */
function measurerFn(measurer: TextMeasurer): (text: string) => number {
  let measure: (text: string) => number;
  if (typeof measurer === "function") measure = measurer;
  else if (typeof measurer === "string") measure = (text) => measureTextWidth(text, measurer);
  else measure = (text) => (text ? measurer.measureText(text).width : 0);
  const memo = new Map<string, number>();
  return (text) => {
    let width = memo.get(text);
    if (width === undefined) {
      width = measure(text);
      memo.set(text, width);
    }
    return width;
  };
}

/* ── Graphemes ───────────────────────────────────────────────────────── */

let segmenter: Intl.Segmenter | null | undefined;

/**
 * Fallback clusters for engines without `Intl.Segmenter`: CRLF, flag pairs, a
 * base with its combining marks, variation selectors, skin tones and tag
 * characters, joined through ZWJ into one emoji.
 */
const CLUSTER =
  /\r\n|\p{Regional_Indicator}{2}|[^\p{M}\u200D][\p{M}\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}]*(?:\u200D[^\p{M}\u200D]?[\p{M}\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}]*)*|[\p{M}\u200D]+/gu;

/**
 * `text` as user-perceived characters: never splits a surrogate pair, an
 * emoji ZWJ sequence, a flag or a letter from its accents. Uses
 * `Intl.Segmenter` (created on first call) and a regex approximation where it
 * is missing. Pure; safe during render.
 *
 *   splitGraphemes("e\u0301👩‍💻🇵🇰") // → ["é", "👩‍💻", "🇵🇰"]
 */
export function splitGraphemes(text: string): string[] {
  if (!text) return [];
  if (segmenter === undefined) {
    segmenter = typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
      ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
      : null;
  }
  if (segmenter) return Array.from(segmenter.segment(text), (part) => part.segment);
  return text.match(CLUSTER) ?? [];
}

/** UTF-16 offsets of every grapheme boundary, 0 and `text.length` included. */
function boundaries(text: string): number[] {
  const offsets = [0];
  let offset = 0;
  for (const part of splitGraphemes(text)) {
    offset += part.length;
    offsets.push(offset);
  }
  return offsets;
}

/* ── Ellipsis and wrapping ───────────────────────────────────────────── */

function widthLimit(maxWidth: number): number {
  return Number.isNaN(maxWidth) ? 0 : maxWidth;
}

/**
 * The longest grapheme prefix (trailing spaces trimmed) that fits with
 * `ellipsis` appended. `force` appends it even when all of `text` fits.
 * "" when the ellipsis alone is too wide.
 */
function clip(measure: (text: string) => number, text: string, max: number, ellipsis: string, force: boolean): string {
  if (!force && measure(text) <= max) return text;
  if (measure(ellipsis) > max) return "";
  const offsets = boundaries(text);
  const count = offsets.length - 1;
  const candidate = (kept: number) => text.slice(0, offsets[kept]).trimEnd() + ellipsis;
  let low = 0;
  let high = force ? count : count - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (measure(candidate(mid)) <= max) low = mid;
    else high = mid - 1;
  }
  return candidate(low);
}

/** Options of `ellipsize`. */
export interface EllipsizeOptions {
  /** Appended to a shortened string. Default "…" (U+2026); "" clips without a mark. */
  ellipsis?: string;
}

/**
 * `text` unchanged when it fits `maxWidth`, else its longest prefix that fits
 * with "…" appended (trailing spaces dropped before the "…"). Binary search
 * over grapheme boundaries, so it costs about log2(length) measurements and
 * never splits a surrogate pair, an emoji or a letter from its accents.
 * Returns "" when not even "…" fits (including `maxWidth` ≤ 0 or NaN).
 * Measures with `measurer`: a context (its current font), a font string or a
 * width function.
 *
 *   ctx.font = canvasFontOf(cardRef.current!);
 *   ctx.fillText(ellipsize(ctx, project.title, cardWidth - 24), 12, 28);
 */
export function ellipsize(
  measurer: TextMeasurer,
  text: string,
  maxWidth: number,
  { ellipsis = "\u2026" }: EllipsizeOptions = {},
): string {
  return clip(measurerFn(measurer), text, widthLimit(maxWidth), ellipsis, false);
}

/** Options of `wrapCanvasText`. */
export interface WrapOptions {
  /** Keep at most this many lines; the last kept line then ends with `ellipsis`. Default: no limit. */
  maxLines?: number;
  /** Default "…". */
  ellipsis?: string;
}

/** Breaking whitespace: not U+00A0, U+2007 or U+202F, which hold words together. */
const BREAKING_SPACE = /[ \t\f\v\u1680\u2000-\u2006\u2008-\u200A\u205F\u3000]+/;
const NEWLINE = /\r\n|[\n\r\u2028\u2029]/;

/** Splits an overlong word into greedy grapheme chunks, each at least one grapheme. */
function breakWord(measure: (text: string) => number, word: string, max: number): string[] {
  const offsets = boundaries(word);
  const chunks: string[] = [];
  let start = 0;
  while (start < offsets.length - 1) {
    let low = start + 1;
    let high = offsets.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (measure(word.slice(offsets[start], offsets[mid])) <= max) low = mid;
      else high = mid - 1;
    }
    chunks.push(word.slice(offsets[start], offsets[low]));
    start = low;
  }
  return chunks;
}

/**
 * Greedy word wrap of `text` into lines no wider than `maxWidth`, the way a
 * browser wraps `white-space: normal`: breaking whitespace runs collapse to one
 * space, no-break spaces hold, and "\n" starts a new line (an empty line for
 * "\n\n"). A word wider than the line, including unspaced CJK runs and long
 * URLs, is split between graphemes with no hyphen added. Every line holds at
 * least one grapheme, so a tiny or 0 width still terminates. With `maxLines`
 * the result is cut to that many lines and the last one is ellipsized.
 * Whole candidate lines are measured, so kerning across spaces is counted.
 *
 *   ctx.font = canvasFontOf(noteRef.current!);
 *   const lines = wrapCanvasText(ctx, summary, 280, { maxLines: 4 });
 *   lines.forEach((line, i) => ctx.fillText(line, x, y + i * lineHeight));
 */
export function wrapCanvasText(
  measurer: TextMeasurer,
  text: string,
  maxWidth: number,
  { maxLines, ellipsis = "\u2026" }: WrapOptions = {},
): string[] {
  const measure = measurerFn(measurer);
  const max = widthLimit(maxWidth);
  const limit =
    maxLines !== undefined && Number.isFinite(maxLines) ? Math.max(1, Math.floor(maxLines)) : Number.POSITIVE_INFINITY;
  const lines: string[] = [];
  for (const paragraph of text.split(NEWLINE)) {
    if (lines.length > limit) break;
    const words = paragraph.split(BREAKING_SPACE).filter(Boolean);
    let line = "";
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (measure(candidate) <= max) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      if (measure(word) <= max) {
        line = word;
        continue;
      }
      const chunks = breakWord(measure, word, max);
      line = chunks.pop() ?? "";
      lines.push(...chunks);
    }
    lines.push(line);
  }
  if (lines.length <= limit) return lines;
  const kept = lines.slice(0, limit);
  kept[limit - 1] = clip(measure, kept[limit - 1], max, ellipsis, true);
  return kept;
}

/* ── Fitting ─────────────────────────────────────────────────────────── */

/** Options of `fitFontSize`. */
export interface FitFontOptions {
  /** A CSS family list; a next/font `style.fontFamily` works as is. */
  family: string;
  /** Default normal (400). */
  weight?: number | string;
  /** "italic" or "oblique"; default normal. */
  style?: string;
  /** Smallest size in px, returned when even it does not fit. */
  min: number;
  /** Largest size in px. */
  max: number;
  /**
   * Lines the text may wrap to (greedy, as `wrapCanvasText`). A size fits
   * when the text needs at most this many lines and no single word is wider
   * than `maxWidth`. Default 1: one line, no wrapping.
   */
  maxLines?: number;
}

/**
 * The largest whole px size in [min, max] at which `text` fits `maxWidth` CSS
 * px, found by binary search (about log2(max − min) measurements, cached by
 * `measureTextWidth`). Returns `min` (rounded up) when nothing fits, so
 * pair it with `ellipsize` for text that must never overflow; `max` (rounded
 * down) for empty text. Assumes width grows with size. Client only: measure
 * after the family's web font has loaded, or the fallback's widths decide.
 *
 *   const size = fitFontSize(profile.name, stageWidth - 32, {
 *     family: display.style.fontFamily, weight: 800, min: 28, max: 160,
 *   });
 */
export function fitFontSize(text: string, maxWidth: number, options: FitFontOptions): number {
  const { family, weight, style, min, max: largest, maxLines = 1 } = options;
  let low = Math.ceil(Number.isFinite(min) ? min : 1);
  let high = Math.floor(Number.isFinite(largest) ? largest : low);
  if (high < low) high = low;
  if (!text.trim()) return high;
  const width = widthLimit(maxWidth);
  const lineLimit = Math.max(1, Math.floor(Number.isFinite(maxLines) ? maxLines : 1));
  const words = lineLimit > 1 ? text.split(NEWLINE).flatMap((line) => line.split(BREAKING_SPACE)).filter(Boolean) : [];
  const fontAt = (size: number) => canvasFontOf({ fontFamily: family, fontWeight: weight, fontStyle: style }, size);
  const fits = (size: number): boolean => {
    const font = fontAt(size);
    if (lineLimit === 1) return measureTextWidth(text, font) <= width;
    if (words.some((word) => measureTextWidth(word, font) > width)) return false;
    return wrapCanvasText(font, text, width, { maxLines: lineLimit + 1 }).length <= lineLimit;
  };
  if (!fits(low)) return low;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (fits(mid)) low = mid;
    else high = mid - 1;
  }
  return low;
}
