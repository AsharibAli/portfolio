/**
 * Pure helpers shared by the portfolios. No React, no DOM at import time.
 */
import { MONTH_SHORT } from "./profile";

export { cn } from "@/lib/utils";

/** Zero-pads a number: pad(7) → "007", pad(7, 2) → "07". */
export function pad(value: number, width = 3): string {
  return String(value).padStart(width, "0");
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function lerp(from: number, to: number, t: number): number {
  return from + (to - from) * t;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** "1 project" / "3 projects" */
export function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

/** 1234 → "1.2k", 30000 → "30k" */
export function compactNumber(value: number): string {
  if (value >= 1_000_000) return `${+(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${+(value / 1_000).toFixed(1)}k`;
  return String(value);
}

/* ── ISO dates ───────────────────────────────────────────────────────────
 * String maths only. `new Date("2023-10-12")` is UTC midnight, which shows as
 * the previous day west of UTC and can differ between server and client.
 */

/** How much of an ISO date to show: "2023", "Oct 2023" or "12 Oct 2023". */
export type IsoDateStyle = "year" | "month" | "day";

const ISO_DATE = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/;

function daysInMonth(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

/** Splits a valid YYYY, YYYY-MM or YYYY-MM-DD string; null for anything else (incl. month 13, Feb 30). */
function parseIso(iso: string): { year: string; month: number | null; day: number | null } | null {
  const match = ISO_DATE.exec(iso);
  if (!match) return null;
  const [, year, monthText, dayText] = match;
  const month = monthText === undefined ? null : Number(monthText);
  const day = dayText === undefined ? null : Number(dayText);
  if (month !== null && (month < 1 || month > 12)) return null;
  if (month !== null && day !== null && (day < 1 || day > daysInMonth(Number(year), month))) return null;
  return { year, month, day };
}

/**
 * Formats an ISO date without `Date` or time zones, so server and client always agree:
 * "2023-10-12" → "2023" (year) | "Oct 2023" (month, the default) | "12 Oct 2023" (day).
 * Accepts YYYY, YYYY-MM or YYYY-MM-DD and never claims more precision than the input has
 * ("2023-10" with "day" → "Oct 2023"). Anything else, including impossible dates such as
 * "2023-02-30" and full timestamps, is returned unchanged.
 */
export function formatIsoDate(iso: string, style: IsoDateStyle = "month"): string {
  const parts = parseIso(iso);
  if (!parts) return iso;
  const { year, month, day } = parts;
  if (style === "year" || month === null) return year;
  const monthYear = `${MONTH_SHORT[month - 1]} ${year}`;
  return style === "day" && day !== null ? `${day} ${monthYear}` : monthYear;
}

/**
 * The honest label for a `postedOn` date: "2023-10-12" → "posted Oct 2023" (or
 * "posted 12 Oct 2023" with "day"). It is when the post went up, never the event date.
 * Same string maths and precision rules as `formatIsoDate`; input that is not
 * YYYY, YYYY-MM or YYYY-MM-DD is returned unchanged, without the "posted" prefix.
 */
export function postedLabel(iso: string, style: "month" | "day" = "month"): string {
  return parseIso(iso) ? `posted ${formatIsoDate(iso, style)}` : iso;
}

/* ── Deterministic randomness ────────────────────────────────────────────
 * Math.random() during render breaks hydration (server and client disagree).
 * Use a seeded generator instead: same seed → same sequence everywhere.
 */

/** 32-bit FNV-1a hash of a string — a handy seed. */
export function hashString(value: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Mulberry32 PRNG. `const rand = seededRandom(42); rand() // 0 ≤ x < 1` */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic shuffle (does not mutate the input). */
export function seededShuffle<T>(items: readonly T[], seed: number): T[] {
  const rand = seededRandom(seed);
  const result = [...items];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/**
 * A seeded generator with the usual conveniences. Every method except `shuffle`
 * consumes exactly one draw, whatever its arguments, so adding a guard or changing
 * a bound never shifts the draws that follow.
 */
export interface Rng {
  /** 0 ≤ x < 1, the raw draw. */
  next(): number;
  /** min ≤ x < max (the bounds may be given in either order). */
  range(min: number, max: number): number;
  /**
   * An integer from min to max, both inclusive, in either order. Fractional bounds
   * are rounded inwards; when no integer lies between them, returns `Math.round(min)`.
   */
  int(min: number, max: number): number;
  /** A random element. Typed `T` for a non-empty tuple (`as const`), else `T | undefined` (empty → undefined). */
  pick<T>(items: readonly [T, ...T[]]): T;
  pick<T>(items: readonly T[]): T | undefined;
  /** -amount ≤ x < amount, centred on 0: the `rand() * 2 - 1` idiom. */
  jitter(amount?: number): number;
  /** True with probability `p` (default 0.5); p ≤ 0 is never, p ≥ 1 always. */
  chance(p?: number): boolean;
  /**
   * A shuffled copy (the input is not mutated), consuming `length - 1` draws.
   * The first call on `createRng(n)` matches `seededShuffle(items, n)`.
   */
  shuffle<T>(items: readonly T[]): T[];
}

/**
 * Seeded RNG built on `seededRandom` (Mulberry32): same seed → same sequence on the
 * server and the client, so it is safe during render. A string seed goes through
 * `hashString`; a number seed is used as `seededRandom` uses it (truncated to uint32),
 * so `createRng(42).next()` returns the same values as `seededRandom(42)()`.
 *
 *   const rng = createRng(`stars-${project.id}`);
 *   const x = rng.range(0, 100), tilt = rng.jitter(4), color = rng.pick(PALETTE);
 */
export function createRng(seed: number | string): Rng {
  const next = seededRandom(typeof seed === "string" ? hashString(seed) : seed);

  function pick<T>(items: readonly [T, ...T[]]): T;
  function pick<T>(items: readonly T[]): T | undefined;
  function pick<T>(items: readonly T[]): T | undefined {
    const draw = next();
    return items.length === 0 ? undefined : items[Math.floor(draw * items.length)];
  }

  return {
    next,
    range(min, max) {
      return min + (max - min) * next();
    },
    int(min, max) {
      const draw = next();
      const lo = Math.ceil(Math.min(min, max));
      const hi = Math.floor(Math.max(min, max));
      if (hi < lo) return Math.round(min);
      return lo + Math.floor(draw * (hi - lo + 1));
    },
    pick,
    jitter(amount = 1) {
      return (next() * 2 - 1) * amount;
    },
    chance(p = 0.5) {
      return next() < p;
    },
    shuffle<T>(items: readonly T[]): T[] {
      const result = [...items];
      for (let i = result.length - 1; i > 0; i -= 1) {
        const j = Math.floor(next() * (i + 1));
        [result[i], result[j]] = [result[j], result[i]];
      }
      return result;
    },
  };
}

/* ── Events ──────────────────────────────────────────────────────────── */

/** The fields `isModifiedClick` reads; React's and the DOM's mouse/pointer events both fit. */
export interface ClickModifiers {
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  /** 0 is the primary button. Missing counts as primary. */
  button?: number;
}

/**
 * True when a click should keep the browser's default link behaviour (open in a new
 * tab or window, download, context menu): any of meta/ctrl/shift/alt is held, or a
 * button other than the primary one was used. Check it before intercepting a link click:
 *
 *   onClick={(event) => { if (isModifiedClick(event)) return; event.preventDefault(); … }}
 */
export function isModifiedClick(event: ClickModifiers): boolean {
  return (
    event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || (event.button !== undefined && event.button !== 0)
  );
}

/* ── Canvas ──────────────────────────────────────────────────────────── */

export interface SetupCanvasOptions {
  /** Upper bound for the device pixel ratio. Default 2. */
  maxDpr?: number;
  /**
   * Write `style.width`/`style.height` in CSS px. Default true. Pass false when CSS
   * already sizes the canvas (e.g. `width: 100%`) and only the backing store should change.
   */
  setStyle?: boolean;
}

/**
 * Sizes a canvas for crisp rendering on high-DPI screens and returns its 2D context
 * with the transform set to CSS pixels (`setTransform`, so repeated calls never compound).
 * The backing store is `round(css × dpr)` device pixels, at least 1, where
 * dpr = min(maxDpr, devicePixelRatio). The 4th argument is either the options bag or,
 * as before, a bare `maxDpr` number; with neither, the DPR is capped at 2 and the
 * inline px size is written. Reads `window`, so call it from an effect or a handler,
 * never during render. Throws when no 2D context is available.
 */
export function setupCanvas(
  canvas: HTMLCanvasElement,
  cssWidth: number,
  cssHeight: number,
  options: number | SetupCanvasOptions = 2,
): { ctx: CanvasRenderingContext2D; dpr: number } {
  const { maxDpr = 2, setStyle = true } = typeof options === "number" ? { maxDpr: options } : options;
  const dpr = Math.min(maxDpr, window.devicePixelRatio || 1);
  canvas.width = Math.max(1, Math.round(cssWidth * dpr));
  canvas.height = Math.max(1, Math.round(cssHeight * dpr));
  if (setStyle) {
    canvas.style.width = `${cssWidth}px`;
    canvas.style.height = `${cssHeight}px`;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas context unavailable");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, dpr };
}

/** Positive probes only: a failed one (e.g. too many live contexts) is tried again next call. */
const webglSupport = new Set<"webgl" | "webgl2">();

/**
 * True when a WebGL context can be created — check before mounting a 3D scene. `"webgl"` (the
 * default) accepts WebGL 2 or 1; `"webgl2"` requires WebGL 2. Probes a throwaway canvas and
 * releases its context at once (WEBGL_lose_context), so probing never counts against the
 * browser's live-context limit. Success is cached; failure is not. Client only: call it in an
 * effect or handler, never during render. `useLazyScene` and `kit/shader`'s `supportsWebGL2`
 * use this same probe. For a scene module, use `useLazyScene` (it probes for you, with
 * `requires`). Elsewhere probe where you decide to mount, e.g. in a handler; never call
 * setState synchronously in an effect body with the result (React Compiler lint).
 *
 *   const onPlay = () => (supportsWebGL("webgl2") ? startScene(canvasRef.current) : setStill(true));
 */
export function supportsWebGL(kind: "webgl" | "webgl2" = "webgl"): boolean {
  if (webglSupport.has(kind)) return true;
  let ok = false;
  try {
    const canvas = document.createElement("canvas");
    const gl = kind === "webgl2" ? canvas.getContext("webgl2") : (canvas.getContext("webgl2") ?? canvas.getContext("webgl"));
    ok = gl !== null && !gl.isContextLost();
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    ok = false;
  }
  if (ok) webglSupport.add(kind);
  return ok;
}
