"use client";

/**
 * Spatial keyboard navigation and a pan/zoom camera, for maps, scatters, meadows and charts
 * whose items sit at free 2D positions rather than in a list or a grid.
 *
 * - `spatialNext` (pure, O(n)): the nearest point in a direction (a cone around the arrow's
 *   axis, distance weighted by how far off the axis a point lies), deterministic tie-breaks,
 *   optional wrap. `spatialRovingNext` is its keyboard form (arrows, Home/End), the spatial
 *   twin of `rovingNext`; `useSpatialRoving` is the roving-tabindex hook built on
 *   `useRovingFocus` (whose `rovingNext` only knows lines and grids).
 * - Camera maths (pure, unrounded): `zoomCameraAt`, `clampCamera`, `fitCamera`,
 *   `revealCamera`, `interpolateCamera`, `cameraToWorld`, `cameraToScreen`,
 *   `wheelZoomFactor`, `cameraTransformCss` (rounded, for styles).
 * - `useSvgCamera`: drag to pan, Ctrl/⌘ wheel, trackpad pinch and two-finger pinch to zoom about
 *   the pointer, keys when focus is in the stage, `flyTo`/`reveal`/`reset` with eased moves that are
 *   instant under reduced motion, and counter-scaled labels through CSS variables.
 *   `useCameraView` reads the camera in render, re-rendering only when a selected value changes.
 *
 * Camera model (the d3-zoom one): screen = world · k + (x, y), in "stage units" (the SVG user
 * space of an `<svg>` stage, CSS px of an HTML stage's padding box). Nothing here touches the DOM
 * at import time or while rendering; listeners live in ref callbacks and are removed with them.
 */
import {
  useCallback,
  useEffect,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { prefersReducedMotion, useRovingFocus, type RovingItemProps, type RovingKey } from "./a11y";
import { DEG, ease, round, type Point, type Rect } from "./geometry";
import { isKeyOwnedByTarget, isTypingTarget } from "./hooks";

/* ── Spatial navigation ──────────────────────────────────────────────── */

/** An arrow direction on screen (y points down, so "up" is towards smaller y). */
export type SpatialDirection = "up" | "down" | "left" | "right";

/** A position in any consistent 2D space (SVG user units, CSS px, layout units). */
export interface SpatialPoint {
  readonly x: number;
  readonly y: number;
}

export interface SpatialNextOptions {
  /**
   * Half-angle of the direction cone, in radians (default `60 * DEG`, clamped to 1°…90°). Only
   * points inside it count (unless `fallback`). Cones of 45° or more cover the whole plane, so
   * every point with a neighbour has some arrow that moves.
   */
  cone?: number;
  /** Cost of one unit off the axis against one unit along it (default 2, ≥ 0). */
  offAxisWeight?: number;
  /**
   * With nothing inside the cone, take the best point anywhere ahead (the open half-plane).
   * Default false: on a jittered grid it would turn Left at the first column into a move to the
   * next row. Turn it on for very sparse layouts where "anything that way" beats nothing.
   */
  fallback?: boolean;
  /** With nothing that way, wrap to the far side, nearest the same row or column. Default false. */
  wrap?: boolean;
  /** Only these indexes are candidates (for example `delaunay.neighbors(from)`). Default: all. */
  candidates?: Iterable<number>;
}

const AXES: Readonly<Record<SpatialDirection, readonly [number, number]>> = Object.freeze({
  right: [1, 0],
  left: [-1, 0],
  down: [0, 1],
  up: [0, -1],
});
/** Coordinates closer than this are the same position. */
const SAME = 1e-9;
const DEFAULT_CONE = 60 * DEG;

function usable(point: SpatialPoint | undefined): point is SpatialPoint {
  return point !== undefined && point !== null && Number.isFinite(point.x) && Number.isFinite(point.y);
}

interface Candidate {
  index: number;
  inCone: boolean;
  score: number;
  across: number;
  /** Signed off-axis offset: negative is above (left/right moves) or left of (up/down moves). */
  side: number;
}

/** True when `a` should be chosen over `b`. */
function better(a: Candidate, b: Candidate | null, forward: boolean): boolean {
  if (!b) return true;
  if (a.inCone !== b.inCone) return a.inCone;
  const tolerance = SAME * Math.max(1, Math.abs(a.score), Math.abs(b.score));
  if (Math.abs(a.score - b.score) > tolerance) return a.score < b.score;
  if (Math.abs(a.across - b.across) > tolerance) return a.across < b.across;
  if (Math.abs(a.side - b.side) > tolerance) return a.side < b.side;
  return forward ? a.index < b.index : a.index > b.index;
}

/**
 * Pure. The index of the point to move to from `points[fromIndex]` when the visitor presses the
 * arrow for `direction`, or null when there is none. O(n) (O(k) with `candidates`).
 *
 *   spatialNext(marks, active, "right")                         // nearest mark to the right
 *   spatialNext(marks, active, "up", { wrap: true })            // from the top row to the bottom
 *   spatialNext(marks, active, "left", { candidates: delaunay.neighbors(active) })
 *
 * - Candidates lie ahead (strictly further along the arrow's axis). Score = distance along the
 *   axis + `offAxisWeight` × distance across it, so on a grid the next item in the row beats the
 *   diagonal one. Only points within `cone` of the axis count; with `fallback`, points outside it
 *   count too, after every point inside it.
 * - Ties are deterministic: lower score, then less off-axis, then the upper (left/right moves)
 *   or left (up/down moves) one, then the lower index for right/down and the higher for left/up.
 * - Points at the same position as the start form a stack walked in index order: right/down go
 *   to the next index in the stack, left/up to the previous, before leaving it.
 * - `wrap`: with nothing ahead, continues from beyond the far edge (the point closest to the
 *   opposite edge, weighted by how far it is from the start's row or column).
 * - Points with a non-finite coordinate are never chosen; a non-finite or out-of-range start
 *   returns null. Coordinates only need to share one space (world units work under a camera,
 *   since it only scales and translates).
 */
export function spatialNext(
  points: readonly SpatialPoint[],
  fromIndex: number,
  direction: SpatialDirection,
  options: SpatialNextOptions = {},
): number | null {
  const axis = AXES[direction];
  if (!axis || !Number.isInteger(fromIndex)) return null;
  const from = points[fromIndex];
  if (!usable(from)) return null;
  const { fallback = false, wrap = false } = options;
  const coneInput = options.cone ?? DEFAULT_CONE;
  const cone = Number.isFinite(coneInput) ? Math.min(90 * DEG, Math.max(DEG, coneInput)) : DEFAULT_CONE;
  const tanCone = cone >= 90 * DEG - SAME ? Infinity : Math.tan(cone);
  const weightInput = options.offAxisWeight ?? 2;
  const weight = Number.isFinite(weightInput) && weightInput >= 0 ? weightInput : 2;
  const [ax, ay] = axis;
  const forward = ax + ay > 0;
  const pool = options.candidates ? Array.from(options.candidates) : null;
  const count = pool ? pool.length : points.length;

  let best: Candidate | null = null;
  for (let n = 0; n < count; n++) {
    const index = pool ? pool[n] : n;
    if (index === fromIndex || !Number.isInteger(index)) continue;
    const point = points[index];
    if (!usable(point)) continue;
    const dx = point.x - from.x;
    const dy = point.y - from.y;
    const along = dx * ax + dy * ay;
    const side = ax !== 0 ? dy : dx;
    const across = Math.abs(side);
    let candidate: Candidate;
    if (along > SAME) {
      const inCone = across <= along * tanCone + SAME;
      if (!inCone && !fallback) continue;
      candidate = { index, inCone, score: along + weight * across, across, side };
    } else if (Math.abs(along) <= SAME && across <= SAME) {
      if (forward ? index < fromIndex : index > fromIndex) continue;
      candidate = { index, inCone: true, score: 0, across: 0, side: 0 };
    } else {
      continue;
    }
    if (better(candidate, best, forward)) best = candidate;
  }
  if (best || !wrap) return best ? best.index : null;

  // Wrap: measure from a virtual start beyond the far edge, on the start's row or column.
  let edge = Infinity;
  for (let n = 0; n < count; n++) {
    const index = pool ? pool[n] : n;
    const point = Number.isInteger(index) ? points[index] : undefined;
    if (usable(point)) edge = Math.min(edge, point.x * ax + point.y * ay);
  }
  for (let n = 0; n < count; n++) {
    const index = pool ? pool[n] : n;
    if (index === fromIndex || !Number.isInteger(index)) continue;
    const point = points[index];
    if (!usable(point)) continue;
    const side = ax !== 0 ? point.y - from.y : point.x - from.x;
    const across = Math.abs(side);
    const along = point.x * ax + point.y * ay - edge;
    const candidate: Candidate = { index, inCone: true, score: along + weight * across, across, side };
    if (better(candidate, best, forward)) best = candidate;
  }
  return best ? best.index : null;
}

/**
 * The direction an arrow key asks for, or null for other keys and for arrows with Alt, Ctrl,
 * Meta or Shift held (browser, OS and selection shortcuts). Takes a key name or a keyboard event.
 * `spatialDirectionOf(event)` → "left" for a plain ArrowLeft.
 */
export function spatialDirectionOf(key: string | RovingKey): SpatialDirection | null {
  const input = typeof key === "string" ? { key } : key;
  if (input.altKey || input.ctrlKey || input.metaKey || input.shiftKey) return null;
  switch (input.key) {
    case "ArrowUp":
      return "up";
    case "ArrowDown":
      return "down";
    case "ArrowLeft":
      return "left";
    case "ArrowRight":
      return "right";
    default:
      return null;
  }
}

/** `spatialNext` options for keyboard use; `neighbors` replaces the per-start `candidates`. */
export interface SpatialRovingOptions extends Omit<SpatialNextOptions, "candidates"> {
  /**
   * Candidates for a start index (for example `(i) => delaunay.neighbors(i)`). When none of them
   * lies that way, every point is searched (with `wrap` applied only then).
   */
  neighbors?: (index: number) => Iterable<number>;
}

/**
 * Pure. The keyboard form of `spatialNext`, mirroring `rovingNext`: the index a key moves to, or
 * null when the key isn't a navigation key (leave the event alone). Arrows move spatially, Home
 * and End go to the first and last index (modifier combinations return null). When an arrow has
 * nowhere to go it returns `index` itself, which still means "handled, call preventDefault".
 * An `index` outside the list enters at the first item (Right/Down/Home) or the last (Left/Up/End).
 *
 *   const next = spatialRovingNext(event, active, marks, { wrap: true });
 *   if (next !== null) { event.preventDefault(); setActive(next); }
 */
export function spatialRovingNext(
  key: string | RovingKey,
  index: number,
  points: readonly SpatialPoint[],
  { neighbors, ...options }: SpatialRovingOptions = {},
): number | null {
  const input = typeof key === "string" ? { key } : key;
  const count = points.length;
  const plain = !(input.altKey || input.ctrlKey || input.metaKey || input.shiftKey);
  const home = plain && input.key === "Home";
  const end = plain && input.key === "End";
  const direction = spatialDirectionOf(input);
  if (count < 1 || (!home && !end && direction === null)) return null;
  const last = count - 1;
  if (home) return 0;
  if (end || direction === null) return last;
  if (!(Number.isInteger(index) && index >= 0 && index <= last)) {
    return direction === "left" || direction === "up" ? last : 0;
  }
  if (neighbors) {
    const near = spatialNext(points, index, direction, { ...options, wrap: false, candidates: neighbors(index) });
    if (near !== null) return near;
  }
  return spatialNext(points, index, direction, options) ?? index;
}

export interface SpatialRovingFocusOptions extends SpatialRovingOptions {
  /** The item in the tab order. Out-of-range values are clamped. */
  active: number;
  /** Called when arrow keys, Home/End, focus or a click make another item active. */
  onActiveChange: (index: number) => void;
  /**
   * Focus arrowed-to items (and `focusItem` calls without options) with `preventScroll`, so
   * the browser doesn't scroll a camera stage; the camera reveals the item instead
   * (`camera.reveal` in `onActiveChange`). Default true. Pass false when the items sit in an
   * ordinary scrolling page and no camera brings them into view.
   */
  preventScroll?: boolean;
}

/**
 * Roving tabindex over items at 2D positions (map marks, scatter dots, DOM proxy buttons over a
 * canvas): one item has `tabIndex=0`, arrows move focus to the nearest item that way
 * (`spatialRovingNext`), Home/End to the first and last index. Built on `useRovingFocus`, which
 * keeps the element registry, the clamped tab stop and focus reporting; only the keys differ.
 *
 *   const roving = useSpatialRoving(marks, { active, onActiveChange: setActive, wrap: true });
 *   {marks.map((m, i) => (
 *     <button key={m.id} {...roving.getItemProps(i)} style={{ left: m.x, top: m.y }}>{m.label}</button>
 *   ))}
 *
 * - `points[i]` is item i's position, in any one space (world units under `useSvgCamera` are
 *   fine). Points are read when a key is pressed, so they may change every render.
 * - Yields: keys pressed on an item's descendants, on an item that is itself a text field, while
 *   composing, or already `preventDefault`-ed are left alone; handled keys call `preventDefault`,
 *   so page-level `useKey(…, { yieldToControls: true })` bindings and `useSvgCamera` skip them.
 * - Reachability: an arrow always moves when something lies that way, but on irregular layouts
 *   some item can still be hard to reach by arrows alone, and screen-reader users browse rather
 *   than press arrows. Keep a list equivalent (the AUTHORING honesty and completeness rules).
 * - Scrolling: focus moves with `preventScroll` (option, default true), so a camera stage is not
 *   scrolled by the browser; reveal the active item with `camera.reveal` in `onActiveChange`.
 *   `focusItem(i)` is stable while `preventScroll` is.
 * - Hydration safe and React Compiler clean (no DOM access or ref reads during render). Compose
 *   your own `ref`, `onKeyDown` and `onFocus` with the returned ones rather than replacing them.
 */
export function useSpatialRoving(
  points: readonly SpatialPoint[],
  { active, onActiveChange, preventScroll = true, ...options }: SpatialRovingFocusOptions,
): {
  getItemProps: (index: number) => RovingItemProps;
  focusItem: (index: number, options?: FocusOptions) => void;
} {
  const roving = useRovingFocus({ count: points.length, active, onActiveChange });
  const focusRovingItem = roving.focusItem;
  const focusOptions: FocusOptions = { preventScroll };
  const focusItem = useCallback(
    (index: number, override?: FocusOptions) => focusRovingItem(index, override ?? { preventScroll }),
    [focusRovingItem, preventScroll],
  );
  const getItemProps = (index: number): RovingItemProps => ({
    ...roving.getItemProps(index),
    onKeyDown: (event) => {
      const self = event.currentTarget;
      if (event.defaultPrevented || event.target !== self || event.nativeEvent.isComposing || isTypingTarget(self)) return;
      const next = spatialRovingNext(event, index, points, options);
      if (next === null) return;
      event.preventDefault();
      if (next === index) return;
      focusRovingItem(next, focusOptions);
      // Focusing the item runs its onFocus, which reports the change; report it here otherwise.
      if (self.ownerDocument.activeElement === self) onActiveChange(next);
    },
  });
  return { getItemProps, focusItem };
}

/* ── Camera maths ────────────────────────────────────────────────────── */

/**
 * A pan/zoom camera: screen = world · k + (x, y). `x`, `y` are in stage units, `k` is the zoom
 * (1 = natural size). The same transform as CSS `translate(x, y) scale(k)` with origin 0 0.
 */
export interface CameraTransform {
  readonly x: number;
  readonly y: number;
  readonly k: number;
}

/** The camera at rest: no pan, zoom 1. */
export const IDENTITY_CAMERA: CameraTransform = Object.freeze({ x: 0, y: 0, k: 1 });

/** Zoom range and the world box the view must stay inside. */
export interface CameraLimits {
  /** Smallest zoom (default 1). */
  minZoom?: number;
  /** Largest zoom (default 8). */
  maxZoom?: number;
  /**
   * World box the view stays inside (usually the drawing's extent). Where the box is smaller than
   * the viewport on an axis it is centred on that axis. Default: none (free panning).
   */
  bounds?: Rect | null;
}

function zoomRange(minZoom = 1, maxZoom = 8): [number, number] {
  const lo = Number.isFinite(minZoom) && minZoom > 0 ? minZoom : 1;
  const hi = Number.isFinite(maxZoom) && maxZoom > 0 ? maxZoom : 8;
  return lo <= hi ? [lo, hi] : [hi, lo];
}

function validRect(rect: Rect | null | undefined): rect is Rect {
  return (
    !!rect &&
    Number.isFinite(rect.x) &&
    Number.isFinite(rect.y) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height) &&
    rect.width >= 0 &&
    rect.height >= 0
  );
}

function centreOf(rect: Rect): Point {
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

/** Pure, unrounded. Where world point `p` appears on the stage. */
export function cameraToScreen(t: CameraTransform, p: Point): Point {
  return { x: p.x * t.k + t.x, y: p.y * t.k + t.y };
}

/** Pure, unrounded. The world point under stage point `p` (the inverse of `cameraToScreen`). */
export function cameraToWorld(t: CameraTransform, p: Point): Point {
  return { x: (p.x - t.x) / t.k, y: (p.y - t.y) / t.k };
}

/**
 * Pure, unrounded, unclamped. The camera at zoom `k` that keeps the world point under stage point
 * `at` where it is (zoom about the cursor). Pass the result through `clampCamera`.
 * `zoomCameraAt(t, t.k * 1.5, pointer)`.
 */
export function zoomCameraAt(t: CameraTransform, k: number, at: Point): CameraTransform {
  const world = cameraToWorld(t, at);
  return { x: at.x - world.x * k, y: at.y - world.y * k, k };
}

/** Translation on one axis that keeps [b0, b0 + bSize] covering the viewport, or centred in it. */
function constrainAxis(t: number, k: number, v0: number, vSize: number, b0: number, bSize: number): number {
  const size = bSize * k;
  if (size <= vSize) return v0 + (vSize - size) / 2 - b0 * k;
  return Math.min(v0 - b0 * k, Math.max(v0 + vSize - (b0 + bSize) * k, t));
}

/**
 * Pure, unrounded. `t` brought within the limits: zoom clamped to [minZoom, maxZoom] about the
 * viewport centre, then panned so the view stays inside `bounds` (centred on an axis where the
 * scaled bounds are smaller than the viewport). `viewport` is the visible stage rect in stage
 * units. Non-finite input falls back to the identity zoom.
 */
export function clampCamera(t: CameraTransform, viewport: Rect, { minZoom, maxZoom, bounds }: CameraLimits = {}): CameraTransform {
  const [lo, hi] = zoomRange(minZoom, maxZoom);
  const k0 = Number.isFinite(t.k) && t.k > 0 ? t.k : 1;
  const k = Math.min(hi, Math.max(lo, k0));
  let next: CameraTransform = {
    x: Number.isFinite(t.x) ? t.x : 0,
    y: Number.isFinite(t.y) ? t.y : 0,
    k: k0,
  };
  if (k !== k0) next = validRect(viewport) ? zoomCameraAt(next, k, centreOf(viewport)) : { ...next, k };
  if (!validRect(bounds) || !validRect(viewport)) return next;
  return {
    x: constrainAxis(next.x, k, viewport.x, viewport.width, bounds.x, bounds.width),
    y: constrainAxis(next.y, k, viewport.y, viewport.height, bounds.y, bounds.height),
    k,
  };
}

/** Options of `fitCamera` and `revealCamera`. */
export interface CameraFitOptions extends CameraLimits {
  /** Stage units kept clear around the box (default 0). */
  padding?: number;
}

/**
 * Pure, unrounded. The camera that shows world `box` as large as fits in `viewport` (minus
 * `padding`), centred, then clamped by `clampCamera`. A zero-size box (a point) gets `maxZoom`.
 * `fitCamera(boxOfRoadstead, viewport, { padding: 32, maxZoom: 4, bounds })`.
 */
export function fitCamera(box: Rect, viewport: Rect, options: CameraFitOptions = {}): CameraTransform {
  const [lo, hi] = zoomRange(options.minZoom, options.maxZoom);
  const pad = Number.isFinite(options.padding) ? Math.max(0, options.padding ?? 0) : 0;
  const width = Math.max(0, viewport.width - 2 * pad);
  const height = Math.max(0, viewport.height - 2 * pad);
  const kx = box.width > 0 ? width / box.width : Infinity;
  const ky = box.height > 0 ? height / box.height : Infinity;
  const k = Math.min(hi, Math.max(lo, Math.min(kx, ky)));
  const view = centreOf(viewport);
  const target = centreOf(box);
  return clampCamera({ x: view.x - target.x * k, y: view.y - target.y * k, k }, viewport, options);
}

/**
 * Pure, unrounded. The smallest pan (zoom unchanged) that brings world `box` inside `viewport`
 * minus `padding`; `t` itself (same object) when it is already visible. A box larger than the
 * padded viewport is centred on that axis. Then clamped by `clampCamera`. Use it to follow
 * keyboard focus: `revealCamera(t, markBox, viewport, { padding: 48, bounds })`.
 */
export function revealCamera(t: CameraTransform, box: Rect, viewport: Rect, options: CameraFitOptions = {}): CameraTransform {
  const pad = Number.isFinite(options.padding) ? Math.max(0, options.padding ?? 0) : 0;
  const shift = (start: number, size: number, v0: number, vSize: number): number => {
    const lo = v0 + pad;
    const hi = v0 + vSize - pad;
    if (size > hi - lo) return (v0 + vSize / 2) - (start + size / 2);
    if (start < lo) return lo - start;
    if (start + size > hi) return hi - (start + size);
    return 0;
  };
  const dx = shift(box.x * t.k + t.x, box.width * t.k, viewport.x, viewport.width);
  const dy = shift(box.y * t.k + t.y, box.height * t.k, viewport.y, viewport.height);
  if (dx === 0 && dy === 0) return t;
  return clampCamera({ x: t.x + dx, y: t.y + dy, k: t.k }, viewport, options);
}

/**
 * Pure, unrounded. The camera `progress` (0…1, eased by the caller) of the way from `a` to `b`:
 * zoom interpolated geometrically (even speed through zoom levels), the world point at the
 * viewport centre linearly. Returns `a` at 0 and `b` at 1 exactly.
 */
export function interpolateCamera(a: CameraTransform, b: CameraTransform, progress: number, viewport: Rect): CameraTransform {
  if (!(progress > 0)) return a;
  if (progress >= 1) return b;
  const view = centreOf(viewport);
  const from = cameraToWorld(a, view);
  const to = cameraToWorld(b, view);
  const k = Math.exp(Math.log(a.k) + (Math.log(b.k) - Math.log(a.k)) * progress);
  const cx = from.x + (to.x - from.x) * progress;
  const cy = from.y + (to.y - from.y) * progress;
  return { x: view.x - cx * k, y: view.y - cy * k, k };
}

/**
 * Pure. The zoom factor for one wheel event (the d3-zoom curve): 2^(−deltaY × 0.002) for pixel
 * deltas, × 0.05 per line, × 1 per page; ×10 with Ctrl (trackpad pinch arrives as Ctrl+wheel).
 * The exponent is clamped to ±1, so one event at most halves or doubles the zoom.
 */
export function wheelZoomFactor(deltaY: number, deltaMode = 0, ctrlKey = false): number {
  if (!Number.isFinite(deltaY)) return 1;
  const unit = deltaMode === 1 ? 0.05 : deltaMode ? 1 : 0.002;
  const exponent = -deltaY * unit * (ctrlKey ? 10 : 1);
  return 2 ** Math.min(1, Math.max(-1, exponent));
}

/**
 * Pure, rounded. The CSS `transform` for a camera layer: `translate(Xpx, Ypx) scale(K)` (x, y to
 * 2 decimals, k to 4). Use with `transform-origin: 0 0`; on SVG elements px are user units.
 */
export function cameraTransformCss(t: CameraTransform): string {
  return `translate(${round(t.x, 2)}px, ${round(t.y, 2)}px) scale(${round(t.k, 4)})`;
}

/* ── Camera hook ─────────────────────────────────────────────────────── */

/** What `useCameraView` and `camera.get()` return: the camera, rounded, plus `labelScale`. */
export interface CameraView extends CameraTransform {
  /** 1 / k (4 decimals): scale labels by it to keep their on-screen size. */
  readonly labelScale: number;
}

export interface SvgCameraOptions extends CameraLimits {
  /** Camera on the server, at hydration and after `reset()`; read once, at mount. Default identity. */
  initial?: CameraTransform;
  /**
   * Wheel zoom: "modifier" (default: only with Ctrl/⌘ held, or a trackpad pinch; a plain wheel
   * scrolls the page past the stage), "always" (a plain wheel zooms too: for full-screen stages
   * with no page to scroll; at a zoom limit the wheel scrolls the page again) or "off".
   */
  wheel?: "always" | "modifier" | "off";
  /** Pointer pan and two-finger pinch. Default true. */
  drag?: boolean;
  /** Keys while focus is in the stage: +/− zoom, arrows pan, 0 resets. Default true. */
  keyboard?: boolean;
  /** Zoom factor of one key press or `zoomBy` button step. Default √2. */
  zoomStep?: number;
  /** One arrow press pans this fraction of the viewport's shorter side (Shift: ×3). Default 0.1. */
  panStep?: number;
  /** Default duration of `flyTo`, `reveal` and `reset`, in ms (default 450). */
  duration?: number;
}

/** Spread on the stage: the `<svg>` (or the HTML box) that receives pointer, wheel and keys. */
export interface CameraStageProps {
  ref: (element: Element | null) => () => void;
  onKeyDown: (event: ReactKeyboardEvent<Element>) => void;
  /** `touch-action: none` and no text selection while `drag` is on; merge with your own style. */
  style?: CSSProperties;
}

/** Spread on each transformed layer (an SVG `<g>`, or an HTML box at the stage's 0,0). */
export interface CameraLayerProps {
  ref: (element: Element | null) => () => void;
  /** The initial transform, `--camera-k` and `--camera-label-scale`; later moves are written directly. */
  style: CSSProperties;
}

/** Options of the eased camera moves. */
export interface CameraMoveOptions {
  /** ms; 0 jumps. Default: the camera's `duration`. Always instant under reduced motion. */
  duration?: number;
}

export interface CameraFlyOptions extends CameraMoveOptions {
  /** Stage units kept clear around the box (default 24). */
  padding?: number;
  /** Cap on the zoom for this move (below the camera's `maxZoom`), e.g. 3 when flying to a point. */
  maxZoom?: number;
}

/** The camera controller `useSvgCamera` returns. Every function keeps its identity. */
export interface SvgCamera {
  stageProps: CameraStageProps;
  layerProps: CameraLayerProps;
  /** The current camera (rounded) with `labelScale`. A new object only when it changed. */
  get: () => CameraView;
  /** Called at most once per animation frame while the camera moves. Returns the unsubscribe. */
  subscribe: (listener: () => void) => () => void;
  /** The `initial` camera as a view: the server and hydration snapshot. */
  initialView: CameraView;
  /** Moves to `t` (clamped), eased when `duration` > 0. */
  set: (t: CameraTransform, options?: CameraMoveOptions) => void;
  /** Zooms by `factor` about stage point `at` (default: the viewport centre). Default duration 0. */
  zoomBy: (factor: number, at?: Point | null, options?: CameraMoveOptions) => void;
  /** Fits world `box` in view (eased). False before the stage is mounted. */
  flyTo: (box: Rect, options?: CameraFlyOptions) => boolean;
  /** Pans just enough to show world `box` (eased); false before mount. Follows keyboard focus. */
  reveal: (box: Rect, options?: CameraFlyOptions) => boolean;
  /** Back to `initial` (eased). */
  reset: (options?: CameraMoveOptions) => void;
  /** The stage point (stage units) under a client (viewport px) point; null before mount. */
  toStage: (clientX: number, clientY: number) => Point | null;
  /** The world point under a client point, for hit tests (`delaunay.find`); null before mount. */
  toWorld: (clientX: number, clientY: number) => Point | null;
  /** The visible stage rect in stage units, measured now; null before mount. */
  viewport: () => Rect | null;
}

type CameraConfig = Required<Omit<SvgCameraOptions, "initial" | "bounds">> & { bounds: Rect | null };

const DEFAULT_CONFIG: CameraConfig = {
  minZoom: 1,
  maxZoom: 8,
  bounds: null,
  wheel: "modifier",
  drag: true,
  keyboard: true,
  zoomStep: Math.SQRT2,
  panStep: 0.1,
  duration: 450,
};

/** Keyboard steps ease over this long (ms). */
const KEY_DURATION = 160;
/** A click this long after a pan or pinch belongs to it and is swallowed. */
const CLICK_WINDOW_MS = 750;
/** Wheel events this soon after a consumed one keep zooming (no page scroll at the limit). */
const WHEEL_LATCH_MS = 150;
const DRAG_STYLE: CSSProperties = Object.freeze({ touchAction: "none", userSelect: "none", WebkitUserSelect: "none" });
const FIELD_SELECTOR = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';

function viewOf(t: CameraTransform): CameraView {
  const k = round(t.k, 4);
  return { x: round(t.x, 2), y: round(t.y, 2), k, labelScale: k > 0 ? round(1 / k, 4) : 1 };
}

function sameView(a: CameraView, b: CameraView): boolean {
  return a.x === b.x && a.y === b.y && a.k === b.k;
}

function layerStyle(t: CameraTransform): CSSProperties {
  const view = viewOf(t);
  return {
    transform: cameraTransformCss(t),
    transformOrigin: "0 0",
    ["--camera-k" as string]: String(view.k),
    ["--camera-label-scale" as string]: String(view.labelScale),
  } as CSSProperties;
}

function writeLayer(element: Element, t: CameraTransform): void {
  if (!(element instanceof HTMLElement || element instanceof SVGElement)) return;
  const view = viewOf(t);
  element.style.transform = cameraTransformCss(t);
  element.style.transformOrigin = "0 0";
  element.style.setProperty("--camera-k", String(view.k));
  element.style.setProperty("--camera-label-scale", String(view.labelScale));
}

function isSvgGraphics(element: Element): element is SVGGraphicsElement {
  return typeof SVGGraphicsElement !== "undefined" && element instanceof SVGGraphicsElement;
}

/** Client px → stage units: SVG user space through the screen CTM, else the padding box (CSS px). */
function stagePointOf(stage: Element, clientX: number, clientY: number): Point | null {
  if (isSvgGraphics(stage)) {
    const ctm = stage.getScreenCTM();
    if (!ctm) return null;
    const inv = ctm.inverse();
    return { x: inv.a * clientX + inv.c * clientY + inv.e, y: inv.b * clientX + inv.d * clientY + inv.f };
  }
  const rect = stage.getBoundingClientRect();
  const html = stage instanceof HTMLElement;
  const sx = html && rect.width > 0 && stage.offsetWidth > 0 ? stage.offsetWidth / rect.width : 1;
  const sy = html && rect.height > 0 && stage.offsetHeight > 0 ? stage.offsetHeight / rect.height : 1;
  return { x: (clientX - rect.left) * sx - stage.clientLeft, y: (clientY - rect.top) * sy - stage.clientTop };
}

function viewportOf(stage: Element): Rect | null {
  if (isSvgGraphics(stage)) {
    // The visible area is the padding box (outer <svg> clientWidth/Height; 0 for inner elements).
    const rect = stage.getBoundingClientRect();
    const left = rect.left + stage.clientLeft;
    const top = rect.top + stage.clientTop;
    const right = stage.clientWidth > 0 ? left + stage.clientWidth : rect.right;
    const bottom = stage.clientHeight > 0 ? top + stage.clientHeight : rect.bottom;
    const a = stagePointOf(stage, left, top);
    const b = stagePointOf(stage, right, bottom);
    if (!a || !b) return null;
    const box = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) };
    return box.width > 0 && box.height > 0 ? box : null;
  }
  return stage.clientWidth > 0 && stage.clientHeight > 0 ? { x: 0, y: 0, width: stage.clientWidth, height: stage.clientHeight } : null;
}

interface Tracked {
  x: number;
  y: number;
  startX: number;
  startY: number;
  type: string;
}

type Gesture =
  | { kind: "press"; id: number; anchor: Point }
  | { kind: "pan"; id: number; anchor: Point }
  | { kind: "pinch"; a: number; b: number; worldA: Point; worldB: Point };

interface Animation {
  from: CameraTransform;
  to: CameraTransform;
  viewport: Rect;
  duration: number;
  start: number | null;
}

interface CameraCore extends Omit<SvgCamera, "stageProps" | "layerProps"> {
  stageRef: CameraStageProps["ref"];
  onKeyDown: CameraStageProps["onKeyDown"];
  layerProps: CameraLayerProps;
  configure: (options: SvgCameraOptions) => void;
  /** Cancels the pending frame and lands an animation in flight (unmount). Reusable afterwards. */
  dispose: () => void;
}

function createCamera(initialInput: CameraTransform | undefined): CameraCore {
  const initial: CameraTransform =
    initialInput && Number.isFinite(initialInput.x) && Number.isFinite(initialInput.y) && initialInput.k > 0 && Number.isFinite(initialInput.k)
      ? { x: initialInput.x, y: initialInput.y, k: initialInput.k }
      : IDENTITY_CAMERA;
  const initialView = viewOf(initial);
  let config: CameraConfig = DEFAULT_CONFIG;
  let current = initial;
  /** Where the camera is heading: the animation's end, else `current`. Key steps build on it. */
  let target = initial;
  let view = initialView;
  let animation: Animation | null = null;
  let frame = 0;
  let stage: Element | null = null;
  const layers = new Set<Element>();
  const listeners = new Set<() => void>();
  const pointers = new Map<number, Tracked>();
  let gesture: Gesture | null = null;
  let clickGuard: number | null = null;
  let wheelUntil = -Infinity;

  const measure = (): Rect | null => (stage ? viewportOf(stage) : null);
  const clampTo = (t: CameraTransform, viewport: Rect | null = measure()): CameraTransform =>
    viewport ? clampCamera(t, viewport, config) : clampCamera(t, { x: 0, y: 0, width: 0, height: 0 }, { ...config, bounds: null });

  /** Forgets layers no longer in the document (a layer ref detached without its cleanup). */
  const pruneLayers = () => {
    for (const layer of layers) if (!layer.isConnected) layers.delete(layer);
  };

  const flush = () => {
    pruneLayers();
    layers.forEach((layer) => writeLayer(layer, current));
    const next = viewOf(current);
    if (sameView(next, view)) return;
    view = next;
    listeners.forEach((listener) => listener());
  };

  const onFrame = (time: number) => {
    frame = 0;
    const running = animation;
    if (running) {
      if (running.start === null) running.start = time;
      const progress = Math.min(1, (time - running.start) / running.duration);
      current = interpolateCamera(running.from, running.to, ease.inOutCubic(progress), running.viewport);
      if (progress >= 1) animation = null;
      else frame = requestAnimationFrame(onFrame);
    }
    flush();
  };

  const schedule = () => {
    if (frame || typeof requestAnimationFrame !== "function") return;
    frame = requestAnimationFrame(onFrame);
  };

  /** Shows `t` from the next frame on, cancelling any animation. */
  const jump = (t: CameraTransform) => {
    animation = null;
    current = t;
    target = t;
    schedule();
  };

  const moveTo = (t: CameraTransform, duration: number, viewport: Rect | null) => {
    const ms = Number.isFinite(duration) ? Math.max(0, duration) : 0;
    if (ms === 0 || !viewport || prefersReducedMotion()) {
      jump(t);
      return;
    }
    animation = { from: current, to: t, viewport, duration: ms, start: null };
    target = t;
    schedule();
  };

  const stop = () => {
    animation = null;
    target = current;
  };

  const set: SvgCamera["set"] = (t, options = {}) => {
    const viewport = measure();
    moveTo(clampTo(t, viewport), options.duration ?? 0, viewport);
  };

  const zoomBy: SvgCamera["zoomBy"] = (factor, at, options = {}) => {
    if (!(Number.isFinite(factor) && factor > 0)) return;
    const viewport = measure();
    const base = target;
    const anchor = at ?? (viewport ? centreOf(viewport) : { x: 0, y: 0 });
    moveTo(clampTo(zoomCameraAt(base, base.k * factor, anchor), viewport), options.duration ?? 0, viewport);
  };

  const flyTo: SvgCamera["flyTo"] = (box, options = {}) => {
    const viewport = measure();
    if (!viewport || !validRect(box)) return false;
    const [lo, hi] = zoomRange(config.minZoom, config.maxZoom);
    const cap = options.maxZoom;
    const maxZoom = cap !== undefined && Number.isFinite(cap) ? Math.max(lo, Math.min(hi, cap)) : hi;
    const next = fitCamera(box, viewport, { ...config, maxZoom, padding: options.padding ?? 24 });
    moveTo(next, options.duration ?? config.duration, viewport);
    return true;
  };

  const reveal: SvgCamera["reveal"] = (box, options = {}) => {
    const viewport = measure();
    if (!viewport || !validRect(box)) return false;
    const next = revealCamera(target, box, viewport, { ...config, padding: options.padding ?? 24 });
    if (next !== target) moveTo(next, options.duration ?? config.duration, viewport);
    return true;
  };

  const reset: SvgCamera["reset"] = (options = {}) => {
    const viewport = measure();
    moveTo(clampTo(initial, viewport), options.duration ?? config.duration, viewport);
  };

  const toStage: SvgCamera["toStage"] = (clientX, clientY) => (stage ? stagePointOf(stage, clientX, clientY) : null);
  const toWorld: SvgCamera["toWorld"] = (clientX, clientY) => {
    const point = toStage(clientX, clientY);
    return point ? cameraToWorld(current, point) : null;
  };

  /* Pointers */

  const capture = (element: Element, id: number) => {
    try {
      element.setPointerCapture(id);
    } catch {
      // The pointer is already gone.
    }
  };

  const startPinch = () => {
    const ids = [...pointers.keys()];
    const a = pointers.get(ids[0]);
    const b = pointers.get(ids[1]);
    if (!a || !b || !stage) return;
    stop();
    capture(stage, ids[0]);
    capture(stage, ids[1]);
    gesture = { kind: "pinch", a: ids[0], b: ids[1], worldA: cameraToWorld(current, a), worldB: cameraToWorld(current, b) };
  };

  const onPointerDown = (event: PointerEvent) => {
    if (!config.drag || !stage) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest(FIELD_SELECTOR)) return;
    if (pointers.size >= 2) return;
    const point = stagePointOf(stage, event.clientX, event.clientY);
    if (!point) return;
    clickGuard = null;
    pointers.set(event.pointerId, { ...point, startX: point.x, startY: point.y, type: event.pointerType });
    if (pointers.size === 2) startPinch();
    else gesture = { kind: "press", id: event.pointerId, anchor: cameraToWorld(current, point) };
  };

  /** Stage units per CSS px, so drag thresholds stay in screen pixels. */
  const stageScale = (): number => {
    if (!stage || !isSvgGraphics(stage)) return 1;
    const ctm = stage.getScreenCTM();
    const scale = ctm ? Math.hypot(ctm.a, ctm.b) : 1;
    return scale > 0 ? 1 / scale : 1;
  };

  /** A pointer left (released: a real pointerup, so the click that follows belongs to a drag). */
  const endPointer = (event: PointerEvent, released: boolean) => {
    if (!pointers.delete(event.pointerId)) return;
    const active = gesture;
    if (!active) return;
    if (active.kind !== "press" && released) clickGuard = event.timeStamp;
    if (active.kind === "pinch") {
      // One finger stays down: keep panning with it from where it is.
      const id = pointers.keys().next().value;
      const rest = id === undefined ? undefined : pointers.get(id);
      gesture = rest && id !== undefined ? { kind: "pan", id, anchor: cameraToWorld(current, rest) } : null;
      return;
    }
    gesture = null;
    pointers.clear();
  };

  const onPointerMove = (event: PointerEvent) => {
    const tracked = pointers.get(event.pointerId);
    if (!tracked || !stage) return;
    if (event.pointerType === "mouse" && (event.buttons & 1) === 0) {
      // Released outside the stage before capture: end quietly.
      endPointer(event, false);
      return;
    }
    const point = stagePointOf(stage, event.clientX, event.clientY);
    if (!point) return;
    tracked.x = point.x;
    tracked.y = point.y;
    const active = gesture;
    if (!active) return;
    if (active.kind === "press") {
      const threshold = tracked.type === "touch" ? 10 : 6;
      if (Math.hypot(point.x - tracked.startX, point.y - tracked.startY) < threshold * stageScale()) return;
      stop();
      capture(stage, active.id);
      gesture = { kind: "pan", id: active.id, anchor: active.anchor };
    }
    const now = gesture;
    if (!now) return;
    if (now.kind === "pan") {
      const k = current.k;
      jump(clampTo({ x: point.x - now.anchor.x * k, y: point.y - now.anchor.y * k, k }));
    } else if (now.kind === "pinch") {
      const a = pointers.get(now.a);
      const b = pointers.get(now.b);
      if (!a || !b) return;
      const screen = Math.hypot(b.x - a.x, b.y - a.y);
      const world = Math.hypot(now.worldB.x - now.worldA.x, now.worldB.y - now.worldA.y);
      if (!(screen > 0 && world > 0)) return;
      const [lo, hi] = zoomRange(config.minZoom, config.maxZoom);
      const k = Math.min(hi, Math.max(lo, screen / world));
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const wx = (now.worldA.x + now.worldB.x) / 2;
      const wy = (now.worldA.y + now.worldB.y) / 2;
      jump(clampTo({ x: mx - wx * k, y: my - wy * k, k }));
    }
  };

  const onPointerUp = (event: PointerEvent) => endPointer(event, true);
  const onPointerCancel = (event: PointerEvent) => endPointer(event, false);
  const onLostCapture = (event: PointerEvent) => {
    if (event.target === stage && gesture && gesture.kind !== "press") endPointer(event, event.buttons !== 0);
  };

  const onClickCapture = (event: MouseEvent) => {
    const releasedAt = clickGuard;
    if (releasedAt === null || event.detail === 0) return;
    clickGuard = null;
    if (event.timeStamp - releasedAt > CLICK_WINDOW_MS) return;
    event.preventDefault();
    event.stopPropagation();
  };

  const onWheel = (event: WheelEvent) => {
    if (!stage || config.wheel === "off") return;
    const pinch = event.ctrlKey;
    if (config.wheel === "modifier" && !pinch && !event.metaKey) return;
    const point = stagePointOf(stage, event.clientX, event.clientY);
    if (!point) return;
    const factor = wheelZoomFactor(event.deltaY, event.deltaMode, pinch);
    const base = current;
    const next = clampTo(zoomCameraAt(base, base.k * factor, point));
    const latched = event.timeStamp <= wheelUntil;
    if (Math.abs(next.k - base.k) < 1e-9 && !pinch && !latched) return;
    event.preventDefault();
    wheelUntil = event.timeStamp + WHEEL_LATCH_MS;
    jump(next);
  };

  /* Keys (a React handler, so it runs after the handlers of focused children) */

  /** Keyboard zoom keeps a focused mark inside the stage still; otherwise the viewport centre. */
  const focusAnchor = (focused: EventTarget, viewport: Rect): Point => {
    if (stage && focused instanceof Element && focused !== stage && stage.contains(focused)) {
      const rect = focused.getBoundingClientRect();
      const point = rect.width > 0 || rect.height > 0 ? stagePointOf(stage, rect.left + rect.width / 2, rect.top + rect.height / 2) : null;
      if (
        point &&
        point.x >= viewport.x &&
        point.x <= viewport.x + viewport.width &&
        point.y >= viewport.y &&
        point.y <= viewport.y + viewport.height
      ) {
        return point;
      }
    }
    return centreOf(viewport);
  };

  const onKeyDown: CameraStageProps["onKeyDown"] = (event) => {
    if (!config.keyboard || !stage || event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (isKeyOwnedByTarget(event)) return;
    const viewport = measure();
    if (!viewport) return;
    const { key } = event;
    const step = (config.panStep > 0 ? config.panStep : 0.1) * Math.min(viewport.width, viewport.height) * (event.shiftKey ? 3 : 1);
    let next: CameraTransform | null = null;
    if (key === "+" || key === "=" || key === "-" || key === "_") {
      const zoomStep = config.zoomStep > 1 ? config.zoomStep : Math.SQRT2;
      const factor = key === "+" || key === "=" ? zoomStep : 1 / zoomStep;
      next = zoomCameraAt(target, target.k * factor, focusAnchor(event.target, viewport));
    } else if (key === "0" && !event.shiftKey) {
      next = initial;
    } else if (key === "ArrowLeft" || key === "ArrowRight" || key === "ArrowUp" || key === "ArrowDown") {
      const dx = key === "ArrowLeft" ? step : key === "ArrowRight" ? -step : 0;
      const dy = key === "ArrowUp" ? step : key === "ArrowDown" ? -step : 0;
      next = { x: target.x + dx, y: target.y + dy, k: target.k };
    }
    if (!next) return;
    event.preventDefault();
    moveTo(clampTo(next, viewport), KEY_DURATION, viewport);
  };

  /* Refs */

  /** The camera pans; the browser must not scroll an HTML stage to show a focused mark. */
  const onStageScroll = (event: Event) => {
    const box = event.currentTarget;
    if (!(box instanceof Element) || (box.scrollLeft === 0 && box.scrollTop === 0)) return;
    box.scrollLeft = 0;
    box.scrollTop = 0;
  };

  /** Wires `element` as the stage; returns its full teardown. */
  const attachStage = (element: Element): (() => void) => {
    stage = element;
    const listen = <K extends keyof GlobalEventHandlersEventMap>(
      type: K,
      fn: (event: GlobalEventHandlersEventMap[K]) => void,
      options?: AddEventListenerOptions,
    ) => {
      element.addEventListener(type, fn as EventListener, options);
      return () => element.removeEventListener(type, fn as EventListener, options);
    };
    const offs = [
      listen("pointerdown", onPointerDown),
      listen("pointermove", onPointerMove),
      listen("pointerup", onPointerUp),
      listen("pointercancel", onPointerCancel),
      listen("lostpointercapture", onLostCapture),
      listen("click", onClickCapture, { capture: true }),
      listen("wheel", onWheel, { passive: false }),
      listen("scroll", onStageScroll, { passive: true }),
    ];
    if (element.scrollLeft !== 0 || element.scrollTop !== 0) {
      element.scrollLeft = 0;
      element.scrollTop = 0;
    }
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver === "function") {
      // A resized stage can show past the bounds: re-clamp when nothing is moving it.
      observer = new ResizeObserver(() => {
        if (gesture || animation) return;
        const next = clampTo(current);
        if (!sameView(viewOf(next), viewOf(current))) jump(next);
      });
      observer.observe(element);
    }
    return () => {
      offs.forEach((off) => off());
      observer?.disconnect();
      for (const id of pointers.keys()) {
        try {
          if (element.hasPointerCapture(id)) element.releasePointerCapture(id);
        } catch {
          // Already released.
        }
      }
      pointers.clear();
      gesture = null;
      clickGuard = null;
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      if (animation) {
        animation = null;
        current = target;
        flush();
      }
      if (stage === element) stage = null;
    };
  };

  let attached: { element: Element; detach: () => void } | null = null;
  const detachStage = () => {
    const previous = attached;
    attached = null;
    previous?.detach();
  };

  /**
   * Null-tolerant and idempotent, so a composed ref that drops the returned cleanup (React
   * then calls it with null) still tears down, and a repeat call never doubles the listeners.
   */
  const stageRef: CameraStageProps["ref"] = (element) => {
    if (!element) {
      detachStage();
      return () => {};
    }
    if (attached?.element !== element) {
      detachStage();
      attached = { element, detach: attachStage(element) };
    }
    const mine = attached;
    return () => {
      if (attached === mine) detachStage();
    };
  };

  /** Like the stage ref; a null call (a composed ref without the cleanup) drops layers that left the DOM. */
  const layerRef: CameraLayerProps["ref"] = (element) => {
    if (!element) {
      pruneLayers();
      return () => {};
    }
    layers.add(element);
    if (current !== initial) writeLayer(element, current);
    return () => {
      layers.delete(element);
    };
  };

  return {
    stageRef,
    onKeyDown,
    layerProps: { ref: layerRef, style: layerStyle(initial) },
    get: () => view,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    initialView,
    set,
    zoomBy,
    flyTo,
    reveal,
    reset,
    toStage,
    toWorld,
    viewport: measure,
    configure: (options) => {
      config = {
        minZoom: options.minZoom ?? DEFAULT_CONFIG.minZoom,
        maxZoom: options.maxZoom ?? DEFAULT_CONFIG.maxZoom,
        bounds: validRect(options.bounds) ? { ...options.bounds } : null,
        wheel: options.wheel ?? DEFAULT_CONFIG.wheel,
        drag: options.drag ?? DEFAULT_CONFIG.drag,
        keyboard: options.keyboard ?? DEFAULT_CONFIG.keyboard,
        zoomStep: options.zoomStep ?? DEFAULT_CONFIG.zoomStep,
        panStep: options.panStep ?? DEFAULT_CONFIG.panStep,
        duration: options.duration ?? DEFAULT_CONFIG.duration,
      };
      if (!stage || gesture || animation) return;
      const next = clampTo(current);
      if (!sameView(viewOf(next), viewOf(current))) jump(next);
    },
    dispose: () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      if (animation) {
        animation = null;
        current = target;
        flush();
      }
    },
  };
}

/**
 * Pan and zoom for an SVG (or any element moved by a CSS transform): drag to pan, Ctrl/⌘ wheel
 * and trackpad pinch to zoom about the cursor, two-finger pinch, keys while focus is in the stage,
 * eased `flyTo`/`reveal`/`reset`, and counter-scaled labels.
 *
 *   const camera = useSvgCamera({ maxZoom: 6, bounds: { x: 0, y: 0, width: 1200, height: 800 } });
 *   <svg viewBox="0 0 1200 800" {...camera.stageProps} className={s.chart}>
 *     <g {...camera.layerProps}>
 *       {marks.map((m) => <text key={m.id} x={m.x} y={m.y} className={s.label}>{m.n}</text>)}
 *     </g>
 *   </svg>
 *   <button type="button" onClick={() => camera.zoomBy(Math.SQRT2, null, { duration: 200 })}>Zoom in</button>
 *   // CSS: .label { transform: scale(var(--camera-label-scale)); transform-box: fill-box; transform-origin: center; }
 *   //      .rule  { vector-effect: non-scaling-stroke; }
 *
 * - Space: stage units are the `<svg>` stage's user space (viewBox, through the screen CTM) or
 *   an HTML stage's padding box in CSS px. Layers (spread `layerProps` on one or more) must live
 *   in that space: an SVG `<g>`, or an HTML box absolutely positioned at the stage's 0,0. HTML
 *   proxy buttons over an SVG line up only when the SVG draws at 1 user unit = 1 px.
 * - Rendering: no React render per move. Pointer, wheel and key input update the camera at once
 *   and one rAF writes `transform`, `--camera-k` and `--camera-label-scale` straight onto every
 *   layer, then notifies subscribers. Read it in render with `useCameraView(camera, select)`,
 *   which re-renders only when the selected value changes (a zoom tier, not every frame).
 * - SSR and hydration: the server and the first client render show `initial` (default
 *   identity), and nothing is measured during render. After mount (and on every stage resize)
 *   the camera is clamped to the zoom range and `bounds`, which moves it if `initial` doesn't
 *   fit: pass an `initial` that already fits to avoid a jump.
 * - Pointer: primary button or touch; a drag starts after 6 px (10 px for touch) and captures the
 *   pointer, so clicks on marks still work and the click after a drag is swallowed. Presses that
 *   start in a text field are ignored. `stageProps.style` sets `touch-action: none` and
 *   `user-select: none` while `drag` is on: merge it with your style, and keep the stage shorter
 *   than the screen on phones so the page can still scroll past it.
 * - Wheel: by default (`wheel: "modifier"`) only Ctrl/⌘ + wheel and trackpad pinch zoom, about
 *   the cursor; a plain wheel scrolls the page, so a visitor scrolling past the stage never gets
 *   caught zooming. `wheel: "always"` (full-screen stages) zooms on a plain wheel too and calls
 *   preventDefault only while the zoom changes, so at a limit the page scrolls.
 * - HTML stages: give the stage `overflow: clip` (not `hidden`, which is still a scroll
 *   container). The camera owns panning: the stage ref also resets any scroll the browser makes
 *   to show a focused mark, and `useSpatialRoving` focuses with `preventScroll`.
 * - Keys (stage `onKeyDown`, so it runs after children's handlers): + / = and − / _ zoom about the
 *   focused mark (else the centre), arrows pan (Shift ×3), 0 resets. It yields to keys already
 *   handled (`useSpatialRoving` arrows), to Ctrl/Alt/Meta, and to controls that own the key
 *   (`isKeyOwnedByTarget`: text fields, sliders, listboxes…). Give the stage `tabIndex={0}` and a
 *   name, or put focusable marks inside it, and keep visible zoom/reset buttons for touch and
 *   switch users.
 * - Motion: `flyTo`, `reveal`, `reset` and key steps ease (inOutCubic; geometric zoom); under
 *   reduced motion (read at call time) they jump. Drags, pinches and wheel follow input directly.
 * - Cleanup: the stage ref removes every listener, the ResizeObserver, pointer captures and the
 *   pending frame; an animation in flight lands on its end. The returned functions are stable.
 *   The refs are idempotent and also tear down on a null call. To compose your own ref, return
 *   the camera's cleanup:
 *   `ref={(el) => { canvasRef.current = el; const off = camera.stageProps.ref(el); return () => { canvasRef.current = null; off(); }; }}`
 * - Canvas: spread `stageProps` on the canvas, skip `layerProps`, and draw from
 *   `camera.subscribe` with `ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * x, dpr * y)`.
 */
export function useSvgCamera(options: SvgCameraOptions = {}): SvgCamera {
  const [core] = useState(() => createCamera(options.initial));
  const { minZoom, maxZoom, bounds, wheel, drag = true, keyboard, zoomStep, panStep, duration } = options;
  const bx = bounds?.x;
  const by = bounds?.y;
  const bw = bounds?.width;
  const bh = bounds?.height;

  useEffect(() => {
    const box = bx !== undefined && by !== undefined && bw !== undefined && bh !== undefined ? { x: bx, y: by, width: bw, height: bh } : null;
    core.configure({ minZoom, maxZoom, bounds: box, wheel, drag, keyboard, zoomStep, panStep, duration });
  }, [core, minZoom, maxZoom, bx, by, bw, bh, wheel, drag, keyboard, zoomStep, panStep, duration]);

  useEffect(() => () => core.dispose(), [core]);

  return {
    stageProps: { ref: core.stageRef, onKeyDown: core.onKeyDown, ...(drag ? { style: DRAG_STYLE } : {}) },
    layerProps: core.layerProps,
    get: core.get,
    subscribe: core.subscribe,
    initialView: core.initialView,
    set: core.set,
    zoomBy: core.zoomBy,
    flyTo: core.flyTo,
    reveal: core.reveal,
    reset: core.reset,
    toStage: core.toStage,
    toWorld: core.toWorld,
    viewport: core.viewport,
  };
}

/** The parts of a camera `useCameraView` reads. */
export type CameraSource = Pick<SvgCamera, "get" | "subscribe" | "initialView">;

/**
 * Reads a `useSvgCamera` camera during render. With `select`, the component re-renders only when
 * the selected value changes (compared with `Object.is`, so return a primitive or a stable value,
 * never a new object); without it, on every camera frame. Server and hydration renders see the
 * `initial` camera, so markup matches.
 *
 *   const near = useCameraView(camera, (v) => v.k >= 2.5);          // show titles at close zoom
 *   const { labelScale } = useCameraView(camera);                    // every frame
 */
export function useCameraView(camera: CameraSource): CameraView;
export function useCameraView<T>(camera: CameraSource, select: (view: CameraView) => T): T;
export function useCameraView<T>(camera: CameraSource, select?: (view: CameraView) => T): T | CameraView {
  return useSyncExternalStore(
    camera.subscribe,
    () => (select ? select(camera.get()) : camera.get()),
    () => (select ? select(camera.initialView) : camera.initialView),
  );
}
