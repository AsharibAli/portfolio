"use client";

/**
 * Pointer gestures solved once: drag (threshold, pointer capture, cancel paths, taps and the
 * click that follows a drag). The cooperative wheel and pinch hooks (useCooperativeWheel,
 * usePinch, wheelDelta, isTrackpadPinch) live in `@/portfolios/kit/wheel`, imported by path.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, type MouseEvent, type PointerEvent } from "react";

/** Where a press or drag is. Coordinates are viewport CSS pixels (clientX/Y); times are event timestamps in ms. */
export interface DragInfo<T extends Element = Element> {
  pointerId: number;
  /** "mouse", "pen" or "touch". */
  pointerType: string;
  /** The element the handlers are spread on (the press's currentTarget). */
  element: T;
  startX: number;
  startY: number;
  x: number;
  y: number;
  /** `x - startX` and `y - startY`. */
  dx: number;
  dy: number;
  /** Timestamp of the press and of the latest event, in ms (same clock as `performance.now()`). */
  startTime: number;
  time: number;
}

export interface DragGestureOptions<T extends Element = Element> {
  /**
   * Distance in px a press must travel before it becomes a drag. Default 6 for
   * mouse and pen, 10 for touch. A number applies to every pointer type; 0
   * starts the drag on press (so there are no taps).
   */
  threshold?: number;
  /**
   * Capture the pointer once dragging, so moves and the release outside the
   * element still arrive. Default true. Without it only moves over the element
   * arrive, and a release outside ends the drag on the next move back over it.
   */
  capture?: boolean;
  /** When false, new presses are ignored and a press or drag in progress is cancelled. Default true. */
  enabled?: boolean;
  /** The press crossed the threshold. `onMove` follows for the same event. */
  onStart?: (info: DragInfo<T>, event: PointerEvent<T>) => void;
  onMove?: (info: DragInfo<T>, event: PointerEvent<T>) => void;
  /**
   * The drag ended. `cancelled` is true for pointercancel, lost pointer capture,
   * `enabled` turning false and unmount (then `event` is null). Every `onStart`
   * gets exactly one `onEnd`.
   */
  onEnd?: (info: DragInfo<T>, cancelled: boolean, event: PointerEvent<T> | null) => void;
  /** A press released before it became a drag. Pointer-only: keep a keyboard route (a button's onClick) too. */
  onTap?: (info: DragInfo<T>, event: PointerEvent<T>) => void;
}

/** Handlers to spread on the draggable element. Their identity is stable for the component's life. */
export interface DragGestureHandlers<T extends Element = Element> {
  onPointerDown: (event: PointerEvent<T>) => void;
  onPointerMove: (event: PointerEvent<T>) => void;
  onPointerUp: (event: PointerEvent<T>) => void;
  onPointerCancel: (event: PointerEvent<T>) => void;
  onLostPointerCapture: (event: PointerEvent<T>) => void;
  /**
   * Swallows the one click that follows a real drag (also one cancelled by lost
   * capture while the button stayed down), so a drag that starts or ends on a
   * child link or button doesn't activate it. Taps and keyboard clicks pass through.
   */
  onClickCapture: (event: MouseEvent<T>) => void;
}

interface Press<T extends Element> {
  pointerId: number;
  pointerType: string;
  element: T;
  startX: number;
  startY: number;
  x: number;
  y: number;
  startTime: number;
  time: number;
  threshold: number;
  dragging: boolean;
  captured: boolean;
}

/** A click this long after a drag's release is not the drag's click (covers delayed synthesized touch clicks). */
const CLICK_WINDOW_MS = 750;

function infoOf<T extends Element>(press: Press<T>): DragInfo<T> {
  return {
    pointerId: press.pointerId,
    pointerType: press.pointerType,
    element: press.element,
    startX: press.startX,
    startY: press.startY,
    x: press.x,
    y: press.y,
    dx: press.x - press.startX,
    dy: press.y - press.startY,
    startTime: press.startTime,
    time: press.time,
  };
}

function releaseCapture(press: Press<Element>): void {
  if (!press.captured) return;
  press.captured = false;
  try {
    if (press.element.hasPointerCapture(press.pointerId)) press.element.releasePointerCapture(press.pointerId);
  } catch {
    // The pointer is already gone.
  }
}

/**
 * Pointer drag with a movement threshold. Spread the returned handlers on the
 * element:
 *
 *   const drag = useDragGesture<HTMLDivElement>({ onMove: ({ dx, dy }) => pan(dx, dy) });
 *   return <div {...drag} className={styles.board}>…</div>;
 *
 * - Primary button only, one pointer at a time: a new press replaces a pending
 *   one, and other pointers are ignored while a drag runs.
 * - Captures the pointer once dragging (not on press, so clicks on children
 *   keep their normal target). pointercancel and lostpointercapture end the
 *   drag with `cancelled = true`.
 * - `onTap` fires for presses that never became drags; `onClickCapture`
 *   swallows exactly the click that follows a real drag.
 * - Handlers always call the latest callbacks (refreshed in a layout effect),
 *   and the handler object keeps one identity for the component's life.
 * - Hydration safe (no DOM access during render). Unmount, or `enabled`
 *   turning false, releases capture and ends a running drag as cancelled.
 *
 * It does not touch `touch-action` or `user-select`: set them in the
 * portfolio's CSS (e.g. `touch-action: none` for free 2D drags, `pan-y` for a
 * horizontal swiper, `user-select: none` on the handle), or the browser will
 * scroll or select text and fire pointercancel. Dragging is pointer-only, so
 * pair it with keyboard controls (arrow keys, buttons).
 */
export function useDragGesture<T extends Element = Element>(
  options: DragGestureOptions<T> = {},
): DragGestureHandlers<T> {
  const latest = useRef(options);
  const press = useRef<Press<T> | null>(null);
  /** Release time of the last drag, until its click arrives. */
  const clickGuard = useRef<number | null>(null);
  /** Pointer whose drag lost capture while still pressed; its release arms `clickGuard`. */
  const lostRelease = useRef<number | null>(null);

  useLayoutEffect(() => {
    latest.current = options;
  });

  const enabled = options.enabled ?? true;

  const handlers = useMemo<DragGestureHandlers<T>>(() => {
    const begin = (current: Press<T>, event: PointerEvent<T>) => {
      current.dragging = true;
      if (latest.current.capture ?? true) {
        try {
          current.element.setPointerCapture(current.pointerId);
          current.captured = true;
        } catch {
          // The pointer was released already; the drag continues uncaptured.
        }
      }
      latest.current.onStart?.(infoOf(current), event);
      if (press.current === current) latest.current.onMove?.(infoOf(current), event);
    };

    const finish = (event: PointerEvent<T>, cancelled: boolean) => {
      const current = press.current;
      if (!current || current.pointerId !== event.pointerId) return;
      press.current = null;
      current.x = event.clientX;
      current.y = event.clientY;
      current.time = event.timeStamp;
      releaseCapture(current);
      const info = infoOf(current);
      if (current.dragging) {
        if (!cancelled) clickGuard.current = event.timeStamp;
        latest.current.onEnd?.(info, cancelled, event);
      } else if (!cancelled) {
        latest.current.onTap?.(info, event);
      }
    };

    return {
      onPointerDown(event) {
        clickGuard.current = null;
        lostRelease.current = null;
        const { enabled = true, threshold = event.pointerType === "touch" ? 10 : 6 } = latest.current;
        if (!enabled || event.button !== 0) return;
        if (press.current?.dragging) return;
        const current: Press<T> = {
          pointerId: event.pointerId,
          pointerType: event.pointerType,
          element: event.currentTarget,
          startX: event.clientX,
          startY: event.clientY,
          x: event.clientX,
          y: event.clientY,
          startTime: event.timeStamp,
          time: event.timeStamp,
          threshold: Number.isFinite(threshold) ? Math.max(0, threshold) : 6,
          dragging: false,
          captured: false,
        };
        press.current = current;
        if (current.threshold === 0) begin(current, event);
      },

      onPointerMove(event) {
        const current = press.current;
        if (!current || current.pointerId !== event.pointerId) return;
        if ((event.buttons & 1) === 0) {
          // The release happened outside the element (no capture yet, or `capture: false`).
          if (current.dragging) finish(event, false);
          else press.current = null;
          return;
        }
        current.x = event.clientX;
        current.y = event.clientY;
        current.time = event.timeStamp;
        if (current.dragging) {
          latest.current.onMove?.(infoOf(current), event);
        } else if (Math.hypot(current.x - current.startX, current.y - current.startY) >= current.threshold) {
          begin(current, event);
        }
      },

      onPointerUp(event) {
        if (lostRelease.current === event.pointerId) {
          lostRelease.current = null;
          clickGuard.current = event.timeStamp;
        }
        finish(event, false);
      },

      onPointerCancel(event) {
        finish(event, true);
      },

      onLostPointerCapture(event) {
        const current = press.current;
        if (!current || current.pointerId !== event.pointerId || !current.captured) return;
        // Touch and pen start with implicit capture on the pressed child; moving it to the
        // element fires lostpointercapture on that child, which bubbles here. Only ours counts.
        if (event.target !== current.element) return;
        current.captured = false;
        finish(event, true);
        // A mouse or pen is still down: the click its release makes belongs to this drag.
        if (event.buttons !== 0) lostRelease.current = event.pointerId;
      },

      onClickCapture(event) {
        const releasedAt = clickGuard.current;
        if (releasedAt === null || event.detail === 0) return;
        clickGuard.current = null;
        if (event.timeStamp - releasedAt > CLICK_WINDOW_MS) return;
        event.preventDefault();
        event.stopPropagation();
      },
    };
  }, []);

  useEffect(() => {
    if (!enabled) return;
    return () => {
      const current = press.current;
      press.current = null;
      clickGuard.current = null;
      lostRelease.current = null;
      if (!current) return;
      releaseCapture(current);
      if (current.dragging) latest.current.onEnd?.(infoOf(current), true, null);
    };
  }, [enabled]);

  return handlers;
}
