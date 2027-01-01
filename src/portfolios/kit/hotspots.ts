"use client";

/**
 * DOM buttons laid over a canvas, SVG or WebGL scene: the scene reports where its items are
 * (once, or every frame if it moves) and the layer moves real buttons there, so focus, names,
 * touch targets and screen readers stay native. Import by path: `@/portfolios/kit/hotspots`
 * (not re-exported from the kit index).
 *
 * - `useHotspotLayer`: the hook. Spread `layerProps` on an overlay laid exactly over the scene
 *   and `getItemProps(i)` on each button; the scene calls `place`/`placeAll`, which write CSS
 *   transforms straight onto the buttons (no React render per frame).
 * - `hotspotRovingNext` (pure): the arrow/Home/End target among the visible items, built on
 *   kit/spatial's `spatialNext`.
 * - `fitViewBox` (pure): the viewBox → CSS px mapping of an SVG's preserveAspectRatio.
 *
 * The per-frame write is the three.js CSS2DRenderer approach (MIT): one
 * `translate(px) translate(-anchor%)` transform per element, culled elements hidden.
 */
import { useEffect, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { RovingKey } from "./a11y";
import { round } from "./geometry";
import { spatialDirectionOf, spatialNext, type SpatialNextOptions, type SpatialPoint } from "./spatial";

/* ── Pure helpers ────────────────────────────────────────────────────── */

/** A scene's coordinate box, as an SVG `viewBox` (x and y default to 0). */
export interface HotspotViewBox {
  readonly x?: number;
  readonly y?: number;
  readonly width: number;
  readonly height: number;
}

/**
 * How a viewBox fills the layer, as SVG `preserveAspectRatio`: "meet" = `xMidYMid meet` (the
 * SVG default: whole box visible, centred), "slice" = `xMidYMid slice` (box covers the layer,
 * centred), "stretch" = `none`.
 */
export type HotspotFit = "meet" | "slice" | "stretch";

/** layer px = scene unit × scale + offset, per axis. */
export interface ViewBoxFit {
  readonly scaleX: number;
  readonly scaleY: number;
  readonly offsetX: number;
  readonly offsetY: number;
}

const IDENTITY_FIT: ViewBoxFit = Object.freeze({ scaleX: 1, scaleY: 1, offsetX: 0, offsetY: 0 });

/**
 * Pure, unrounded. The mapping from `viewBox` units to the CSS px of a `width` × `height` box,
 * as an `<svg viewBox>` with that `fit` draws it. Identity for a missing or degenerate viewBox
 * (non-finite, or a side ≤ 0) and for a non-finite or negative layer size.
 *
 *   fitViewBox({ width: 1600, height: 1000 }, 800, 800)  // { scaleX: 0.5, scaleY: 0.5, offsetX: 0, offsetY: 150 }
 */
export function fitViewBox(viewBox: HotspotViewBox | undefined, width: number, height: number, fit: HotspotFit = "meet"): ViewBoxFit {
  if (!viewBox) return IDENTITY_FIT;
  const vx = viewBox.x ?? 0;
  const vy = viewBox.y ?? 0;
  const { width: vw, height: vh } = viewBox;
  const valid = [vx, vy, vw, vh, width, height].every(Number.isFinite) && vw > 0 && vh > 0 && width >= 0 && height >= 0;
  if (!valid) return IDENTITY_FIT;
  if (fit === "stretch") return { scaleX: width / vw, scaleY: height / vh, offsetX: -vx * (width / vw), offsetY: -vy * (height / vh) };
  const scale = fit === "slice" ? Math.max(width / vw, height / vh) : Math.min(width / vw, height / vh);
  return {
    scaleX: scale,
    scaleY: scale,
    offsetX: (width - vw * scale) / 2 - vx * scale,
    offsetY: (height - vh * scale) / 2 - vy * scale,
  };
}

/** `spatialNext` options the layer's arrow keys use (`candidates` is the layer's own). */
export type HotspotNavOptions = Omit<SpatialNextOptions, "candidates">;

const HIDDEN_POINT: SpatialPoint = Object.freeze({ x: Number.NaN, y: Number.NaN });

/**
 * Pure. Where a key moves focus among hotspots, or null when the key isn't a navigation key
 * (or no item is visible), so the caller leaves the event alone. `points[i]` is item i's
 * position, null (or missing) while it is hidden or off stage; hidden items are never chosen.
 *
 * - Arrows: `spatialNext` from `index` (the nearest visible item that way, within its cone);
 *   with nothing that way, returns `index` itself ("handled, call preventDefault").
 * - Home / End: the first / last visible item in index order (data order, not screen order).
 * - From a hidden or out-of-range `index`, arrows enter at the first visible item
 *   (Right/Down) or the last (Left/Up).
 * - Alt, Ctrl, Meta and Shift combinations return null.
 *
 *   hotspotRovingNext("ArrowRight", 0, [{ x: 0, y: 0 }, null, { x: 90, y: 4 }])  // 2
 */
export function hotspotRovingNext(
  key: string | RovingKey,
  index: number,
  points: readonly (SpatialPoint | null | undefined)[],
  options: HotspotNavOptions = {},
): number | null {
  const input = typeof key === "string" ? { key } : key;
  const plain = !(input.altKey || input.ctrlKey || input.metaKey || input.shiftKey);
  const home = plain && input.key === "Home";
  const end = plain && input.key === "End";
  const direction = spatialDirectionOf(input);
  if (!home && !end && direction === null) return null;
  let first = -1;
  let last = -1;
  const usable: SpatialPoint[] = points.map((point, i) => {
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return HIDDEN_POINT;
    if (first < 0) first = i;
    last = i;
    return point;
  });
  if (first < 0) return null;
  if (home) return first;
  if (end || direction === null) return last;
  if (!(Number.isInteger(index) && usable[index] !== undefined && usable[index] !== HIDDEN_POINT)) {
    return direction === "left" || direction === "up" ? last : first;
  }
  const { cone, offAxisWeight, fallback, wrap } = options;
  return spatialNext(usable, index, direction, { cone, offAxisWeight, fallback, wrap }) ?? index;
}

/* ── The layer ───────────────────────────────────────────────────────── */

/** Where one item is, in scene units (CSS px of the layer, or `viewBox` units). */
export interface HotspotPlacement {
  /** The item's anchor point (its centre by default, see `anchor`). */
  readonly x: number;
  readonly y: number;
  /** Hit box size in scene units; floored at `minSize` CSS px. Omit to let CSS size the button. */
  readonly width?: number;
  readonly height?: number;
  /** false hides the item (occluded, behind the camera, not drawn). Default true. */
  readonly visible?: boolean;
}

export interface HotspotLayerOptions extends HotspotNavOptions {
  /**
   * The scene's coordinate box, when placements are not in the layer's CSS px: an SVG scene
   * reports positions in its own viewBox units and the layer maps them at every resize (and
   * re-applies the last placements itself, so a still scene places once). Omit for CSS px of
   * the layer (canvas and WebGL scenes projecting to their own CSS size).
   */
  viewBox?: HotspotViewBox;
  /** How `viewBox` fills the layer; match the SVG's preserveAspectRatio. Default "meet". */
  fit?: HotspotFit;
  /** Minimum hit area of every button in CSS px (min-width/min-height). Default 44. */
  minSize?: number;
  /** Which point of the button sits on the placement, as fractions of its box. Default [0.5, 0.5]. */
  anchor?: readonly [number, number];
  /**
   * How far (CSS px) an anchor may lie outside the layer and still count as on stage. Items
   * further out are hidden and skipped by the keys. Default 0 (the anchor must be inside).
   */
  margin?: number;
  /** Freeze while the pointer is over a hotspot too, not only while focus is in the layer. Default true. */
  freezeOnHover?: boolean;
  /**
   * Called when the layer freezes (focus enters it, or the pointer rests on a hotspot) and
   * thaws. Stop or slow the scene's motion while frozen, so a focused or pointed-at target
   * holds still. The scene can also read `isFrozen()` per frame or `subscribe`.
   */
  onFreezeChange?: (frozen: boolean) => void;
  /** Move focus with `preventScroll` (keys and `focus()`), so a scrolled stage doesn't jump. Default true. */
  preventScroll?: boolean;
}

/** Props for the overlay element (an absolutely positioned box over the scene). */
export interface HotspotLayerProps {
  ref: (element: HTMLElement | null) => (() => void) | undefined;
  style: CSSProperties;
}

/** Props for each hotspot button. */
export interface HotspotItemProps {
  ref: (element: HTMLElement | null) => (() => void) | undefined;
  tabIndex: -1;
  style: CSSProperties;
  onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
  "data-hotspot": number;
}

/** A layer size in CSS px. */
export interface HotspotLayerSize {
  readonly width: number;
  readonly height: number;
}

export interface HotspotLayer {
  /** Spread on the overlay element. Merge `style` if you pass your own. */
  layerProps: HotspotLayerProps;
  /** Spread on item i's button; compose `ref`/`onKeyDown`/`style` if you pass your own. */
  getItemProps: (index: number) => HotspotItemProps;
  /** Places item i (null hides it). Writes its transform at once; call it from the scene's frame. */
  place: (index: number, placement: HotspotPlacement | null | undefined) => void;
  /** Places every item: entry i for item i; missing or null entries (and items past the end) hide. */
  placeAll: (placements: readonly (HotspotPlacement | null | undefined)[]) => void;
  /** True while focus is in the layer or the pointer rests on a hotspot. */
  isFrozen: () => boolean;
  /** Calls `listener(frozen)` on every freeze change; returns the unsubscribe. */
  subscribe: (listener: (frozen: boolean) => void) => () => void;
  /** The layer's current size in CSS px (0 × 0 before mount). */
  size: () => HotspotLayerSize;
  /** Whether item i is currently shown (placed, visible and on stage). */
  isVisible: (index: number) => boolean;
  /** The item that holds the tab stop when visible (the last one focused; 0 at first). */
  getActive: () => number;
  /** Focuses item i if it is shown; returns whether it took focus. */
  focus: (index: number, options?: FocusOptions) => boolean;
}

/** The part of a layer a scene module needs (pass this to a lazily loaded scene). */
export type HotspotSink = Pick<HotspotLayer, "place" | "placeAll" | "isFrozen" | "subscribe" | "size">;

interface Slot {
  placement: HotspotPlacement | null;
  element: HTMLElement | null;
  shown: boolean;
  x: number;
  y: number;
  sizedWidth: boolean;
  sizedHeight: boolean;
}

interface Config {
  viewBox: HotspotViewBox | undefined;
  fit: HotspotFit;
  minSize: number;
  anchorX: number;
  anchorY: number;
  margin: number;
  freezeOnHover: boolean;
  preventScroll: boolean;
  nav: HotspotNavOptions;
  onFreezeChange: ((frozen: boolean) => void) | undefined;
}

const LAYER_STYLE: CSSProperties = Object.freeze({ position: "absolute", inset: 0, pointerEvents: "none" });

function finiteOr(value: number | undefined, fallback: number, min = -Infinity): number {
  return value !== undefined && Number.isFinite(value) && value >= min ? value : fallback;
}

function resolveConfig(options: HotspotLayerOptions): Config {
  const [ax, ay] = options.anchor ?? [0.5, 0.5];
  const { cone, offAxisWeight, fallback, wrap } = options;
  return {
    viewBox: options.viewBox,
    fit: options.fit ?? "meet",
    minSize: finiteOr(options.minSize, 44, 0),
    anchorX: finiteOr(ax, 0.5),
    anchorY: finiteOr(ay, 0.5),
    margin: finiteOr(options.margin, 0),
    freezeOnHover: options.freezeOnHover ?? true,
    preventScroll: options.preventScroll ?? true,
    nav: { cone, offAxisWeight, fallback, wrap },
    onFreezeChange: options.onFreezeChange,
  };
}

function sameViewBox(a: HotspotViewBox | undefined, b: HotspotViewBox | undefined): boolean {
  if (!a || !b) return a === b;
  return (a.x ?? 0) === (b.x ?? 0) && (a.y ?? 0) === (b.y ?? 0) && a.width === b.width && a.height === b.height;
}

function createHotspotCore() {
  let config = resolveConfig({});
  const slots: Slot[] = [];
  const indexOf = new Map<Element, number>();
  const listeners = new Set<(frozen: boolean) => void>();
  const refs = new Map<number, (element: HTMLElement | null) => (() => void) | undefined>();
  const keyHandlers = new Map<number, (event: ReactKeyboardEvent<HTMLElement>) => void>();
  let root: HTMLElement | null = null;
  let detachRoot: (() => void) | null = null;
  let width = 0;
  let height = 0;
  let fit = IDENTITY_FIT;
  let active = 0;
  let stop = -1;
  let focused = -1;
  let hovered = -1;
  let focusWithin = false;
  let frozen = false;

  const slotAt = (index: number): Slot => {
    while (slots.length <= index) {
      slots.push({ placement: null, element: null, shown: false, x: 0, y: 0, sizedWidth: false, sizedHeight: false });
    }
    return slots[index];
  };

  const updateFrozen = () => {
    const next = focusWithin || (config.freezeOnHover && hovered >= 0);
    if (next === frozen) return;
    frozen = next;
    config.onFreezeChange?.(next);
    listeners.forEach((listener) => listener(next));
  };

  /** One item holds tabIndex 0: the active one when shown, else the first shown. */
  const updateStop = () => {
    let next = slots[active]?.shown && slots[active].element ? active : -1;
    if (next < 0) next = slots.findIndex((slot) => slot.shown && slot.element !== null);
    if (next === stop) return;
    const previous = slots[stop]?.element;
    if (previous) previous.tabIndex = -1;
    const element = slots[next]?.element;
    if (element) element.tabIndex = 0;
    stop = next;
  };

  /** Writes item i's transform, size and visibility from its placement. No layout reads. */
  const apply = (index: number) => {
    const slot = slots[index];
    const element = slot?.element;
    if (!slot || !element) return;
    const placement = slot.placement;
    let show = false;
    let x = 0;
    let y = 0;
    if (placement && placement.visible !== false && Number.isFinite(placement.x) && Number.isFinite(placement.y)) {
      x = placement.x * fit.scaleX + fit.offsetX;
      y = placement.y * fit.scaleY + fit.offsetY;
      const m = config.margin;
      show = width > 0 && height > 0 && x >= -m && x <= width + m && y >= -m && y <= height + m;
    }
    // The focused item never vanishes under the visitor: it keeps its last place until blur.
    if (!show && index === focused) return;
    const style = element.style;
    if (show && placement) {
      slot.x = x;
      slot.y = y;
      style.transform = `translate(${round(x)}px, ${round(y)}px) translate(${round(-config.anchorX * 100)}%, ${round(-config.anchorY * 100)}%)`;
      const w = placement.width;
      const h = placement.height;
      if (w !== undefined && Number.isFinite(w) && w > 0) {
        style.width = `${round(Math.max(config.minSize, w * fit.scaleX))}px`;
        slot.sizedWidth = true;
      } else if (slot.sizedWidth) {
        style.width = "";
        slot.sizedWidth = false;
      }
      if (h !== undefined && Number.isFinite(h) && h > 0) {
        style.height = `${round(Math.max(config.minSize, h * fit.scaleY))}px`;
        slot.sizedHeight = true;
      } else if (slot.sizedHeight) {
        style.height = "";
        slot.sizedHeight = false;
      }
    }
    if (show !== slot.shown) {
      slot.shown = show;
      style.visibility = show ? "visible" : "hidden";
    }
  };

  const applyAll = () => {
    for (let i = 0; i < slots.length; i++) apply(i);
    updateStop();
  };

  const measure = () => {
    if (!root) return;
    width = root.clientWidth;
    height = root.clientHeight;
    fit = fitViewBox(config.viewBox, width, height, config.fit);
  };

  const itemOf = (target: EventTarget | null): number => {
    if (!(target instanceof Element) || !root) return -1;
    const element = target.closest("[data-hotspot]");
    return element && root.contains(element) ? (indexOf.get(element) ?? -1) : -1;
  };

  const attachRoot = (element: HTMLElement) => {
    root = element;
    const onFocusIn = (event: FocusEvent) => {
      focusWithin = true;
      const index = itemOf(event.target);
      if (index >= 0) {
        focused = index;
        active = index;
        updateStop();
      }
      updateFrozen();
    };
    const onFocusOut = (event: FocusEvent) => {
      const leaving = focused;
      focused = -1;
      if (leaving >= 0) {
        apply(leaving); // A hide that arrived while it had focus lands now.
        updateStop();
      }
      const next = event.relatedTarget;
      focusWithin = next instanceof Node && element.contains(next);
      updateFrozen();
    };
    const onPointerOver = (event: PointerEvent) => {
      hovered = itemOf(event.target);
      updateFrozen();
    };
    const onPointerOut = (event: PointerEvent) => {
      if (itemOf(event.relatedTarget) === hovered && hovered >= 0) return;
      hovered = -1;
      updateFrozen();
    };
    element.addEventListener("focusin", onFocusIn);
    element.addEventListener("focusout", onFocusOut);
    element.addEventListener("pointerover", onPointerOver);
    element.addEventListener("pointerout", onPointerOut);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
      measure();
      applyAll();
    });
    observer?.observe(element);
    measure();
    applyAll();
    detachRoot = () => {
      element.removeEventListener("focusin", onFocusIn);
      element.removeEventListener("focusout", onFocusOut);
      element.removeEventListener("pointerover", onPointerOver);
      element.removeEventListener("pointerout", onPointerOut);
      observer?.disconnect();
      if (root === element) root = null;
      focusWithin = false;
      hovered = -1;
      focused = -1;
      width = 0;
      height = 0;
      updateFrozen();
    };
  };

  /** Idempotent; also tears down on a null call (refs without cleanup support). */
  const rootRef = (element: HTMLElement | null): (() => void) | undefined => {
    if (element !== root || !element) {
      const previous = detachRoot;
      detachRoot = null;
      previous?.();
      if (!element) return undefined;
      attachRoot(element);
    }
    const detach = detachRoot;
    return () => {
      if (detachRoot === detach) {
        detachRoot = null;
        detach?.();
      }
    };
  };

  const itemRef = (index: number) => {
    let cached = refs.get(index);
    if (cached) return cached;
    cached = (element: HTMLElement | null) => {
      if (!element) return undefined;
      const slot = slotAt(index);
      const previous = slot.element;
      if (previous && previous !== element) indexOf.delete(previous);
      slot.element = element;
      slot.shown = false;
      slot.sizedWidth = false;
      slot.sizedHeight = false;
      indexOf.set(element, index);
      element.tabIndex = -1;
      element.style.visibility = "hidden";
      if (stop === index) stop = -1;
      apply(index);
      updateStop();
      return () => {
        if (slot.element !== element) return;
        slot.element = null;
        slot.shown = false;
        indexOf.delete(element);
        if (stop === index) stop = -1;
        if (focused === index) {
          focused = -1;
          const current = element.ownerDocument.activeElement;
          focusWithin = root !== null && current !== null && root.contains(current);
        }
        if (hovered === index) hovered = -1;
        updateStop();
        updateFrozen();
      };
    };
    refs.set(index, cached);
    return cached;
  };

  const focusIndex = (index: number, options?: FocusOptions): boolean => {
    const slot = slots[index];
    const element = slot?.element;
    if (!slot || !element || !slot.shown) return false;
    element.focus({ preventScroll: config.preventScroll, ...options });
    return element.ownerDocument.activeElement === element;
  };

  const itemKeyDown = (index: number) => {
    let cached = keyHandlers.get(index);
    if (cached) return cached;
    cached = (event: ReactKeyboardEvent<HTMLElement>) => {
      if (event.defaultPrevented || event.target !== event.currentTarget || event.nativeEvent.isComposing) return;
      const points = slots.map((slot) => (slot.shown && slot.element ? { x: slot.x, y: slot.y } : null));
      const next = hotspotRovingNext(event, index, points, config.nav);
      if (next === null) return;
      event.preventDefault();
      if (next !== index) focusIndex(next);
    };
    keyHandlers.set(index, cached);
    return cached;
  };

  const place = (index: number, placement: HotspotPlacement | null | undefined) => {
    if (!Number.isInteger(index) || index < 0) return;
    const slot = slotAt(index);
    slot.placement = placement ?? null;
    const wasShown = slot.shown;
    apply(index);
    if (slot.shown !== wasShown) updateStop();
  };

  const placeAll = (placements: readonly (HotspotPlacement | null | undefined)[]) => {
    let changed = false;
    const count = Math.max(placements.length, slots.length);
    for (let i = 0; i < count; i++) {
      const slot = slotAt(i);
      slot.placement = placements[i] ?? null;
      const wasShown = slot.shown;
      apply(i);
      if (slot.shown !== wasShown) changed = true;
    }
    if (changed) updateStop();
  };

  const configure = (options: HotspotLayerOptions) => {
    const previous = config;
    config = resolveConfig(options);
    const geometry =
      !sameViewBox(previous.viewBox, config.viewBox) ||
      previous.fit !== config.fit ||
      previous.minSize !== config.minSize ||
      previous.anchorX !== config.anchorX ||
      previous.anchorY !== config.anchorY ||
      previous.margin !== config.margin;
    if (geometry) {
      measure();
      applyAll();
    }
    if (previous.freezeOnHover !== config.freezeOnHover) updateFrozen();
  };

  return {
    rootRef,
    itemRef,
    itemKeyDown,
    place,
    placeAll,
    configure,
    focus: focusIndex,
    isFrozen: () => frozen,
    subscribe: (listener: (frozen: boolean) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    size: (): HotspotLayerSize => ({ width, height }),
    isVisible: (index: number) => slots[index]?.shown === true,
    getActive: () => active,
    dispose: () => listeners.clear(),
  };
}

/**
 * DOM hotspots over a moving or still scene (canvas, SVG, WebGL). The scene reports positions;
 * the layer writes them as CSS transforms, keeps the buttons' hit areas at least 44 px, moves
 * focus between them spatially with the arrows, and tells the scene to hold still while a
 * hotspot has focus or the pointer.
 *
 *   const layer = useHotspotLayer({ onFreezeChange: (still) => (paused.current = still) });
 *   <div className={s.stage}>                        // position: relative
 *     <canvas aria-hidden ref={canvasRef} />
 *     <div {...layer.layerProps} role="group" aria-label="Props on the plinth">
 *       {props.map((p, i) => (
 *         <button key={p.id} type="button" {...layer.getItemProps(i)} className={s.hotspot}
 *           aria-label={p.name} onClick={() => open(i)} />
 *       ))}
 *     </div>
 *   </div>
 *   // in the scene's frame, after drawing (CSS px of the layer):
 *   layer.placeAll(props.map((p) => ({ x: p.sx, y: p.sy, width: p.w, height: p.h, visible: p.front })));
 *   // an SVG scene places once in viewBox units and lets the layer follow resizes:
 *   const layer = useHotspotLayer({ viewBox: { width: 1600, height: 1000 } });
 *   const { placeAll } = layer;                      // stable; list the data it places too
 *   useEffect(() => placeAll(objects.map((o) => o.hit)), [placeAll, objects]);
 *
 * - No React render per frame: `place`/`placeAll` write `transform`, `visibility` and
 *   (optionally) `width`/`height` on the buttons directly, rounded to 0.01 px, with no layout
 *   reads (the layer size comes from a ResizeObserver). Call them as often as the scene draws.
 * - Layer: `layerProps.style` is `position: absolute; inset: 0; pointer-events: none` (the
 *   buttons get `pointer-events: auto`), so lay it over the scene in a positioned parent and
 *   drags on the scene still work. Coordinates are the layer's padding-box CSS px, or `viewBox`
 *   units. Items with a non-finite position, `visible: false`, or an anchor outside the layer
 *   (plus `margin`) are hidden with `visibility: hidden`: out of the tab order, the pointer's
 *   way and the accessibility tree. Every item starts hidden until it is placed.
 * - Buttons: do not set `transform`, `visibility`, `left`, `top`, `width` or `height` on them in
 *   CSS or style (the layer owns those); style everything else. `min-width`/`min-height` are
 *   `minSize` (44 px); a placement's `width`/`height` grows the hit box past that.
 * - Keyboard: one visible item holds the tab stop (the last focused, else the first visible),
 *   so Tab enters and leaves the layer in one step; arrows move to the nearest visible item that
 *   way (`hotspotRovingNext`, kit/spatial), Home/End to the first/last visible one. Handled
 *   keys call preventDefault, so page `useKey` bindings skip them; Enter/Space are the native
 *   button's. Keep a DOM list equivalent of every item (screen-reader users browse; hidden items
 *   are unreachable here).
 * - Freeze: `isFrozen()` is true while focus is anywhere in the layer, or (with
 *   `freezeOnHover`) while the pointer rests on a hotspot; `onFreezeChange` and `subscribe`
 *   report each change. Stop the scene's motion then, so targets don't slide away. The focused
 *   item is never hidden under the visitor: a hide that arrives while it has focus waits for blur.
 * - Reduced motion is the scene's job (the layer only follows what it reports).
 * - Hydration safe: render output is fixed props (every item `tabIndex=-1`, hidden); nothing
 *   touches the DOM before mount. The ref callbacks attach the listeners and the ResizeObserver
 *   and remove them on unmount; cached per index, so re-renders don't re-register. The returned
 *   functions are stable; `place`, `placeAll`, `isFrozen`, `subscribe` and `size` form a
 *   `HotspotSink` you can hand to a lazily loaded scene module.
 */
export function useHotspotLayer(options: HotspotLayerOptions = {}): HotspotLayer {
  const [core] = useState(createHotspotCore);

  useEffect(() => {
    core.configure(options);
  });

  useEffect(() => () => core.dispose(), [core]);

  const minSize = finiteOr(options.minSize, 44, 0);
  const itemStyle: CSSProperties = {
    position: "absolute",
    left: 0,
    top: 0,
    minWidth: minSize,
    minHeight: minSize,
    boxSizing: "border-box",
    visibility: "hidden",
    pointerEvents: "auto",
  };

  return {
    layerProps: { ref: core.rootRef, style: LAYER_STYLE },
    getItemProps: (index: number): HotspotItemProps => ({
      ref: core.itemRef(index),
      tabIndex: -1,
      style: itemStyle,
      onKeyDown: core.itemKeyDown(index),
      "data-hotspot": index,
    }),
    place: core.place,
    placeAll: core.placeAll,
    isFrozen: core.isFrozen,
    subscribe: core.subscribe,
    size: core.size,
    isVisible: core.isVisible,
    getActive: core.getActive,
    focus: core.focus,
  };
}
