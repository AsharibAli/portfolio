/**
 * three.js lifecycle helpers: a renderer stage, a scene-graph disposer and `projectToScreen`
 * (world point → rounded CSS px for DOM labels and hotspots over the canvas).
 *
 * A separate entry on purpose: this file is NOT re-exported from
 * `@/portfolios/kit`, and must only be imported from a scene module that is
 * itself loaded with a dynamic `import()` after hydration, so `three` stays out
 * of first-load JS. Mount that module with `useLazyScene` from the kit (it
 * waits for the viewport, probes WebGL, retries a failed chunk once, and
 * disposes and remounts across context loss):
 *
 *   // Stage.tsx ("use client")
 *   const { status, handle } = useLazyScene(canvasRef, () => import("./scene"),
 *     ({ mountScene }, canvas) => mountScene(canvas, { still: motion.still }));
 *
 *   // scene.ts
 *   import { createThreeStage, disposeObject3D } from "@/portfolios/kit/three";
 *   export function mountScene(canvas: HTMLCanvasElement, options: { still: boolean }) {
 *     const stage = createThreeStage(canvas, { onResize: … });
 *     …
 *     return { dispose() { disposeObject3D(scene); stage.dispose(); } };
 *   }
 */
import {
  BufferGeometry,
  Material,
  Scene,
  ShaderMaterial,
  SkinnedMesh,
  Texture,
  WebGLRenderer,
  WebGPUCoordinateSystem,
  type Camera,
  type Object3D,
  type Skeleton,
} from "three";

import { round } from "./geometry";
import { createFrameLoop, observeCanvas, type CanvasSize, type FrameTick } from "./loop";

/* ── Stage ───────────────────────────────────────────────────────────── */

export interface ThreeStageOptions {
  /** Upper bound for `devicePixelRatio`. Default 1.5. */
  maxDpr?: number;
  /** Transparent canvas. Default false (three's default). */
  alpha?: boolean;
  /** MSAA. Default true. */
  antialias?: boolean;
  /** GPU hint. Default three's ("default"); "high-performance" wakes discrete GPUs and costs battery. */
  powerPreference?: WebGLPowerPreference;
  /**
   * Element whose content box sizes the canvas. Default: the canvas itself, which
   * needs a definite CSS size (e.g. `position: absolute; inset: 0; width: 100%; height: 100%`).
   * With another element, the canvas's inline `width`/`height` are set to match it.
   */
  sizeFrom?: Element;
  /** Pause the loop while the tab is hidden. Default true. */
  pauseWhenHidden?: boolean;
  /** Upper bound for the loop's delta, in ms. Default 64. */
  maxDeltaMs?: number;
  /** After every size or DPR change (and the first observation): update camera aspect here. */
  onResize?: (size: CanvasSize) => void;
  /**
   * The GPU dropped the context. The loop is paused; show a fallback or wait for a restore.
   * Under `useLazyScene` this is optional: the hook sees the event itself, after this callback.
   */
  onContextLost?: () => void;
  /**
   * The context came back; three re-uploads resources lazily. The loop resumes if one is set.
   * Not reached under `useLazyScene` with the canvas inside the hook's target: the hook disposes
   * the stage on loss and mounts a fresh scene on restore.
   */
  onContextRestored?: () => void;
}

export interface ThreeStage {
  readonly renderer: WebGLRenderer;
  readonly canvas: HTMLCanvasElement;
  /** Current CSS size and capped DPR. Measured synchronously at creation, then kept current. */
  readonly size: CanvasSize;
  /**
   * True between a `webglcontextlost` and the matching `webglcontextrestored` (the loop is held
   * meanwhile: `setLoop` only records the tick and `wake` does nothing). Under `useLazyScene` the
   * hook disposes the stage on loss and mounts a fresh scene on restore, so a scene rarely needs
   * this; it helps a scene that reports its own state or skips work while the GPU is gone.
   */
  readonly contextLost: boolean;
  /**
   * Sets the per-frame callback (render inside it) or `null` to stop. Runs through
   * `createFrameLoop`: pauses while the canvas is off-screen or the tab is hidden,
   * clamps delta, and sleeps when the tick returns false. A sleeping loop is woken
   * after every resize and context restore, because resizing clears the canvas.
   */
  setLoop(tick: FrameTick | null): void;
  /** Ends a sleep, e.g. after input or a state change that needs a redraw. */
  wake(): void;
  /**
   * Stops the loop, disconnects observers and listeners and calls `renderer.dispose()`.
   * Idempotent. Free the scene graph first with `disposeObject3D`. The canvas element is left
   * in place. Context loss is forced (`renderer.forceContextLoss()`) only once the canvas has
   * left the page (checked now and again after a microtask, which covers React removing it in
   * the same commit) and no newer stage was created on it. So an unmounted canvas frees its
   * GPU context at once, while a canvas that stays mounted (StrictMode's effect replay, an
   * effect re-run on a dependency change) can host a new `createThreeStage`.
   */
  dispose(): void;
}

/** The latest stage created on each canvas, so an older stage's dispose can't kill its context. */
const canvasOwners = new WeakMap<HTMLCanvasElement, object>();

/**
 * Creates a `WebGLRenderer` on `canvas` with a capped DPR, ResizeObserver sizing
 * (`setSize(w, h, false)`), a pausing frame loop and context-loss handling.
 * Throws if WebGL is unavailable (nothing is left behind): check
 * `supportsWebGL()` and wrap the call in try/catch.
 *
 * Reduced motion: set a tick that renders once and returns `false`. It draws a
 * still frame, sleeps, and redraws only after a resize or context restore.
 *
 * Safe to call again on the same canvas after `dispose()` while the canvas is
 * still mounted (StrictMode replays a synchronous
 * `useEffect(() => { const s = createThreeStage(canvas); return () => s.dispose(); }, [])`).
 *
 * Client only: call it from an effect or a dynamically imported scene module.
 */
export function createThreeStage(canvas: HTMLCanvasElement, options: ThreeStageOptions = {}): ThreeStage {
  const {
    maxDpr = 1.5,
    alpha = false,
    antialias = true,
    powerPreference,
    sizeFrom = canvas,
    pauseWhenHidden = true,
    maxDeltaMs = 64,
    onResize,
    onContextLost,
    onContextRestored,
  } = options;

  const renderer = new WebGLRenderer({ canvas, alpha, antialias, powerPreference });
  const owner = {};
  canvasOwners.set(canvas, owner);
  const updateStyle = sizeFrom !== canvas;
  const cappedDpr = () => {
    const dpr = Math.min(maxDpr, window.devicePixelRatio || 1);
    return dpr > 0 ? dpr : 1;
  };

  let size: CanvasSize = {
    width: Math.max(1, sizeFrom.clientWidth),
    height: Math.max(1, sizeFrom.clientHeight),
    dpr: cappedDpr(),
  };
  renderer.setPixelRatio(size.dpr);
  renderer.setSize(size.width, size.height, updateStyle);

  let current: FrameTick | null = null;
  let contextLost = false;
  let disposed = false;

  const loop = createFrameLoop((time, deltaMs) => (current ? current(time, deltaMs) : false), {
    target: canvas,
    pauseWhenHidden,
    maxDeltaMs,
  });

  const stopObserving = observeCanvas(
    canvas,
    (next) => {
      size = next;
      if (renderer.getPixelRatio() !== next.dpr) renderer.setPixelRatio(next.dpr);
      renderer.setSize(next.width, next.height, updateStyle);
      onResize?.(next);
      loop.wake();
    },
    { maxDpr, sizeFrom, resizeCanvas: false },
  );

  const handleLost = (event: Event) => {
    event.preventDefault(); // allows the browser to restore the context
    contextLost = true;
    loop.stop();
    onContextLost?.();
  };
  const handleRestored = () => {
    contextLost = false;
    if (current) loop.start();
    onContextRestored?.();
  };
  canvas.addEventListener("webglcontextlost", handleLost);
  canvas.addEventListener("webglcontextrestored", handleRestored);

  return {
    renderer,
    canvas,
    get size() {
      return size;
    },
    get contextLost() {
      return contextLost;
    },
    setLoop(tick) {
      if (disposed) return;
      current = tick;
      if (tick && !contextLost) loop.start();
      else loop.stop();
    },
    wake() {
      if (!disposed && !contextLost) loop.wake();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      current = null;
      loop.destroy();
      stopObserving();
      canvas.removeEventListener("webglcontextlost", handleLost);
      canvas.removeEventListener("webglcontextrestored", handleRestored);
      renderer.dispose();
      const loseContext = () => {
        if (canvasOwners.get(canvas) !== owner || canvas.isConnected) return;
        canvasOwners.delete(canvas);
        renderer.forceContextLoss();
      };
      if (canvas.isConnected) queueMicrotask(loseContext);
      else loseContext();
    },
  };
}

/* ── Disposal ────────────────────────────────────────────────────────── */

function collectTextures(value: unknown, into: Set<Texture>): void {
  if (value instanceof Texture) into.add(value);
  else if (Array.isArray(value)) for (const item of value) if (item instanceof Texture) into.add(item);
}

/**
 * Frees the GPU resources of `root` and everything under it: every object's own
 * `dispose()` (InstancedMesh/BatchedMesh buffers, light shadow maps, helpers),
 * skeletons of skinned meshes (bone textures), geometries, materials, and every
 * texture a material holds (all map slots plus ShaderMaterial uniforms). For a
 * `Scene` it also frees a texture `background`/`environment` and the
 * `overrideMaterial`. Shared resources are disposed once; anything still used
 * outside `root` re-uploads on its next render, so only call this on what you
 * own. Does not detach `root` from its parent.
 */
export function disposeObject3D(root: Object3D): void {
  const objects: Object3D[] = [];
  const skeletons = new Set<Skeleton>();
  const geometries = new Set<BufferGeometry>();
  const materials = new Set<Material>();
  const textures = new Set<Texture>();

  const addMaterial = (value: unknown) => {
    const list: unknown[] = Array.isArray(value) ? value : [value];
    for (const material of list) if (material instanceof Material) materials.add(material);
  };

  root.traverse((object) => {
    objects.push(object);
    if (object instanceof SkinnedMesh) {
      // Typed as always set, but undefined at runtime until bind().
      const skeleton: Skeleton | undefined = object.skeleton;
      if (skeleton) skeletons.add(skeleton);
    }
    if ("geometry" in object && object.geometry instanceof BufferGeometry) geometries.add(object.geometry);
    if ("material" in object) addMaterial(object.material);
  });

  if (root instanceof Scene) {
    collectTextures(root.background, textures);
    collectTextures(root.environment, textures);
    addMaterial(root.overrideMaterial);
  }

  for (const material of materials) {
    for (const value of Object.values(material)) collectTextures(value, textures);
    if (material instanceof ShaderMaterial) {
      for (const uniform of Object.values(material.uniforms)) collectTextures(uniform.value, textures);
    }
  }

  for (const object of objects) object.dispose();
  for (const skeleton of skeletons) skeleton.dispose();
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
  for (const texture of textures) texture.dispose();
}

/* ── Projection ──────────────────────────────────────────────────────── */

/** Where a world point lands on the canvas. */
export interface ScreenProjection {
  /** CSS px from the viewport's left / top edge, rounded (2 decimals by default). Always finite. */
  x: number;
  y: number;
  /**
   * Position in the depth range, 0 at the near plane and 1 at the far plane (whatever the
   * camera's depth convention), 4 decimals. Outside [0, 1] when `inFront` is false.
   */
  depth: number;
  /** Straight-line distance from the camera, world units, 3 decimals. */
  distance: number;
  /** In front of the camera and between its near and far planes. */
  inFront: boolean;
  /** `inFront` and within the viewport (grown by `margin`): show the label. */
  inView: boolean;
}

/** Options of `projectToScreen`. */
export interface ProjectToScreenOptions {
  /** CSS px the viewport is grown by for `inView` (keep labels near the edge alive). Default 0. */
  margin?: number;
  /** Decimals of `x` and `y`. Default 2. */
  digits?: number;
}

const SCREEN_LIMIT = 1e6;

/**
 * Projects a world-space point through `camera` onto a viewport of `width` × `height` CSS px
 * (`stage.size` fits) for DOM labels and hotspots over a three.js scene: CSS px from the top-left
 * corner, rounded, plus whether the point is in front of the camera (between its near and far
 * planes) and inside the view. Perspective and orthographic cameras, the WebGL and WebGPU depth
 * conventions and reversed depth all work. A point behind the camera still gets finite (mirrored,
 * clamped to ±1e6) coordinates but `inFront: false`: hide its label.
 *
 * Reads `camera.matrixWorldInverse` and `camera.projectionMatrix` as they are, allocating nothing
 * but the result: project after `renderer.render` (which refreshes a parentless camera's world
 * matrix) or after `camera.updateMatrixWorld()` and, when lens or aspect changed,
 * `camera.updateProjectionMatrix()`. Pure maths, no DOM; for a moving camera, project in the frame
 * loop and write positions with `transform` straight to the elements (not React state per frame).
 *
 *   renderer.render(scene, camera);
 *   for (const [id, anchor] of anchors) {
 *     const p = projectToScreen(anchor, camera, stage.size, { margin: 24 });
 *     const el = labels.get(id)!;
 *     el.hidden = !p.inView;
 *     if (p.inView) el.style.transform = `translate(${p.x}px, ${p.y}px)`;
 *   }
 */
export function projectToScreen(
  position: Readonly<{ x: number; y: number; z: number }>,
  camera: Camera,
  viewport: Readonly<{ width: number; height: number }>,
  { margin = 0, digits = 2 }: ProjectToScreenOptions = {},
): ScreenProjection {
  const v = camera.matrixWorldInverse.elements;
  const p = camera.projectionMatrix.elements;
  const { x, y, z } = position;
  const vx = v[0] * x + v[4] * y + v[8] * z + v[12];
  const vy = v[1] * x + v[5] * y + v[9] * z + v[13];
  const vz = v[2] * x + v[6] * y + v[10] * z + v[14];
  const cx = p[0] * vx + p[4] * vy + p[8] * vz + p[12];
  const cy = p[1] * vx + p[5] * vy + p[9] * vz + p[13];
  const cz = p[2] * vx + p[6] * vy + p[10] * vz + p[14];
  const cw = p[3] * vx + p[7] * vy + p[11] * vz + p[15];

  const w = Math.abs(cw) < 1e-12 ? (cw < 0 ? -1e-12 : 1e-12) : cw;
  const ndcZ = cz / w;
  // Depth range [0, 1], 0 at the near plane, for every three.js depth convention.
  const depth = camera.reversedDepth ? 1 - ndcZ : camera.coordinateSystem === WebGPUCoordinateSystem ? ndcZ : (ndcZ + 1) / 2;
  const inFront = cw > 0 && depth >= 0 && depth <= 1;

  const width = Number.isFinite(viewport.width) ? viewport.width : 0;
  const height = Number.isFinite(viewport.height) ? viewport.height : 0;
  const limit = (value: number) => (Number.isFinite(value) ? Math.min(SCREEN_LIMIT, Math.max(-SCREEN_LIMIT, value)) : 0);
  const sx = limit(((cx / w + 1) / 2) * width);
  const sy = limit(((1 - cy / w) / 2) * height);
  const grow = Number.isFinite(margin) ? margin : 0;
  const inView = inFront && sx >= -grow && sx <= width + grow && sy >= -grow && sy <= height + grow;

  return {
    x: round(sx, digits),
    y: round(sy, digits),
    depth: round(limit(depth), 4),
    distance: round(Math.hypot(vx, vy, vz), 3),
    inFront,
    inView,
  };
}
