"use client";

/**
 * Frame loops and canvas sizing for animated portfolios.
 *
 * Nothing here touches `window` or `document` at import time. `createFrameLoop`
 * and `observeCanvas` are framework-free (call them from an effect, an event
 * handler or an engine class); `useFrameLoop` is the React wrapper.
 */
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, type RefObject } from "react";

/* ── Frame loop ──────────────────────────────────────────────────────── */

/**
 * Called once per animation frame. `time` is the rAF timestamp (ms, same clock
 * as `performance.now()`); `deltaMs` is the time since the previous tick,
 * clamped to `0 … maxDeltaMs`. Return `false` to sleep until `wake()`.
 */
export type FrameTick = (time: number, deltaMs: number) => boolean | void;

export interface FrameLoopOptions {
  /** Pause while this element is off-screen (IntersectionObserver). Assumed on-screen until the first report. */
  target?: Element | null;
  /** Pause while the tab is hidden. Default true. */
  pauseWhenHidden?: boolean;
  /** Upper bound for the delta passed to `tick`, in ms. Default 64. */
  maxDeltaMs?: number;
}

export interface FrameLoop {
  /** Run (again). Also ends a sleep. Safe to call repeatedly. */
  start(): void;
  /** Stop until the next `start()`. */
  stop(): void;
  /** End a sleep (after `tick` returned false), e.g. on input. No-op while stopped. */
  wake(): void;
  /** Stop for good and release the observer and listener. Later calls are no-ops. */
  destroy(): void;
  /** True while a frame is scheduled or `tick` is executing. */
  readonly running: boolean;
}

/**
 * A `requestAnimationFrame` loop for engines and classes. Created stopped; call
 * `start()`.
 *
 * - Pauses while `target` is off-screen and while the tab is hidden, and the
 *   first frame after any pause (stop, sleep, off-screen, hidden tab) gets a
 *   delta of about one frame, never the time spent paused.
 * - `tick` returning `false` puts the loop to sleep (a settled simulation)
 *   until `wake()` or `start()`.
 * - A `tick` that throws halts the loop until the next `start()` or `wake()`
 *   (the error propagates; a visible tab or the target coming back on screen
 *   doesn't restart it).
 * - `destroy()` cancels the frame, disconnects the observer and removes the
 *   `visibilitychange` listener.
 *
 * Client only: call it from an effect or handler, never during render. On the
 * server (no `document`) it returns an inert loop.
 */
export function createFrameLoop(tick: FrameTick, options: FrameLoopOptions = {}): FrameLoop {
  const { target = null, pauseWhenHidden = true, maxDeltaMs = 64 } = options;
  const maxDelta = Number.isNaN(maxDeltaMs) ? 64 : Math.max(0, maxDeltaMs);
  const hasDom = typeof document !== "undefined" && typeof requestAnimationFrame === "function";

  let callback: FrameTick | null = tick;
  let wanted = false;
  let sleeping = false;
  let destroyed = !hasDom;
  let onScreen = true;
  let tabHidden = hasDom && pauseWhenHidden && document.hidden;
  let frame = 0;
  let last = 0;
  let ticking = false;

  const canRun = () => !destroyed && wanted && !sleeping && onScreen && !tabHidden;

  const halt = () => {
    if (frame !== 0) cancelAnimationFrame(frame);
    frame = 0;
  };

  const onFrame = (time: number) => {
    frame = 0;
    const delta = Math.min(maxDelta, Math.max(0, time - last));
    last = time;
    let result: boolean | void = undefined;
    ticking = true;
    try {
      result = callback?.(time, delta);
    } catch (error) {
      // Halt like a sleep, so only start() or wake() runs the tick again (not a tab or scroll resume).
      sleeping = true;
      throw error;
    } finally {
      ticking = false;
    }
    if (result === false) {
      sleeping = true;
      return;
    }
    if (canRun()) frame = requestAnimationFrame(onFrame);
  };

  // Resuming resets the clock so the first delta is one frame, not the pause.
  // Inside `tick`, the code after it decides whether to continue.
  const resume = () => {
    if (ticking || frame !== 0 || !canRun()) return;
    last = performance.now();
    frame = requestAnimationFrame(onFrame);
  };

  let observer: IntersectionObserver | null = null;
  if (!destroyed && target && typeof IntersectionObserver === "function") {
    observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (!entry) return;
      onScreen = entry.isIntersecting;
      if (onScreen) resume();
      else halt();
    });
    observer.observe(target);
  }

  const onVisibility = () => {
    tabHidden = document.hidden;
    if (tabHidden) halt();
    else resume();
  };
  const listening = !destroyed && pauseWhenHidden;
  if (listening) document.addEventListener("visibilitychange", onVisibility);

  return {
    start() {
      if (destroyed) return;
      wanted = true;
      sleeping = false;
      resume();
    },
    stop() {
      wanted = false;
      halt();
    },
    wake() {
      if (destroyed) return;
      sleeping = false;
      resume();
    },
    destroy() {
      if (destroyed && callback === null) return;
      destroyed = true;
      wanted = false;
      halt();
      observer?.disconnect();
      observer = null;
      if (listening) document.removeEventListener("visibilitychange", onVisibility);
      callback = null;
    },
    get running() {
      return frame !== 0 || ticking;
    },
  };
}

export interface UseFrameLoopOptions {
  /** Run while true. Pass `!reduced && !paused`. */
  active: boolean;
  /** Pause while this element is off-screen. Read when the loop starts, so it must be mounted by then. */
  target?: RefObject<Element | null>;
  /** Pause while the tab is hidden. Default true. */
  pauseWhenHidden?: boolean;
  /** Upper bound for the delta passed to `tick`, in ms. Default 64. */
  maxDeltaMs?: number;
}

/**
 * Runs `tick(time, deltaMs)` every frame while `active`, through
 * `createFrameLoop` (pauses off-screen and in hidden tabs, clamps delta,
 * sleeps when `tick` returns false). `tick` always sees the latest props and
 * state without restarting the loop. Stops and releases everything on unmount
 * or when `active` turns false. Nothing runs during SSR or hydration.
 *
 * Reduced motion: pass `active: false` and draw one still frame yourself (in an
 * effect), because only you know what the end state looks like.
 *
 * Returns a stable `{ wake }` that ends a sleep, e.g. from a pointer handler.
 */
export function useFrameLoop(
  tick: FrameTick,
  { active, target, pauseWhenHidden = true, maxDeltaMs = 64 }: UseFrameLoopOptions,
): { wake: () => void } {
  const onTick = useEffectEvent(tick);
  const loopRef = useRef<FrameLoop | null>(null);

  useEffect(() => {
    if (!active) return;
    const loop = createFrameLoop((time, deltaMs) => onTick(time, deltaMs), {
      target: target?.current ?? null,
      pauseWhenHidden,
      maxDeltaMs,
    });
    loopRef.current = loop;
    loop.start();
    return () => {
      loop.destroy();
      if (loopRef.current === loop) loopRef.current = null;
    };
  }, [active, target, pauseWhenHidden, maxDeltaMs]);

  const wake = useCallback(() => loopRef.current?.wake(), []);
  return useMemo(() => ({ wake }), [wake]);
}

/* ── Canvas sizing ───────────────────────────────────────────────────── */

/** A canvas box: `width`/`height` in CSS px (may be fractional), `dpr` the capped device pixel ratio used. */
export interface CanvasSize {
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
}

export interface ObserveCanvasOptions {
  /** Upper bound for `devicePixelRatio`. Default 2 (pass 1.5 for heavy WebGL). */
  maxDpr?: number;
  /**
   * Element whose content box sizes the canvas. Default: the canvas itself, which
   * then needs a definite CSS size (e.g. `display: block; width: 100%; height: 100%`),
   * or its backing store feeds back into its layout and it grows. With another
   * element, the canvas's inline `width`/`height` are set to match that box.
   */
  sizeFrom?: Element;
  /**
   * Write the canvas's backing store (and inline size, see `sizeFrom`). Default true.
   * Pass false when a renderer does it itself (three's `setSize`) and only report sizes.
   */
  resizeCanvas?: boolean;
}

/**
 * Keeps a canvas's backing store at its CSS size × capped DPR, via a
 * ResizeObserver plus a `resolution` media query (DPR changes on zoom or moving
 * the window to another screen). Calls `onResize` after each change, including
 * the first observation, which arrives before the next paint (never
 * synchronously). Resizing clears the canvas, so redraw in `onResize`; for 2D,
 * `ctx.setTransform(dpr, 0, 0, dpr, 0, 0)` there too. Zero-size boxes
 * (`display: none`) are skipped. Returns a disposer that disconnects
 * everything; no callback fires after it.
 *
 * Client only: call it from an effect.
 */
export function observeCanvas(
  canvas: HTMLCanvasElement,
  onResize: (size: CanvasSize) => void,
  { maxDpr = 2, sizeFrom = canvas, resizeCanvas = true }: ObserveCanvasOptions = {},
): () => void {
  if (typeof ResizeObserver !== "function") return () => {};

  let disposed = false;
  let box: { width: number; height: number } | null = null;
  let last: CanvasSize | null = null;

  const apply = () => {
    if (disposed || !box || box.width <= 0 || box.height <= 0) return;
    const capped = Math.min(maxDpr, window.devicePixelRatio || 1);
    const dpr = capped > 0 ? capped : 1;
    const { width, height } = box;
    if (last && last.width === width && last.height === height && last.dpr === dpr) return;
    last = { width, height, dpr };
    if (resizeCanvas) {
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      if (sizeFrom !== canvas) {
        canvas.style.width = `${width}px`;
        canvas.style.height = `${height}px`;
      }
    }
    onResize(last);
  };

  const observer = new ResizeObserver((entries) => {
    const entry = entries[entries.length - 1];
    if (!entry) return;
    box = { width: entry.contentRect.width, height: entry.contentRect.height };
    apply();
  });
  observer.observe(sizeFrom);

  let media: MediaQueryList | null = null;
  const onDprChange = () => {
    watchDpr();
    apply();
  };
  const watchDpr = () => {
    media?.removeEventListener("change", onDprChange);
    media = null;
    if (disposed || typeof window.matchMedia !== "function") return;
    media = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    media.addEventListener("change", onDprChange);
  };
  watchDpr();

  return () => {
    if (disposed) return;
    disposed = true;
    observer.disconnect();
    media?.removeEventListener("change", onDprChange);
    media = null;
  };
}
