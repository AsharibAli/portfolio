"use client";

/**
 * Lazy mounting for heavy scene modules (three.js or raw WebGL).
 *
 * `useLazyScene` replaces the effect every WebGL folder used to hand-write:
 * dynamic `import("./scene")` → cancelled check → `supportsWebGL()` → `try { mount }`
 * → import rejection → status state → `dispose()` on cleanup, plus the two parts most
 * copies forgot: waiting until the stage nears the viewport, and GPU context loss.
 *
 * Nothing here touches `window` or `document` at import time or during render.
 */
import { useCallback, useEffect, useEffectEvent, useMemo, useState, type RefObject } from "react";
import { supportsWebGL } from "./utils";

/* ── Types ───────────────────────────────────────────────────────────── */

/**
 * - `"idle"`: nothing requested yet. The server, the hydration render, a target that hasn't
 *   neared the viewport, and `enabled: false` all read "idle".
 * - `"loading"`: the chunk is downloading or an async `mount` is still running.
 * - `"ready"`: mounted; `handle` is set.
 * - `"failed"`: see `reason`. `retry()` starts over.
 * - `"unsupported"`: the WebGL probe failed, so the chunk was never downloaded.
 */
export type LazySceneStatus = "idle" | "loading" | "ready" | "failed" | "unsupported";

/**
 * Why a scene is `"failed"`: the chunk rejected twice (`"import"`), `mount` threw or rejected
 * (`"mount"`), or the GPU context was lost and has not come back (`"context-lost"`).
 */
export type LazySceneFailure = "import" | "mount" | "context-lost";

/** What `mount` returns (or resolves to). `dispose()` must free everything the mount started. */
export interface LazySceneHandle {
  dispose(): void;
}

/** Passed to `mount` for this one mount. */
export interface LazySceneContext {
  /**
   * Aborted when the hook releases this mount (unmount, `enabled: false`, context loss,
   * `retry()`), just before `dispose()`. Hand it to `fetch` or `addEventListener` in an async mount.
   */
  readonly signal: AbortSignal;
  /**
   * Reports a loss the hook can't see as a DOM event, e.g. a WebGPU `device.lost` or a canvas
   * outside the target element. Same effect as a `webglcontextlost` inside the target. Idempotent;
   * ignored once this mount has been released.
   */
  lost(): void;
}

export interface LazySceneOptions {
  /**
   * False mounts nothing (status `"idle"`, the chunk isn't downloaded) and disposes a mounted scene.
   * Default true. Pass `!reduced` to show the still fallback under reduced motion.
   */
  enabled?: boolean;
  /**
   * How close to the viewport the target must come before the chunk loads, as an
   * IntersectionObserver `rootMargin`. Default `"50%"` (half a viewport on every side).
   */
  rootMargin?: string;
  /**
   * The capability probed before downloading: `"webgl"` (WebGL 2 or 1, the default, right for
   * three.js), `"webgl2"` (required by a `createShaderStage` scene from `kit/shader`, which can't
   * run on WebGL 1), or `"none"` for a scene that checks for itself (a 2D canvas, WebGPU with its
   * own fallback).
   */
  requires?: "webgl" | "webgl2" | "none";
  /** Wait before the single retry of a rejected `load()`, in ms. Default 1000. */
  retryDelayMs?: number;
}

/**
 * Discriminated union over the scene lifecycle:
 * - Checking `scene.status === "ready"` narrows `scene.handle` to non-null `H`.
 * - Checking `scene.status === "failed"` narrows `scene.reason` to `LazySceneFailure`.
 * - Every variant exposes the same 4 properties (`status`, `handle`, `reason`, `retry`),
 *   keeping destructured call sites backward compatible while making impossible states
 *   (e.g. `status: "ready"` with `handle: null`) unrepresentable at compile time.
 */
export type LazySceneState<H> =
  | { readonly status: "idle"; readonly handle: null; readonly reason: null }
  | { readonly status: "loading"; readonly handle: null; readonly reason: null }
  | { readonly status: "ready"; readonly handle: H; readonly reason: null }
  | { readonly status: "failed"; readonly handle: null; readonly reason: LazySceneFailure }
  | { readonly status: "unsupported"; readonly handle: null; readonly reason: null };

export type LazyScene<H> = LazySceneState<H> & {
  /** From `"failed"` or `"unsupported"`: start over (probe, import, mount). A no-op in other statuses. */
  readonly retry: () => void;
};

/* ── Hook ────────────────────────────────────────────────────────────── */

const IDLE: LazySceneState<never> = { status: "idle", handle: null, reason: null };

/**
 * Mounts a heavy scene module on `ref`'s element once it nears the viewport, after hydration,
 * and keeps it mounted until unmount (scrolling away doesn't unmount; the kit's loops already
 * pause off-screen). The three-way split it expects:
 *
 * - `load` is `() => import("./scene")` with a **literal path**, so the bundler puts three (or
 *   the shaders) in their own chunk that never reaches first-load JS.
 * - `mount(module, target, ctx)` builds the scene and returns `{ dispose() }` (or a promise of
 *   it). `target` is `ref.current`; a canvas ref gives a canvas. It runs as an effect event, so
 *   it reads the latest props and state, and need not be memoized.
 * - The page always renders the target plus a still fallback for every status but `"ready"`,
 *   and keeps the DOM equivalent of the scene (list, table, labels) in the page regardless.
 *
 * Guarantees:
 * - Server and hydration render `"idle"` with `handle: null`; nothing loads before mount.
 * - WebGL is probed first (once per page load when it succeeds), so a browser without it gets
 *   `"unsupported"` and never downloads the chunk.
 * - A rejected `load()` is retried once after `retryDelayMs`, then `"failed"` / `"import"`.
 *   A throwing or rejecting `mount` is `"failed"` / `"mount"` (no automatic retry).
 * - Context loss needs no wiring: every `webglcontextlost` on the target or any canvas inside it
 *   (captured) is `preventDefault()`ed so the browser may restore it; after the scene's own
 *   listeners run, the handle is disposed and the status becomes `"failed"` / `"context-lost"`.
 *   On `webglcontextrestored` the scene is mounted again from the cached module (a fresh
 *   `mount` call, which also suits raw WebGL scenes that can't rebuild in place).
 * - Disposes on unmount (a navigator hop), on `enabled` turning false and on `retry()`; an
 *   import or async mount that settles afterwards is dropped (or disposed at once). Clears its
 *   observer, listeners and timers.
 *
 * Requirements: render the target unconditionally (a target that is null when the effect runs,
 * or stays `display: none`, keeps the scene idle, which is how a phone layout that hides the
 * stage skips the download). `dispose()` must not force context loss on a canvas that stays
 * mounted; `createThreeStage` already gets this right.
 *
 * Reduced motion: either `enabled: !reduced` (show the still fallback, never download), or
 * keep it enabled and have the scene render one frame (a stage tick that returns false).
 *
 * Alternative: when the whole scene is a React component, `next/dynamic(() => import("./Scene"),
 * { ssr: false, loading: () => <Still /> })` also keeps it out of first-load JS, but loads at
 * once and leaves visibility, WebGL checks and context loss to you.
 *
 * @example
 * // Stage.tsx ("use client")
 * const canvasRef = useRef<HTMLCanvasElement>(null);
 * const motion = useMotionControl();
 * const { status, handle } = useLazyScene(
 *   canvasRef,
 *   () => import("./scene"),
 *   ({ mountScene }, canvas) => mountScene(canvas, { still: motion.still }),
 *   { enabled: !motion.reduced },
 * );
 * useEffect(() => {
 *   handle?.setStill(motion.still); // re-runs for each new handle (remount after a context restore)
 * }, [handle, motion.still]);
 * return (
 *   <div className={styles.stage} data-scene={status}>
 *     <canvas ref={canvasRef} className={styles.canvas} aria-hidden="true" />
 *     {status !== "ready" && <Still />}
 *   </div>
 * );
 *
 * // scene.ts (loaded only through the import above)
 * import { createThreeStage, disposeObject3D } from "@/portfolios/kit/three";
 * export function mountScene(canvas: HTMLCanvasElement, options: { still: boolean }) {
 *   const stage = createThreeStage(canvas, { onResize: … });
 *   …
 *   return { setStill(still: boolean) { … }, dispose() { disposeObject3D(scene); stage.dispose(); } };
 * }
 */
export function useLazyScene<M, H extends LazySceneHandle, T extends HTMLElement = HTMLElement>(
  ref: RefObject<T | null>,
  load: () => Promise<M>,
  mount: (module: M, target: T, ctx: LazySceneContext) => H | Promise<H>,
  { enabled = true, rootMargin = "50%", requires = "webgl", retryDelayMs = 1000 }: LazySceneOptions = {},
): LazyScene<H> {
  const [state, setState] = useState<LazySceneState<H>>(IDLE);
  const [attempt, setAttempt] = useState(0);
  const onLoad = useEffectEvent(load);
  const onMount = useEffectEvent(mount);

  useEffect(() => {
    if (!enabled) return;
    const target = ref.current;
    if (!target) return;

    let cancelled = false;
    let loaded: { module: M } | null = null;
    let current: AbortController | null = null; // the live (or pending) mount
    let handle: H | null = null;
    let lost = false;
    let restorePending = false;
    let observer: IntersectionObserver | null = null;
    const timers = new Set<ReturnType<typeof setTimeout>>();

    const later = (run: () => void, delayMs: number) => {
      const id = setTimeout(() => {
        timers.delete(id);
        if (!cancelled) run();
      }, delayMs);
      timers.add(id);
    };
    const publish = (next: LazySceneState<H>) => {
      if (!cancelled) setState(next);
    };

    const release = () => {
      const controller = current;
      const mounted = handle;
      current = null;
      handle = null;
      lost = false;
      controller?.abort();
      mounted?.dispose();
    };
    const fail = (reason: LazySceneFailure) => {
      publish({ status: "failed", handle: null, reason }); // first, so a throwing dispose() can't leave a stale "ready"
      release();
    };

    const reportLost = () => {
      if (lost || !current) return;
      lost = true;
      // A task, not a microtask: the canvas's own listeners (the stage's onContextLost) run first.
      later(() => {
        if (lost) fail("context-lost");
      }, 0);
    };
    const reportRestored = () => {
      if (!loaded || restorePending) return;
      restorePending = true;
      later(() => {
        restorePending = false;
        mountNow();
      }, 0);
    };

    const mountNow = () => {
      if (!loaded) return;
      release();
      const controller = new AbortController();
      current = controller;
      const ctx: LazySceneContext = {
        signal: controller.signal,
        lost: () => {
          if (current === controller) reportLost();
        },
      };
      const settle = (mounted: H) => {
        if (current !== controller) {
          mounted.dispose();
          return;
        }
        handle = mounted;
        publish({ status: "ready", handle: mounted, reason: null });
      };
      const reject = () => {
        if (current === controller) fail("mount");
      };
      let result: H | Promise<H>;
      try {
        result = onMount(loaded.module, target, ctx);
      } catch {
        reject();
        return;
      }
      if (result instanceof Promise) {
        publish({ status: "loading", handle: null, reason: null });
        result.then(settle, reject);
      } else {
        settle(result);
      }
    };

    const fetchModule = (tries: number) => {
      Promise.resolve()
        .then(() => onLoad())
        .then(
          (module) => {
            if (cancelled) return;
            loaded = { module };
            mountNow();
          },
          () => {
            if (cancelled) return;
            if (tries < 2) later(() => fetchModule(tries + 1), retryDelayMs);
            else publish({ status: "failed", handle: null, reason: "import" });
          },
        );
    };

    const start = () => {
      if (requires !== "none" && !supportsWebGL(requires)) {
        publish({ status: "unsupported", handle: null, reason: null });
        return;
      }
      publish({ status: "loading", handle: null, reason: null });
      fetchModule(1);
    };

    const onLostEvent = (event: Event) => {
      if (!current) return;
      event.preventDefault(); // lets the browser restore the context
      reportLost();
    };
    const onRestoredEvent = () => reportRestored();
    target.addEventListener("webglcontextlost", onLostEvent, true);
    target.addEventListener("webglcontextrestored", onRestoredEvent, true);

    if (typeof IntersectionObserver === "undefined") {
      later(start, 0);
    } else {
      const io = new IntersectionObserver(
        (entries) => {
          if (!entries.some((entry) => entry.isIntersecting)) return;
          io.disconnect();
          observer = null;
          start();
        },
        { rootMargin },
      );
      observer = io;
      io.observe(target);
    }

    return () => {
      cancelled = true;
      observer?.disconnect();
      for (const id of timers) clearTimeout(id);
      timers.clear();
      target.removeEventListener("webglcontextlost", onLostEvent, true);
      target.removeEventListener("webglcontextrestored", onRestoredEvent, true);
      setState(IDLE);
      release();
    };
  }, [ref, enabled, rootMargin, requires, retryDelayMs, attempt]);

  const view: LazySceneState<H> = enabled ? state : IDLE;
  const settled = view.status === "failed" || view.status === "unsupported";
  const retry = useCallback(() => {
    if (settled) setAttempt((count) => count + 1);
  }, [settled]);

  return useMemo<LazyScene<H>>(() => ({ ...view, retry }), [view, retry]);
}
