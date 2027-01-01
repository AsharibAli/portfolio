"use client";

/**
 * Keyboard and find-in-page access for pinned, scroll-scrubbed stages.
 *
 * A pinned stage (a `position: sticky` section, a ScrollTrigger pin) shows one moment of a long
 * timeline at a time: the scroll position decides which items are on stage. Its items still sit
 * in the DOM in tab order, so a keyboard user tabbing in lands on an item that is off-stage
 * (translated away, clipped, at opacity 0) for the current scroll position, and find-in-page
 * matches text it can't show. The pattern every such concept follows:
 *
 * 1. Items are real `<button>`s / `<a>`s in the stage, in reading order.
 * 2. `useStageFocus` scrolls the page to the item's moment whenever keyboard focus enters it,
 *    so the focused item is on stage and its focus ring visible.
 * 3. A DOM index (a plain list or table of every item with all its content, always rendered and
 *    never `hidden`) is the find-in-page, screen-reader and phone route. Mark the stage's own
 *    duplicate text `aria-hidden` (keeping the focusable items labelled) or keep it short, so
 *    content is not read twice.
 * 4. A `SkipLink` before the stage jumps past it (to the index or the next section), so a
 *    keyboard user doesn't have to tab through every item.
 *
 * Clip the stage with `overflow: clip`, not `overflow: hidden`: focus can scroll an `overflow: hidden`
 * box (it is a scroll container) and knock the layout sideways; a `clip` box can't be scrolled.
 *
 * Lenis: pass `scrollTo` so jumps go through Lenis and don't fight its smoothing:
 *
 *   scrollTo: (y, { immediate }) => lenisRef.current?.scrollTo(y, { immediate })
 *
 * Nothing here touches `window` or `document` at import time or while rendering. Listeners live
 * in effects and are removed on cleanup.
 */
import {
  useCallback,
  useEffect,
  useRef,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { focusElement, prefersReducedMotion, scrollToElement } from "./a11y";
import { isModifiedClick } from "./utils";

/** Scrolls the page to `y` (px from the top of the scroller). `immediate` asks for a jump without animation. */
export type StageScrollTo = (y: number, options: { immediate: boolean }) => void;

/** Focus this soon (ms) after a pointer press or release is treated as caused by the pointer. */
const POINTER_FOCUS_WINDOW_MS = 1000;

export interface StageFocusOptions {
  /** CSS selector for a stage item. Focus anywhere inside a matching element counts as that item. */
  itemSelector: string;
  /**
   * The scroll position (px, same scroller as `scrollTo`; the page by default) at which `item` is
   * on stage, or `null` to leave the scroll alone. Called from the focus handler, so it may read
   * refs, ScrollTrigger instances or layout. With a scrubbed ScrollTrigger timeline that has a
   * label per item: `(item) => triggerRef.current?.labelToScroll(item.id) ?? null`.
   */
  positionOf: (item: Element) => number | null;
  /** Custom scroller (Lenis). Default: `window.scrollTo` with smooth or instant behaviour. */
  scrollTo?: StageScrollTo;
  /** Default true. Pass false when the stage isn't pinned (reduced motion, phone layout). */
  enabled?: boolean;
}

/**
 * Scrolls to `y` (rounded to whole px) with the reduced-motion rule: instant when the visitor
 * reduces motion or `immediate` is set, smooth otherwise. Without `scrollTo` it skips a jump of
 * under 1 px. Returns false for a non-finite `y` or on the server. Call from handlers only.
 */
function scrollStage(y: number, scrollTo: StageScrollTo | undefined, immediate = false): boolean {
  if (typeof window === "undefined" || !Number.isFinite(y)) return false;
  const top = Math.max(0, Math.round(y));
  const instant = immediate || prefersReducedMotion();
  if (scrollTo) scrollTo(top, { immediate: instant });
  else if (Math.abs(window.scrollY - top) >= 1) window.scrollTo({ top, behavior: instant ? "instant" : "smooth" });
  return true;
}

/**
 * Keeps keyboard focus on stage: when focus moves to an item inside `stageRef` (matched with
 * `itemSelector`, through `closest`), it scrolls to `positionOf(item)`, smoothly, or instantly
 * under reduced motion.
 *
 * Guarantees:
 * - Pointer focus is left alone: focus within 1 s of a pointer press or release, with no key
 *   pressed since, doesn't scroll (the visitor clicked what they can see). Focus moved by
 *   script from a keyboard-activated control (Enter on a chapter jump) does scroll.
 * - Returning to the window (Alt+Tab, switching browser tabs) refocuses the same element
 *   without scrolling back to it.
 * - Items outside the stage (the DOM index uses the same markup) are ignored. The stage element
 *   is read at event time, so it may mount after the hook.
 * - The latest `positionOf`/`scrollTo`/`itemSelector` are used; the listeners (pointer and key
 *   on `window`, `focusin` on `document`) are added once per `enabled` change and removed on
 *   cleanup. Nothing runs during render (SSR safe).
 * - Positions are rounded to whole px and clamped at 0; a non-finite one is ignored.
 *
 * Returns a stable `reveal(item, immediate = false)`, which scrolls to an item's moment the same
 * way (for chapter jumps, hash routing, a click on an index row; `immediate` forces a jump); it
 * returns false when the item has no position. It works whether or not `enabled` is set. Call it
 * from handlers or effects, then `focusElement(item)` if focus should follow (pointer-driven jumps
 * must call it: the hook leaves focus that follows a pointer press alone).
 *
 *   const stage = useRef<HTMLElement>(null);
 *   const { reveal } = useStageFocus(stage, {
 *     itemSelector: "[data-stage-item]",
 *     positionOf: (item) => positions.get(item.id) ?? null,
 *     scrollTo: (y, { immediate }) => lenisRef.current?.scrollTo(y, { immediate }),
 *     enabled: !reducedMotion,
 *   });
 */
export function useStageFocus(
  stageRef: RefObject<HTMLElement | null>,
  options: StageFocusOptions,
): { reveal: (item: Element, immediate?: boolean) => boolean } {
  const { enabled = true } = options;
  const latest = useRef(options);

  useEffect(() => {
    latest.current = options;
  });

  const reveal = useCallback((item: Element, immediate = false) => {
    const y = latest.current.positionOf(item);
    return y !== null && scrollStage(y, latest.current.scrollTo, immediate);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const doc = stageRef.current?.ownerDocument ?? document;
    const view = doc.defaultView ?? window;
    let pointerUntil = -Infinity;
    let refocus: Element | null = null;

    const onPointer = () => {
      pointerUntil = performance.now() + POINTER_FOCUS_WINDOW_MS;
      refocus = null;
    };
    const onKeyDown = () => {
      pointerUntil = -Infinity;
      refocus = null;
    };
    const onWindowBlur = (event: FocusEvent) => {
      if (event.target === view) refocus = doc.activeElement;
    };
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      const returning = target === refocus;
      refocus = null;
      if (returning || performance.now() <= pointerUntil || !(target instanceof Element)) return;
      const stage = stageRef.current;
      const item = target.closest(latest.current.itemSelector);
      if (!stage || !item || !stage.contains(item)) return;
      reveal(item);
    };

    view.addEventListener("pointerdown", onPointer, true);
    view.addEventListener("pointerup", onPointer, true);
    view.addEventListener("keydown", onKeyDown, true);
    view.addEventListener("blur", onWindowBlur);
    doc.addEventListener("focusin", onFocusIn);
    return () => {
      view.removeEventListener("pointerdown", onPointer, true);
      view.removeEventListener("pointerup", onPointer, true);
      view.removeEventListener("keydown", onKeyDown, true);
      view.removeEventListener("blur", onWindowBlur);
      doc.removeEventListener("focusin", onFocusIn);
    };
  }, [enabled, stageRef, reveal]);

  return { reveal };
}

export interface SkipLinkProps {
  /** Id of the element to jump to (with or without "#"): the DOM index or the next section. */
  target: string;
  children: ReactNode;
  /**
   * Replaces the default look: transparent and click-through until focused, then a fixed
   * black-on-white pill 16 px from the top-left, moved right of the navigator pill when the
   * navigator sits on the left (`--nav-clear-left`); still announced while unfocused. A custom
   * class drops that inline offset, must hide the link until `:focus` itself and must keep it
   * clear of the navigator.
   */
  className?: string;
  /** Lenis: jumps go through it (always `immediate`). Default: an instant native jump. */
  scrollTo?: StageScrollTo;
}

// Opacity, not `sr-only` + `focus:not-sr-only`: those set padding and position too and would
// race the pill's own utilities in Tailwind's output order.
const SKIP_LINK_CLASS =
  "pointer-events-none fixed top-4 z-50 rounded-full bg-white px-4 py-2 text-black underline opacity-0 outline-offset-2 focus:pointer-events-auto focus:opacity-100 focus:outline-2 focus:outline-black";

// The navigator pill sits above the page in a corner; when that corner is on the left, the focused
// link sits to its right (`--nav-clear-left` is 0px otherwise, and missing outside the frame).
const SKIP_LINK_STYLE: CSSProperties = { left: "max(1rem, var(--nav-clear-left, 0px))" };

/**
 * A skip link for jumping past a long pinned stage: invisible until focused, a real
 * `<a href="#target">` (works without JS, and middle-click or Ctrl+click keep their default).
 * A plain click jumps instantly (never scrubbing through the stage), moves focus to the target
 * (adding `tabindex="-1"` when needed, see `focusElement`) and leaves the URL hash alone, so hash
 * routing isn't disturbed. Place it just before the stage; renders the same on server and client.
 *
 *   <SkipLink target="index">Skip the contraption, go to the list</SkipLink>
 *   <section ref={stage}>…</section>
 *   <section id="index">…</section>
 */
export function SkipLink({ target, children, className, scrollTo }: SkipLinkProps) {
  const id = target.replace(/^#/, "");
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (isModifiedClick(event)) return;
    const element = event.currentTarget.ownerDocument.getElementById(id);
    if (!element) return;
    event.preventDefault();
    if (!scrollTo) {
      scrollToElement(element, { smooth: false });
      return;
    }
    const view = element.ownerDocument.defaultView ?? window;
    // Same landing spot as the native path, which honours CSS `scroll-margin-top`.
    const margin = Number.parseFloat(view.getComputedStyle(element).scrollMarginTop) || 0;
    scrollTo(Math.max(0, Math.round(element.getBoundingClientRect().top + view.scrollY - margin)), { immediate: true });
    focusElement(element);
  };
  return (
    <a
      href={`#${id}`}
      className={className ?? SKIP_LINK_CLASS}
      style={className === undefined ? SKIP_LINK_STYLE : undefined}
      onClick={onClick}
    >
      {children}
    </a>
  );
}
