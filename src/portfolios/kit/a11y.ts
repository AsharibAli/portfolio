"use client";

/**
 * Accessibility helpers shared by the portfolios: reduced-motion-aware scrolling with focus,
 * waiting for a commit before scrolling or focusing, find-in-page for hidden panels, roving
 * tabindex and WAI-ARIA tabs, a native <dialog> hook and copy-to-clipboard.
 *
 * Nothing here touches `window` or `document` at import time or while rendering. DOM work
 * happens in handlers, ref callbacks and effects, and every effect undoes what it starts.
 */
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";

/* ── Reduced motion and scrolling ────────────────────────────────────── */

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

/**
 * Whether the visitor asked to reduce motion, read from the media query at call time. For
 * handlers, effects and loops; `false` on the server. During render use
 * `usePrefersReducedMotion()` instead, which is hydration safe.
 */
export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

/** Focusable without a tabindex: buttons, fields, links with href, summaries (tabIndex 0 by default). */
function isNativelyFocusable(element: HTMLElement): boolean {
  if ((element instanceof HTMLAnchorElement || element instanceof HTMLAreaElement) && !element.hasAttribute("href")) return false;
  return element.tabIndex >= 0;
}

/**
 * Moves keyboard focus to `element` without scrolling. If the element can't take focus (a
 * section, a heading), it gets `tabindex="-1"` and is focused again; an existing tabindex is
 * never overwritten, and natively focusable elements (buttons, links, fields) never get one, so a
 * call while they are hidden, disabled or inert can't drop them from the Tab order. When focus
 * still fails, the added tabindex is removed again, leaving the DOM unchanged. Returns whether
 * focus landed on it. Call from handlers or effects only.
 */
export function focusElement(element: HTMLElement): boolean {
  element.focus({ preventScroll: true });
  if (element.ownerDocument.activeElement === element) return true;
  if (element.hasAttribute("tabindex") || isNativelyFocusable(element)) return false;
  element.setAttribute("tabindex", "-1");
  element.focus({ preventScroll: true });
  if (element.ownerDocument.activeElement === element) return true;
  element.removeAttribute("tabindex");
  return false;
}

export interface ScrollToElementOptions {
  /** Where the target ends up in the scroller. Default "start". */
  block?: ScrollLogicalPosition;
  /**
   * The element that scrolls (a panel with `overflow: auto`). Default: the page. Pass it when the
   * target lives in an inner scroll region, or the page scroll does nothing.
   */
  container?: HTMLElement | null;
  /** Clearance in px kept between the target and the scroller edge (a sticky header). Default 0. */
  offset?: number;
  /** true (default) focuses the target, an element focuses that element, false leaves focus alone. */
  focus?: boolean | HTMLElement | null;
  /** false forces an instant jump. Default true (smooth unless the visitor reduces motion). */
  smooth?: boolean;
}

/**
 * Scrolls `target` (an element, or an element id with or without "#") into view and moves focus
 * there, so keyboard and screen-reader users land where the page scrolled.
 *
 * - Motion: smooth, or instant (`behavior: "instant"`, which also beats a CSS
 *   `scroll-behavior: smooth`) when the visitor prefers reduced motion or `smooth` is false.
 *   The preference is read at call time.
 * - Focus: `focusElement` with `preventScroll`, so there is no second scroll; adds
 *   `tabindex="-1"` to targets that can't take focus.
 * - Geometry: without `container` and `offset` it uses `scrollIntoView`, which honours CSS
 *   `scroll-margin`. With either, it computes the vertical position itself (px, vertical only)
 *   and ignores `scroll-margin`.
 *
 * It acts on the DOM as it is now: when a handler first reveals the target (opens a panel, selects
 * a tab, switches a filter), call it through `useAfterCommit` so it runs once React has committed.
 * Pages that run Lenis should scroll with `lenis.scrollTo` instead, then call `focusElement`.
 * Returns false (and does nothing) on the server or when the target isn't found.
 */
export function scrollToElement(
  target: HTMLElement | string | null | undefined,
  { block = "start", container = null, offset = 0, focus = true, smooth = true }: ScrollToElementOptions = {},
): boolean {
  if (typeof document === "undefined" || !target) return false;
  const element = typeof target === "string" ? document.getElementById(target.replace(/^#/, "")) : target;
  if (!element) return false;

  const behavior: ScrollBehavior = smooth && !prefersReducedMotion() ? "smooth" : "instant";
  const clearance = Number.isFinite(offset) ? offset : 0;

  if (!container && clearance === 0) {
    element.scrollIntoView({ behavior, block, inline: "nearest" });
  } else {
    const rect = element.getBoundingClientRect();
    let viewTop = 0;
    let viewHeight = document.documentElement.clientHeight;
    let scrolled = window.scrollY;
    if (container) {
      viewTop = container.getBoundingClientRect().top + container.clientTop;
      viewHeight = container.clientHeight;
      scrolled = container.scrollTop;
    }
    const delta = scrollDelta(rect.top - viewTop, rect.height, viewHeight, clearance, block);
    if (delta !== 0) (container ?? window).scrollTo({ top: scrolled + delta, behavior });
  }

  const focusTarget = focus === true ? element : focus || null;
  if (focusTarget) focusElement(focusTarget);
  return true;
}

/** Vertical distance to scroll so a box at `top` (relative to the scroller's visible top) sits at `block`. */
function scrollDelta(top: number, height: number, view: number, clearance: number, block: ScrollLogicalPosition): number {
  const toStart = top - clearance;
  const toEnd = top + height - view + clearance;
  switch (block) {
    case "center":
      return top - clearance - (view - clearance - height) / 2;
    case "end":
      return toEnd;
    case "nearest":
      if (toStart >= 0 && toEnd <= 0) return 0;
      return toStart < 0 || height > view - 2 * clearance ? toStart : toEnd;
    default:
      return toStart;
  }
}

/* ── After commit ────────────────────────────────────────────────────── */

interface AfterCommitJob {
  fn: () => void;
  /** The owner has committed since the call, so the frame wait was restarted from that commit. */
  committed: boolean;
  frame: number;
}

/**
 * Returns a stable `after(fn)` for handlers: `fn` runs once React has committed the update the
 * handler just made and the browser has painted it, which replaces hand-made `flushSync` calls,
 * timeouts and nested `requestAnimationFrame`s before a scroll or a focus move.
 *
 *   const after = useAfterCommit();
 *   const openRoles = () => { setOpen(true); after(() => scrollToElement("roles")); };
 *
 * - Timing: two animation frames after the first commit of this component that follows the call
 *   (the commit that carries the handler's own state updates, which React batches with it), or two
 *   frames after the call when this component doesn't re-render (the state lives elsewhere). So
 *   every effect of that commit has run (a `useDialog` is open, findable panels are upgraded) and
 *   the new layout has been painted once; `fn` itself runs before the following paint. Later
 *   re-renders don't delay it further, so a component that animates through state still gets it.
 * - Superseded: a new `after` call drops the pending `fn` (two quick clicks scroll to the last
 *   target only). The returned function cancels this call if it's still pending.
 * - Cleanup: the pending frame is cancelled on unmount, and calls after unmount are ignored.
 * - Server and render: a no-op on the server; call it from handlers or effects, never while
 *   rendering. Updates inside `startTransition` can commit later than two frames: call it
 *   alongside ordinary updates. Frames pause in background tabs, so `fn` then waits for the tab.
 */
export function useAfterCommit(): (fn: () => void) => () => void {
  const pending = useRef<AfterCommitJob | null>(null);
  const unmounted = useRef(false);

  // Every commit: the first one after a call restarts its frame wait from here.
  useEffect(() => {
    const job = pending.current;
    if (!job || job.committed) return;
    job.committed = true;
    waitFrames(pending, job);
  });

  useEffect(() => {
    const slot = pending;
    unmounted.current = false;
    return () => {
      unmounted.current = true;
      const job = slot.current;
      slot.current = null;
      if (job) cancelAnimationFrame(job.frame);
    };
  }, []);

  return useCallback((fn: () => void) => {
    if (typeof window === "undefined" || unmounted.current) return () => {};
    const previous = pending.current;
    if (previous) cancelAnimationFrame(previous.frame);
    const job: AfterCommitJob = { fn, committed: false, frame: 0 };
    pending.current = job;
    waitFrames(pending, job);
    return () => {
      if (pending.current !== job) return;
      cancelAnimationFrame(job.frame);
      pending.current = null;
    };
  }, []);
}

/** (Re)starts `job`'s two-frame wait; it runs only while it is still the pending job. */
function waitFrames(slot: RefObject<AfterCommitJob | null>, job: AfterCommitJob): void {
  cancelAnimationFrame(job.frame);
  job.frame = requestAnimationFrame(() => {
    job.frame = requestAnimationFrame(() => {
      if (slot.current !== job) return;
      slot.current = null;
      job.fn();
    });
  });
}

/* ── Roving focus ────────────────────────────────────────────────────── */

/**
 * Which arrow keys move: Left/Right ("horizontal"), Up/Down ("vertical"), all four along one
 * line ("both"), or Left/Right through items and Up/Down by `columns` ("grid").
 */
export type RovingOrientation = "horizontal" | "vertical" | "both" | "grid";

export interface RovingOptions {
  /** Default "horizontal". */
  orientation?: RovingOrientation;
  /** Wrap past either end (default true). false stops at the first and last item. */
  loop?: boolean;
  /** Items per row for "grid" (default 1). Rows fill left to right; the last row may be short. */
  columns?: number;
}

/** A key with its modifiers: a KeyboardEvent (DOM or React) fits. */
export interface RovingKey {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

type RovingMove = "prev" | "next" | "up" | "down" | "first" | "last" | "rowStart" | "rowEnd";

function rovingMove(input: RovingKey, orientation: RovingOrientation): RovingMove | null {
  const { key, ctrlKey = false } = input;
  if (input.altKey || input.metaKey || input.shiftKey) return null;
  if (orientation === "grid") {
    if (key === "Home") return ctrlKey ? "first" : "rowStart";
    if (key === "End") return ctrlKey ? "last" : "rowEnd";
    if (ctrlKey) return null;
    if (key === "ArrowLeft") return "prev";
    if (key === "ArrowRight") return "next";
    if (key === "ArrowUp") return "up";
    if (key === "ArrowDown") return "down";
    return null;
  }
  if (ctrlKey) return null;
  if (key === "Home") return "first";
  if (key === "End") return "last";
  const horizontal = orientation !== "vertical";
  const vertical = orientation !== "horizontal";
  if ((horizontal && key === "ArrowLeft") || (vertical && key === "ArrowUp")) return "prev";
  if ((horizontal && key === "ArrowRight") || (vertical && key === "ArrowDown")) return "next";
  return null;
}

/**
 * Pure. The index a navigation key moves to among `count` items, or `null` when the key isn't a
 * navigation key for this orientation (so the caller leaves the event alone). At a closed end it
 * returns `index` itself, which still means "handled, call preventDefault".
 *
 * Keys follow the WAI-ARIA Authoring Practices: arrows per `orientation`, Home/End to the first
 * and last item. In "grid", Home/End go to the start and end of the row, Ctrl+Home/End to the
 * first and last item, Up/Down move by `columns` (Down from a cell with nothing below goes to the
 * last item; with `loop`, Up/Down wrap within the column). Alt, Meta and Shift combinations, and
 * Ctrl outside grid Home/End, return null so browser and OS shortcuts keep working.
 * An `index` outside 0…count-1 enters at the first item (forward keys) or the last (backward).
 */
export function rovingNext(
  key: string | RovingKey,
  index: number,
  count: number,
  { orientation = "horizontal", loop = true, columns = 1 }: RovingOptions = {},
): number | null {
  const move = rovingMove(typeof key === "string" ? { key } : key, orientation);
  if (move === null || !(count >= 1)) return null;
  const last = Math.floor(count) - 1;
  if (!(Number.isInteger(index) && index >= 0 && index <= last)) {
    return move === "prev" || move === "up" || move === "last" || move === "rowEnd" ? last : 0;
  }
  const cols = orientation === "grid" ? Math.max(1, Math.floor(Number.isFinite(columns) ? columns : 1)) : 1;
  const column = index % cols;
  switch (move) {
    case "first":
      return 0;
    case "last":
      return last;
    case "prev":
      return index > 0 ? index - 1 : loop ? last : 0;
    case "next":
      return index < last ? index + 1 : loop ? 0 : last;
    case "rowStart":
      return index - column;
    case "rowEnd":
      return Math.min(last, index - column + cols - 1);
    case "up":
      if (index - cols >= 0) return index - cols;
      return loop ? column + cols * Math.floor((last - column) / cols) : index;
    case "down":
      if (index + cols <= last) return index + cols;
      if (Math.floor(index / cols) < Math.floor(last / cols)) return last;
      return loop ? column : index;
  }
}

/** ArrowLeft ⇄ ArrowRight, for right-to-left widgets; every other key as is. */
function mirrorArrow(key: string): string {
  return key === "ArrowLeft" ? "ArrowRight" : key === "ArrowRight" ? "ArrowLeft" : key;
}

export interface RovingFocusOptions extends RovingOptions {
  /** Number of items. */
  count: number;
  /** The item that is in the tab order. Out-of-range values are clamped. */
  active: number;
  /** Called when arrow keys, Home/End, focus or a click make another item active. */
  onActiveChange: (index: number) => void;
  /**
   * Reading direction of the widget. "rtl" mirrors ArrowLeft and ArrowRight (Left moves to the
   * next item, Right to the previous; in "grid", Left/Right still step along the row from its
   * start, which is now on the right). Up/Down, Home/End and indexes are unchanged. Pass the
   * direction the items are laid out in (e.g. the `dir` of the portfolio root). Default "ltr".
   */
  direction?: "ltr" | "rtl";
}

export interface RovingItemProps {
  ref: (element: HTMLElement | null) => () => void;
  tabIndex: 0 | -1;
  onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
  onFocus: () => void;
}

/**
 * Controlled roving tabindex for a composite widget (toolbar, listbox-like list, grid of cards):
 * one item has `tabIndex=0`, the rest -1, and arrow keys (see `rovingNext`) move focus and call
 * `onActiveChange`. The active index lives in the caller.
 *
 * Spread `getItemProps(i)` on each item (it carries a `ref`; compose yours if you need one, and
 * compose `onKeyDown`/`onFocus` likewise). Handled keys call `preventDefault`, so page-level
 * `useKey` bindings skip them; keys pressed on an item's descendants are ignored. `focusItem(i)`
 * focuses an item from a handler or effect (`focusItem(i, { preventScroll: true })` inside a
 * panned or transformed stage). Elements are kept in a ref written by the callback
 * refs and read only in handlers, so it is hydration safe and React Compiler clean.
 * In a right-to-left layout pass `direction: "rtl"` so ArrowLeft moves forward:
 * `useRovingFocus({ count, active, onActiveChange: setActive, direction: dir })`.
 */
export function useRovingFocus({
  count,
  active,
  onActiveChange,
  orientation = "horizontal",
  loop = true,
  columns = 1,
  direction = "ltr",
}: RovingFocusOptions): {
  getItemProps: (index: number) => RovingItemProps;
  focusItem: (index: number, options?: FocusOptions) => void;
} {
  const items = useRef<Map<number, HTMLElement>>(new Map());
  const current = count >= 1 ? Math.min(Math.floor(count) - 1, Math.max(0, Math.trunc(active) || 0)) : -1;

  const focusItem = useCallback((index: number, options?: FocusOptions) => {
    items.current.get(index)?.focus(options);
  }, []);

  const getItemProps = (index: number): RovingItemProps => ({
    ref: (element) => {
      const map = items.current;
      if (element) map.set(index, element);
      return () => {
        if (map.get(index) === element) map.delete(index);
      };
    },
    tabIndex: index === current ? 0 : -1,
    onKeyDown: (event) => {
      if (event.defaultPrevented || event.target !== event.currentTarget || event.nativeEvent.isComposing) return;
      const key = direction === "rtl" ? mirrorArrow(event.key) : event.key;
      const { ctrlKey, metaKey, altKey, shiftKey } = event;
      const next = rovingNext({ key, ctrlKey, metaKey, altKey, shiftKey }, index, count, { orientation, loop, columns });
      if (next === null) return;
      event.preventDefault();
      if (next === index) return;
      const element = items.current.get(next);
      element?.focus();
      // Focusing the item runs its onFocus, which reports the change; report it here otherwise.
      if (!element || element.ownerDocument.activeElement !== element) onActiveChange(next);
    },
    onFocus: () => {
      if (index !== current) onActiveChange(index);
    },
  });

  return { getItemProps, focusItem };
}

/* ── Find-in-page for hidden panels ──────────────────────────────────── */

export interface FindableOptions {
  /** false keeps plain `hidden` (and turns an upgraded panel back). Default true. */
  enabled?: boolean;
}

/** Spread on a collapsible panel: `hidden` while closed, plus a ref that makes it findable. */
export interface FindablePanelProps {
  hidden: boolean;
  ref: (element: HTMLElement | null) => () => void;
}

/** Upgrades a panel React rendered with `hidden` (`hidden=""`), or turns it back when disabled. */
function syncFindable(element: HTMLElement, enabled: boolean): void {
  const value = element.getAttribute("hidden");
  if (enabled && value === "" && "onbeforematch" in element) element.setAttribute("hidden", "until-found");
  else if (!enabled && value?.toLowerCase() === "until-found") element.setAttribute("hidden", "");
}

/**
 * Find-in-page for a set of collapsible panels (an accordion, a stack of drawers, the cards of a
 * list), one hook call for all of them: `getPanelProps(key, open)` returns `hidden` and a ref for
 * the panel with that key. The single-panel form, and the full contract, is `useFindableHidden`.
 *
 *   const panels = useFindablePanels<string>((id) => setOpenId(id));
 *   {roles.map((r) => (
 *     <article key={r.id}>
 *       <h3><button aria-expanded={openId === r.id} aria-controls={`role-${r.id}`} onClick={…}>{r.title}</button></h3>
 *       <div id={`role-${r.id}`} {...panels(r.id, openId === r.id)}><div className={s.body}>…</div></div>
 *     </article>
 *   ))}
 *
 * `onReveal(key)` gets the key of the closed panel find-in-page matched in (only that panel's,
 * never an outer findable panel's, which gets its own call); it must open that panel. Keys must
 * be unique among the panels rendered at once.
 */
export function useFindablePanels<K extends string | number>(
  onReveal: (key: K) => void,
  { enabled = true }: FindableOptions = {},
): (key: K, open: boolean) => FindablePanelProps {
  const latest = useRef(onReveal);
  const elements = useRef<Map<K, HTMLElement>>(new Map());

  useLayoutEffect(() => {
    latest.current = onReveal;
  });

  // After every commit, before paint: React writes hidden="" again on each panel it closes.
  useLayoutEffect(() => {
    elements.current.forEach((element) => syncFindable(element, enabled));
  });

  return (key, open) => ({
    hidden: !open,
    ref: (element) => {
      if (!element) return () => {};
      const map = elements.current;
      map.set(key, element);
      // Panels that mount without a commit of this component (a child's own state) upgrade here.
      syncFindable(element, enabled);
      const onBeforeMatch = (event: Event) => {
        // beforematch bubbles: a match inside a nested findable panel reaches this one too.
        if (event.target === element) latest.current(key);
      };
      element.addEventListener("beforematch", onBeforeMatch);
      return () => {
        element.removeEventListener("beforematch", onBeforeMatch);
        if (map.get(key) === element) map.delete(key);
      };
    },
  });
}

/**
 * Makes a collapsed panel (a drawer, an accordion item, a window, a folded card) searchable with
 * the browser's find-in-page: while closed it is `hidden="until-found"` where the browser supports
 * it, and a match inside calls `onReveal`, which must open it (set `open` to true). Spread the
 * returned props on the panel; they carry `hidden` (don't pass your own) and a callback ref
 * (compose it if you need one too). For a list of panels use `useFindablePanels`.
 *
 *   const [open, setOpen] = useState(false);
 *   const panel = useFindableHidden(open, () => setOpen(true));
 *   <button aria-expanded={open} aria-controls="roles" onClick={() => setOpen(!open)}>Roles</button>
 *   <div id="roles" {...panel}><div className={s.body}>…</div></div>
 *
 * - SSR and hydration: the server and the first client render both emit plain `hidden=""` (the
 *   value React writes for `hidden`), so hydration always matches. The ref and a layout effect
 *   upgrade the panel in the hydration commit and again in every later commit, before paint
 *   (React writes `hidden=""` back whenever the panel closes). Only the client can tell whether
 *   the browser supports `until-found`, and the server can't send it unconditionally: where it
 *   isn't supported, CSS that sets the panel's `display` would show it. Find-in-page reaches
 *   panels once hydrated.
 * - Support: Chromium and recent Firefox (checked with `"onbeforematch" in element`); other
 *   browsers keep plain `hidden`, so keep a flat route to the content (the navigator's Text view).
 * - Reveal: the browser fires `beforematch`, removes `hidden` and scrolls to the match; focus
 *   stays where it was. Open the panel in `onReveal` (no scrolling, the browser already did).
 *   If you don't, the panel stays visible while React still thinks it's closed.
 * - Layout: an until-found panel isn't `display: none`. It keeps its own box (padding, border,
 *   margins, min-height, a grid cell, a flex or grid `gap`) while its content is skipped. Put that
 *   styling on an inner wrapper, as above, so the closed panel is an empty box with no size.
 * - Focus: give the panel no `tabIndex` while closed; a closed until-found box with `tabIndex=0`
 *   is still a Tab stop. Close it from its trigger (a button with `aria-expanded` and
 *   `aria-controls`, the WAI-ARIA disclosure pattern); if a control inside the panel closes it,
 *   move focus to the trigger in the same handler, or focus falls back to the page.
 * - Animated closes: pass `open` false once the panel should be hidden (when the close animation
 *   ends), not when it starts.
 * - Cleanup: the `beforematch` listener is removed when the panel unmounts or the ref changes.
 */
export function useFindableHidden(open: boolean, onReveal: () => void, options?: FindableOptions): FindablePanelProps {
  const panels = useFindablePanels<0>(() => onReveal(), options);
  return panels(0, open);
}

/* ── Tabs ────────────────────────────────────────────────────────────── */

export type TabsOptions = {
  count: number;
  /** The selected tab. Out-of-range values are clamped. */
  selected: number;
  onSelect: (index: number) => void;
  /** Default "horizontal" (Left/Right). "vertical" uses Up/Down and sets aria-orientation. */
  orientation?: "horizontal" | "vertical";
  /** Arrow keys wrap at the ends (default true, as the APG example does). */
  loop?: boolean;
  /**
   * Hide inactive panels with `hidden="until-found"` where the browser supports it, so
   * find-in-page searches them and selects the matching tab. Default false. See `useTabs` and
   * `useFindableHidden`.
   */
  findable?: boolean;
} & ({ label: string; labelledBy?: never } | { labelledBy: string; label?: never });

export interface TabProps extends RovingItemProps {
  id: string;
  role: "tab";
  type: "button";
  "aria-selected": boolean;
  "aria-controls": string;
  onClick: () => void;
}

export interface TabPanelProps {
  id: string;
  role: "tabpanel";
  "aria-labelledby": string;
  /** 0 on the selected panel, -1 on the others (a findable closed panel would be a Tab stop). */
  tabIndex: 0 | -1;
  hidden: boolean;
  ref: (element: HTMLElement | null) => () => void;
}

export interface TabListProps {
  role: "tablist";
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-orientation"?: "vertical";
}

/**
 * WAI-ARIA tabs with automatic activation, built on `useRovingFocus`: arrow keys (wrapping) and
 * Home/End move focus and select at once, Tab moves from the selected tab into its panel. Ids
 * come from `useId`, so they match between server and client.
 *
 *   const tabs = useTabs({ count: 3, selected, onSelect: setSelected, label: "Work" });
 *   <div {...tabs.listProps}>{names.map((n, i) => <button key={n} {...tabs.getTabProps(i)}>{n}</button>)}</div>
 *   {names.map((n, i) => <section key={n} {...tabs.getPanelProps(i)}>…</section>)}
 *
 * Panels: every panel is rendered (so SSR, crawlers and `snap --coverage` see all content) and
 * inactive ones get `hidden`, which preflight turns into `display: none !important`. Hidden
 * panels are out of the tab order and the accessibility tree, and find-in-page can't see them,
 * so keep a flat route to the content (the navigator's Text view) and say so in the README.
 * `findable: true` upgrades inactive panels to `hidden="until-found"` where the browser supports
 * it, through `useFindableHidden`'s machinery (same SSR contract: plain `hidden` on the server and
 * at hydration, upgraded in the commit): find-in-page then reveals the panel and the hook calls
 * `onSelect`. Such a panel keeps its own box (padding, border, margins, grid cell) while its
 * content is skipped, so style an inner wrapper.
 *
 * Focus follows the APG tabs pattern: Tab enters the tablist on the selected tab and leaves it
 * for the selected panel, which has `tabIndex=0` (the APG advice for panels without focusable
 * content; override it when a panel starts with a focusable element). Inactive panels get -1, so
 * a findable closed panel, which is not `display: none`, is never a Tab stop. Compose your own
 * `onClick`, `onKeyDown` or `ref` with the returned ones rather than replacing them.
 */
export function useTabs(options: TabsOptions): {
  listProps: TabListProps;
  getTabProps: (index: number) => TabProps;
  getPanelProps: (index: number) => TabPanelProps;
} {
  const { count, selected, onSelect, orientation = "horizontal", loop = true, findable = false } = options;
  const base = useId();
  const current = count >= 1 ? Math.min(Math.floor(count) - 1, Math.max(0, Math.trunc(selected) || 0)) : -1;
  const roving = useRovingFocus({ count, active: current, onActiveChange: onSelect, orientation, loop });
  const panels = useFindablePanels<number>(
    (index) => {
      if (index !== current) onSelect(index);
    },
    { enabled: findable },
  );

  const tabId = (index: number) => `${base}-tab-${index}`;
  const panelId = (index: number) => `${base}-panel-${index}`;

  const listProps: TabListProps = {
    role: "tablist",
    ...("labelledBy" in options && options.labelledBy
      ? { "aria-labelledby": options.labelledBy }
      : { "aria-label": options.label }),
    ...(orientation === "vertical" ? { "aria-orientation": "vertical" as const } : {}),
  };

  const getTabProps = (index: number): TabProps => ({
    ...roving.getItemProps(index),
    id: tabId(index),
    role: "tab",
    type: "button",
    "aria-selected": index === current,
    "aria-controls": panelId(index),
    onClick: () => {
      if (index !== current) onSelect(index);
    },
  });

  const getPanelProps = (index: number): TabPanelProps => ({
    id: panelId(index),
    role: "tabpanel",
    "aria-labelledby": tabId(index),
    tabIndex: index === current ? 0 : -1,
    ...panels(index, index === current),
  });

  return { listProps, getTabProps, getPanelProps };
}

/* ── Dialog ──────────────────────────────────────────────────────────── */

let scrollLocks = 0;
let savedScroll: { overflow: string; gutter: string; x: number; y: number } | null = null;

/**
 * Locks page scroll (overflow hidden on <html>, with a stable scrollbar gutter when a scrollbar
 * was showing, so nothing shifts). Reference counted; the last release restores the previous
 * inline styles and scroll position exactly. Returns the release function (idempotent).
 */
function lockPageScroll(): () => void {
  const root = document.documentElement;
  if (scrollLocks === 0) {
    savedScroll = {
      overflow: root.style.overflow,
      gutter: root.style.scrollbarGutter,
      x: window.scrollX,
      y: window.scrollY,
    };
    const scrollbar = window.innerWidth - root.clientWidth > 0;
    root.style.overflow = "hidden";
    if (scrollbar) root.style.scrollbarGutter = "stable";
  }
  scrollLocks += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    scrollLocks -= 1;
    if (scrollLocks > 0 || !savedScroll) return;
    const saved = savedScroll;
    savedScroll = null;
    root.style.overflow = saved.overflow;
    root.style.scrollbarGutter = saved.gutter;
    if (window.scrollX !== saved.x || window.scrollY !== saved.y) {
      window.scrollTo({ left: saved.x, top: saved.y, behavior: "instant" });
    }
  };
}

/** Controls that can open a dialog and take focus back. */
const OPENER_SELECTOR = 'button, a[href], area[href], summary, input, select, textarea, [tabindex], [contenteditable="true"]';

function isModalOpen(dialog: HTMLDialogElement): boolean {
  try {
    return dialog.matches(":modal");
  } catch {
    return false;
  }
}

function isBackdropPoint(dialog: HTMLDialogElement, target: EventTarget, x: number, y: number): boolean {
  if (target !== dialog) return false;
  const rect = dialog.getBoundingClientRect();
  return x < rect.left || x > rect.right || y < rect.top || y > rect.bottom;
}

export interface DialogOptions {
  open: boolean;
  /** Asked to close (Escape, backdrop click, a `<form method="dialog">`): set `open` to false. */
  onClose: () => void;
  /** true (default) uses showModal(): top layer, inert page, focus contained. false uses show(). */
  modal?: boolean;
  /** Close when the backdrop is clicked (modal only). Default true. */
  closeOnBackdrop?: boolean;
  /** Lock page scroll while open. Default: true for modal, false otherwise. */
  lockScroll?: boolean;
  /**
   * Element to focus when the dialog opens. Default: the browser's choice (the first focusable
   * element, or the dialog). Prefer this over `autoFocus`, which React applies at mount, before
   * the dialog is shown.
   */
  initialFocus?: RefObject<HTMLElement | null>;
  /**
   * Element that gets focus back on close. Default: the control pressed to open the dialog (the
   * last button, link or `[tabindex]` element that received a pointerdown while it was closed),
   * else the element focused when it opened. Pass the trigger when the dialog opens some other way.
   */
  returnFocus?: RefObject<HTMLElement | null>;
}

export interface DialogElementProps {
  ref: RefObject<HTMLDialogElement | null>;
  onPointerDown: (event: ReactPointerEvent<HTMLDialogElement>) => void;
  onClick: (event: ReactMouseEvent<HTMLDialogElement>) => void;
  /** Escape for non-modal dialogs; runs after the handlers of widgets inside the dialog. */
  onKeyDown: (event: ReactKeyboardEvent<HTMLDialogElement>) => void;
  /** Lets wheel and touch scrolling inside the dialog through when the page runs Lenis. */
  "data-lenis-prevent": "";
}

/**
 * Drives a native `<dialog>` from a controlled `open` flag. Spread `dialogProps` on the dialog
 * (it includes the ref) and give it an accessible name (`aria-labelledby` its heading). Always
 * render the `<dialog>` (closed dialogs are hidden but their content stays in the DOM and in
 * `snap --coverage`), or render it together with `open`; never pass the `open` attribute.
 *
 * - showModal()/show()/close() follow `open`, including `open` true on the first render; the
 *   server and hydration render a closed dialog.
 * - Escape (the `cancel` event, prevented when the browser allows it), backdrop clicks (a press
 *   and release both outside the dialog box) and native closes such as `<form method="dialog">`
 *   call `onClose`; the dialog only closes when `open` turns false. For `modal: false`, Escape
 *   pressed inside the dialog calls `onClose` too (through `dialogProps.onKeyDown`), unless a
 *   widget inside already handled it (`preventDefault` or `stopPropagation`), so one Escape closes
 *   only the innermost open thing.
 * - Focus moves in on open (`initialFocus`, or the browser's default) and, when focus is still
 *   inside the dialog or lost on close, returns to `returnFocus`, else the control pressed to open
 *   it (Safari doesn't focus buttons on click, so this doesn't rely on focus), else the element
 *   focused at opening; with none of those, focus leaves the closed dialog (blur). Modal dialogs
 *   keep Tab inside the dialog and make the page inert.
 * - Page scroll locks while open and the previous styles and position are restored exactly.
 *   Everything (listeners, lock, open state) is undone when `open` turns false or on unmount.
 *
 * Keydown events inside the dialog still bubble to `window`, so page-level shortcuts keep firing:
 * pass `enabled: !open` to those `useKey` calls. Lenis keeps scrolling the page programmatically
 * through an overflow lock, so pages that run it must stop it while the dialog is open:
 * `useEffect(() => { if (open) lenis.stop(); else lenis.start(); }, [open, lenis])`.
 */
export function useDialog({
  open,
  onClose,
  modal = true,
  closeOnBackdrop = true,
  lockScroll = modal,
  initialFocus,
  returnFocus,
}: DialogOptions): {
  ref: RefObject<HTMLDialogElement | null>;
  dialogProps: DialogElementProps;
} {
  const ref = useRef<HTMLDialogElement>(null);
  const pressedBackdrop = useRef(false);
  /** The control last pressed with a pointer while closed; cleared by any key press. */
  const pressedOpener = useRef<HTMLElement | null>(null);
  const requestClose = useEffectEvent(() => onClose());
  const initialTarget = useEffectEvent(() => initialFocus?.current ?? null);
  const returnTarget = useEffectEvent(() => returnFocus?.current ?? null);

  // While closed, remember which control a pointer pressed: Safari (macOS, iOS) doesn't focus
  // buttons on click, so document.activeElement can't name the trigger.
  useEffect(() => {
    if (open) return;
    const doc = ref.current?.ownerDocument ?? document;
    const latest = pressedOpener;
    const onPointerDown = (event: PointerEvent) => {
      const control = event.target instanceof Element ? event.target.closest(OPENER_SELECTOR) : null;
      latest.current = control instanceof HTMLElement ? control : null;
    };
    const onKeyDown = () => {
      latest.current = null;
    };
    doc.addEventListener("pointerdown", onPointerDown, true);
    doc.addEventListener("keydown", onKeyDown, true);
    return () => {
      doc.removeEventListener("pointerdown", onPointerDown, true);
      doc.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  useEffect(() => {
    const dialog = ref.current;
    if (!open || !dialog) return;
    const doc = dialog.ownerDocument;
    const usable = (element: Element | null): HTMLElement | null =>
      element instanceof HTMLElement && element !== doc.body && element.isConnected && !dialog.contains(element) ? element : null;
    const opener = usable(returnTarget()) ?? usable(pressedOpener.current) ?? usable(doc.activeElement);
    pressedOpener.current = null;

    if (dialog.open && isModalOpen(dialog) !== modal) dialog.close();
    if (!dialog.open) {
      if (modal) dialog.showModal();
      else dialog.show();
    }
    initialTarget()?.focus();
    const unlock = lockScroll ? lockPageScroll() : null;

    const onCancel = (event: Event) => {
      // When the browser refuses to cancel (repeated Escape without user activation), the
      // dialog closes anyway and the close listener reports it.
      if (!event.cancelable) return;
      event.preventDefault();
      requestClose();
    };
    // `close` is dispatched from a queued task, so one caused by an earlier close() (StrictMode's
    // effect replay, a quick close and reopen) can arrive after the dialog is open again.
    const onNativeClose = () => {
      if (!dialog.open) requestClose();
    };
    dialog.addEventListener("cancel", onCancel);
    dialog.addEventListener("close", onNativeClose);

    return () => {
      dialog.removeEventListener("cancel", onCancel);
      dialog.removeEventListener("close", onNativeClose);
      if (dialog.open) dialog.close();
      unlock?.();
      const focused = doc.activeElement;
      const lost = !focused || focused === doc.body || dialog.contains(focused);
      if (!lost) return;
      if (opener && opener.isConnected) opener.focus({ preventScroll: true });
      // No opener: never leave focus on a control inside the closed dialog.
      else if (focused instanceof HTMLElement && dialog.contains(focused)) focused.blur();
    };
  }, [open, modal, lockScroll]);

  const dialogProps: DialogElementProps = {
    ref,
    onPointerDown: (event) => {
      pressedBackdrop.current = isBackdropPoint(event.currentTarget, event.target, event.clientX, event.clientY);
    },
    onClick: (event) => {
      const pressed = pressedBackdrop.current;
      pressedBackdrop.current = false;
      if (!open || !modal || !closeOnBackdrop || !pressed) return;
      if (isBackdropPoint(event.currentTarget, event.target, event.clientX, event.clientY)) onClose();
    },
    // A React handler, so it runs after those of widgets inside the dialog and sees their
    // preventDefault/stopPropagation (a native listener on the dialog would run first).
    onKeyDown: (event) => {
      if (modal || !open || event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
      event.preventDefault();
      onClose();
    },
    "data-lenis-prevent": "",
  };

  return { ref, dialogProps };
}

/* ── Clipboard ───────────────────────────────────────────────────────── */

/** execCommand fallback through a hidden textarea, placed inside an open dialog when focus is in one. */
function copyWithTextarea(text: string): boolean {
  const doc = document;
  const previous = doc.activeElement;
  const host = (previous instanceof Element ? previous.closest("dialog[open]") : null) ?? doc.body;
  const area = doc.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.setAttribute("aria-hidden", "true");
  area.tabIndex = -1;
  // 16px stops iOS zooming in; fixed at the top-left avoids scrolling to it.
  area.style.cssText =
    "position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;opacity:0;font-size:16px;pointer-events:none";
  const selection = doc.getSelection();
  const ranges: Range[] = [];
  for (let i = 0; selection && i < selection.rangeCount; i++) ranges.push(selection.getRangeAt(i));

  host.appendChild(area);
  area.focus({ preventScroll: true });
  area.select();
  area.setSelectionRange(0, text.length);
  let copied = false;
  try {
    copied = doc.execCommand("copy");
  } catch {
    copied = false;
  }
  area.remove();

  if (selection) {
    selection.removeAllRanges();
    ranges.forEach((range) => selection.addRange(range));
  }
  if (previous instanceof HTMLElement && previous !== doc.body) previous.focus({ preventScroll: true });
  return copied;
}

/**
 * Copies `text` to the clipboard from a click or key handler. Uses the async Clipboard API in
 * secure contexts and falls back to a hidden textarea with `execCommand("copy")` when the API is
 * missing or rejects (permissions, insecure origin, an inert page behind a modal). Resolves to
 * whether the copy worked; false on the server.
 */
export async function copyText(text: string): Promise<boolean> {
  if (typeof window === "undefined") return false;
  const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
  if (window.isSecureContext && typeof clipboard?.writeText === "function") {
    try {
      await clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to the textarea fallback.
    }
  }
  return copyWithTextarea(text);
}

/** What `useCopyToClipboard` returns. */
export interface CopyToClipboardState {
  /** Copies `text`; call it from a handler. Resolves to whether it worked (see `copyText`). */
  copy: (text: string) => Promise<boolean>;
  /** The last copy worked; back to false after `resetMs`. */
  copied: boolean;
  /** The last copy failed; back to false after `resetMs` or on the next copy. */
  failed: boolean;
  /** Completed copies, successful or not, since mount. Pass it as `LiveRegion`'s `nonce`. */
  count: number;
}

/**
 * Copy-to-clipboard with feedback state. `copy(text)` (call it from a handler) resolves to
 * whether it worked (see `copyText`). Each completed copy sets `copied` (success) or `failed`
 * (failure), which fall back to false after `resetMs` (default 2000 ms; `Infinity` keeps them),
 * and adds 1 to `count`. All are false/0 on the server and during hydration. The reset timer is
 * cleared on unmount and on every new copy, and nothing updates after unmount.
 *
 * Announce every result, repeats included (a second copy within `resetMs` leaves `copied` true,
 * so the message alone wouldn't change):
 * `<LiveRegion message={copied ? "Email copied" : failed ? "Copy failed" : ""} nonce={count} />`.
 */
export function useCopyToClipboard(resetMs = 2000): CopyToClipboardState {
  const [state, setState] = useState({ copied: false, failed: false, count: 0 });
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(false);

  useEffect(() => {
    const pending = timer;
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(pending.current);
    };
  }, []);

  const copy = useCallback(
    async (text: string) => {
      const ok = await copyText(text);
      if (!mounted.current) return ok;
      clearTimeout(timer.current);
      timer.current = undefined;
      setState((previous) => ({ copied: ok, failed: !ok, count: previous.count + 1 }));
      if (Number.isFinite(resetMs)) {
        timer.current = setTimeout(
          () => setState((previous) => (previous.copied || previous.failed ? { ...previous, copied: false, failed: false } : previous)),
          Math.max(0, resetMs),
        );
      }
      return ok;
    },
    [resetMs],
  );

  return { copy, copied: state.copied, failed: state.failed, count: state.count };
}
