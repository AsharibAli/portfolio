"use client";

/**
 * Value controls that follow the WAI-ARIA APG: sliders (linear or angular, with wraparound,
 * named stops, RTL) and scrubbable numbers (spinbuttons you can drag sideways or type into).
 * Keyboard first, pointer second; one `onChange` call per real change.
 *
 *   import { useSlider, useScrubValue } from "@/portfolios/kit/controls";
 *
 * Import by path (not re-exported from the kit index). Prefer a styled native
 * `<input type="range">` when the visual is a thumb on a track; use `useSlider` when it isn't
 * (a dial, a rail of named stops, a seam) or when you need wraparound or named stops.
 *
 * Pure helpers (no React, no DOM): `snapToStep`, `stepBy`, `lastValue`, `fractionOf`,
 * `valueAtFraction`, `stopAt`, `rubberBand`.
 */
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";
import { prefersReducedMotion } from "./a11y";
import { angleDelta, mod, round } from "./geometry";
import { stepDecimals, trimFloat } from "./scale";

/* ── Pure value maths ────────────────────────────────────────────────── */

/**
 * A value domain. `min`/`max` may be ±Infinity (a spinbutton without bounds); then the step
 * grid starts at the finite end (or 0). With `wrap`, the domain is a circle: values live in
 * [min, max) and max ≡ min (period max − min), so degrees are `{ min: 0, max: 360, step: 15,
 * wrap: true }` (0…345) and N planes are `{ min: 0, max: N, step: 1, wrap: true }` (0…N−1).
 * `wrap` needs finite bounds and is ignored otherwise. Without `wrap`, `max` is inclusive
 * (indices 0…n−1 take `max: n - 1`); with it, `max` is the seam and never a value.
 */
export interface ValueRange {
  min: number;
  max: number;
  /** Grid spacing from `min`; values snap to it. Default 1. Non-positive or non-finite: 1. */
  step?: number;
  wrap?: boolean;
}

interface Domain {
  min: number;
  max: number;
  step: number;
  wrap: boolean;
  origin: number;
  decimals: number;
}

function domainOf(range: ValueRange): Domain {
  let min = Number.isNaN(range.min) ? 0 : range.min;
  let max = Number.isNaN(range.max) ? 0 : range.max;
  if (max < min) [min, max] = [max, min];
  const step = range.step !== undefined && Number.isFinite(range.step) && range.step > 0 ? range.step : 1;
  const origin = Number.isFinite(min) ? min : Number.isFinite(max) ? max : 0;
  const wrap = range.wrap === true && Number.isFinite(min) && Number.isFinite(max) && max > min;
  return { min, max, step, wrap, origin, decimals: Math.max(stepDecimals(step), stepDecimals(origin)) };
}

/** Rounds away grid noise: 0.1 + 0.2 → 0.3 at the domain's decimals. */
function tidy(value: number, d: Domain): number {
  return Number.isFinite(value) ? round(value, Math.min(12, d.decimals)) : value;
}

function clampTo(value: number, d: Domain): number {
  return Math.min(d.max, Math.max(d.min, value));
}

/** On a circle: the grid value nearest `value`, where the point max counts as min. */
function snapCircular(value: number, d: Domain): number {
  const period = d.max - d.min;
  const v = d.min + mod(value - d.min, period);
  const k = Math.round((v - d.min) / d.step);
  const out = d.min + k * d.step;
  // The seam (max ≡ min) is a grid point too: take it when it is the nearer one.
  if (out >= d.max - 1e-9 * period || d.max - v < Math.abs(v - out)) return d.min;
  return tidy(out, d);
}

/**
 * Pure. The grid value (`min + k·step`) nearest `value`, clamped to [min, max], or wrapped on a
 * circular range. Grid noise is removed (`snapToStep(0.30000000000000004, { min: 0, max: 1,
 * step: 0.1 }) → 0.3`). NaN → min (or the grid origin). An off-grid `max` stays reachable:
 * the clamp keeps it, as `<input type="range">` does not but APG allows.
 *
 *   snapToStep(47, { min: 0, max: 100, step: 5 })               // 45
 *   snapToStep(359, { min: 0, max: 360, step: 15, wrap: true })   // 0
 */
export function snapToStep(value: number, range: ValueRange): number {
  const d = domainOf(range);
  if (Number.isNaN(value)) return Number.isFinite(d.min) ? d.min : d.origin;
  if (d.wrap) return snapCircular(value, d);
  if (!Number.isFinite(value)) return clampTo(value, d);
  const k = Math.round((value - d.origin) / d.step);
  const out = clampTo(d.origin + k * d.step, d);
  // An off-grid bound is a stop of its own: take it when it is nearer than the grid value.
  if (Number.isFinite(d.max) && Math.abs(value - d.max) < Math.abs(value - out)) return d.max;
  if (Number.isFinite(d.min) && Math.abs(value - d.min) < Math.abs(value - out)) return d.min;
  return tidy(out, d);
}

/**
 * Pure. The largest value the range can show: `max`, or on a circular range the last grid
 * value before the seam (`{ min: 0, max: 360, step: 15, wrap: true }` → 345). Use it for
 * `aria-valuemax` and End.
 */
export function lastValue(range: ValueRange): number {
  const d = domainOf(range);
  if (!d.wrap) return d.max;
  const count = Math.ceil((d.max - d.min) / d.step - 1e-9);
  return tidy(d.min + Math.max(0, count - 1) * d.step, d);
}

/**
 * Pure. Moves `value` by `amount` (in value units, e.g. `step`, `-step`, `10 * step`) the way
 * keys do: an on-grid value moves by whole steps; an off-grid one first lands on the next grid
 * value in that direction (so one press never skips a step or stays put). Clamped to the
 * range, or wrapped on a circular one. `amount` that isn't a whole number of steps is added
 * and snapped.
 *
 *   stepBy(45, 5, { min: 0, max: 100, step: 5 })                  // 50
 *   stepBy(47, -5, { min: 0, max: 100, step: 5 })                 // 45
 *   stepBy(345, 15, { min: 0, max: 360, step: 15, wrap: true })   // 0
 */
export function stepBy(value: number, amount: number, range: ValueRange): number {
  const d = domainOf(range);
  if (!Number.isFinite(amount) || amount === 0) return snapToStep(value, range);
  const start = Number.isFinite(value) ? value : Number.isFinite(d.min) ? d.min : d.origin;
  const n = amount / d.step;
  let next: number;
  if (Math.abs(n - Math.round(n)) < 1e-9 && d.wrap) {
    // A circle steps in index space: the grid is min, min + step, … lastValue, and then min
    // again, also when step does not divide max − min (no grid value is skipped at the seam).
    const steps = Math.round(n);
    const count = Math.max(1, Math.ceil((d.max - d.min) / d.step - 1e-9));
    const k = mod(start - d.min, d.max - d.min) / d.step;
    const nearest = Math.round(k);
    const aligned = Math.abs(k - nearest) < 1e-9 * Math.max(1, Math.abs(k));
    const base = aligned ? nearest + steps : steps > 0 ? Math.ceil(k) + steps - 1 : Math.floor(k) + steps + 1;
    return tidy(d.min + mod(base, count) * d.step, d);
  } else if (Math.abs(n - Math.round(n)) < 1e-9) {
    const steps = Math.round(n);
    const k = (start - d.origin) / d.step;
    const nearest = Math.round(k);
    const aligned = Math.abs(k - nearest) < 1e-9 * Math.max(1, Math.abs(k));
    const base = aligned ? nearest + steps : steps > 0 ? Math.ceil(k) + steps - 1 : Math.floor(k) + steps + 1;
    next = d.origin + base * d.step;
  } else {
    next = start + amount;
  }
  return snapToStep(next, range);
}

/**
 * Pure, unrounded. Where `value` sits in the range, 0…1 (clamped; 0 for an unbounded or empty
 * range). Round it (`round(f, 4)`) before it reaches markup; the hooks return it rounded.
 */
export function fractionOf(value: number, range: ValueRange): number {
  const d = domainOf(range);
  const span = d.max - d.min;
  if (!(span > 0) || !Number.isFinite(span) || !Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, (value - d.min) / span));
}

/**
 * Pure. The snapped value at fraction `f` (0…1, clamped) of a bounded range. On a circular range
 * f = 1 is the seam, i.e. `min`. Unbounded ranges give the grid origin.
 */
export function valueAtFraction(f: number, range: ValueRange): number {
  const d = domainOf(range);
  const span = d.max - d.min;
  if (!(span > 0) || !Number.isFinite(span)) return snapToStep(d.origin, range);
  const t = Number.isFinite(f) ? Math.min(1, Math.max(0, f)) : 0;
  return snapToStep(d.min + t * span, range);
}

/** A named value for `aria-valuetext` ("Studio", "EduHub", "Parted: one patch per record"). */
export interface NamedStop {
  value: number;
  label: string;
}

/**
 * Pure. The stop whose value equals `value` (within `tolerance`, default 1e-9 relative), or null.
 * Between stops there is no name: say so in your own `valueText` rather than borrowing one.
 */
export function stopAt(value: number, stops: readonly NamedStop[] | undefined, tolerance = 1e-9): NamedStop | null {
  if (!stops || !Number.isFinite(value)) return null;
  const tol = Math.max(0, tolerance) * Math.max(1, Math.abs(value));
  for (const stop of stops) if (Math.abs(stop.value - value) <= tol) return stop;
  return null;
}

/**
 * Pure, rounded to 2 decimals. The rubber-band offset (px) for dragging `overflow` px past an end
 * (technique M2): nothing for the first `dead` px, then a square-root ease to at most `limit` px
 * by `dead + span` px. Signed like `overflow`.
 *
 *   rubberBand(20)   // 0
 *   rubberBand(232)  // 8
 *   rubberBand(-82)  // -4
 */
export function rubberBand(overflow: number, limit = 8, dead = 32, span = 200): number {
  if (!Number.isFinite(overflow) || overflow === 0 || !(span > 0)) return 0;
  const d = Math.max(0, Math.abs(overflow) - Math.max(0, dead));
  return round(Math.sign(overflow) * Math.max(0, limit) * Math.sqrt(Math.min(d / span, 1)), 2);
}

/* ── Shared hook internals ───────────────────────────────────────────── */

/** The CSS custom property both hooks write on their pressed element while a drag overshoots. */
const STRETCH_VAR = "--control-stretch";
const FIELD_SELECTOR = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';

function writeStretch(element: Element, px: number): void {
  if (element instanceof HTMLElement || element instanceof SVGElement) element.style.setProperty(STRETCH_VAR, `${round(px, 2)}px`);
}

function clearStretch(element: Element): void {
  if (element instanceof HTMLElement || element instanceof SVGElement) element.style.removeProperty(STRETCH_VAR);
}

function capturePointer(element: Element, pointerId: number): boolean {
  try {
    element.setPointerCapture(pointerId);
    return true;
  } catch {
    return false;
  }
}

function releasePointer(element: Element, pointerId: number): void {
  try {
    if (element.hasPointerCapture(pointerId)) element.releasePointerCapture(pointerId);
  } catch {
    // The pointer is already gone.
  }
}

function focusQuietly(element: HTMLElement | SVGElement | null): void {
  if (element && element.ownerDocument.activeElement !== element) element.focus({ preventScroll: true });
}

/** A click this long after a drag's release belongs to the drag and is swallowed. */
const CLICK_WINDOW_MS = 750;

/* ── Slider ──────────────────────────────────────────────────────────── */

/** What caused a change: a key, a +/− button (`stepBy`), a click on the track, a drag, or Escape during a drag. */
export type ControlSource = "key" | "button" | "click" | "drag" | "cancel" | "input";

export interface ControlChange {
  source: ControlSource;
  /** `KeyboardEvent.key` for key changes. */
  key?: string;
}

/** Angular (dial) geometry. Angles in degrees, screen convention: 0 = 3 o'clock, clockwise positive. */
export interface AngularOptions {
  /** Where `min` sits. Default -90 (12 o'clock). */
  start?: number;
  /** Degrees from `min` to `max`. Default 360 (and always 360 with `wrap`). A 270 knob has a dead zone at the bottom. */
  sweep?: number;
  /** Values grow clockwise. Default true. */
  clockwise?: boolean;
}

export interface SliderOptions extends ValueRange {
  /** The current value (controlled). */
  value: number;
  /** Called once per real change (never with the current value). */
  onChange: (value: number, change: ControlChange) => void;
  /** Called when a change settles: each key or button press, a click, a drag's release, an Escape. */
  onCommit?: (value: number, change: ControlChange) => void;
  /** Arrow-key amount. Default `step`. Set it when `step` is fine for the pointer (0.01) but keys should move by rooms (1). */
  keyStep?: number;
  /** PageUp/PageDown and Shift+arrow amount. Default 10 × keyStep. */
  pageStep?: number;
  /** Default "horizontal" (min on the inline start). Vertical puts min at the bottom. */
  orientation?: "horizontal" | "vertical";
  /** Reading direction of a horizontal slider: "rtl" puts min on the right and swaps ←/→. Default "ltr". */
  dir?: "ltr" | "rtl";
  /** Dial mode: the pointer's angle around the track's centre sets the value. `true` = defaults. */
  angular?: boolean | AngularOptions;
  /** Named values; a value equal to a stop gets the stop's label as `aria-valuetext`. */
  stops?: readonly NamedStop[];
  /** `aria-valuetext` in words; `stop` is the exact named stop or null. Overrides the stop label. */
  valueText?: (value: number, stop: NamedStop | null) => string;
  /** Pointer travel (px) that turns a press into a drag. Default 3. Below it, the release is a click (jump). */
  threshold?: number;
  /** Track padding (px) at each end where the thumb's centre can't go (half the thumb). Default 0. Linear only. */
  inset?: number;
  /** No keys, no pointer; `aria-disabled`, out of the tab order. A drag in progress ends (committed). */
  disabled?: boolean;
}

/** Spread on the focusable element (the thumb, or the dial itself). */
export interface SliderThumbProps {
  ref: (element: HTMLElement | SVGElement | null) => void;
  role: "slider";
  tabIndex: number;
  "aria-valuemin": number;
  "aria-valuemax": number;
  "aria-valuenow": number;
  "aria-valuetext"?: string;
  "aria-orientation"?: "vertical";
  "aria-disabled"?: true;
  onKeyDown: (event: KeyboardEvent<Element>) => void;
}

/** Spread on the pressable area (the track, or the dial). Has no `ref`, so it can share an element with `thumbProps`. */
export interface SliderTrackProps {
  onPointerDown: (event: PointerEvent<Element>) => void;
  onPointerMove: (event: PointerEvent<Element>) => void;
  onPointerUp: (event: PointerEvent<Element>) => void;
  onPointerCancel: (event: PointerEvent<Element>) => void;
  onLostPointerCapture: (event: PointerEvent<Element>) => void;
  onClickCapture: (event: MouseEvent<Element>) => void;
  /** `touch-action` (pan-y on horizontal sliders so the page still scrolls, none otherwise) and no text selection. Merge with yours. */
  style: CSSProperties;
  "data-dragging"?: "";
}

export interface Slider {
  thumbProps: SliderThumbProps;
  trackProps: SliderTrackProps;
  /** A drag is in progress (past the threshold). */
  dragging: boolean;
  /** Position of the value, 0…1, rounded to 4 decimals (for `--value`, `stroke-dashoffset`, a rotation…). */
  fraction: number;
  /** Moves `n` key steps (negative: down), as a press of an arrow would; for the +/− buttons APG asks for beside custom sliders. */
  stepBy: (n: number) => void;
}

interface SliderPress {
  pointerId: number;
  element: Element;
  rect: DOMRect;
  startX: number;
  startY: number;
  dragging: boolean;
  captured: boolean;
  startValue: number;
  last: number;
  /** Dial: the accumulated angle from `start` (deg) and the last pointer angle. */
  acc: number;
  prevAngle: number;
}

interface Dial {
  start: number;
  sweep: number;
  clockwise: boolean;
}

function dialOf(angular: SliderOptions["angular"], wrap: boolean): Dial | null {
  if (!angular) return null;
  const o: AngularOptions = angular === true ? {} : angular;
  const sweep = wrap ? 360 : o.sweep !== undefined && Number.isFinite(o.sweep) && o.sweep > 0 ? Math.min(360, o.sweep) : 360;
  return { start: o.start !== undefined && Number.isFinite(o.start) ? o.start : -90, sweep, clockwise: o.clockwise ?? true };
}

/** Pointer angle (deg, screen convention) around the rect's centre; null too close to the centre. */
function pointerAngle(rect: DOMRect, x: number, y: number): number | null {
  const dx = x - (rect.left + rect.width / 2);
  const dy = y - (rect.top + rect.height / 2);
  if (Math.hypot(dx, dy) < 1) return null;
  return (Math.atan2(dy, dx) * 180) / Math.PI;
}

/** Angle from the dial's start in its own direction, 0…360. */
function dialOffset(angle: number, dial: Dial): number {
  return mod(dial.clockwise ? angle - dial.start : dial.start - angle, 360);
}

/** Absolute dial position for a pointer angle: inside the sweep as is, the dead zone split to the nearer end. */
function dialAbsolute(angle: number, dial: Dial): number {
  const offset = dialOffset(angle, dial);
  if (offset <= dial.sweep) return offset;
  return offset - dial.sweep < (360 - dial.sweep) / 2 ? dial.sweep : 0;
}

/**
 * An APG slider for any visual: a thumb on a track, a dial, a rail of named stops.
 *
 *   const [room, setRoom] = useState(0);
 *   const slider = useSlider({ value: room, onChange: setRoom, min: 0, max: 10, step: 1,
 *     stops: ROOMS.map((r, i) => ({ value: i, label: r.name })) });
 *   <div {...slider.trackProps} className={s.track} style={{ ...slider.trackProps.style, "--f": slider.fraction }}>
 *     <span {...slider.thumbProps} aria-label="Room" className={s.thumb} />
 *   </div>
 *   <button type="button" onClick={() => slider.stepBy(-1)} aria-label="Previous room">−</button>
 *
 *   // A wraparound dial (the whole dial is the slider): one element takes both prop sets.
 *   const dial = useSlider({ value, onChange, min: 0, max: planes.length, step: 1, wrap: true, angular: true });
 *   <div {...dial.trackProps} {...dial.thumbProps} aria-label="Viewpoint" />
 *
 * - Keys (on the thumb; they always win: handled keys are `preventDefault`-ed, so `useKey`,
 *   `useSvgCamera` and page scrolling stand aside): →/↑ +keyStep, ←/↓ −keyStep (← and →
 *   swapped for a horizontal RTL slider), Shift+arrow and PageUp/PageDown ±pageStep, Home min,
 *   End max (the last value before the seam on a circular range), Escape cancels a drag.
 *   Arrows and Page keys wrap on a circular range; Home/End never do. Keys with Ctrl, Alt or
 *   Meta are left to the browser.
 * - Pointer (primary button, one pointer): the track's rect is read and the pointer captured at
 *   press (like a native range, so a fast flick off the track still drags; the click lands on
 *   the track, not on a child). A press that travels less than `threshold` px is a click: the
 *   value jumps to the pressed point on release (`source: "click"`, so you may spring to it).
 *   Past the threshold it is a drag: the value follows instantly (`source: "drag"`) and the
 *   click after it is swallowed. The press focuses the thumb so keys continue. Presses in text
 *   fields inside the track are ignored. Linear: the position along the track (minus `inset`). Angular: the
 *   angle around the track's centre; while dragging, angle changes accumulate, so crossing the
 *   seam never jumps and a non-wrapping dial stops at its ends.
 * - Rubber band: dragging a linear, non-wrapping slider past an end writes
 *   `--control-stretch: <px>` on the track (signed along the screen axis, x for horizontal, y
 *   for vertical; see `rubberBand`); translate the thumb by it. Removed on release; never set
 *   under reduced motion (read at press).
 * - ARIA: role, `aria-valuemin/max/now` (now as given, float noise trimmed), `aria-valuetext`
 *   from `valueText` or an exact named stop, `aria-orientation` when vertical. Give the thumb a
 *   name (`aria-label` / `aria-labelledby`). Touch screen readers may not send arrow keys:
 *   keep visible +/− buttons wired to `stepBy`.
 * - SSR and hydration: nothing is measured or read from the DOM during render; the first render
 *   is a function of the props. Handler identities are stable; they always call the latest
 *   options. Unmount, or `disabled`, releases the capture and clears the stretch.
 */
export function useSlider(options: SliderOptions): Slider {
  const latest = useRef(options);
  const press = useRef<SliderPress | null>(null);
  const thumb = useRef<HTMLElement | SVGElement | null>(null);
  const clickGuard = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);

  useLayoutEffect(() => {
    latest.current = options;
  });

  const { value, min, max, step, wrap, orientation = "horizontal", dir = "ltr", stops, valueText, disabled = false } = options;
  const range: ValueRange = { min, max, step, wrap };
  const vertical = orientation === "vertical" && !options.angular;
  const horizontal = !vertical && !options.angular;

  const core = useMemo(() => {
    const rangeOf = (o: SliderOptions): ValueRange => ({ min: o.min, max: o.max, step: o.step, wrap: o.wrap });
    const keyStepOf = (o: SliderOptions): number => {
      const k = o.keyStep ?? o.step ?? 1;
      return Number.isFinite(k) && k > 0 ? k : 1;
    };

    const emit = (next: number, change: ControlChange, commit: boolean, from: number) => {
      const o = latest.current;
      if (next !== from && Number.isFinite(next)) o.onChange(next, change);
      if (commit) o.onCommit?.(next, change);
    };

    /** The value under the pointer, and the overflow past an end (px, + past max) for the rubber band. */
    const valueAt = (current: SliderPress, x: number, y: number, follow: boolean): { value: number; overflow: number } | null => {
      const o = latest.current;
      const r = rangeOf(o);
      const dial = dialOf(o.angular, o.wrap === true);
      const rect = current.rect;
      if (dial) {
        const angle = pointerAngle(rect, x, y);
        if (angle === null) return null;
        if (follow) {
          const delta = angleDelta(current.prevAngle, angle, "deg") * (dial.clockwise ? 1 : -1);
          current.acc = o.wrap ? mod(current.acc + delta, 360) : Math.min(dial.sweep, Math.max(0, current.acc + delta));
        } else {
          current.acc = dialAbsolute(angle, dial);
        }
        current.prevAngle = angle;
        return { value: valueAtFraction(current.acc / dial.sweep, r), overflow: 0 };
      }
      const isVertical = o.orientation === "vertical";
      const span = isVertical ? rect.height : rect.width;
      const inset = Math.max(0, o.inset ?? 0);
      const usable = span - 2 * inset;
      if (!(usable > 0)) return null;
      const pos = isVertical ? rect.bottom - inset - y : o.dir === "rtl" ? rect.right - inset - x : x - rect.left - inset;
      const overflow = pos < 0 ? pos : pos > usable ? pos - usable : 0;
      let next = valueAtFraction(pos / usable, r);
      // A circular track's far end is the seam: keep it on the last value rather than jumping to min.
      if (o.wrap && pos >= usable) next = lastValue(r);
      return { value: next, overflow };
    };

    const stretch = (current: SliderPress, overflow: number) => {
      const o = latest.current;
      if (o.wrap || o.angular || prefersReducedMotion()) return;
      const px = rubberBand(overflow);
      const screen = o.orientation === "vertical" ? -px : o.dir === "rtl" ? -px : px;
      writeStretch(current.element, screen);
    };

    const end = (current: SliderPress) => {
      press.current = null;
      if (current.captured) releasePointer(current.element, current.pointerId);
      current.captured = false;
      clearStretch(current.element);
      if (current.dragging) setDragging(false);
    };

    const beginDrag = (current: SliderPress, x: number, y: number) => {
      current.dragging = true;
      if (!current.captured) current.captured = capturePointer(current.element, current.pointerId);
      setDragging(true);
      const at = valueAt(current, x, y, false);
      if (!at) return;
      stretch(current, at.overflow);
      if (at.value !== current.last) {
        const from = current.last;
        current.last = at.value;
        emit(at.value, { source: "drag" }, false, from);
      }
    };

    const keyDown = (event: KeyboardEvent<Element>) => {
      const o = latest.current;
      if (o.disabled || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
      const r = rangeOf(o);
      const key = event.key;
      const current = press.current;
      if (key === "Escape") {
        if (!current?.dragging) return;
        event.preventDefault();
        const back = current.startValue;
        const from = current.last;
        end(current);
        emit(back, { source: "cancel", key }, true, from);
        return;
      }
      const isHorizontal = !o.angular && o.orientation !== "vertical";
      const flip = isHorizontal && o.dir === "rtl" ? -1 : 1;
      const unit = keyStepOf(o);
      const page = o.pageStep !== undefined && Number.isFinite(o.pageStep) && o.pageStep > 0 ? o.pageStep : unit * 10;
      const along = event.shiftKey ? page : unit;
      let next: number | null = null;
      switch (key) {
        case "ArrowRight":
          next = stepBy(o.value, along * flip, r);
          break;
        case "ArrowLeft":
          next = stepBy(o.value, -along * flip, r);
          break;
        case "ArrowUp":
          next = stepBy(o.value, along, r);
          break;
        case "ArrowDown":
          next = stepBy(o.value, -along, r);
          break;
        case "PageUp":
          next = stepBy(o.value, page, r);
          break;
        case "PageDown":
          next = stepBy(o.value, -page, r);
          break;
        case "Home":
          next = snapToStep(Number.isFinite(o.min) ? Math.min(o.min, o.max) : o.min, r);
          break;
        case "End":
          next = lastValue(r);
          break;
        default:
          return;
      }
      event.preventDefault();
      if (current) end(current);
      emit(next, { source: "key", key }, true, o.value);
    };

    const track: Omit<SliderTrackProps, "style" | "data-dragging"> = {
      onPointerDown(event) {
        const o = latest.current;
        clickGuard.current = null;
        if (o.disabled || !event.isPrimary || (event.pointerType === "mouse" && event.button !== 0)) return;
        if (event.target instanceof Element && event.target.closest(FIELD_SELECTOR)) return;
        if (press.current?.dragging) return;
        const element = event.currentTarget;
        const current: SliderPress = {
          pointerId: event.pointerId,
          element,
          rect: element.getBoundingClientRect(),
          startX: event.clientX,
          startY: event.clientY,
          dragging: false,
          captured: false,
          startValue: o.value,
          last: o.value,
          acc: 0,
          prevAngle: 0,
        };
        press.current = current;
        // Captured at press (as native range inputs behave), so a fast flick off the track still drags.
        current.captured = capturePointer(element, event.pointerId);
        if (event.pointerType === "mouse") event.preventDefault();
        focusQuietly(thumb.current ?? (element instanceof HTMLElement || element instanceof SVGElement ? element : null));
        const threshold = o.threshold !== undefined && Number.isFinite(o.threshold) ? Math.max(0, o.threshold) : 3;
        if (threshold === 0) beginDrag(current, event.clientX, event.clientY);
      },

      onPointerMove(event) {
        const current = press.current;
        if (!current || current.pointerId !== event.pointerId) return;
        if (event.pointerType === "mouse" && (event.buttons & 1) === 0) {
          // Released outside before capture: a drag commits, a press is dropped.
          const was = current.dragging;
          end(current);
          if (was) latest.current.onCommit?.(current.last, { source: "drag" });
          return;
        }
        if (!current.dragging) {
          const o = latest.current;
          const threshold = o.threshold !== undefined && Number.isFinite(o.threshold) ? Math.max(0, o.threshold) : 3;
          if (Math.hypot(event.clientX - current.startX, event.clientY - current.startY) < threshold) return;
          beginDrag(current, event.clientX, event.clientY);
          return;
        }
        const at = valueAt(current, event.clientX, event.clientY, true);
        if (!at) return;
        stretch(current, at.overflow);
        if (at.value === current.last) return;
        const from = current.last;
        current.last = at.value;
        emit(at.value, { source: "drag" }, false, from);
      },

      onPointerUp(event) {
        const current = press.current;
        if (!current || current.pointerId !== event.pointerId) return;
        if (current.dragging) {
          clickGuard.current = event.timeStamp;
          end(current);
          latest.current.onCommit?.(current.last, { source: "drag" });
          return;
        }
        const at = valueAt(current, current.startX, current.startY, false);
        end(current);
        if (at) emit(at.value, { source: "click" }, true, latest.current.value);
      },

      onPointerCancel(event) {
        const current = press.current;
        if (!current || current.pointerId !== event.pointerId) return;
        const was = current.dragging;
        end(current);
        if (was) latest.current.onCommit?.(current.last, { source: "drag" });
      },

      onLostPointerCapture(event) {
        const current = press.current;
        if (!current || current.pointerId !== event.pointerId || !current.captured || event.target !== current.element) return;
        current.captured = false;
        const was = current.dragging;
        end(current);
        if (was) latest.current.onCommit?.(current.last, { source: "drag" });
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

    return {
      track,
      keyDown,
      thumbRef: (element: HTMLElement | SVGElement | null) => {
        thumb.current = element;
      },
      stepBy: (n: number) => {
        const o = latest.current;
        if (o.disabled || !Number.isFinite(n) || n === 0) return;
        const next = stepBy(o.value, n * keyStepOf(o), rangeOf(o));
        emit(next, { source: "button" }, true, o.value);
      },
      /** Ends a press; `commit` also fires onCommit for a running drag (disabling), unmount doesn't. */
      cancel: (commit = false) => {
        const current = press.current;
        if (!current) return;
        const was = current.dragging;
        end(current);
        if (was && commit) latest.current.onCommit?.(current.last, { source: "drag" });
      },
    };
  }, []);

  // Disabling mid-drag ends the drag and commits its last value; unmount only releases it.
  useEffect(() => {
    if (disabled) core.cancel(true);
  }, [core, disabled]);
  useEffect(() => () => core.cancel(), [core]);

  const stop = stopAt(value, stops);
  const text = valueText ? valueText(value, stop) : stop?.label;
  const style: CSSProperties = {
    touchAction: horizontal ? "pan-y" : "none",
    userSelect: "none",
    WebkitUserSelect: "none",
  };

  return {
    thumbProps: {
      ref: core.thumbRef,
      role: "slider",
      tabIndex: disabled ? -1 : 0,
      "aria-valuemin": trimFloat(Math.min(range.min, range.max)),
      "aria-valuemax": trimFloat(lastValue(range)),
      "aria-valuenow": trimFloat(value),
      ...(text !== undefined ? { "aria-valuetext": text } : {}),
      ...(vertical ? { "aria-orientation": "vertical" as const } : {}),
      ...(disabled ? { "aria-disabled": true as const } : {}),
      onKeyDown: core.keyDown,
    },
    trackProps: { ...core.track, style, ...(dragging ? { "data-dragging": "" as const } : {}) },
    dragging,
    fraction: round(fractionOf(value, range), 4),
    stepBy: core.stepBy,
  };
}

/* ── Scrubbable number (spinbutton) ──────────────────────────────────── */

export interface ScrubValueOptions {
  /** The current value (controlled). For a categorical domain, the index (0…n−1) with `valueText` naming it. */
  value: number;
  onChange: (value: number, change: ControlChange) => void;
  /** Called when a change settles: each key or button press, a drag's release, a typed entry. */
  onCommit?: (value: number, change: ControlChange) => void;
  /** Bounds; omit for an unbounded spinbutton (no Home/End, no `aria-valuemin/max`). */
  min?: number;
  max?: number;
  /** Default 1. */
  step?: number;
  /** PageUp/PageDown and Shift+arrow amount. Default 10 × step. */
  pageStep?: number;
  /**
   * Circular (bounded ranges only; see `ValueRange`): `max` is the seam, equal to `min` and never
   * shown, so indices 0…n−1 that wrap take `min: 0, max: n`.
   */
  wrap?: boolean;
  /** Drag distance per step, in px. Default 12. */
  pxPerStep?: number;
  /** Pointer travel (px, along the axis) before a press scrubs. Default 3. */
  threshold?: number;
  /** Scrub axis: "x" (default; right increases, left in RTL) or "y" (up increases). */
  axis?: "x" | "y";
  dir?: "ltr" | "rtl";
  /** `aria-valuetext` in words ("tag Next.js, 1 of 72"). */
  valueText?: (value: number) => string;
  /**
   * Enter opens typed entry (`editing`, `inputProps`). Default true. Pass false for a categorical
   * domain and handle Enter yourself (a listbox), composing `props.onKeyDown`.
   */
  editable?: boolean;
  /** Typed text → value, or null when invalid. Default: a plain number (spaces, commas and _ ignored; − accepted). */
  parse?: (text: string) => number | null;
  /** Value → the text the field starts with. Default the number, float noise trimmed. */
  format?: (value: number) => string;
  /** A press released without scrubbing (e.g. open a − value + stepper on touch). */
  onTap?: (pointerType: string) => void;
  disabled?: boolean;
}

/** Spread on the inline value (`<span>`). */
export interface ScrubValueProps {
  ref: (element: HTMLElement | null) => void;
  role: "spinbutton";
  tabIndex: number;
  "aria-valuenow": number;
  "aria-valuemin"?: number;
  "aria-valuemax"?: number;
  "aria-valuetext"?: string;
  "aria-disabled"?: true;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  onPointerDown: (event: PointerEvent<HTMLElement>) => void;
  onPointerMove: (event: PointerEvent<HTMLElement>) => void;
  onPointerUp: (event: PointerEvent<HTMLElement>) => void;
  onPointerCancel: (event: PointerEvent<HTMLElement>) => void;
  onLostPointerCapture: (event: PointerEvent<HTMLElement>) => void;
  onClickCapture: (event: MouseEvent<HTMLElement>) => void;
  /** `touch-action: pan-y` (pan-x for axis "y") so the page scrolls the other way, and no text selection. Merge with yours. */
  style: CSSProperties;
  "data-scrubbing"?: "";
}

/** Spread on the `<input>` you render instead of the value while `editing`. */
export interface ScrubInputProps {
  ref: (element: HTMLInputElement | null) => void;
  type: "text";
  role: "spinbutton";
  inputMode: "decimal";
  autoComplete: "off";
  spellCheck: false;
  enterKeyHint: "done";
  value: string;
  "aria-valuenow": number;
  "aria-valuemin"?: number;
  "aria-valuemax"?: number;
  "aria-valuetext"?: string;
  "aria-invalid"?: true;
  onChange: (event: ChangeEvent<HTMLInputElement>) => void;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  onBlur: (event: FocusEvent<HTMLInputElement>) => void;
}

export interface ScrubValue {
  props: ScrubValueProps;
  inputProps: ScrubInputProps;
  /** Typed entry is open: render `<input {...inputProps} aria-label=…>` in place of the value. */
  editing: boolean;
  /** The typed text didn't parse; Enter is refused until it does. */
  invalid: boolean;
  /** A scrub is in progress (past the threshold). */
  dragging: boolean;
  /** Moves `n` steps (for − / + stepper buttons). */
  stepBy: (n: number) => void;
  /** Opens typed entry (e.g. from a double-click or a pencil button). No-op unless `editable`. */
  edit: () => void;
}

interface ScrubPress {
  pointerId: number;
  pointerType: string;
  element: HTMLElement;
  startX: number;
  startY: number;
  dragging: boolean;
  captured: boolean;
  startValue: number;
  last: number;
}

function defaultParse(text: string): number | null {
  const cleaned = text.trim().replace(/[\s,_]/g, "").replace(/−/g, "-");
  if (cleaned === "") return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

/**
 * A number in prose you can drag sideways, step with keys or type: an APG spinbutton
 * (technique M2's scrubbable value).
 *
 *   const scrub = useScrubValue({ value: tagIndex, onChange: setTagIndex, min: 0, max: tags.length - 1,
 *     editable: false, valueText: (i) => `tag ${tags[i].label}, ${i + 1} of ${tags.length}`,
 *     onTap: (type) => type === "touch" && setStepperOpen(true) });
 *   <span {...scrub.props} aria-label="Tag" className={s.value}>{tags[tagIndex].label}</span>
 *
 *   // Typed entry (editable, the default): swap in the field while editing.
 *   {scrub.editing ? <input {...scrub.inputProps} aria-label="Year" className={s.field} />
 *                  : <span {...scrub.props} aria-label="Year">{year}</span>}
 *
 * - Keys: ↑/→ +step, ↓/← −step (← and → swapped in RTL), Shift+arrow and PageUp/PageDown
 *   ±pageStep, Home/End to min/max when bounded, Enter opens typed entry (when `editable`).
 *   Handled keys are `preventDefault`-ed, so page shortcuts stand aside. In the field: Enter
 *   commits (refused while it doesn't parse), Escape cancels, ↑/↓ step; both return focus to
 *   the value. Leaving the field commits a valid entry and drops an invalid one.
 * - Pointer (primary button, one pointer, captured at press): past `threshold` px along the axis
 *   it scrubs: value = start + round(Δ / pxPerStep) × step, clamped (or wrapped). Past an
 *   end, `--control-stretch: <px>` (see `rubberBand`; signed along the screen axis) is
 *   written on the element; never under reduced motion. The click after a scrub is swallowed;
 *   a press without scrubbing calls `onTap`. The press focuses the value (mouse presses don't
 *   select text).
 * - Touch: `props.style` sets `touch-action: pan-y` (axis "x"), so vertical swipes scroll the
 *   page and fire pointercancel (no scrub); keep a tap-to-open stepper wired to `stepBy` so
 *   touch users never have to drag.
 * - SSR and hydration: nothing reads the DOM during render; `editing` and `dragging` start
 *   false. Handlers are stable and call the latest options. Unmount or `disabled` ends a scrub
 *   (releasing the capture and the stretch) and closes typed entry.
 */
export function useScrubValue(options: ScrubValueOptions): ScrubValue {
  const latest = useRef(options);
  const press = useRef<ScrubPress | null>(null);
  const span = useRef<HTMLElement | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const clickGuard = useRef<number | null>(null);
  /** Mirrors `editing` for handlers that run before the re-render (Enter then blur). */
  const editingNow = useRef(false);
  const refocus = useRef(false);
  const [dragging, setDragging] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [invalid, setInvalid] = useState(false);

  useLayoutEffect(() => {
    latest.current = options;
  });

  const { value, min, max, step, wrap, valueText, disabled = false, axis = "x" } = options;

  const core = useMemo(() => {
    const rangeOf = (o: ScrubValueOptions): ValueRange => ({ min: o.min ?? -Infinity, max: o.max ?? Infinity, step: o.step, wrap: o.wrap });
    const stepOf = (o: ScrubValueOptions): number => (o.step !== undefined && Number.isFinite(o.step) && o.step > 0 ? o.step : 1);
    const pageOf = (o: ScrubValueOptions): number =>
      o.pageStep !== undefined && Number.isFinite(o.pageStep) && o.pageStep > 0 ? o.pageStep : stepOf(o) * 10;
    const formatOf = (o: ScrubValueOptions, v: number): string => (o.format ? o.format(v) : String(trimFloat(v)));

    const emit = (next: number, change: ControlChange, commit: boolean, from: number) => {
      const o = latest.current;
      if (next !== from && Number.isFinite(next)) o.onChange(next, change);
      if (commit) o.onCommit?.(next, change);
    };

    const end = (current: ScrubPress) => {
      press.current = null;
      if (current.captured) releasePointer(current.element, current.pointerId);
      current.captured = false;
      clearStretch(current.element);
      if (current.dragging) setDragging(false);
    };

    const closeEditing = (focusValue: boolean) => {
      editingNow.current = false;
      refocus.current = focusValue;
      setEditing(false);
      setInvalid(false);
    };

    const openEditing = () => {
      const o = latest.current;
      if (o.disabled || o.editable === false || editingNow.current) return;
      const current = press.current;
      if (current) end(current);
      editingNow.current = true;
      setDraft(formatOf(o, o.value));
      setInvalid(false);
      setEditing(true);
    };

    /** The step for a key, or null when the key isn't ours. */
    const keyAmount = (event: KeyboardEvent<Element>, o: ScrubValueOptions, inField: boolean): number | "home" | "end" | null => {
      const unit = event.shiftKey ? pageOf(o) : stepOf(o);
      const flip = o.dir === "rtl" ? -1 : 1;
      switch (event.key) {
        case "ArrowUp":
          return unit;
        case "ArrowDown":
          return -unit;
        case "ArrowRight":
          return inField ? null : unit * flip;
        case "ArrowLeft":
          return inField ? null : -unit * flip;
        case "PageUp":
          return pageOf(o);
        case "PageDown":
          return -pageOf(o);
        case "Home":
          return inField || o.min === undefined || !Number.isFinite(o.min) ? null : "home";
        case "End":
          return inField || o.max === undefined || !Number.isFinite(o.max) ? null : "end";
        default:
          return null;
      }
    };

    const applyKey = (event: KeyboardEvent<Element>, inField: boolean): number | null => {
      const o = latest.current;
      const amount = keyAmount(event, o, inField);
      if (amount === null) return null;
      event.preventDefault();
      const r = rangeOf(o);
      const next = amount === "home" ? snapToStep(o.min ?? 0, r) : amount === "end" ? lastValue(r) : stepBy(o.value, amount, r);
      emit(next, { source: "key", key: event.key }, true, o.value);
      return next;
    };

    const commitDraft = (text: string, focusValue: boolean): boolean => {
      const o = latest.current;
      const parsed = (o.parse ?? defaultParse)(text);
      if (parsed === null || !Number.isFinite(parsed)) return false;
      const next = snapToStep(parsed, rangeOf(o));
      closeEditing(focusValue);
      emit(next, { source: "input" }, true, o.value);
      return true;
    };

    const valueProps: Omit<ScrubValueProps, "ref" | "role" | "tabIndex" | "style" | "data-scrubbing" | `aria-${string}`> = {
      onKeyDown(event) {
        const o = latest.current;
        if (o.disabled || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
        if (event.key === "Escape") {
          const current = press.current;
          if (!current?.dragging) return;
          event.preventDefault();
          const back = current.startValue;
          const from = current.last;
          end(current);
          emit(back, { source: "cancel", key: "Escape" }, true, from);
          return;
        }
        if (event.key === "Enter") {
          if (o.editable === false) return;
          event.preventDefault();
          openEditing();
          return;
        }
        const current = press.current;
        if (keyAmount(event, o, false) !== null && current) end(current);
        applyKey(event, false);
      },

      onPointerDown(event) {
        const o = latest.current;
        clickGuard.current = null;
        if (o.disabled || editingNow.current || !event.isPrimary || (event.pointerType === "mouse" && event.button !== 0)) return;
        if (press.current?.dragging) return;
        press.current = {
          pointerId: event.pointerId,
          pointerType: event.pointerType,
          element: event.currentTarget,
          startX: event.clientX,
          startY: event.clientY,
          dragging: false,
          // Captured at press, so a quick flick off the value still scrubs.
          captured: capturePointer(event.currentTarget, event.pointerId),
          startValue: o.value,
          last: o.value,
        };
        if (event.pointerType === "mouse") event.preventDefault();
        focusQuietly(event.currentTarget);
      },

      onPointerMove(event) {
        const current = press.current;
        if (!current || current.pointerId !== event.pointerId) return;
        const o = latest.current;
        if (event.pointerType === "mouse" && (event.buttons & 1) === 0) {
          const was = current.dragging;
          end(current);
          if (was) o.onCommit?.(current.last, { source: "drag" });
          return;
        }
        const along = o.axis === "y" ? current.startY - event.clientY : (event.clientX - current.startX) * (o.dir === "rtl" ? -1 : 1);
        if (!current.dragging) {
          const threshold = o.threshold !== undefined && Number.isFinite(o.threshold) ? Math.max(0, o.threshold) : 3;
          if (Math.abs(along) < threshold) return;
          current.dragging = true;
          if (!current.captured) current.captured = capturePointer(current.element, current.pointerId);
          setDragging(true);
        }
        const px = o.pxPerStep !== undefined && Number.isFinite(o.pxPerStep) && o.pxPerStep > 0 ? o.pxPerStep : 12;
        const unit = stepOf(o);
        const r = rangeOf(o);
        const raw = along / px;
        const next = stepBy(current.startValue, Math.round(raw) * unit, r);
        if (!o.wrap && !prefersReducedMotion()) {
          // Overflow past the end the drag is heading for, in px of drag.
          const lo = o.min ?? -Infinity;
          const hi = o.max ?? Infinity;
          const toMax = ((hi - current.startValue) / unit) * px;
          const toMin = ((lo - current.startValue) / unit) * px;
          const overflow = along > toMax ? along - toMax : along < toMin ? along - toMin : 0;
          const band = rubberBand(overflow);
          writeStretch(current.element, o.axis === "y" ? -band : o.dir === "rtl" ? -band : band);
        }
        if (next === current.last) return;
        const from = current.last;
        current.last = next;
        emit(next, { source: "drag" }, false, from);
      },

      onPointerUp(event) {
        const current = press.current;
        if (!current || current.pointerId !== event.pointerId) return;
        end(current);
        if (current.dragging) {
          clickGuard.current = event.timeStamp;
          latest.current.onCommit?.(current.last, { source: "drag" });
        } else {
          latest.current.onTap?.(current.pointerType);
        }
      },

      onPointerCancel(event) {
        const current = press.current;
        if (!current || current.pointerId !== event.pointerId) return;
        end(current);
        if (current.dragging) latest.current.onCommit?.(current.last, { source: "drag" });
      },

      onLostPointerCapture(event) {
        const current = press.current;
        if (!current || current.pointerId !== event.pointerId || !current.captured || event.target !== current.element) return;
        current.captured = false;
        const was = current.dragging;
        end(current);
        if (was) latest.current.onCommit?.(current.last, { source: "drag" });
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

    const fieldProps: Pick<ScrubInputProps, "onChange" | "onKeyDown" | "onBlur"> = {
      onChange(event) {
        setDraft(event.target.value);
        setInvalid(false);
      },
      onKeyDown(event) {
        if (!editingNow.current || event.nativeEvent.isComposing) return;
        if (event.key === "Enter") {
          event.preventDefault();
          if (!commitDraft(event.currentTarget.value, true)) setInvalid(true);
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          closeEditing(true);
          return;
        }
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        const next = applyKey(event, true);
        if (next !== null) {
          setDraft(formatOf(latest.current, next));
          setInvalid(false);
        }
      },
      onBlur(event) {
        if (!editingNow.current) return;
        if (!commitDraft(event.currentTarget.value, false)) closeEditing(false);
      },
    };

    return {
      valueProps,
      fieldProps,
      spanRef: (element: HTMLElement | null) => {
        span.current = element;
      },
      inputRef: (element: HTMLInputElement | null) => {
        input.current = element;
      },
      stepBy: (n: number) => {
        const o = latest.current;
        if (o.disabled || !Number.isFinite(n) || n === 0) return;
        const next = stepBy(o.value, n * stepOf(o), rangeOf(o));
        emit(next, { source: "button" }, true, o.value);
      },
      edit: openEditing,
      /** Ends a scrub (`commit`: fire onCommit for a running drag, as disabling does) and closes the field unsaved. */
      cancel: (commit = false) => {
        const current = press.current;
        if (current) {
          const was = current.dragging;
          end(current);
          if (was && commit) latest.current.onCommit?.(current.last, { source: "drag" });
        }
        if (editingNow.current) closeEditing(false);
      },
    };
  }, []);

  // Disabling mid-scrub ends the scrub and commits its last value; unmount only releases it.
  useEffect(() => {
    if (disabled) core.cancel(true);
  }, [core, disabled]);
  useEffect(() => () => core.cancel(), [core]);

  // Focus moves into the field when it opens and back to the value when Enter/Escape close it.
  useEffect(() => {
    if (editing) {
      const field = input.current;
      if (field) {
        field.focus({ preventScroll: true });
        field.select();
      }
    } else if (refocus.current) {
      refocus.current = false;
      focusQuietly(span.current);
    }
  }, [editing]);

  const bounded: ValueRange = { min: min ?? -Infinity, max: max ?? Infinity, step, wrap };
  const lo = min !== undefined && Number.isFinite(min) ? trimFloat(Math.min(min, max ?? Infinity)) : undefined;
  const hi = max !== undefined && Number.isFinite(max) ? trimFloat(lastValue(bounded)) : undefined;
  const aria = {
    "aria-valuenow": trimFloat(value),
    ...(lo !== undefined ? { "aria-valuemin": lo } : {}),
    ...(hi !== undefined ? { "aria-valuemax": hi } : {}),
    ...(valueText ? { "aria-valuetext": valueText(value) } : {}),
  };

  return {
    props: {
      ...core.valueProps,
      ...aria,
      ref: core.spanRef,
      role: "spinbutton",
      tabIndex: disabled ? -1 : 0,
      ...(disabled ? { "aria-disabled": true as const } : {}),
      style: { touchAction: axis === "y" ? "pan-x" : "pan-y", userSelect: "none", WebkitUserSelect: "none" },
      ...(dragging ? { "data-scrubbing": "" as const } : {}),
    },
    inputProps: {
      ...core.fieldProps,
      ...aria,
      ref: core.inputRef,
      type: "text",
      role: "spinbutton",
      inputMode: "decimal",
      autoComplete: "off",
      spellCheck: false,
      enterKeyHint: "done",
      value: draft,
      ...(invalid ? { "aria-invalid": true as const } : {}),
    },
    editing,
    invalid,
    dragging,
    stepBy: core.stepBy,
    edit: core.edit,
  };
}
