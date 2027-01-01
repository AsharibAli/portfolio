"use client";

/**
 * Measured layout that survives late fonts and resizes.
 *
 * Measuring the DOM (heights to pack, positions to wire, lines to fit) has
 * three triggers that are easy to miss: the element resizing, the web fonts
 * settling, and a font that loads *later* (a second weight used only in a
 * drawer, a `preload: false` script face), which changes text metrics
 * without any resize of the outer box. `observeLayout` wires all of them,
 * coalesced to one `measure` per frame; `useMeasuredLayout` is the React form.
 *
 * Nothing here touches `window` or `document` at import time or during
 * render. On the server the functions return inert disposers and the hook
 * returns null.
 */
import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";

/* ── Fonts ───────────────────────────────────────────────────────────── */

/**
 * Calls `callback` once the document's web fonts have settled (at once,
 * asynchronously, when they already have) and again after every later font
 * load (`document.fonts` `loadingdone`), so text can be re-measured when a
 * face that loads late changes its metrics. Never calls it synchronously or
 * after the disposer runs. Without the CSS Font Loading API it calls it once.
 * It may fire more than once for one batch of loads, so keep `callback`
 * idempotent (a re-measure is).
 *
 * Client only: call it from an effect and return the disposer.
 *
 *   useEffect(() => onFontsReady(() => setLines(countLines(ref.current))), []);
 */
export function onFontsReady(callback: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  let disposed = false;
  let queued = false;
  // Coalesce calls that land in the same task (an event and the promise it resolves).
  const fire = () => {
    if (disposed || queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (!disposed) callback();
    });
  };

  if (!("fonts" in document) || !document.fonts) {
    fire();
    return () => {
      disposed = true;
    };
  }

  const fonts = document.fonts;
  // `ready` settles when the current batch finishes, which also fires `loadingdone`:
  // after that event, the promise would only repeat it.
  let loaded = false;
  const onLoadingDone = () => {
    loaded = true;
    fire();
  };
  const onReady = () => {
    if (!loaded) fire();
  };
  fonts.addEventListener("loadingdone", onLoadingDone);
  fonts.ready.then(onReady, onReady);
  return () => {
    disposed = true;
    fonts.removeEventListener("loadingdone", onLoadingDone);
  };
}

/* ── Observed measurement ────────────────────────────────────────────── */

export interface ObserveLayoutOptions {
  /** Re-measure once fonts settle and after every later font load (see `onFontsReady`). Default true. */
  fonts?: boolean;
  /**
   * Re-measure on `toggle` events inside the targets (`<details>`, popovers), for
   * measurements of inner boxes that move while the target's own size stays put. Default true.
   */
  toggles?: boolean;
  /**
   * Re-measure on window `resize`, for measurements relative to the viewport (positions,
   * `getBoundingClientRect`) that change without the targets resizing. Default false.
   */
  resize?: boolean;
}

/**
 * Runs `measure` at most once per animation frame: on the next frame (and
 * usually once more on the frame after, when the ResizeObserver delivers its
 * first report), then whenever any target resizes, after fonts settle or load
 * later, on `toggle` events inside the targets and, with `resize: true`, on
 * window resize. Triggers within one frame collapse into one call, made in
 * `requestAnimationFrame` before paint (so a hidden tab measures when it is
 * shown). `null` entries in `targets` are skipped. Returns a disposer that
 * cancels the pending frame and removes every observer and listener; no
 * `measure` runs after it.
 *
 * Client only: call it from an effect (or a callback ref) and return the
 * disposer. Write results to state with an equality check (see `sameLayout`)
 * so an unchanged layout doesn't re-render, and round what reaches markup.
 *
 *   useEffect(() => {
 *     const stage = stageRef.current;
 *     if (!stage) return;
 *     return observeLayout([stage, ...stage.querySelectorAll("[data-port]")], () => {
 *       const next = readPorts(stage);
 *       setPorts((previous) => (sameLayout(previous, next) ? previous : next));
 *     });
 *   }, []);
 */
export function observeLayout(
  targets: Element | readonly (Element | null | undefined)[],
  measure: () => void,
  { fonts = true, toggles = true, resize = false }: ObserveLayoutOptions = {},
): () => void {
  if (typeof window === "undefined" || typeof requestAnimationFrame !== "function") return () => {};

  const list = (Array.isArray(targets) ? targets : [targets]) as readonly (Element | null | undefined)[];
  const elements = list.filter((element): element is Element => element != null);

  let disposed = false;
  let frame = 0;
  const run = () => {
    frame = 0;
    if (!disposed) measure();
  };
  const schedule = () => {
    if (disposed || frame !== 0) return;
    frame = requestAnimationFrame(run);
  };

  let observer: ResizeObserver | null = null;
  if (typeof ResizeObserver === "function" && elements.length > 0) {
    observer = new ResizeObserver(schedule);
    for (const element of elements) observer.observe(element);
  }
  // `toggle` doesn't bubble; a capturing listener on the target still sees it.
  if (toggles) for (const element of elements) element.addEventListener("toggle", schedule, true);
  if (resize) window.addEventListener("resize", schedule);
  const stopFonts = fonts ? onFontsReady(schedule) : null;
  schedule();

  return () => {
    if (disposed) return;
    disposed = true;
    if (frame !== 0) cancelAnimationFrame(frame);
    frame = 0;
    observer?.disconnect();
    observer = null;
    if (toggles) for (const element of elements) element.removeEventListener("toggle", schedule, true);
    if (resize) window.removeEventListener("resize", schedule);
    stopFonts?.();
  };
}

/**
 * Structural equality for measured plain data: numbers, strings, booleans,
 * null and undefined, arrays and plain objects of them, nested. Numbers
 * compare with `Object.is` semantics except that `0` and `-0` are equal.
 * Anything else (Maps, DOMRects, functions) compares by identity, so map those
 * to plain objects first. Pure.
 *
 *   setBoxes((previous) => (sameLayout(previous, next) ? previous : next));
 */
export function sameLayout(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "number" && typeof b === "number") return Number.isNaN(a) && Number.isNaN(b);
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameLayout(a[i], b[i])) return false;
    return true;
  }
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(b, key) || !sameLayout(a[key], b[key])) return false;
  }
  return true;
}

function isPlainObject(value: object): value is Record<string, unknown> {
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/* ── React ───────────────────────────────────────────────────────────── */

export interface MeasuredLayoutOptions<T> extends ObserveLayoutOptions {
  /** Measure while true. Default true. Turning it off stops observing and keeps the last value. */
  enabled?: boolean;
  /**
   * CSS selector of descendants to observe as well (cards, ports, rows) when their
   * size can change without the element's own size changing. Read when observing
   * starts; change `watch` to pick up descendants rendered later.
   */
  include?: string;
  /**
   * Re-measure (and re-read `include`) whenever this value changes (`Object.is`):
   * pass the data or option the measurement depends on, e.g. the column count.
   */
  watch?: unknown;
  /** When two measurements count as the same (no re-render). Default `sameLayout`. */
  equals?: (previous: T, next: T) => boolean;
}

/**
 * `measure(element)` after mount, kept current through `observeLayout`
 * (resizes, late fonts, toggles, optionally window resize; at most once per
 * frame). Returns null on the server and on the first client render, so the
 * markup hydrates as rendered: render an estimate or a layout that doesn't
 * depend on it until the value arrives. A measurement equal to the last one
 * (see `equals`) doesn't re-render. `measure` always sees the latest props and
 * state; pass what it depends on as `watch` to re-measure when that changes.
 * Everything is released on unmount. Round numbers that reach markup.
 *
 * Requirements: the element must be mounted when the effect runs. For a
 * conditionally rendered target (`{open && <ul ref={listRef}>}`), pass
 * `enabled: open` (or `watch: open`) so observing starts once it exists;
 * otherwise the hook finds no element and returns null for good.
 *
 *   const heights = useMeasuredLayout(listRef, (list) =>
 *     [...list.children].map((card) => Math.round(card.getBoundingClientRect().height)),
 *     { include: ":scope > *", watch: cards.length },
 *   );
 *   const starts = heights ? partitionOrdered(heights, 3, { gap: 16 }) : estimatedStarts;
 */
export function useMeasuredLayout<E extends Element, T>(
  ref: RefObject<E | null>,
  measure: (element: E) => T,
  options: MeasuredLayoutOptions<T> = {},
): T | null {
  const { enabled = true, include, watch, equals, fonts = true, toggles = true, resize = false } = options;
  const [value, setValue] = useState<T | null>(null);
  const lastRef = useRef<{ value: T } | null>(null);
  const read = useEffectEvent((element: E) => measure(element));
  const same = useEffectEvent((previous: T, next: T) => (equals ?? sameLayout)(previous, next));

  useEffect(() => {
    if (!enabled) return;
    const element = ref.current;
    if (!element) return;
    const targets: Element[] = [element];
    if (include) element.querySelectorAll(include).forEach((node) => targets.push(node));
    return observeLayout(
      targets,
      () => {
        const next = read(element);
        const last = lastRef.current;
        if (last && same(last.value, next)) return;
        lastRef.current = { value: next };
        setValue(() => next);
      },
      { fonts, toggles, resize },
    );
  }, [ref, enabled, include, watch, fonts, toggles, resize]);

  return value;
}
