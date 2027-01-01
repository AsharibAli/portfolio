"use client";

/**
 * Hydration-safe, lint-clean hooks shared by the portfolios.
 *
 * Every hook here renders the same thing on the server and on the client's
 * first (hydration) render, then updates after mount. That is what lets the
 * statically generated pages hydrate without mismatches.
 */
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";

import { isCharacterShortcutOff } from "./shortcuts";

/* ── Environment ─────────────────────────────────────────────────────── */

const noopSubscribe = () => () => {};

/** False during SSR and hydration, true afterwards. */
export function useMounted(): boolean {
  return useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );
}

/** Live `matchMedia` result. Returns `serverValue` during SSR/hydration. */
export function useMediaQuery(query: string, serverValue = false): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => serverValue,
  );
}

/** True when the visitor asked the OS to reduce motion. Always honour it. */
export function usePrefersReducedMotion(): boolean {
  return useMediaQuery("(prefers-reduced-motion: reduce)");
}

/** True on touch-first devices (no precise pointer / no hover). */
export function useCoarsePointer(): boolean {
  return useMediaQuery("(pointer: coarse)");
}

/** Pause state for a portfolio's motion, with the props for its toggle button. */
export interface MotionControl {
  /** The OS asks for reduced motion (false during SSR and hydration). */
  reduced: boolean;
  /** The visitor pressed pause. Starts false. */
  paused: boolean;
  /** `reduced || paused`: hold every loop, marquee and autoplay while true. */
  still: boolean;
  /** Flips `paused`. Does nothing while `reduced` (motion is already still). */
  toggle: () => void;
  setPaused: Dispatch<SetStateAction<boolean>>;
  /** Spread on a `<button>`; the look and the label stay in the portfolio. `aria-pressed` is `still`. */
  buttonProps: { type: "button"; "aria-pressed": boolean; onClick: () => void };
}

/**
 * A visible pause control for motion that runs longer than 5 s (WCAG 2.2.2).
 * `buttonProps` makes a toggle button (`aria-pressed` = `still`), so keep its
 * accessible name constant, e.g. "Pause motion"; if the label flips between
 * "Pause" and "Play", drop `aria-pressed`. Under OS reduced motion nothing
 * moves, so the button reports pressed and `toggle` does nothing; style it
 * from `aria-pressed` (or hide it while `reduced`) so it never claims motion
 * that isn't running. Server and hydration render `still: false`
 * (motion-allowed), so put hidden start states behind
 * `@media (prefers-reduced-motion: no-preference)` in CSS, not behind `still`.
 */
export function useMotionControl(): MotionControl {
  const reduced = usePrefersReducedMotion();
  const [paused, setPaused] = useState(false);
  const toggle = useCallback(() => {
    if (!reduced) setPaused((value) => !value);
  }, [reduced]);
  return useMemo(
    () => ({
      reduced,
      paused,
      still: reduced || paused,
      toggle,
      setPaused,
      buttonProps: { type: "button", "aria-pressed": reduced || paused, onClick: toggle },
    }),
    [reduced, paused, toggle],
  );
}

/* ── Time ────────────────────────────────────────────────────────────── */

interface Clock {
  now: number | null;
  listeners: Set<() => void>;
  timer: ReturnType<typeof setInterval> | undefined;
}

const clocks = new Map<number, Clock>();

function subscribeClock(intervalMs: number, onTick: () => void) {
  let clock = clocks.get(intervalMs);
  if (!clock) {
    clock = { now: null, listeners: new Set(), timer: undefined };
    clocks.set(intervalMs, clock);
  }
  const active = clock;
  active.listeners.add(onTick);
  if (active.listeners.size === 1) {
    active.now = Date.now();
    active.timer = setInterval(() => {
      active.now = Date.now();
      active.listeners.forEach((listener) => listener());
    }, intervalMs);
  }
  return () => {
    active.listeners.delete(onTick);
    if (active.listeners.size === 0) {
      clearInterval(active.timer);
      active.timer = undefined;
      active.now = null;
    }
  };
}

/**
 * The live clock, ticking every `intervalMs`. `null` during SSR and the
 * hydration render — render a stable placeholder (e.g. "--:--") for null.
 * Use this instead of calling `new Date()` / `Date.now()` while rendering.
 */
export function useNow(intervalMs = 1000): Date | null {
  const subscribe = useCallback((onTick: () => void) => subscribeClock(intervalMs, onTick), [intervalMs]);
  const getSnapshot = useCallback(() => clocks.get(intervalMs)?.now ?? null, [intervalMs]);
  const ms = useSyncExternalStore(subscribe, getSnapshot, () => null);
  return useMemo(() => (ms === null ? null : new Date(ms)), [ms]);
}

/** `setInterval` with an always-fresh callback. Pass `null` to pause. */
export function useInterval(callback: () => void, delayMs: number | null): void {
  const onTick = useEffectEvent(callback);
  useEffect(() => {
    if (delayMs === null) return;
    const id = setInterval(() => onTick(), delayMs);
    return () => clearInterval(id);
  }, [delayMs]);
}

/**
 * Runs `callback(time, deltaMs)` every animation frame while `active`.
 * Delta is clamped to 64ms so a backgrounded tab does not cause a jump.
 * Prefer `useFrameLoop` from ./loop for new code.
 */
export function useAnimationFrame(callback: (time: number, deltaMs: number) => void, active = true): void {
  const onFrame = useEffectEvent(callback);
  useEffect(() => {
    if (!active) return;
    let id = 0;
    let last = performance.now();
    const loop = (time: number) => {
      const delta = Math.min(64, time - last);
      last = time;
      onFrame(time, delta);
      id = requestAnimationFrame(loop);
    };
    id = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(id);
  }, [active]);
}

/* ── Elements ────────────────────────────────────────────────────────── */

interface InViewOptions {
  /** Stay true after the first intersection. Default: true. */
  once?: boolean;
  threshold?: number;
  rootMargin?: string;
}

/**
 * Whether the element is in the viewport. False on the server — content
 * gated on this must still be reachable (never permanently hidden).
 *
 * Defaults fire as soon as the element's top edge passes 88% of the viewport
 * height. Keep `threshold` at 0 for tall elements: a section taller than
 * 1/threshold viewports can never reach a fractional threshold.
 */
export function useInView<T extends Element>(
  ref: RefObject<T | null>,
  { once = true, threshold = 0, rootMargin = "0px 0px -12% 0px" }: InViewOptions = {},
): boolean {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setInView(true);
          if (once) observer.disconnect();
        } else if (!once) {
          setInView(false);
        }
      },
      { threshold, rootMargin },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, once, threshold, rootMargin]);
  return inView;
}

/** Content-box size of an element, kept current with a ResizeObserver. */
export function useElementSize<T extends Element>(ref: RefObject<T | null>): { width: number; height: number } {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setSize((previous) =>
        previous.width === width && previous.height === height ? previous : { width, height },
      );
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

interface ScrollRevealOptions {
  /** Elements to reveal, matched among `root`'s descendants. Default: "[data-reveal]". */
  selector?: string;
  /** IntersectionObserver rootMargin that triggers a reveal. Default: "0px 0px -4% 0px". */
  rootMargin?: string;
  /** Delay step, in ms, between elements revealed in the same batch (capped at 7 steps). Default 0: no delay is written. */
  staggerMs?: number;
  /** Custom property that receives each element's delay, e.g. "120ms". Default: "--reveal-delay". */
  staggerVar?: string;
  /** Default true. Switching it off restores every element it touched. */
  enabled?: boolean;
}

const REVEAL_ATTRIBUTE = "data-reveal";
const MAX_STAGGER_STEP = 7;
const SCROLLING_OVERFLOW = /^(auto|scroll|overlay)$/;

type StyledElement = HTMLElement | SVGElement;

/**
 * True while scrolling could still move `element` further up the viewport: an
 * ancestor scroller (overflow auto/scroll) or, unless a fixed ancestor pins it,
 * the page can scroll down. Reads layout; call from handlers and observers.
 */
function canScrollIntoView(element: Element): boolean {
  const doc = element.ownerDocument;
  const page = doc.scrollingElement ?? doc.documentElement;
  for (let node = element.parentElement; node && node !== page && node !== doc.body; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.position === "fixed") return false;
    const room = node.scrollHeight - node.clientHeight;
    if (room > 1 && SCROLLING_OVERFLOW.test(style.overflowY) && node.scrollTop < room - 1) return true;
  }
  return page.scrollTop < page.scrollHeight - page.clientHeight - 1;
}

/**
 * Scroll-triggered entrances that never hide anything the visitor could
 * already see. After mount it marks the matching elements whose top edge is
 * below the viewport with `data-reveal="pending"`, then sets `data-reveal="in"`
 * as each one enters. Server HTML, elements on screen at mount and every
 * element under reduced motion are left exactly as rendered. Turning reduced
 * motion on or printing reveals everything at once. Cleanup disconnects the
 * observer and restores the original `data-reveal` value and stagger variable.
 *
 * Style both states in CSS, keeping the hidden one behind a motion query:
 *   @media (prefers-reduced-motion: no-preference) {
 *     [data-reveal="pending"] { opacity: 0; translate: 0 1rem; }
 *     [data-reveal="in"] { transition: opacity .5s, translate .5s; transition-delay: var(--reveal-delay, 0ms); }
 *   }
 * Matches are collected once per mount, so elements added later are not
 * revealed (they simply show). The fold check uses the viewport.
 *
 * End of the page: an element too close to the bottom to ever reach the
 * `rootMargin` band (a footer line, a last link) is revealed once any of it is
 * on screen and neither the page nor a scroller around it can scroll further
 * down, so nothing stays hidden at maximum scroll. Cleanup also removes that
 * check's observer and its passive capture `scroll` listener.
 */
export function useScrollReveal(
  root: RefObject<HTMLElement | null>,
  {
    selector = "[data-reveal]",
    rootMargin = "0px 0px -4% 0px",
    staggerMs = 0,
    staggerVar = "--reveal-delay",
    enabled = true,
  }: ScrollRevealOptions = {},
): void {
  useEffect(() => {
    const scope = root.current;
    if (!enabled || !scope || typeof IntersectionObserver === "undefined") return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (reduce.matches) return;

    // Read every position first, then write, so layout is computed once.
    const fold = window.innerHeight;
    const parked = Array.from(scope.querySelectorAll(selector)).filter(
      (element): element is StyledElement =>
        (element instanceof HTMLElement || element instanceof SVGElement) &&
        element.getBoundingClientRect().top >= fold,
    );
    if (parked.length === 0) return;

    const stagger = staggerMs > 0;
    const originals = new Map<StyledElement, { attribute: string | null; delay: string }>();
    for (const element of parked) {
      originals.set(element, {
        attribute: element.getAttribute(REVEAL_ATTRIBUTE),
        delay: stagger ? element.style.getPropertyValue(staggerVar) : "",
      });
      element.setAttribute(REVEAL_ATTRIBUTE, "pending");
    }

    /** Parked elements not revealed yet, and those of them on screen but short of the band. */
    const waiting = new Set<StyledElement>(parked);
    const onScreen = new Set<StyledElement>();

    const observer = new IntersectionObserver(
      (entries) => {
        let step = 0;
        for (const entry of entries) {
          const element = entry.target;
          if (!entry.isIntersecting || !(element instanceof HTMLElement || element instanceof SVGElement)) continue;
          if (waiting.has(element)) reveal(element, step++);
        }
      },
      { rootMargin, threshold: 0 },
    );
    // Safety net for elements that can never reach the band (see the JSDoc).
    const edge = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const element = entry.target;
          if (!(element instanceof HTMLElement || element instanceof SVGElement) || !waiting.has(element)) continue;
          if (entry.isIntersecting) onScreen.add(element);
          else onScreen.delete(element);
        }
        settle();
      },
      { threshold: 0 },
    );
    for (const element of parked) {
      observer.observe(element);
      edge.observe(element);
    }

    function reveal(element: StyledElement, step: number) {
      waiting.delete(element);
      onScreen.delete(element);
      observer.unobserve(element);
      edge.unobserve(element);
      if (stagger) element.style.setProperty(staggerVar, `${Math.min(step, MAX_STAGGER_STEP) * staggerMs}ms`);
      element.setAttribute(REVEAL_ATTRIBUTE, "in");
    }
    function settle() {
      let step = 0;
      for (const element of onScreen) {
        if (!canScrollIntoView(element)) reveal(element, step++);
      }
    }
    const onScroll = () => {
      if (onScreen.size > 0) settle();
    };
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });

    const revealAll = () => {
      observer.disconnect();
      edge.disconnect();
      for (const element of [...waiting]) reveal(element, 0);
    };
    const onReduceChange = () => {
      if (reduce.matches) revealAll();
    };
    reduce.addEventListener("change", onReduceChange);
    window.addEventListener("beforeprint", revealAll);

    return () => {
      observer.disconnect();
      edge.disconnect();
      document.removeEventListener("scroll", onScroll, { capture: true });
      reduce.removeEventListener("change", onReduceChange);
      window.removeEventListener("beforeprint", revealAll);
      for (const [element, original] of originals) {
        if (original.attribute === null) element.removeAttribute(REVEAL_ATTRIBUTE);
        else element.setAttribute(REVEAL_ATTRIBUTE, original.attribute);
        if (!stagger) continue;
        if (original.delay) element.style.setProperty(staggerVar, original.delay);
        else element.style.removeProperty(staggerVar);
      }
    };
  }, [root, selector, rootMargin, staggerMs, staggerVar, enabled]);
}

interface ActiveSectionOptions {
  /**
   * The activation band, as an IntersectionObserver rootMargin on the root.
   * Default: "-20% 0px -70% 0px", a band 20–30% of the way down.
   */
  rootMargin?: string;
  /** Scroll container to observe within. Default: the viewport. */
  root?: RefObject<Element | null>;
}

/**
 * Scroll-spy: the id of the first section, in document order, that overlaps
 * the activation band. `null` during SSR and hydration, while no listed
 * section is in the band (gaps, page top) and for ids with no element.
 * Every observed section's state is tracked, not only the latest callback's
 * entries, so the answer is right across gaps and fast scrolls. `ids` can be a
 * fresh array each render (compared by value). Elements are looked up once per
 * mount, so render every section before this runs. A short last section may
 * never reach the band; give the page enough bottom space if it must.
 * Cleanup disconnects the observer.
 */
export function useActiveSection(
  ids: readonly string[],
  { rootMargin = "-20% 0px -70% 0px", root }: ActiveSectionOptions = {},
): string | null {
  const idKey = ids.join("\u0000");
  // Keyed by the id list, so a stale answer for other ids is never returned.
  const [active, setActive] = useState<{ key: string; id: string | null }>({ key: "", id: null });

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const container = root ? root.current : null;
    if (root && !container) return;

    const sections: Element[] = [];
    for (const id of new Set(idKey.split("\u0000"))) {
      const element = id ? document.getElementById(id) : null;
      if (element) sections.push(element);
    }
    if (sections.length === 0) return;
    sections.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));

    const inBand = new Map<Element, boolean>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) inBand.set(entry.target, entry.isIntersecting);
        const id = sections.find((section) => inBand.get(section))?.id ?? null;
        setActive((previous) => (previous.key === idKey && previous.id === id ? previous : { key: idKey, id }));
      },
      { root: container, rootMargin, threshold: 0 },
    );
    for (const section of sections) observer.observe(section);
    return () => observer.disconnect();
  }, [idKey, rootMargin, root]);

  return active.key === idKey ? active.id : null;
}

/* ── Keyboard ────────────────────────────────────────────────────────── */

/** True when the event target is a field the visitor is typing into. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag !== "INPUT") return false;
  const type = (target as HTMLInputElement).type;
  return !["button", "checkbox", "radio", "range", "reset", "submit", "color", "file"].includes(type);
}

/** Keys that press, toggle or follow the focused control. */
const ACTIVATION_KEYS = new Set([" ", "Spacebar", "Enter"]);
/** Keys that move within, or change the value of, the focused control. */
const NAVIGATION_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"]);
/** Non-text input types that act on Space/Enter, and those that act on arrow keys. */
const ACTIVATED_INPUT_TYPES = new Set(["button", "checkbox", "color", "file", "image", "radio", "reset", "submit"]);
const NAVIGATED_INPUT_TYPES = new Set(["radio", "range"]);
/**
 * Matched with `closest`, so a focused child of a composite widget counts too.
 * Links act on Enter only, so Space on a link is left to the page (or to the
 * scroller around it).
 */
const PRESS_OWNERS = [
  "button",
  "summary",
  "audio[controls]",
  "video[controls]",
  ...["button", "checkbox", "switch", "radio", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "tab", "treeitem"].map(
    (role) => `[role~="${role}"]`,
  ),
];
const SPACE_OWNERS = PRESS_OWNERS.join(", ");
const ENTER_OWNERS = [...PRESS_OWNERS, "a[href]", "area[href]", '[role~="link"]'].join(", ");
const NAVIGATION_OWNERS = [
  "audio[controls]",
  "video[controls]",
  '[role~="separator"][tabindex]',
  ...[
    "slider",
    "spinbutton",
    "scrollbar",
    "radio",
    "radiogroup",
    "tab",
    "tablist",
    "listbox",
    "option",
    "combobox",
    "menu",
    "menubar",
    "menuitem",
    "menuitemcheckbox",
    "menuitemradio",
    "toolbar",
    "tree",
    "treegrid",
    "treeitem",
    "grid",
    "gridcell",
  ].map((role) => `[role~="${role}"]`),
].join(", ");

type ScrollDirection = "up" | "down" | "left" | "right";

/** The way `key` scrolls the nearest scroller, or null for keys that don't scroll. */
function scrollDirectionOf(key: string, shiftKey: boolean): ScrollDirection | null {
  switch (key) {
    case "ArrowUp":
    case "PageUp":
    case "Home":
      return "up";
    case "ArrowDown":
    case "PageDown":
    case "End":
      return "down";
    case "ArrowLeft":
      return "left";
    case "ArrowRight":
      return "right";
    case " ":
    case "Spacebar":
      return shiftKey ? "up" : "down";
    default:
      return null;
  }
}

/**
 * True when `target` is, or sits inside, an inner scroll region (overflow
 * auto/scroll, below the page's own scroller) that can still scroll that way.
 * A region marked `data-scroll-keys="page"` is skipped.
 */
function isInScrollRegion(target: Element, direction: ScrollDirection): boolean {
  const doc = target.ownerDocument;
  const page = doc.scrollingElement;
  const vertical = direction === "up" || direction === "down";
  for (let node: Element | null = target; node && node !== page && node !== doc.body && node !== doc.documentElement; node = node.parentElement) {
    const room = vertical ? node.scrollHeight - node.clientHeight : node.scrollWidth - node.clientWidth;
    if (room <= 1 || node.getAttribute("data-scroll-keys") === "page") continue;
    const style = getComputedStyle(node);
    if (!SCROLLING_OVERFLOW.test(vertical ? style.overflowY : style.overflowX)) continue;
    if (direction === "up" && node.scrollTop > 0.5) return true;
    if (direction === "down" && node.scrollTop < room - 1) return true;
    if (!vertical) {
      // Distance from the inline start; RTL scrollers run from 0 (right) to -room (left).
      const position = Math.abs(node.scrollLeft);
      const towardStart = (direction === "left") !== (style.direction === "rtl");
      if (towardStart ? position > 0.5 : position < room - 1) return true;
    }
  }
  return false;
}

/**
 * True when the focused element handles `event.key` itself, so a page-wide
 * shortcut should stand aside:
 * - every key in a text field, `<select>` or contenteditable region;
 * - Space/Enter on buttons, `<summary>`, checkbox/radio/button-like inputs,
 *   media with controls and `[role=button|checkbox|switch|radio|menuitem…|
 *   option|tab|treeitem]`; Enter (not Space) on links and `[role=link]`;
 * - arrows, Home, End, PageUp and PageDown on range and radio inputs, media
 *   with controls, focusable `[role=separator]` (window splitters) and
 *   `[role=slider|spinbutton|scrollbar|radio|radiogroup|tab|tablist|listbox|
 *   option|combobox|menu|menubar|menuitem…|toolbar|tree|treegrid|treeitem|
 *   grid|gridcell]`, including focus inside those widgets;
 * - arrows, PageUp/PageDown, Home/End and Space (Shift+Space upwards) when the
 *   focused element is, or is inside, an inner scroll region that can still
 *   scroll that way (a panel or window with `overflow: auto`; the page's own
 *   scroller doesn't count). Mark a region `data-scroll-keys="page"` when the
 *   page's shortcut already scrolls it (a timeline the arrows pan).
 * Takes a DOM or React keyboard event. Call it from handlers only (it reads
 * the DOM and layout); it never throws for non-element targets (returns false).
 */
export function isKeyOwnedByTarget(event: {
  readonly key: string;
  readonly target: EventTarget | null;
  readonly shiftKey?: boolean;
}): boolean {
  const { key, target } = event;
  if (!(target instanceof Element)) return false;
  if (isTypingTarget(target)) return true;
  const activation = ACTIVATION_KEYS.has(key);
  const navigation = NAVIGATION_KEYS.has(key);
  if (!activation && !navigation) return false;
  if (target instanceof HTMLInputElement) {
    const types = activation ? ACTIVATED_INPUT_TYPES : NAVIGATED_INPUT_TYPES;
    if (types.has(target.type)) return true;
  }
  const owners = navigation ? NAVIGATION_OWNERS : key === "Enter" ? ENTER_OWNERS : SPACE_OWNERS;
  if (target.closest(owners) !== null) return true;
  const direction = scrollDirectionOf(key, event.shiftKey === true);
  return direction !== null && isInScrollRegion(target, direction);
}

interface KeyOptions {
  enabled?: boolean;
  /** Also fire while focus is in a text field. Default: false. */
  allowInInputs?: boolean;
  preventDefault?: boolean;
  /**
   * Stand aside when the focused control handles the key itself (see
   * `isKeyOwnedByTarget`): Space on a button, arrows on a slider or in a
   * focused inner scroll region that can still scroll, etc.
   * Text fields stay governed by `allowInInputs`. Default: false, for
   * backward compatibility; new portfolios should pass true.
   */
  yieldToControls?: boolean;
}

/**
 * Global keydown handler for one or more `KeyboardEvent.key` values
 * (e.g. "ArrowLeft", "j", "Escape"). Use "*" for any key.
 * Ignores key presses with Ctrl/Meta/Alt, and ones already
 * `preventDefault`-ed, so browser shortcuts and widgets keep working.
 * The handler is always the latest one; the listener is removed on unmount.
 *
 * WCAG 2.1.4: while the visitor has turned "Single-key shortcuts" off in the
 * collection navigator's menu, presses of a single printable character
 * (letters, digits, punctuation, symbols, with or without Shift; also through
 * "*") never reach the handler. Arrows, Escape, Enter, Space, Tab, Home/End,
 * PageUp/PageDown and function keys are unaffected, and with the switch on
 * (the default) nothing changes. Show a key hint only while
 * `useSingleKeyShortcuts()` (`@/portfolios/kit/shortcuts`) is true.
 */
export function useKey(
  keys: string | readonly string[],
  handler: (event: KeyboardEvent) => void,
  { enabled = true, allowInInputs = false, preventDefault = false, yieldToControls = false }: KeyOptions = {},
): void {
  const onKey = useEffectEvent(handler);
  const keyList = typeof keys === "string" ? keys : keys.join("\u0000");
  useEffect(() => {
    if (!enabled) return;
    const wanted = new Set(keyList.split("\u0000"));
    const listener = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      const typing = isTypingTarget(event.target);
      if (!allowInInputs && typing) return;
      if (!wanted.has("*") && !wanted.has(event.key)) return;
      // WCAG 2.1.4: the navigator's "Single-key shortcuts: off" silences character keys.
      if (isCharacterShortcutOff(event)) return;
      if (yieldToControls && !typing && isKeyOwnedByTarget(event)) return;
      if (preventDefault) event.preventDefault();
      onKey(event);
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [keyList, enabled, allowInInputs, preventDefault, yieldToControls]);
}

/* ── URL ─────────────────────────────────────────────────────────────── */

/** `pushState`/`replaceState` fire no event, so the setter notifies hook instances itself. */
const hashListeners = new Set<() => void>();

function subscribeHash(onChange: () => void): () => void {
  hashListeners.add(onChange);
  window.addEventListener("hashchange", onChange);
  window.addEventListener("popstate", onChange);
  return () => {
    hashListeners.delete(onChange);
    window.removeEventListener("hashchange", onChange);
    window.removeEventListener("popstate", onChange);
  };
}

const readRawHash = (): string | null => window.location.hash;
const serverHash = (): string | null => null;

/** "#a%20b" → "a b"; malformed escapes come back as written. */
function decodeHash(raw: string): string {
  const value = raw.startsWith("#") ? raw.slice(1) : raw;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Options of `setLocationHash`. */
export interface LocationHashOptions {
  /** "replace" (default) rewrites the current history entry; "push" adds one, so Back returns to the previous hash. */
  mode?: "replace" | "push";
}

/**
 * Writes the URL fragment without scrolling and without a navigation: `value`
 * without "#" (a leading "#" is ignored), `null` or "" removes the fragment
 * (no bare "#" is left). Uses `history.replaceState` (default) or
 * `pushState`, which Next's App Router supports; Next's own entry state is
 * kept, any state of yours on the entry is not. Does nothing when the hash is
 * already `value`, on the server, or when the browser refuses (sandboxed
 * frames, Safari's limit of about 100 writes per 30 s: don't call it per
 * frame or per scroll event). Unlike assigning `location.hash` it neither
 * scrolls to the target nor updates CSS `:target`. Notifies every
 * `useLocationHash`. Call it from handlers and effects, not during render.
 *
 *   setLocationHash("work/safock", { mode: "push" });
 */
export function setLocationHash(value: string | null, { mode = "replace" }: LocationHashOptions = {}): void {
  if (typeof window === "undefined") return;
  const next = value === null ? "" : value.startsWith("#") ? value.slice(1) : value;
  const { pathname, search, hash, href } = window.location;
  // `location.hash` is "" for a bare "#", so check the href before skipping a removal.
  if (next === "" ? !href.includes("#") : decodeHash(hash) === next) return;
  let fragment = "";
  if (next) {
    try {
      fragment = `#${encodeURI(next)}`;
    } catch {
      return; // A lone surrogate cannot be put in a URL.
    }
  }
  const url = `${pathname}${search}${fragment}`;
  try {
    if (mode === "push") window.history.pushState(null, "", url);
    else window.history.replaceState(null, "", url);
  } catch {
    return;
  }
  hashListeners.forEach((listener) => listener());
}

/**
 * The URL fragment without "#", percent-decoded ("" when there is none), and
 * `setLocationHash` to change it. `null` during SSR and the hydration render,
 * so render the default view for null and switch after mount; never treat
 * null as "no hash". Follows `hashchange` (links to "#…", typing in the
 * address bar), `popstate` (Back/Forward) and every `setLocationHash` call.
 * The setter is a stable module function, so it is safe in effect deps.
 * Listeners are removed on unmount. On first load the browser still scrolls
 * to an element whose id equals the fragment; values written by the setter
 * never scroll, so drive the view from this value, not from `:target`.
 *
 *   const [hash, setHash] = useLocationHash();
 *   const open = hash === null ? null : (projects.find((p) => p.id === hash) ?? null);
 *   <button onClick={() => setHash(p.id, { mode: "push" })}>…</button>
 */
export function useLocationHash(): readonly [string | null, typeof setLocationHash] {
  const raw = useSyncExternalStore(subscribeHash, readRawHash, serverHash);
  return [raw === null ? null : decodeHash(raw), setLocationHash] as const;
}

/* ── Text ────────────────────────────────────────────────────────────── */

interface TypewriterOptions {
  /** Milliseconds per character. Default 28. */
  speed?: number;
  startDelay?: number;
  /** When false, the full text shows immediately. */
  enabled?: boolean;
}

/**
 * Types `text` out character by character. Reduced-motion visitors (and
 * `enabled: false`) get the full text at once. The server renders an empty
 * string, so ALWAYS also render the full text for assistive tech, e.g.
 * `<span className="sr-only">{text}</span><span aria-hidden>{output}</span>`.
 */
export function useTypewriter(
  text: string,
  { speed = 28, startDelay = 0, enabled = true }: TypewriterOptions = {},
): { output: string; done: boolean; skip: () => void } {
  const reducedMotion = usePrefersReducedMotion();
  const instant = reducedMotion || !enabled;
  const [progress, setProgress] = useState<{ text: string; count: number }>({ text: "", count: 0 });
  const [skippedText, setSkippedText] = useState<string | null>(null);

  useEffect(() => {
    if (instant) return;
    let count = 0;
    let interval: ReturnType<typeof setInterval> | undefined;
    const start = setTimeout(() => {
      interval = setInterval(() => {
        count += 1;
        setProgress({ text, count });
        if (count >= text.length) clearInterval(interval);
      }, speed);
    }, startDelay);
    return () => {
      clearTimeout(start);
      clearInterval(interval);
    };
  }, [text, speed, startDelay, instant]);

  const count =
    instant || skippedText === text ? text.length : progress.text === text ? progress.count : 0;
  const skip = useCallback(() => setSkippedText(text), [text]);

  return { output: text.slice(0, count), done: count >= text.length, skip };
}
