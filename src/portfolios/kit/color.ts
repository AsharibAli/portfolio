/**
 * Colour maths for palette-shifting pieces: hex parsing and formatting, sRGB
 * transfer, OKLab / OKLCH (both ways, with CSS Color 4 gamut mapping), WCAG 2
 * relative luminance and contrast, CIELAB L* greys, a contrast nudge, approximate
 * colour names and an approximate visible-spectrum ramp. Pure: no React, no DOM,
 * deterministic, so it is safe at module scope and during render.
 *
 *   import { contrastRatio, nudgeToContrast, nearestName } from "@/portfolios/kit/color";
 *
 *   contrastRatio("#777", "#fff");                 // 4.48 (fails AA body text)
 *   nudgeToContrast("#e07a5f", "#fdf6ec", 4.5);    // { hex: "#a95b46", ratio: 4.58, deltaL: -0.13, … }
 *   nearestName("#3d5a80");                        // { name: "dusky blue", … } (approximate)
 *
 * Import it by path; it is not re-exported from the kit index.
 *
 * Conventions:
 * - `Rgb` channels are gamma-encoded sRGB in [0, 1] (not 0–255); `alpha` is
 *   optional, 1 when absent. Anything that takes a colour also takes a hex string
 *   (`ColorInput`); an unparseable string gives `NaN` / `null`, never a throw.
 * - OKLab / OKLCH use Björn Ottosson's 2021 matrices (the CSS Color 4 values):
 *   `l` in [0, 1], `c` ≥ 0 (sRGB tops out near 0.32), `h` in degrees [0, 360).
 *   Hue is 0 for achromatic colours (c below 1e-7).
 * - Conversions return unrounded numbers. Hex output is the only rounding (to
 *   8-bit channels, lowercase); round anything else (`round` from the kit) before
 *   it reaches markup.
 * - Contrast is WCAG 2.x (relative luminance with the sRGB 0.04045 threshold,
 *   as in WCAG 2.2's note). Compare the unrounded ratio with the threshold and
 *   print it with `formatContrast`, which truncates, so a 4.499 never reads 4.5.
 */

/* ── Types ───────────────────────────────────────────────────────────── */

/** Gamma-encoded sRGB, channels in [0, 1]; `alpha` in [0, 1], 1 when absent. */
export interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly alpha?: number;
}

/** OKLab: `l` lightness 0–1, `a` green–red, `b` blue–yellow (both roughly ±0.4). */
export interface OkLab {
  readonly l: number;
  readonly a: number;
  readonly b: number;
}

/** OKLCH: `l` lightness 0–1, `c` chroma ≥ 0, `h` hue in degrees [0, 360). Same as CSS `oklch(l c h)`. */
export interface OkLch {
  readonly l: number;
  readonly c: number;
  readonly h: number;
}

/** A hex string (`"#rgb"`, `"#rgba"`, `"#rrggbb"`, `"#rrggbbaa"`, `#` optional, any case) or an `Rgb`. */
export type ColorInput = string | Rgb;

/** WCAG 2 contrast thresholds (minimum ratios). Large text is 24 px, or 18.66 px bold. */
export const CONTRAST = Object.freeze({
  /** 1.4.3 AA, body text. */
  AA: 4.5,
  /** 1.4.3 AA, large text. */
  AA_LARGE: 3,
  /** 1.4.6 AAA, body text. */
  AAA: 7,
  /** 1.4.6 AAA, large text. */
  AAA_LARGE: 4.5,
  /** 1.4.11, UI components and graphical objects (focus rings, chart marks). */
  NON_TEXT: 3,
});

/* ── Hex ─────────────────────────────────────────────────────────────── */

const HEX = /^#?([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/**
 * Parses a hex colour (3, 4, 6 or 8 digits, `#` optional, any case, surrounding
 * whitespace ignored) to `Rgb` in [0, 1], or `null` when it is not one. The
 * alpha is set only for 4- and 8-digit input.
 *
 *   parseHex("#F80");      // { r: 1, g: 0.533, b: 0 }
 *   parseHex("12345680");  // { r: 0.071, g: 0.204, b: 0.337, alpha: 0.502 }
 */
export function parseHex(input: string): Rgb | null {
  const match = HEX.exec(input.trim());
  if (!match?.[1]) return null;
  let digits = match[1];
  if (digits.length <= 4) digits = [...digits].map((d) => d + d).join("");
  const channel = (i: number) => Number.parseInt(digits.slice(i, i + 2), 16) / 255;
  const rgb = { r: channel(0), g: channel(2), b: channel(4) };
  return digits.length === 8 ? { ...rgb, alpha: channel(6) } : rgb;
}

function byte(value: number): string {
  const n = Math.round(Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0)) * 255);
  return n.toString(16).padStart(2, "0");
}

/**
 * Formats `Rgb` as lowercase `"#rrggbb"`, clamping each channel to [0, 1] and
 * rounding to 8 bits (NaN reads as 0). With `{ alpha: true }` an alpha below 1
 * is appended (`"#rrggbbaa"`); otherwise alpha is dropped.
 *
 *   formatHex({ r: 1, g: 0.5, b: 0 }); // "#ff8000"
 */
export function formatHex(rgb: Rgb, options: { alpha?: boolean } = {}): string {
  const hex = `#${byte(rgb.r)}${byte(rgb.g)}${byte(rgb.b)}`;
  const alpha = rgb.alpha ?? 1;
  return options.alpha && alpha < 1 ? hex + byte(alpha) : hex;
}

/**
 * Normalises any hex form to lowercase `"#rrggbb"` (alpha dropped), or `null`.
 * Use it to compare or key colours: `normalizeHex("#ABC") → "#aabbcc"`.
 */
export function normalizeHex(input: string): string | null {
  const rgb = parseHex(input);
  return rgb ? formatHex(rgb) : null;
}

/** `Rgb` from a `ColorInput`, or `null` for an unparseable string. */
export function toRgb(color: ColorInput): Rgb | null {
  return typeof color === "string" ? parseHex(color) : color;
}

/* ── sRGB transfer ───────────────────────────────────────────────────── */

/**
 * sRGB gamma-encoded channel (0–1) → linear light (IEC 61966-2-1, threshold
 * 0.04045). Odd-symmetric, so out-of-gamut negatives stay negative.
 * `srgbToLinear(0.5) → 0.214`.
 */
export function srgbToLinear(channel: number): number {
  const abs = Math.abs(channel);
  const out = abs <= 0.04045 ? abs / 12.92 : ((abs + 0.055) / 1.055) ** 2.4;
  return channel < 0 ? -out : out;
}

/** Linear light → sRGB gamma-encoded channel; the inverse of `srgbToLinear`. `linearToSrgb(0.214) → 0.5`. */
export function linearToSrgb(channel: number): number {
  const abs = Math.abs(channel);
  const out = abs <= 0.0031308 ? abs * 12.92 : 1.055 * abs ** (1 / 2.4) - 0.055;
  return channel < 0 ? -out : out;
}

/* ── OKLab / OKLCH ───────────────────────────────────────────────────── */

function linearRgbToOklab(r: number, g: number, b: number): OkLab {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return {
    l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

function oklabToLinearRgb(lab: OkLab): [number, number, number] {
  const l = (lab.l + 0.3963377774 * lab.a + 0.2158037573 * lab.b) ** 3;
  const m = (lab.l - 0.1055613458 * lab.a - 0.0638541728 * lab.b) ** 3;
  const s = (lab.l - 0.0894841775 * lab.a - 1.291485548 * lab.b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

/** sRGB (gamma-encoded, 0–1; alpha ignored) → OKLab. `rgbToOklab({ r: 1, g: 1, b: 1 }) → { l: 1, a: 0, b: 0 }` (to 1e-7). */
export function rgbToOklab(rgb: Rgb): OkLab {
  return linearRgbToOklab(srgbToLinear(rgb.r), srgbToLinear(rgb.g), srgbToLinear(rgb.b));
}

/**
 * OKLab → sRGB (gamma-encoded), unclamped: channels outside [0, 1] mean the
 * colour is outside sRGB. `formatHex` clips; `oklchToHex` gamut-maps instead.
 */
export function oklabToRgb(lab: OkLab): Rgb {
  const [r, g, b] = oklabToLinearRgb(lab);
  return { r: linearToSrgb(r), g: linearToSrgb(g), b: linearToSrgb(b) };
}

/** OKLab → OKLCH (hue in degrees [0, 360), 0 when achromatic). */
export function oklabToOklch(lab: OkLab): OkLch {
  const c = Math.hypot(lab.a, lab.b);
  if (c < 1e-7) return { l: lab.l, c, h: 0 };
  const h = (Math.atan2(lab.b, lab.a) * 180) / Math.PI;
  return { l: lab.l, c, h: h < 0 ? h + 360 : h };
}

/** OKLCH → OKLab. A negative chroma is treated as 0. */
export function oklchToOklab(lch: OkLch): OkLab {
  const c = Math.max(0, lch.c);
  const h = (lch.h * Math.PI) / 180;
  return { l: lch.l, a: c * Math.cos(h), b: c * Math.sin(h) };
}

/** sRGB → OKLCH. `rgbToOklch(parseHex("#ff0000")!) → { l: 0.628, c: 0.258, h: 29.23 }`. */
export function rgbToOklch(rgb: Rgb): OkLch {
  return oklabToOklch(rgbToOklab(rgb));
}

/** OKLCH of any `ColorInput`, or `null` for an unparseable string: `toOklch("#0000ff") → { l: 0.452, c: 0.313, h: 264.05 }`. */
export function toOklch(color: ColorInput): OkLch | null {
  const rgb = toRgb(color);
  return rgb ? rgbToOklch(rgb) : null;
}

/** Euclidean distance in OKLab (CSS Color 4 ΔEOK). About 0.02 is a just-noticeable difference. */
export function deltaEOK(a: ColorInput | OkLab, b: ColorInput | OkLab): number {
  const la = asLab(a);
  const lb = asLab(b);
  if (!la || !lb) return Number.NaN;
  return Math.hypot(la.l - lb.l, la.a - lb.a, la.b - lb.b);
}

function isLab(value: ColorInput | OkLab): value is OkLab {
  return typeof value === "object" && "l" in value && "a" in value;
}

function asLab(value: ColorInput | OkLab): OkLab | null {
  if (isLab(value)) return value;
  const rgb = toRgb(value);
  return rgb ? rgbToOklab(rgb) : null;
}

/* ── Gamut ───────────────────────────────────────────────────────────── */

/** True when every channel is within [0, 1] (± `epsilon`, default 1e-6). */
export function inSrgbGamut(rgb: Rgb, epsilon = 1e-6): boolean {
  return [rgb.r, rgb.g, rgb.b].every((v) => v >= -epsilon && v <= 1 + epsilon);
}

/** Clamps each channel to [0, 1] (keeps alpha). Cheap but shifts hue; prefer `gamutMapOklch`. */
export function clipRgb(rgb: Rgb): Rgb {
  const clip = (v: number) => Math.min(1, Math.max(0, v));
  const out = { r: clip(rgb.r), g: clip(rgb.g), b: clip(rgb.b) };
  return rgb.alpha === undefined ? out : { ...out, alpha: rgb.alpha };
}

const JND = 0.02;
const GAMUT_EPSILON = 0.0001;

/**
 * Maps an OKLCH colour into sRGB with the CSS Color 4 algorithm: lightness and
 * hue are kept and chroma is reduced (binary search) until clipping the result
 * changes it by less than one just-noticeable difference (ΔEOK 0.02). `l ≥ 1`
 * gives white, `l ≤ 0` black. Returns the sRGB colour (already clipped into
 * [0, 1]); an in-gamut input comes back unchanged.
 *
 *   formatHex(gamutMapOklch({ l: 0.7, c: 0.4, h: 150 })); // a green inside sRGB
 */
export function gamutMapOklch(lch: OkLch): Rgb {
  if (lch.l >= 1) return { r: 1, g: 1, b: 1 };
  if (lch.l <= 0) return { r: 0, g: 0, b: 0 };
  const origin = oklabToRgb(oklchToOklab(lch));
  if (inSrgbGamut(origin)) return clipRgb(origin);
  let current: OkLch = lch;
  let clipped = clipRgb(origin);
  if (deltaEOK(clipped, oklchToOklab(current)) < JND) return clipped;
  let min = 0;
  let max = Math.max(0, lch.c);
  let minInGamut = true;
  while (max - min > GAMUT_EPSILON) {
    const chroma = (min + max) / 2;
    current = { l: lch.l, c: chroma, h: lch.h };
    const rgb = oklabToRgb(oklchToOklab(current));
    if (minInGamut && inSrgbGamut(rgb)) {
      min = chroma;
      continue;
    }
    clipped = clipRgb(rgb);
    const e = deltaEOK(clipped, oklchToOklab(current));
    if (e < JND) {
      if (JND - e < GAMUT_EPSILON) return clipped;
      minInGamut = false;
      min = chroma;
    } else {
      max = chroma;
    }
  }
  return clipped;
}

/**
 * OKLCH → OKLab → sRGB → hex. `gamut: "map"` (default) uses `gamutMapOklch`;
 * `"clip"` clamps channels (hue may shift for out-of-gamut input).
 * `oklchToHex({ l: 0.628, c: 0.258, h: 29.23 }) → "#ff0000"`.
 */
export function oklchToHex(lch: OkLch, options: { gamut?: "map" | "clip" } = {}): string {
  const rgb = options.gamut === "clip" ? clipRgb(oklabToRgb(oklchToOklab(lch))) : gamutMapOklch(lch);
  return formatHex(rgb);
}

/**
 * The largest chroma at lightness `l` and hue `h` (degrees) that is still inside
 * sRGB (binary search to 1e-5). 0 at l ≤ 0 or l ≥ 1. Use it to scale chroma
 * relative to what the gamut allows: `{ l, c: maxChroma(l, h) * 0.6, h }`.
 */
export function maxChroma(l: number, h: number): number {
  if (!(l > 0 && l < 1) || !Number.isFinite(h)) return 0;
  let lo = 0;
  let hi = 0.5;
  while (hi - lo > 1e-5) {
    const mid = (lo + hi) / 2;
    if (inSrgbGamut(oklabToRgb(oklchToOklab({ l, c: mid, h })))) lo = mid;
    else hi = mid;
  }
  return lo;
}

/* ── Luminance and contrast ──────────────────────────────────────────── */

/** Composites a translucent `fg` over an opaque `bg` (sRGB, gamma-encoded, as browsers blend). The result is opaque. */
export function compositeOver(fg: Rgb, bg: Rgb): Rgb {
  const a = Math.min(1, Math.max(0, fg.alpha ?? 1));
  const mix = (f: number, b: number) => f * a + b * (1 - a);
  return { r: mix(fg.r, bg.r), g: mix(fg.g, bg.g), b: mix(fg.b, bg.b) };
}

/**
 * WCAG 2 relative luminance Y in [0, 1] (alpha ignored; composite first with
 * `compositeOver`), `NaN` for an unparseable string.
 * `relativeLuminance("#fff") → 1`, `relativeLuminance("#808080") → 0.216`.
 */
export function relativeLuminance(color: ColorInput): number {
  const rgb = toRgb(color);
  if (!rgb) return Number.NaN;
  const c = clipRgb(rgb);
  return 0.2126 * srgbToLinear(c.r) + 0.7152 * srgbToLinear(c.g) + 0.0722 * srgbToLinear(c.b);
}

/**
 * WCAG 2 contrast ratio (1–21) between a foreground and an opaque background.
 * A translucent foreground is composited over the background first; the
 * background's own alpha is ignored. Symmetric for opaque colours. `NaN` when
 * either string is unparseable. Unrounded: compare it with `CONTRAST.*` as is.
 *
 *   contrastRatio("#767676", "#ffffff"); // 4.54
 *   contrastRatio("#777777", "#ffffff"); // 4.48
 */
export function contrastRatio(foreground: ColorInput, background: ColorInput): number {
  const fg = toRgb(foreground);
  const bg = toRgb(background);
  if (!fg || !bg) return Number.NaN;
  const solidBg = clipRgb({ r: bg.r, g: bg.g, b: bg.b });
  const solidFg = (fg.alpha ?? 1) < 1 ? compositeOver(fg, solidBg) : fg;
  const a = relativeLuminance(solidFg);
  const b = relativeLuminance(solidBg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/**
 * A contrast ratio as text, truncated (never rounded up) to `digits` decimals
 * so a failing 4.499 never prints as a passing "4.5:1". `formatContrast(4.4999) → "4.4:1"`,
 * `formatContrast(21) → "21:1"`, NaN → "–".
 */
export function formatContrast(ratio: number, digits = 1): string {
  if (!Number.isFinite(ratio)) return "–";
  const factor = 10 ** Math.max(0, Math.min(3, Math.trunc(digits)));
  // The printed value p always satisfies p ≤ ratio as doubles (so ratio < 4.5 never prints 4.5),
  // while an exact decimal whose product lands just below an integer (2.3 · 10) still prints as itself.
  let units = Math.floor(ratio * factor);
  if (units / factor > ratio) units -= 1;
  else if ((units + 1) / factor <= ratio) units += 1;
  const value = units / factor;
  return `${Number.parseFloat(value.toFixed(3))}:1`;
}

/* ── CIELAB L* greys ─────────────────────────────────────────────────── */

const LAB_E = 216 / 24389;
const LAB_K = 24389 / 27;

/** CIELAB L* (0–100) of a relative luminance Y (0–1). `lstarFromLuminance(0.18) → 49.5`. */
export function lstarFromLuminance(y: number): number {
  return y <= LAB_E ? y * LAB_K : 116 * Math.cbrt(y) - 16;
}

/** Relative luminance Y (0–1) of a CIELAB L* (0–100); the inverse of `lstarFromLuminance`. */
export function luminanceFromLstar(lstar: number): number {
  return lstar > 8 ? ((lstar + 16) / 116) ** 3 : lstar / LAB_K;
}

/**
 * The neutral sRGB grey with CIELAB lightness `lstar` (0–100, clamped), as hex:
 * a painter's value scale. `greyFromLstar(90) → "#e2e2e2"`, `greyFromLstar(50) → "#777777"`.
 */
export function greyFromLstar(lstar: number): string {
  const v = linearToSrgb(luminanceFromLstar(Math.min(100, Math.max(0, lstar))));
  return formatHex({ r: v, g: v, b: v });
}

/* ── Contrast nudge ──────────────────────────────────────────────────── */

/** Options of `nudgeToContrast`. */
export interface NudgeOptions {
  /** OKLCH lightness step (default 0.005): the answer is the first step that passes. */
  step?: number;
  /** "auto" (default) picks the direction that passes with the smaller change; or force one. */
  direction?: "auto" | "lighter" | "darker";
  /**
   * Taper chroma toward the extreme as lightness moves (default true): chroma
   * scales with the remaining distance to white or black, so a nudged colour
   * desaturates smoothly instead of hitting the gamut wall. Hue is always kept.
   */
  taper?: boolean;
}

/** Result of `nudgeToContrast`. */
export interface NudgeResult {
  /** The colour to use, lowercase `#rrggbb` (the original when it already passes). */
  readonly hex: string;
  /** Its contrast against the background (unrounded). */
  readonly ratio: number;
  /** True when `ratio ≥ target`. False only when even the extreme of the chosen direction fails. */
  readonly passes: boolean;
  /** False when the original already passed and was returned as is. */
  readonly changed: boolean;
  /** The direction moved: "none" when unchanged. */
  readonly direction: "none" | "lighter" | "darker";
  /** Signed OKLCH lightness change (new − original), a multiple of `step`. */
  readonly deltaL: number;
  /** The input as `#rrggbb` (composited over the background if it was translucent) and its ratio. */
  readonly original: { readonly hex: string; readonly ratio: number };
}

interface Attempt {
  hex: string;
  ratio: number;
  deltaL: number;
  passes: boolean;
}

function walk(start: OkLch, bg: Rgb, target: number, sign: 1 | -1, step: number, taper: boolean): Attempt {
  const room = sign > 0 ? 1 - start.l : start.l;
  let last: Attempt = { hex: "", ratio: 0, deltaL: 0, passes: false };
  for (let n = 1; ; n += 1) {
    const l = Math.min(1, Math.max(0, start.l + sign * n * step));
    const left = sign > 0 ? 1 - l : l;
    const c = taper && room > 0 ? start.c * (left / room) : start.c;
    const hex = oklchToHex({ l, c, h: start.h });
    const ratio = contrastRatio(hex, bg);
    last = { hex, ratio, deltaL: l - start.l, passes: ratio >= target };
    if (last.passes || l <= 0 || l >= 1) return last;
  }
}

/**
 * The smallest OKLCH lightness change (in `step`s) that makes `foreground` reach
 * `target` contrast against `background`, keeping hue and tapering chroma. With
 * `direction: "auto"` both ways are tried and the one that passes with the
 * smaller change wins (ties go away from the background's luminance); when
 * neither passes, the result is the extreme of the direction with more contrast
 * and `passes` is false. The ratio is measured on the final 8-bit hex, so a
 * `passes: true` result really passes. A colour that already passes is returned
 * unchanged. Invalid input gives `passes: false` with the input echoed.
 *
 *   const r = nudgeToContrast("#e07a5f", "#fdf6ec", CONTRAST.AA);
 *   `${formatContrast(r.original.ratio)} → ${r.hex}, ${formatContrast(r.ratio)}`; // "2.7:1 → #a95b46, 4.5:1"
 */
export function nudgeToContrast(
  foreground: ColorInput,
  background: ColorInput,
  target: number,
  options: NudgeOptions = {},
): NudgeResult {
  const { direction = "auto", taper = true } = options;
  const step = options.step !== undefined && options.step > 0 ? options.step : 0.005;
  const fgRaw = toRgb(foreground);
  const bgRaw = toRgb(background);
  const echo = typeof foreground === "string" ? foreground : formatHex(foreground);
  if (!fgRaw || !bgRaw || !Number.isFinite(target)) {
    const original = { hex: echo, ratio: Number.NaN };
    return { hex: echo, ratio: Number.NaN, passes: false, changed: false, direction: "none", deltaL: 0, original };
  }
  const bg = clipRgb({ r: bgRaw.r, g: bgRaw.g, b: bgRaw.b });
  const fg = (fgRaw.alpha ?? 1) < 1 ? compositeOver(fgRaw, bg) : fgRaw;
  const hex = formatHex(fg);
  const ratio = contrastRatio(hex, bg);
  const original = { hex, ratio };
  if (ratio >= target) return { hex, ratio, passes: true, changed: false, direction: "none", deltaL: 0, original };

  const start = rgbToOklch(parseHex(hex) ?? fg);
  const lighter = direction === "darker" ? null : walk(start, bg, target, 1, step, taper);
  const darker = direction === "lighter" ? null : walk(start, bg, target, -1, step, taper);
  const bgIsLight = relativeLuminance(bg) > 0.18;
  let pick: { attempt: Attempt; dir: "lighter" | "darker" };
  if (!lighter && darker) pick = { attempt: darker, dir: "darker" };
  else if (lighter && !darker) pick = { attempt: lighter, dir: "lighter" };
  else if (lighter && darker) {
    if (lighter.passes && darker.passes) {
      const dl = Math.abs(lighter.deltaL);
      const dd = Math.abs(darker.deltaL);
      const preferDark = dd < dl - 1e-9 || (Math.abs(dd - dl) <= 1e-9 && bgIsLight);
      pick = preferDark ? { attempt: darker, dir: "darker" } : { attempt: lighter, dir: "lighter" };
    } else if (lighter.passes) pick = { attempt: lighter, dir: "lighter" };
    else if (darker.passes) pick = { attempt: darker, dir: "darker" };
    else pick = darker.ratio >= lighter.ratio ? { attempt: darker, dir: "darker" } : { attempt: lighter, dir: "lighter" };
  } else {
    return { hex, ratio, passes: false, changed: false, direction: "none", deltaL: 0, original };
  }
  const { attempt, dir } = pick;
  return {
    hex: attempt.hex,
    ratio: attempt.ratio,
    passes: attempt.passes,
    changed: attempt.hex !== hex,
    direction: dir,
    deltaL: attempt.deltaL,
    original,
  };
}

/**
 * The index of the candidate nearest to `from` (by index distance) whose
 * contrast against `background` is at least `target`; at equal distance the
 * one with more contrast wins. -1 when none passes. For stepped scales (a value
 * scale, a tonal ramp) where the answer must be one of the steps.
 *
 *   const greys = [100, 90, 80, 70, 60, 50, 40, 30, 20, 10, 0].map(greyFromLstar);
 *   nearestPassingIndex(greys, greys[5], CONTRAST.AA, 4); // the closest step to 60 that reads on 50
 */
export function nearestPassingIndex(
  candidates: readonly ColorInput[],
  background: ColorInput,
  target: number,
  from: number,
): number {
  const n = candidates.length;
  if (n === 0) return -1;
  const start = Math.min(n - 1, Math.max(0, Math.round(Number.isFinite(from) ? from : 0)));
  const ratioAt = (i: number) => {
    const c = candidates[i];
    return c === undefined ? Number.NaN : contrastRatio(c, background);
  };
  for (let d = 0; d < n; d += 1) {
    const below = start - d;
    const above = start + d;
    const rb = below >= 0 ? ratioAt(below) : Number.NaN;
    const ra = d > 0 && above < n ? ratioAt(above) : Number.NaN;
    const passB = rb >= target;
    const passA = ra >= target;
    if (passB && passA) return ra > rb ? above : below;
    if (passB) return below;
    if (passA) return above;
  }
  return -1;
}

/* ── Approximate names ───────────────────────────────────────────────── */

/** A named reference colour. */
export interface ColorName {
  readonly name: string;
  readonly hex: string;
}

/**
 * A reviewed list of 83 common English colour names (lowercase, unique) with
 * representative sRGB values: CSS named-colour values where CSS has the name and
 * means the usual thing, the xkcd colour-survey value for "dusky blue", and
 * conventional values otherwise. Names are approximate by nature: use them for
 * accessible labels ("approximately teal"), never as a measured claim. The first
 * eight are pure greys (chroma 0); every entry is its own nearest name.
 */
export const COLOR_NAMES: readonly ColorName[] = Object.freeze(
  (
    [
      // Neutrals (keep first: `nearestName` restricts near-greys to these).
      ["black", "#000000"],
      ["very dark grey", "#262626"],
      ["dark grey", "#4d4d4d"],
      ["grey", "#808080"],
      ["light grey", "#b3b3b3"],
      ["very light grey", "#dcdcdc"],
      ["off-white", "#f5f5f5"],
      ["white", "#ffffff"],
      // Warm and cool near-neutrals.
      ["charcoal", "#36454f"],
      ["dark slate grey", "#2f4f4f"],
      ["slate grey", "#708090"],
      ["beige", "#f5f5dc"],
      ["cream", "#fffdd0"],
      ["ivory", "#fffff0"],
      ["sand", "#c2b280"],
      ["tan", "#d2b48c"],
      ["taupe", "#8b7d6b"],
      // Reds and pinks.
      ["red", "#ff0000"],
      ["crimson", "#dc143c"],
      ["vermilion", "#e34234"],
      ["brick red", "#b22222"],
      ["dark red", "#8b0000"],
      ["maroon", "#800000"],
      ["burgundy", "#800020"],
      ["salmon", "#fa8072"],
      ["coral", "#ff7f50"],
      ["pink", "#ffc0cb"],
      ["hot pink", "#ff69b4"],
      ["dusty rose", "#c08081"],
      // Oranges and browns.
      ["orange", "#ffa500"],
      ["dark orange", "#ff8c00"],
      ["burnt orange", "#cc5500"],
      ["rust", "#b7410e"],
      ["chocolate", "#d2691e"],
      ["brown", "#8b4513"],
      ["dark brown", "#5c4033"],
      ["peach", "#ffdab9"],
      // Yellows and olives.
      ["yellow", "#ffff00"],
      ["gold", "#ffd700"],
      ["mustard", "#e1ad01"],
      ["khaki", "#f0e68c"],
      ["pale yellow", "#fffacd"],
      ["olive", "#808000"],
      ["dark olive", "#556b2f"],
      // Greens.
      ["chartreuse", "#7fff00"],
      ["bright green", "#00ff00"],
      ["yellow-green", "#9acd32"],
      ["green", "#008000"],
      ["forest green", "#228b22"],
      ["dark green", "#006400"],
      ["emerald", "#50c878"],
      ["sea green", "#2e8b57"],
      ["sage", "#9caf88"],
      ["mint", "#98ff98"],
      // Cyans.
      ["aquamarine", "#7fffd4"],
      ["turquoise", "#40e0d0"],
      ["cyan", "#00ffff"],
      ["teal", "#008080"],
      ["dark cyan", "#008b8b"],
      // Blues.
      ["light blue", "#add8e6"],
      ["sky blue", "#87ceeb"],
      ["cornflower blue", "#6495ed"],
      ["steel blue", "#4682b4"],
      ["air force blue", "#5d8aa8"],
      ["denim", "#1560bd"],
      ["dusky blue", "#475f94"],
      ["prussian blue", "#003153"],
      ["royal blue", "#4169e1"],
      ["blue", "#0000ff"],
      ["cobalt", "#0047ab"],
      ["dark blue", "#00008b"],
      ["navy", "#000080"],
      ["midnight blue", "#191970"],
      // Purples.
      ["indigo", "#4b0082"],
      ["violet", "#8a2be2"],
      ["purple", "#800080"],
      ["dark purple", "#301934"],
      ["lavender", "#e6e6fa"],
      ["lilac", "#c8a2c8"],
      ["mauve", "#e0b0ff"],
      ["plum", "#dda0dd"],
      ["orchid", "#da70d6"],
      ["magenta", "#ff00ff"],
    ] as const
  ).map(([name, hex]) => Object.freeze({ name, hex })),
);

const NEUTRAL_COUNT = 8;
const NEUTRAL_CHROMA = 0.015;

/** Result of `nearestName`. */
export interface NearestName {
  /** The approximate English name, lowercase ("steel blue"). */
  readonly name: string;
  /** The reference colour of that name. */
  readonly hex: string;
  /** ΔEOK from the input to the reference (0.02 ≈ just noticeable; above ~0.1 the name is loose). */
  readonly distance: number;
}

/**
 * The approximate name of a colour: the entry of `names` (default
 * `COLOR_NAMES`) nearest in OKLab. With the default list, a near-neutral input
 * (OKLCH chroma under 0.015) only matches the eight greys, so a faintly tinted
 * grey is "grey", not "slate grey". `null` for an unparseable string or an
 * empty list. Label it as approximate wherever it is shown.
 *
 *   nearestName("#2a9d8f"); // { name: "dark cyan", hex: "#008b8b", distance: 0.058 }
 *   nearestName("#7f7f80"); // { name: "grey", … }
 */
export function nearestName(color: ColorInput, names: readonly ColorName[] = COLOR_NAMES): NearestName | null {
  const rgb = toRgb(color);
  if (!rgb) return null;
  const lab = rgbToOklab(rgb);
  const pool = names === COLOR_NAMES && Math.hypot(lab.a, lab.b) < NEUTRAL_CHROMA ? names.slice(0, NEUTRAL_COUNT) : names;
  let best: NearestName | null = null;
  for (const entry of pool) {
    const distance = deltaEOK(lab, entry.hex);
    if (Number.isFinite(distance) && (!best || distance < best.distance)) {
      best = { name: entry.name, hex: normalizeHex(entry.hex) ?? entry.hex, distance };
    }
  }
  return best;
}

/* ── Visible spectrum ────────────────────────────────────────────────── */

/** Piecewise Gaussian of the Wyman–Sloan–Shirley fit (σ below / above the mean). */
function lobe(x: number, mean: number, below: number, above: number): number {
  const t = (x - mean) / (x < mean ? below : above);
  return Math.exp(-0.5 * t * t);
}

/**
 * CIE 1931 2° colour-matching functions at `nm`, from the multi-lobe analytic
 * fit of Wyman, Sloan and Shirley (JCGT 2(2), 2013). Within about 1% of the
 * tabulated functions over 380–780 nm.
 */
function cmf(nm: number): [number, number, number] {
  const x = 1.056 * lobe(nm, 599.8, 37.9, 31.0) + 0.362 * lobe(nm, 442.0, 16.0, 26.7) - 0.065 * lobe(nm, 501.1, 20.4, 26.2);
  const y = 0.821 * lobe(nm, 568.8, 46.9, 40.5) + 0.286 * lobe(nm, 530.9, 16.3, 31.1);
  const z = 1.217 * lobe(nm, 437.0, 11.8, 36.0) + 0.681 * lobe(nm, 459.0, 26.0, 13.8);
  return [x, y, z];
}

/** Peak of the fitted ȳ (near 555 nm), for normalising. */
const Y_PEAK = Math.max(...Array.from({ length: 201 }, (_, i) => cmf(500 + i * 0.5)[1]));

/** Options of `visibleSpectrumStops`. */
export interface SpectrumOptions {
  /** First wavelength in nm (default 380). */
  from?: number;
  /** Last wavelength in nm (default 700). */
  to?: number;
  /** The darkest OKLCH lightness the dim ends may reach (default 0.25), so violet and deep red never go black. */
  minLightness?: number;
}

/** Hue of the CIE 1931 spectral colour at `nm`, in OKLCH degrees (XYZ → OKLab via Ottosson's M1). */
function spectralHue(nm: number): number {
  // The fit's tails are too small to fix chromaticity, and the true locus hue barely
  // moves outside 420–650 nm, so the ends reuse those hues.
  const [x, y, z] = cmf(Math.min(650, Math.max(420, nm)));
  const l = Math.cbrt(0.8189330101 * x + 0.3618667424 * y - 0.1288597137 * z);
  const m = Math.cbrt(0.0329845436 * x + 0.9293118715 * y + 0.0361456387 * z);
  const s = Math.cbrt(0.0482003018 * x + 0.2643662691 * y + 0.633851707 * z);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const b = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
}

/** Lightness of the most chromatic in-gamut colour of hue `h` (golden-section search; chroma is unimodal in L). */
function cuspLightness(h: number): number {
  const phi = (Math.sqrt(5) - 1) / 2;
  let lo = 0.2;
  let hi = 0.99;
  for (let i = 0; i < 30; i += 1) {
    const a = hi - phi * (hi - lo);
    const b = lo + phi * (hi - lo);
    if (maxChroma(a, h) < maxChroma(b, h)) lo = a;
    else hi = b;
  }
  return (lo + hi) / 2;
}

/** One stop of `visibleSpectrumStops`. */
export interface SpectrumStop {
  /** Wavelength in nm, rounded to 0.1. */
  readonly wavelength: number;
  /** Position in [0, 1] along the ramp, rounded to 4 decimals (a gradient stop offset). */
  readonly offset: number;
  /** The colour, lowercase `#rrggbb`. */
  readonly hex: string;
}

/**
 * An approximation of the visible spectrum as `count` evenly spaced sRGB stops
 * from `from` to `to` nm, for spectrum art and gradients. It is an
 * approximation, and should be captioned as decoration: pure spectral colours lie
 * outside sRGB, so each stop keeps the OKLCH hue of the CIE 1931 colour at that
 * wavelength (Wyman–Sloan–Shirley fit; hues below 420 nm and above 650 nm are
 * held at those ends), sits at the lightness where sRGB is most chromatic for
 * that hue, is dimmed toward `minLightness` where the eye's sensitivity ȳ(λ)
 * falls under 5% of its peak (the violet and deep-red ends), and takes the
 * largest chroma sRGB allows there, times `1 − desaturate`. `desaturate` is
 * clamped to [0, 1]: 0 is the most saturated, 1 a grey ramp of the same
 * lightness. Deterministic; `count` is floored and at least 1 (a single stop
 * sits at the middle wavelength). Cost: about 0.1 ms per stop.
 *
 *   const stops = visibleSpectrumStops(24, 0.15);
 *   const css = `linear-gradient(90deg, ${stops.map((s) => `${s.hex} ${s.offset * 100}%`).join(", ")})`;
 */
export function visibleSpectrumStops(count: number, desaturate = 0, options: SpectrumOptions = {}): SpectrumStop[] {
  const { from = 380, to = 700, minLightness = 0.25 } = options;
  const n = Math.max(1, Math.floor(Number.isFinite(count) ? count : 1));
  const keep = 1 - Math.min(1, Math.max(0, Number.isFinite(desaturate) ? desaturate : 0));
  const stops: SpectrumStop[] = [];
  for (let i = 0; i < n; i += 1) {
    const t = n === 1 ? 0.5 : i / (n - 1);
    const nm = from + (to - from) * t;
    const h = spectralHue(nm);
    const dim = Math.min(1, Math.cbrt(Math.max(0, cmf(nm)[1] / Y_PEAK / 0.05)));
    const light = Math.max(minLightness, cuspLightness(h) * dim);
    const c = maxChroma(light, h) * keep;
    stops.push({
      wavelength: Math.round(nm * 10) / 10 + 0,
      offset: Math.round(t * 10000) / 10000 + 0,
      hex: oklchToHex({ l: light, c, h }, { gamut: "clip" }),
    });
  }
  return stops;
}
