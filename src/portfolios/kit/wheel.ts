"use client";

/**
 * Wheel and pinch, solved once: a cooperative wheel (a stage that leaves the page scroll alone
 * until armed) and pinch (arm-before-claim two-finger, trackpad and Safari pinch that never takes
 * the page's own zoom). Import by path, `@/portfolios/kit/wheel` (not re-exported from the kit
 * index, so only the pages that take wheels or pinches carry it). Drag stays in the index
 * (`useDragGesture` from `@/portfolios/kit`).
 *
 *   import { useCooperativeWheel, usePinch, wheelDelta, isTrackpadPinch } from "@/portfolios/kit/wheel";
 *
 * Hydration safe: nothing is read during render; `armed`, `hint`, `pinching` and `pageZoomed`
 * start from server-stable values, and every listener and timer is removed on unmount.
 */
import { useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";

/** The DOM pointer event (named apart from React's `PointerEvent`). */
type NativePointerEvent = globalThis.PointerEvent;

/** Safari's (non-standard) GestureEvent: `scale` is relative to the gesture's start. */
interface WebKitGestureEvent extends UIEvent {
  readonly scale: number;
  readonly clientX: number;
  readonly clientY: number;
}

/** CSS px per wheel line (deltaMode 1, Firefox mouse wheels): 3 lines a notch ≈ Chrome's 100–120 px notch. */
const WHEEL_LINE_PX = 40;
/** A wheel gesture (zoom or scroll) ends after this long without events. */
const WHEEL_IDLE_MS = 150;
/** Larger Ctrl+wheel deltas are mouse notches, never a trackpad pinch. */
const PINCH_WHEEL_MAX = 50;

/** A wheel movement in CSS px (positive: right / down). */
export interface WheelDelta {
  x: number;
  y: number;
}

/**
 * Pure. A wheel event's deltas in CSS px whatever its `deltaMode`: pixels as is, lines × 40,
 * pages × `pageHeight` (default 800). Unrounded; non-finite deltas count as 0.
 *
 *   wheelDelta({ deltaX: 0, deltaY: 3, deltaMode: 1 })  // { x: 0, y: 120 }
 */
export function wheelDelta(event: Pick<WheelEvent, "deltaX" | "deltaY" | "deltaMode">, pageHeight = 800): WheelDelta {
  const unit = event.deltaMode === 1 ? WHEEL_LINE_PX : event.deltaMode === 2 ? (pageHeight > 0 ? pageHeight : 800) : 1;
  return {
    x: Number.isFinite(event.deltaX) ? event.deltaX * unit : 0,
    y: Number.isFinite(event.deltaY) ? event.deltaY * unit : 0,
  };
}

/**
 * Pure. True when a Ctrl+wheel event looks like a trackpad pinch (browsers send pinches as
 * wheel events with `ctrlKey` set): pixel mode, |deltaY| under 50 and fractional. Mouse
 * Ctrl+wheel (line mode, whole notches, large deltas) and any wheel while the Control key is
 * physically held (`ctrlKeyDown`) are not pinches: they are the visitor's page zoom. A pinch
 * delta can land on a whole number now and then, so a running pinch should latch (usePinch
 * does).
 */
export function isTrackpadPinch(event: Pick<WheelEvent, "ctrlKey" | "deltaMode" | "deltaY">, ctrlKeyDown = false): boolean {
  if (!event.ctrlKey || ctrlKeyDown || event.deltaMode !== 0) return false;
  const dy = event.deltaY;
  return Number.isFinite(dy) && Math.abs(dy) < PINCH_WHEEL_MAX && !Number.isInteger(dy);
}

/* Whether the Control key is physically down. A pinch sets `ctrlKey` without a keydown. */
let ctrlDown = false;
let ctrlUsers = 0;
function onCtrlKey(event: KeyboardEvent): void {
  ctrlDown = event.key === "Control" ? event.type === "keydown" : event.ctrlKey;
}
function onCtrlReset(): void {
  ctrlDown = false;
}

/** Starts tracking the physical Control key (shared, ref-counted); returns the idempotent stop. */
function trackCtrl(): () => void {
  if (typeof window === "undefined") return () => {};
  if (ctrlUsers++ === 0) {
    window.addEventListener("keydown", onCtrlKey, true);
    window.addEventListener("keyup", onCtrlKey, true);
    window.addEventListener("blur", onCtrlReset);
  }
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    if (--ctrlUsers > 0) return;
    window.removeEventListener("keydown", onCtrlKey, true);
    window.removeEventListener("keyup", onCtrlKey, true);
    window.removeEventListener("blur", onCtrlReset);
    ctrlDown = false;
  };
}

/** Scrolls a horizontal scroller by a vertical wheel delta; false at (or within 1 px of) the end it is heading for. */
function scrollAlongX(element: Element, dy: number): boolean {
  const room = element.scrollWidth - element.clientWidth;
  if (room <= 1 || dy === 0) return false;
  const rtl = getComputedStyle(element).direction === "rtl";
  // Distance from the inline start; RTL scrollers run from 0 to -room.
  const position = Math.abs(element.scrollLeft);
  if (dy > 0 ? position >= room - 1 : position <= 1) return false;
  element.scrollBy({ left: rtl ? -dy : dy, behavior: "instant" });
  return true;
}

export interface CooperativeWheelOptions {
  /**
   * When a plain wheel belongs to the stage. "interaction" (default): after a press or focus
   * inside it, until Escape, a press or focus outside, the window losing focus, or a limit.
   * "always": every plain wheel (a stage that is the whole page). "never": plain wheels always
   * scroll the page (only Ctrl/⌘ zoom and the hint).
   */
  arm?: "interaction" | "always" | "never";
  /** Off: no listeners at all. Default true. Re-enabling keeps the armed flag; call `release()` if needed. */
  enabled?: boolean;
  /** Built-in for a horizontal scroller stage: an armed vertical wheel scrolls it sideways (RTL aware). Ignored when `onWheel` is given. */
  scrollAlong?: "x";
  /**
   * An armed plain wheel (deltas in px). Return false when nothing moved (at a limit): the event
   * then reaches the page and an "interaction" stage disarms. Otherwise it is `preventDefault`-ed.
   */
  onWheel?: (delta: WheelDelta, event: WheelEvent) => boolean | void;
  /** `idleMs` after the last consumed plain wheel (snap to a stop here). */
  onWheelEnd?: () => void;
  /** Default 150. */
  idleMs?: number;
  /**
   * Zoom wheels over the stage. A trackpad pinch (`isTrackpadPinch`: `pinch` is true) arrives
   * armed or not, as on embedded maps; a mouse Ctrl/⌘ + wheel (or any wheel while Control is
   * physically held) is the visitor's page zoom and arrives only with `zoomWheel: "any"` and only
   * while the stage is armed. Zoom with `wheelZoomFactor(event.deltaY, event.deltaMode,
   * event.ctrlKey)` from `@/portfolios/kit/spatial`. Return false to leave the event to the
   * browser. Without `onZoom`, Ctrl/⌘ + wheel is never touched (page zoom).
   */
  onZoom?: (event: WheelEvent, pinch: boolean) => boolean | void;
  /**
   * "pinch" (default): only trackpad pinches reach `onZoom`; mouse Ctrl/⌘ + wheel always stays
   * page zoom (WCAG 1.4.4). "any": a mouse Ctrl/⌘ + wheel also reaches `onZoom`, but only while
   * the stage is armed (never on an unarmed stage), so page zoom still works by moving off it or
   * pressing Escape; say so beside the stage.
   */
  zoomWheel?: "any" | "pinch";
  /** Show the one-time hint on the first unclaimed vertical wheel. Default true. */
  hint?: boolean;
  /** How long the hint shows, ms. Default 2500. */
  hintMs?: number;
}

export interface CooperativeWheel<T extends Element = HTMLElement> {
  /** Callback ref for the stage. */
  ref: (element: T | null) => void;
  /** Plain wheels belong to the stage now (style it: a hairline frame, "Esc releases"). False on the server and at hydration unless `arm: "always"`. */
  armed: boolean;
  /**
   * True for `hintMs` after the first plain vertical wheel the stage did not take (once per
   * mount): show "Click to scroll the frieze" or "Ctrl + scroll to zoom" (⌘ on Mac). Put it in
   * a polite live region or `aria-hidden` (it's pointer help, not content).
   */
  hint: boolean;
  arm: () => void;
  release: () => void;
  dismissHint: () => void;
}

/**
 * A stage that lets a plain wheel scroll the page until the visitor arms it, so scrolling past
 * never gets caught (technique: cooperative gestures, as on embedded maps).
 *
 *   // A horizontal frieze (a native x scroller): armed by click or focus, vertical wheel pans it.
 *   // Destructure: reading `.ref` off the result fails the compiler's refs lint (AUTHORING pitfall 34).
 *   const { ref, armed, hint } = useCooperativeWheel<HTMLDivElement>({ scrollAlong: "x" });
 *   <div ref={ref} className={s.frieze} data-armed={armed || undefined} tabIndex={0} aria-label="Frieze">…</div>
 *   {hint && <p className={s.hint} aria-hidden="true">Click the frieze, or use Shift + scroll</p>}
 *
 *   // A full-page stage: every plain wheel moves depth; Ctrl+wheel stays the browser's zoom.
 *   const { ref } = useCooperativeWheel<HTMLDivElement>({ arm: "always",
 *     onWheel: ({ y }) => setDepth((d) => clamp(d + y / 600, 0, 10)), onWheelEnd: snapDepth });
 *
 * - Plain wheel: unarmed, it is never touched (the page scrolls) and the first vertical one
 *   raises `hint`. Armed, it goes to `onWheel` (or `scrollAlong`) and is `preventDefault`-ed,
 *   unless it reports a limit (false): then it reaches the page and the stage disarms, so the
 *   wheel is never converted at a limit. Sideways (|x| > |y|) and Shift wheels on a
 *   `scrollAlong` stage stay native. Alt+wheel is never touched.
 * - Ctrl/⌘ + wheel: only with `onZoom`. A trackpad pinch reaches it armed or not; a mouse
 *   Ctrl/⌘ + wheel stays the browser's page zoom unless `zoomWheel: "any"` and the stage is armed.
 * - Arming ("interaction"): a pointer press or focus inside arms; Escape, a press or focus
 *   outside, or the window blurring releases. Keep a keyboard path too (arrows on the focused
 *   stage) and say how to release ("Esc releases").
 * - SSR and hydration: `armed` and `hint` start false (true for `arm: "always"`); nothing is
 *   read during render. Every listener (wheel is non-passive, on the stage only; Escape and
 *   outside presses on the document only while armed) and timer is removed on unmount.
 */
export function useCooperativeWheel<T extends Element = HTMLElement>(options: CooperativeWheelOptions = {}): CooperativeWheel<T> {
  const { arm: mode = "interaction", enabled = true } = options;
  const [element, setElement] = useState<T | null>(null);
  const [armedState, setArmedState] = useState(false);
  const [hint, setHint] = useState(false);
  const armedNow = useRef(false);
  const hintShown = useRef(false);
  const timers = useRef({ hint: 0, idle: 0 });

  const controls = useMemo(() => {
    const dismissHint = () => {
      if (timers.current.hint) window.clearTimeout(timers.current.hint);
      timers.current.hint = 0;
      setHint(false);
    };
    const setArmed = (next: boolean) => {
      if (armedNow.current === next) return;
      armedNow.current = next;
      setArmedState(next);
      if (next) dismissHint();
    };
    return { arm: () => setArmed(true), release: () => setArmed(false), dismissHint };
  }, []);

  const showHint = useEffectEvent(() => {
    if (options.hint === false || hintShown.current) return;
    hintShown.current = true;
    setHint(true);
    const ms = options.hintMs !== undefined && Number.isFinite(options.hintMs) ? Math.max(0, options.hintMs) : 2500;
    timers.current.hint = window.setTimeout(() => {
      timers.current.hint = 0;
      setHint(false);
    }, ms);
  });

  const onWheelEvent = useEffectEvent((event: WheelEvent, stage: T) => {
    if (event.ctrlKey || event.metaKey) {
      const onZoom = options.onZoom;
      if (!onZoom) return;
      const pinch = isTrackpadPinch(event, ctrlDown);
      if (!pinch) {
        // A mouse Ctrl/⌘ + wheel is page zoom: only an opted-in ("any"), armed stage takes it.
        if (options.zoomWheel !== "any") return;
        if (!(mode === "always" || (mode === "interaction" && armedNow.current))) return;
      }
      if (onZoom(event, pinch) === false) return;
      event.preventDefault();
      return;
    }
    if (event.altKey) return;
    const delta = wheelDelta(event, stage.clientHeight);
    if (delta.x === 0 && delta.y === 0) return;
    const vertical = Math.abs(delta.y) >= Math.abs(delta.x);
    const armed = mode === "always" || (mode === "interaction" && armedNow.current);
    if (!armed) {
      if (vertical && !event.shiftKey) showHint();
      return;
    }
    let consumed: boolean;
    if (options.onWheel) {
      consumed = options.onWheel(delta, event) !== false;
    } else if (options.scrollAlong === "x") {
      if (!vertical || event.shiftKey) return;
      consumed = scrollAlongX(stage, delta.y);
    } else {
      return;
    }
    if (!consumed) {
      if (mode === "interaction") controls.release();
      return;
    }
    event.preventDefault();
    if (timers.current.idle) window.clearTimeout(timers.current.idle);
    const idle = options.idleMs !== undefined && Number.isFinite(options.idleMs) ? Math.max(0, options.idleMs) : WHEEL_IDLE_MS;
    timers.current.idle = window.setTimeout(() => {
      timers.current.idle = 0;
      options.onWheelEnd?.();
    }, idle);
  });

  const onEnter = useEffectEvent(() => {
    if (mode === "interaction") controls.arm();
  });

  const zooms = options.onZoom !== undefined;

  useEffect(() => {
    if (!element || !enabled) return;
    const stage: Element = element;
    // Element's own event map has no wheel or focus events, so the listeners are typed as plain ones.
    const onWheel = ((event: WheelEvent) => onWheelEvent(event, element)) as EventListener;
    const onPress = () => onEnter();
    const onFocusOut = ((event: FocusEvent) => {
      const next = event.relatedTarget;
      if (next instanceof Node && !stage.contains(next)) controls.release();
    }) as EventListener;
    stage.addEventListener("wheel", onWheel, { passive: false });
    stage.addEventListener("pointerdown", onPress);
    stage.addEventListener("focusin", onPress);
    stage.addEventListener("focusout", onFocusOut);
    const stopCtrl = zooms ? trackCtrl() : null;
    const pending = timers.current;
    return () => {
      stage.removeEventListener("wheel", onWheel);
      stage.removeEventListener("pointerdown", onPress);
      stage.removeEventListener("focusin", onPress);
      stage.removeEventListener("focusout", onFocusOut);
      stopCtrl?.();
      if (pending.idle) window.clearTimeout(pending.idle);
      pending.idle = 0;
    };
  }, [element, enabled, zooms, controls]);

  const armed = enabled && (mode === "always" || (mode === "interaction" && armedState));

  useEffect(() => {
    if (!armed || mode !== "interaction" || !element) return;
    const doc = element.ownerDocument;
    const view = doc.defaultView;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") controls.release();
    };
    const onDown = (event: NativePointerEvent) => {
      if (!(event.target instanceof Node) || !element.contains(event.target)) controls.release();
    };
    const onBlur = () => controls.release();
    doc.addEventListener("keydown", onKey, true);
    doc.addEventListener("pointerdown", onDown, true);
    view?.addEventListener("blur", onBlur);
    return () => {
      doc.removeEventListener("keydown", onKey, true);
      doc.removeEventListener("pointerdown", onDown, true);
      view?.removeEventListener("blur", onBlur);
    };
  }, [armed, mode, element, controls]);

  useEffect(() => {
    const pending = timers.current;
    return () => {
      if (pending.hint) window.clearTimeout(pending.hint);
      if (pending.idle) window.clearTimeout(pending.idle);
      pending.hint = 0;
      pending.idle = 0;
    };
  }, []);

  return { ref: setElement, armed, hint, arm: controls.arm, release: controls.release, dismissHint: controls.dismissHint };
}

/** One pinch, as `usePinch` reports it. Coordinates are viewport CSS px; values are unrounded. */
export interface PinchInfo {
  /** "touch": two fingers on the element; "wheel": a trackpad pinch (Ctrl+wheel); "gesture": Safari's GestureEvents (macOS trackpad). */
  source: "touch" | "wheel" | "gesture";
  /** Size relative to the pinch's start (1 = unchanged; > 1 spread). */
  scale: number;
  /**
   * px. Touch: the change in finger distance since both fingers were down (follow it 1:1 for
   * a gap that opens between the fingers). Wheel and gesture: (scale − 1) × `pixelsPerScale`.
   */
  delta: number;
  /** The fingers' midpoint, or the cursor. */
  centerX: number;
  centerY: number;
}

export interface PinchOptions {
  /**
   * Arm-before-claim: nothing is listened to, claimed or prevented until true (the visitor
   * armed this element with a tap, click or key). While armed the element gets
   * `touch-action: none` (via `style`), so one finger no longer scrolls the page from it and a
   * pinch on it no longer zooms the page. The hook has no release of its own: give `armed` a
   * release path (required): Escape, a press outside the element and focus leaving it set it
   * false, as the usePinch example does. Simplest: feed it the `armed` of a
   * `useCooperativeWheel` on the same element, which releases on all three.
   */
  armed: boolean;
  /** A visitor-facing switch ("Pinch always zooms the page"); false acts like unarmed. Default true. */
  enabled?: boolean;
  /** Finger-distance change (px) before two touches are claimed as a pinch. Default 8. */
  threshold?: number;
  /** px per unit of scale for wheel and gesture pinches' `delta`. Default 200. */
  pixelsPerScale?: number;
  /** Take trackpad pinches (Ctrl+wheel). Default true. Mouse Ctrl+wheel is never taken. */
  wheel?: boolean;
  /** Take Safari GestureEvents. Default true. */
  gesture?: boolean;
  /** The pinch was claimed (info at that moment). */
  onStart?: (info: PinchInfo) => void;
  onChange?: (info: PinchInfo) => void;
  /** Every `onStart` gets one `onEnd`; `cancelled` for pointercancel, disarming, page zoom and unmount. */
  onEnd?: (info: PinchInfo, cancelled: boolean) => void;
}

export interface Pinch<T extends Element = HTMLElement> {
  /** Callback ref for the element that takes the pinch. */
  ref: (element: T | null) => void;
  /** `{ touchAction: "none" }` while claimable, else undefined (the browser's default). Merge with your style. */
  style: CSSProperties | undefined;
  /** armed, enabled, and the page isn't pinch-zoomed. */
  claimable: boolean;
  /** A claimed pinch is running. */
  pinching: boolean;
  /** The page is pinch-zoomed (visualViewport.scale > 1): claiming pauses so the visitor can zoom back out. False on the server and at hydration. */
  pageZoomed: boolean;
}

function subscribePageZoom(onChange: () => void): () => void {
  const viewport = typeof window === "undefined" ? null : window.visualViewport;
  if (!viewport) return () => {};
  viewport.addEventListener("resize", onChange);
  return () => viewport.removeEventListener("resize", onChange);
}

function readPageZoomed(): boolean {
  return (window.visualViewport?.scale ?? 1) > 1.01;
}

function serverPageZoomed(): boolean {
  return false;
}

const PINCH_STYLE: CSSProperties = Object.freeze({ touchAction: "none" });

interface PinchSession {
  source: PinchInfo["source"];
  ids: number[];
  startDistance: number;
  distance: number;
  scale: number;
  centerX: number;
  centerY: number;
  claimed: boolean;
}

/**
 * Pinch on one element without ever taking the page's own zoom: two fingers, a trackpad pinch
 * (Ctrl+wheel) or Safari's gesture events, only after the visitor armed the element.
 *
 *   // Arm and release with a cooperative wheel on the same element: a press or focus inside arms;
 *   // Escape, a press or focus outside, or the window blurring releases (a release path is required).
 *   const { ref: wheelRef, armed } = useCooperativeWheel<HTMLLIElement>({ arm: "interaction", hint: false });
 *   const gapRef = useRef<HTMLDivElement>(null);
 *   // Destructure: reading `.ref` off the result fails the compiler's refs lint (AUTHORING pitfall 34).
 *   const { ref: pinchRef, style } = usePinch<HTMLLIElement>({ armed,
 *     onChange: ({ delta }) => gapRef.current?.style.setProperty("--gap", `${round(Math.max(0, base + delta))}px`),
 *     onEnd: () => settleOnNearestLayer() });
 *   const ref = useCallback((el: HTMLLIElement | null) => { wheelRef(el); pinchRef(el); }, [wheelRef, pinchRef]);
 *   <li ref={ref} style={style} tabIndex={0} data-armed={armed || undefined} aria-label="Layers (Esc releases)">…</li>
 *
 *   // Or your own state: set it false on Escape, on a press outside and on focusout.
 *
 * - Unarmed, disabled (`enabled: false`) or while the page is pinch-zoomed
 *   (`visualViewport.scale` > 1): no listeners, default `touch-action`, nothing prevented, so
 *   the browser's pinch zoom works everywhere. A pinch in progress then ends as cancelled.
 * - Touch: the first two touch pointers on the element; claimed (pointer capture, `onStart`)
 *   once their distance changes by `threshold` px; one finger lifting ends it. Mouse and pen
 *   never pinch.
 * - Trackpad (Chrome, Edge, Firefox): Ctrl+wheel that `isTrackpadPinch` accepts, latched for
 *   the rest of that pinch; ends 150 ms after the last event. A mouse Ctrl+wheel (line mode,
 *   whole notches, |deltaY| ≥ 50) or any wheel while Control is physically held is never taken.
 *   scale ×= exp(−deltaY / 100) per event.
 * - Safari: gesturestart/change/end are `preventDefault`-ed on the armed element; on iOS the
 *   touch pointers drive the pinch and the gesture events only block page zoom there.
 * - Keep equal non-gesture paths (keys, buttons, a handle drag with `useDragGesture`).
 * - Callbacks fire per input event: write CSS variables in them (no React state per move);
 *   values are unrounded, so round what reaches markup. Reduced motion: direct manipulation
 *   follows the fingers; settle without springs in `onEnd`.
 * - SSR and hydration: `pinching` and `pageZoomed` start false; nothing is read during render.
 *   Every listener, capture and timer is removed when the element unmounts or stops being claimable.
 */
export function usePinch<T extends Element = HTMLElement>(options: PinchOptions): Pinch<T> {
  const { armed, enabled = true, wheel = true, gesture = true } = options;
  const [element, setElement] = useState<T | null>(null);
  const [pinching, setPinching] = useState(false);
  const pageZoomed = useSyncExternalStore(subscribePageZoom, readPageZoomed, serverPageZoomed);
  const claimable = armed && enabled && !pageZoomed;

  const settings = useEffectEvent(() => ({
    threshold: options.threshold !== undefined && Number.isFinite(options.threshold) ? Math.max(0, options.threshold) : 8,
    pixelsPerScale: options.pixelsPerScale !== undefined && Number.isFinite(options.pixelsPerScale) ? options.pixelsPerScale : 200,
  }));
  const report = useEffectEvent((phase: "start" | "change" | "end", info: PinchInfo, cancelled: boolean) => {
    if (phase === "start") options.onStart?.(info);
    else if (phase === "change") options.onChange?.(info);
    else options.onEnd?.(info, cancelled);
  });

  useEffect(() => {
    if (!element || !claimable) return;
    const pointers = new Map<number, { x: number; y: number }>();
    let session: PinchSession | null = null;
    let wheelTimer = 0;
    const stopCtrl = wheel ? trackCtrl() : null;

    const infoOf = (s: PinchSession): PinchInfo => ({
      source: s.source,
      scale: s.scale,
      delta: s.source === "touch" ? s.distance - s.startDistance : (s.scale - 1) * settings().pixelsPerScale,
      centerX: s.centerX,
      centerY: s.centerY,
    });

    const claim = (s: PinchSession) => {
      s.claimed = true;
      setPinching(true);
      report("start", infoOf(s), false);
    };

    const finish = (cancelled: boolean) => {
      const s = session;
      session = null;
      if (wheelTimer) window.clearTimeout(wheelTimer);
      wheelTimer = 0;
      if (!s) return;
      for (const id of s.ids) {
        try {
          if (element.hasPointerCapture(id)) element.releasePointerCapture(id);
        } catch {
          // Already released.
        }
      }
      if (!s.claimed) return;
      setPinching(false);
      report("end", infoOf(s), cancelled);
    };

    const onDown = (event: NativePointerEvent) => {
      if (event.pointerType !== "touch" || pointers.size >= 2) return;
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.size !== 2 || session) return;
      const ids = [...pointers.keys()];
      const [a, b] = [...pointers.values()];
      const distance = Math.hypot(b.x - a.x, b.y - a.y);
      session = {
        source: "touch",
        ids,
        startDistance: distance,
        distance,
        scale: 1,
        centerX: (a.x + b.x) / 2,
        centerY: (a.y + b.y) / 2,
        claimed: false,
      };
    };

    const onMove = (event: NativePointerEvent) => {
      const point = pointers.get(event.pointerId);
      if (!point) return;
      point.x = event.clientX;
      point.y = event.clientY;
      const s = session;
      if (!s || s.source !== "touch") return;
      const a = pointers.get(s.ids[0]);
      const b = pointers.get(s.ids[1]);
      if (!a || !b) return;
      s.distance = Math.hypot(b.x - a.x, b.y - a.y);
      s.scale = s.startDistance > 0 ? s.distance / s.startDistance : 1;
      s.centerX = (a.x + b.x) / 2;
      s.centerY = (a.y + b.y) / 2;
      if (!s.claimed) {
        if (Math.abs(s.distance - s.startDistance) < settings().threshold) return;
        for (const id of s.ids) {
          try {
            element.setPointerCapture(id);
          } catch {
            // The pointer is gone; its pointerup ends the pinch.
          }
        }
        claim(s);
      }
      if (session === s) report("change", infoOf(s), false);
    };

    const onUp = (event: NativePointerEvent) => {
      if (!pointers.delete(event.pointerId)) return;
      if (session?.source === "touch" && session.ids.includes(event.pointerId)) finish(event.type === "pointercancel");
    };

    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      const running = session;
      if (running && running.source !== "wheel") return;
      const latched = running !== null && event.deltaMode === 0 && Math.abs(event.deltaY) < PINCH_WHEEL_MAX && !ctrlDown;
      if (!latched && !isTrackpadPinch(event, ctrlDown)) return;
      event.preventDefault();
      let s = running;
      if (!s) {
        s = { source: "wheel", ids: [], startDistance: 0, distance: 0, scale: 1, centerX: event.clientX, centerY: event.clientY, claimed: false };
        session = s;
        claim(s);
        if (session !== s) return;
      }
      s.scale *= Math.exp(-event.deltaY / 100);
      s.centerX = event.clientX;
      s.centerY = event.clientY;
      report("change", infoOf(s), false);
      if (wheelTimer) window.clearTimeout(wheelTimer);
      const current = s;
      wheelTimer = window.setTimeout(() => {
        wheelTimer = 0;
        if (session === current) finish(false);
      }, WHEEL_IDLE_MS);
    };

    const onGestureStart = (event: Event) => {
      event.preventDefault();
      // iOS sends touch pointers too: they drive the pinch; the gesture events only block page zoom.
      if (session || pointers.size > 0) return;
      const g = event as WebKitGestureEvent;
      const s: PinchSession = { source: "gesture", ids: [], startDistance: 0, distance: 0, scale: 1, centerX: g.clientX, centerY: g.clientY, claimed: false };
      session = s;
      claim(s);
    };

    const onGestureChange = (event: Event) => {
      event.preventDefault();
      const s = session;
      if (!s || s.source !== "gesture") return;
      const g = event as WebKitGestureEvent;
      if (Number.isFinite(g.scale) && g.scale > 0) s.scale = g.scale;
      s.centerX = g.clientX;
      s.centerY = g.clientY;
      report("change", infoOf(s), false);
    };

    const onGestureEnd = (event: Event) => {
      event.preventDefault();
      if (session?.source === "gesture") finish(false);
    };

    const listeners: [string, EventListener, AddEventListenerOptions | undefined][] = [
      ["pointerdown", onDown as EventListener, undefined],
      ["pointermove", onMove as EventListener, undefined],
      ["pointerup", onUp as EventListener, undefined],
      ["pointercancel", onUp as EventListener, undefined],
    ];
    if (wheel) listeners.push(["wheel", onWheel as EventListener, { passive: false }]);
    if (gesture) {
      listeners.push(["gesturestart", onGestureStart, { passive: false }]);
      listeners.push(["gesturechange", onGestureChange, { passive: false }]);
      listeners.push(["gestureend", onGestureEnd, { passive: false }]);
    }
    for (const [type, fn, opts] of listeners) element.addEventListener(type, fn, opts);
    return () => {
      for (const [type, fn, opts] of listeners) element.removeEventListener(type, fn, opts);
      stopCtrl?.();
      finish(true);
      pointers.clear();
    };
  }, [element, claimable, wheel, gesture]);

  return {
    ref: setElement,
    style: claimable ? PINCH_STYLE : undefined,
    claimable,
    pinching: pinching && claimable,
    pageZoomed,
  };
}
