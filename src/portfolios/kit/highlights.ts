"use client";

/**
 * Scoped text highlights over the CSS Custom Highlight API (`CSS.highlights` + `::highlight()`),
 * for find fields, concordances, karaoke lines and "found" marks: ranges are painted without
 * touching the DOM that React owns, and each component owns only the ranges it set.
 *
 *   // conc.module.css: CSS Modules rename highlight names like keyframes, so pass the scoped name.
 *   // .root ::highlight(p204-hit) { background-color: #b9f3d9; color: #5a0f1f; text-decoration: underline; }
 *   // .root ::highlight(p204-current) { background-color: #5a0f1f; color: #fff; }
 *   // @media (forced-colors: active) { .root ::highlight(p204-hit) { background-color: Mark; color: MarkText; } }
 *   const HIT = styles["p204-hit"];                              // "conc-module__x1y2__p204-hit"
 *   const CURRENT = styles["p204-current"];
 *   const highlights = useHighlightScope();                      // cleared on unmount
 *   useEffect(() => {
 *     const root = textRef.current;
 *     if (!root) return;
 *     const spans = wordTokens(root.textContent ?? "").filter((t) => t.text.toLowerCase() === query);
 *     highlights.set(HIT, textRanges(root, spans));
 *     highlights.set(CURRENT, textRanges(root, spans.slice(i, i + 1)), { priority: 1 });
 *   }, [highlights, query, i]);
 *
 * Names: the name passed to `set` must be the one the stylesheet ends up with. A CSS Module
 * scopes `::highlight(p204-hit)` to its own renamed ident (AUTHORING pitfall 32), so read it
 * back as `styles["p204-hit"]`; a bare string only matches a global stylesheet. Write the
 * selector under your root class and keep the `pNNN-` prefix in the source name. The registry
 * itself is document-wide: several scopes that pass the same string share one `Highlight`
 * holding the union of their ranges (so sharing a name across components means sharing the
 * `styles[...]` value), and `clear`/unmount removes only that scope's ranges, deleting the
 * registration when no scope uses the name (a name registered by other code is left
 * registered). `::highlight()` styles only colour, background and text decoration; add an
 * underline so a match is not shown by colour alone.
 *
 * Fallback (browsers without the API: before Chrome 105, Safari 17.2, Firefox 140): no
 * `<mark>` and no text mutation. Each range's client rects are painted as absolutely
 * positioned, `aria-hidden`, `pointer-events: none` boxes in one overlay layer appended to
 * `document.body` (or `fallback.container`), translucent `Mark` by default, styled per name
 * with `fallback.style` or `fallback.className` (keyed by the same string passed to `set`).
 * The boxes opt out of forced colours (`forced-color-adjust: none`) so the system `Mark` stays
 * visible there; give custom colours a `@media (forced-colors: active)` rule in your
 * `className` that uses system colours. The boxes sit over the text (the text stays readable
 * through them), follow resizes, scrolling (any scroller) and late fonts, and are removed
 * with the last range. They are a visual aid only, like the native highlights: announce
 * counts and the current match in text (a LiveRegion) either way.
 *
 * Hydration and lifecycle: nothing touches `window`, `document` or `CSS` at import time or in
 * render; ranges are built and set in effects or handlers (they need the DOM). The hook's scope
 * is created once and cleared on unmount, so highlights never leak into the next portfolio.
 * No animation, so reduced motion needs nothing.
 */
import { useEffect, useState } from "react";
import { onFontsReady } from "./layout";

/** The `type` of a Highlight: how the browser and assistive tech may treat it. */
export type HighlightKind = "highlight" | "spelling-error" | "grammar-error";

/** Options of `HighlightScope.set`. */
export interface SetHighlightOptions {
  /** Paint order among overlapping highlights (higher on top). Default: unchanged (0 for a new name). */
  priority?: number;
  /** Default "highlight". */
  type?: HighlightKind;
}

/** Inline styles of the fallback boxes of one name (camelCase CSS properties). */
export type HighlightFallbackStyle = Partial<
  Record<"background" | "backgroundColor" | "opacity" | "mixBlendMode" | "borderBottom" | "borderRadius" | "outline" | "boxShadow", string>
>;

/** Options of `createHighlightScope` / `useHighlightScope`. */
export interface HighlightScopeOptions {
  /** How the fallback (no Custom Highlight API) draws each name. */
  fallback?: {
    /**
     * Inline style per name, keyed by the exact string passed to `set` (with CSS Modules the
     * scoped `styles["p204-hit"]`: `{ [styles["p204-hit"]]: { … } }`). Default
     * `{ backgroundColor: "Mark", opacity: "0.4" }`.
     */
    style?: Readonly<Record<string, HighlightFallbackStyle>>;
    /** Class added to every box (e.g. one from your CSS module), for all names, or per name (the string passed to `set`). */
    className?: string | ((name: string) => string | undefined);
    /** Element the overlay is appended to. Default `document.body`. */
    container?: HTMLElement | null;
  };
  /** "fallback" forces the overlay even where the API exists (testing). Default "auto". */
  mode?: "auto" | "fallback";
}

/** A component's own set of named highlights. */
export interface HighlightScope {
  /**
   * Replaces this scope's ranges for `name` (nulls and collapsed ranges are skipped). An empty
   * list clears the name. Client only: call it from an effect or handler.
   */
  set(name: string, ranges: Iterable<AbstractRange | null | undefined>, options?: SetHighlightOptions): void;
  /** Removes this scope's ranges for `name`, or for every name it set. */
  clear(name?: string): void;
  /** Names this scope currently holds ranges for. */
  names(): string[];
  /** Whether the native API is in use (false on the server and in the fallback). Not for render output. */
  readonly native: boolean;
}

/**
 * Whether `CSS.highlights` and `Highlight` exist. False on the server, so call it in effects
 * and handlers, never to choose render output.
 */
export function supportsHighlights(): boolean {
  return (
    typeof CSS !== "undefined" &&
    "highlights" in CSS &&
    typeof (CSS as { highlights?: unknown }).highlights === "object" &&
    typeof Highlight === "function"
  );
}

/* ── Shared registry ─────────────────────────────────────────────────── */

interface Entry {
  /** Ranges per owning scope. */
  owners: Map<number, AbstractRange[]>;
  /** Native: the registered Highlight and whether we created the registration. */
  highlight: Highlight | null;
  ours: boolean;
  /** Ranges we added to `highlight` (to remove exactly those). */
  added: AbstractRange[];
  priority: number;
  fallback: boolean;
  style: HighlightFallbackStyle | undefined;
  className: string | undefined;
  container: HTMLElement | null;
}

const entries = new Map<string, Entry>();
let nextOwner = 1;

function union(entry: Entry): AbstractRange[] {
  const out = new Set<AbstractRange>();
  for (const ranges of entry.owners.values()) for (const range of ranges) out.add(range);
  return [...out];
}

function syncNative(name: string, entry: Entry, kind: HighlightKind | undefined): void {
  if (!entry.highlight) {
    const existing = CSS.highlights.get(name);
    entry.highlight = existing ?? new Highlight();
    entry.ours = !existing;
    if (!existing) CSS.highlights.set(name, entry.highlight);
  }
  const highlight = entry.highlight;
  for (const range of entry.added) highlight.delete(range);
  entry.added = union(entry);
  for (const range of entry.added) highlight.add(range);
  highlight.priority = entry.priority;
  if (kind) highlight.type = kind;
  if (entry.owners.size === 0) {
    if (entry.ours && CSS.highlights.get(name) === highlight) CSS.highlights.delete(name);
    entries.delete(name);
  }
}

/* ── Fallback overlay ────────────────────────────────────────────────── */

const DEFAULT_FALLBACK: HighlightFallbackStyle = { backgroundColor: "Mark", opacity: "0.4" };
const layers = new Map<HTMLElement, HTMLDivElement>();
let frame = 0;
let stopListening: (() => void) | null = null;
let observer: ResizeObserver | null = null;
let watched = new Set<Element>();

function fallbackEntries(): [string, Entry][] {
  return [...entries].filter(([, entry]) => entry.fallback);
}

function schedulePaint(): void {
  if (frame || typeof window === "undefined") return;
  frame = window.requestAnimationFrame(() => {
    frame = 0;
    paint();
  });
}

function toRange(range: AbstractRange): Range | null {
  if (range instanceof Range) return range;
  try {
    const live = document.createRange();
    live.setStart(range.startContainer, range.startOffset);
    live.setEnd(range.endContainer, range.endOffset);
    return live;
  } catch {
    return null; // the nodes left the document or the offsets no longer fit
  }
}

function paint(): void {
  const active = fallbackEntries();
  // Clear every layer, then redraw what is left (a few hundred boxes at most).
  for (const layer of layers.values()) layer.replaceChildren();
  const observed = new Set<Element>();
  for (const [name, entry] of active.sort((a, b) => a[1].priority - b[1].priority)) {
    const container = entry.container ?? document.body;
    let layer = layers.get(container);
    if (!layer) {
      layer = document.createElement("div");
      layer.setAttribute("aria-hidden", "true");
      layer.dataset.kitHighlights = "";
      Object.assign(layer.style, { position: "absolute", left: "0px", top: "0px", width: "0px", height: "0px", pointerEvents: "none" });
      container.appendChild(layer);
      layers.set(container, layer);
    }
    const origin = layer.getBoundingClientRect();
    const style = entry.style ?? DEFAULT_FALLBACK;
    for (const abstract of union(entry)) {
      const range = toRange(abstract);
      if (!range) continue;
      const host = range.commonAncestorContainer;
      const element = host instanceof Element ? host : host.parentElement;
      if (element) observed.add(element);
      for (const rect of range.getClientRects()) {
        if (rect.width === 0 || rect.height === 0) continue;
        const box = document.createElement("div");
        box.dataset.kitHighlight = name;
        if (entry.className) box.className = entry.className;
        Object.assign(box.style, style, {
          position: "absolute",
          left: `${Math.round((rect.left - origin.left) * 100) / 100}px`,
          top: `${Math.round((rect.top - origin.top) * 100) / 100}px`,
          width: `${Math.round(rect.width * 100) / 100}px`,
          height: `${Math.round(rect.height * 100) / 100}px`,
        });
        // Forced colours would reset the background to Canvas and hide the box; Mark is a system colour already.
        box.style.setProperty("forced-color-adjust", "none");
        layer.appendChild(box);
      }
    }
  }
  // Observe only new elements: observe() reports each element once on its own, so re-observing
  // every paint would repaint every frame.
  for (const element of watched) if (!observed.has(element)) observer?.unobserve(element);
  for (const element of observed) if (!watched.has(element)) observer?.observe(element);
  watched = observed;
  if (active.length === 0) stopFallback();
}

function startFallback(): void {
  if (stopListening) return;
  const onChange = () => schedulePaint();
  window.addEventListener("resize", onChange);
  // Capture: scrolling any scroller moves text relative to the overlay.
  document.addEventListener("scroll", onChange, { capture: true, passive: true });
  const stopFonts = onFontsReady(onChange);
  observer = typeof ResizeObserver === "function" ? new ResizeObserver(onChange) : null;
  stopListening = () => {
    window.removeEventListener("resize", onChange);
    document.removeEventListener("scroll", onChange, { capture: true });
    stopFonts();
  };
}

function stopFallback(): void {
  stopListening?.();
  stopListening = null;
  observer?.disconnect();
  observer = null;
  watched = new Set();
  if (frame) window.cancelAnimationFrame(frame);
  frame = 0;
  for (const layer of layers.values()) layer.remove();
  layers.clear();
}

/* ── Scopes ──────────────────────────────────────────────────────────── */

/**
 * A scope over the shared highlight registry: `set(name, ranges)` replaces this scope's ranges
 * for a name, `clear()` removes them. Creating one touches nothing; `set` and `clear` need the
 * DOM (call them from effects and handlers). In components use `useHighlightScope`, which clears
 * on unmount; a scope made here must be cleared by its owner.
 *
 *   const HIT = styles["p342-hit"];   // the CSS Module's scoped name for `.root ::highlight(p342-hit)`
 *   const scope = createHighlightScope({ fallback: { style: { [HIT]: { backgroundColor: "#ffb347", opacity: "0.5" } } } });
 *   scope.set(HIT, ranges);
 *   scope.clear();
 */
export function createHighlightScope(options: HighlightScopeOptions = {}): HighlightScope {
  const owner = nextOwner++;
  const held = new Set<string>();
  const forceFallback = options.mode === "fallback";
  const nativeHere = () => !forceFallback && supportsHighlights();

  const apply = (name: string, ranges: AbstractRange[], kind?: HighlightKind, priority?: number) => {
    let entry = entries.get(name);
    if (!entry) {
      if (ranges.length === 0) return;
      entry = {
        owners: new Map(),
        highlight: null,
        ours: false,
        added: [],
        priority: 0,
        fallback: !nativeHere(),
        style: undefined,
        className: undefined,
        container: null,
      };
      entries.set(name, entry);
    }
    if (ranges.length > 0) {
      entry.owners.set(owner, ranges);
      held.add(name);
    } else {
      entry.owners.delete(owner);
      held.delete(name);
    }
    if (priority !== undefined && Number.isFinite(priority)) entry.priority = priority;
    if (entry.fallback) {
      const fallback = options.fallback;
      entry.style = fallback?.style?.[name] ?? entry.style;
      const className = typeof fallback?.className === "function" ? fallback.className(name) : fallback?.className;
      entry.className = className ?? entry.className;
      entry.container = fallback?.container ?? entry.container;
      if (entry.owners.size === 0) entries.delete(name);
      if (fallbackEntries().length > 0) startFallback();
      schedulePaint();
    } else {
      syncNative(name, entry, kind);
    }
  };

  return {
    set(name, ranges, setOptions = {}) {
      if (typeof document === "undefined") return;
      const list: AbstractRange[] = [];
      for (const range of ranges) if (range && !range.collapsed) list.push(range);
      apply(name, list, setOptions.type, setOptions.priority);
    },
    clear(name) {
      if (typeof document === "undefined") return;
      const names = name === undefined ? [...held] : held.has(name) ? [name] : [];
      for (const each of names) apply(each, []);
    },
    names() {
      return [...held];
    },
    get native() {
      return nativeHere();
    },
  };
}

/**
 * `createHighlightScope` for a component: one scope for the component's lifetime (options are
 * read once, on mount), cleared on unmount (and on a Strict Mode re-mount, after which `set`
 * works again). Returns a stable object, safe to list in effect dependencies; call `set` from
 * effects and handlers, never during render.
 *
 *   const highlights = useHighlightScope({ fallback: { className: styles.hitBox } });
 *   useEffect(() => { highlights.set(styles["p204-hit"], ranges); }, [highlights, ranges]);
 */
export function useHighlightScope(options?: HighlightScopeOptions): HighlightScope {
  const [scope] = useState(() => createHighlightScope(options));
  useEffect(() => () => scope.clear(), [scope]);
  return scope;
}

/* ── Ranges from text offsets ────────────────────────────────────────── */

/** A half-open span of text offsets, as `wordTokens` (./words) returns them. */
export interface TextSpan {
  readonly from: number;
  readonly to: number;
}

/**
 * DOM Ranges for spans of `root.textContent` offsets (UTF-16, end exclusive): the text nodes
 * under `root` in tree order, exactly as `textContent` concatenates them, so offsets from
 * `wordTokens(root.textContent)` or `text.indexOf(query)` map straight onto the DOM. Returns one
 * entry per span in input order: a Range, or null for an empty, reversed or out-of-range span.
 * Ranges are live (they follow later text edits); rebuild them when the text re-renders.
 * Client only (needs `document`): call it in effects and handlers.
 *
 *   const ranges = textRanges(articleRef.current!, [{ from: 12, to: 19 }]);
 */
export function textRanges(root: Node, spans: readonly TextSpan[]): (Range | null)[] {
  const out: (Range | null)[] = spans.map(() => null);
  if (typeof document === "undefined" || spans.length === 0) return out;
  const nodes: Text[] = [];
  const starts: number[] = [];
  let length = 0;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text;
    nodes.push(text);
    starts.push(length);
    length += text.data.length;
  }
  if (nodes.length === 0) return out;

  /** Index of the text node holding `offset`; `atEnd` prefers the node it ends rather than the next it starts. */
  const locate = (offset: number, atEnd: boolean) => {
    let lo = 0;
    let hi = nodes.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      const begins = starts[mid];
      if (begins < offset || (!atEnd && begins === offset)) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  spans.forEach((span, i) => {
    const { from, to } = span;
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > length || from >= to) return;
    const a = locate(from, false);
    const b = locate(to, true);
    const range = document.createRange();
    range.setStart(nodes[a], from - starts[a]);
    range.setEnd(nodes[b], to - starts[b]);
    out[i] = range;
  });
  return out;
}
