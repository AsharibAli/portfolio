/**
 * Where the shared collection navigator sits, as numbers.
 *
 * The navigator (shell/chrome.tsx) is a pill fixed in the portfolio's registry
 * corner. CSS layouts should use the variables `PortfolioFrame` writes on the
 * frame element instead of these constants:
 *
 *   --nav-clear-top / --nav-clear-right / --nav-clear-bottom / --nav-clear-left
 *
 * Each is `0px` on the sides the navigator does not touch. On the two sides it
 * does touch, it is inset + pill + gap plus that side's safe-area inset, with the
 * taller pill under `(pointer: coarse)`. The navigator sits in a corner, so
 * clear ONE axis, whichever suits the layout:
 *
 *   .feed   { padding-bottom: max(24px, var(--nav-clear-bottom)); }      // scroll end
 *   .toolbar { inset-inline-start: max(16px, var(--nav-clear-left)); }  // bottom bar
 *
 * The frame element also carries `data-nav="<corner>"` for corner-specific CSS.
 * The JS helpers below serve canvas and script layouts. They exclude safe-area
 * insets, which only CSS can read.
 *
 * Pure module: no React, no DOM access.
 */
import type { NavCorner } from "@/portfolios/registry";

/**
 * The navigator's footprint in CSS pixels, measured on the running pages at
 * 1440, 834 and 390 px wide with fine and coarse pointers (identical in every
 * corner and at every width). Keep in sync with shell/chrome.module.css.
 *
 * - `inset`: distance from the viewport edges (plus the safe-area inset).
 * - `width`: the closed pill. It measures 68 px with Segoe UI. 76 leaves room
 *   for system fonts with wider digits (SF, DejaVu). The id is always three
 *   digits, so the width does not change with the id.
 * - `height` / `coarseHeight`: the closed pill with a fine / coarse pointer.
 * - `gap`: recommended breathing room between the pill and your content.
 * - `openWidth` / `openHeight` / `coarseOpenHeight`: the whole navigator while
 *   its menu is open (pill + panel). It is a transient overlay, so you do not
 *   need to clear it. The width is capped at `100vw - 2 * inset`, and a long
 *   title can add one line (about 20 px). The open heights include the menu's
 *   "Single-key shortcuts" switch row (measured 259.4 / 299.4 px).
 */
export const NAV_FOOTPRINT = {
  inset: 14,
  width: 76,
  height: 34,
  coarseHeight: 44,
  gap: 10,
  openWidth: 272,
  openHeight: 260,
  coarseOpenHeight: 300,
} as const;

/** Space to keep free on each viewport side, in CSS px (0 where the navigator isn't). */
export interface NavClearance {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** A rectangle in viewport CSS px. */
export interface NavRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface NavGeometryOptions {
  /** Use the 44 px coarse-pointer pill (e.g. from `useCoarsePointer()`). Default false. */
  coarse?: boolean;
  /** Extra space around the pill in CSS px. Negative or non-finite values fall back to the default. */
  gap?: number;
}

function pillHeight(coarse: boolean | undefined): number {
  return coarse ? NAV_FOOTPRINT.coarseHeight : NAV_FOOTPRINT.height;
}

function resolveGap(gap: number | undefined, fallback: number): number {
  return gap !== undefined && Number.isFinite(gap) && gap >= 0 ? gap : fallback;
}

/**
 * Clearance per side for a navigator in `corner`, in CSS px, the JS twin of
 * the `--nav-clear-*` variables (without safe-area insets). The `gap` defaults
 * to `NAV_FOOTPRINT.gap`. Example for bottom-left with a fine pointer:
 * `{ top: 0, right: 0, bottom: 58, left: 100 }`.
 */
export function navClearance(corner: NavCorner, options: NavGeometryOptions = {}): NavClearance {
  const gap = resolveGap(options.gap, NAV_FOOTPRINT.gap);
  const vertical = NAV_FOOTPRINT.inset + pillHeight(options.coarse) + gap;
  const horizontal = NAV_FOOTPRINT.inset + NAV_FOOTPRINT.width + gap;
  const top = corner.startsWith("top-");
  const left = corner.endsWith("-left");
  return {
    top: top ? vertical : 0,
    right: left ? 0 : horizontal,
    bottom: top ? 0 : vertical,
    left: left ? horizontal : 0,
  };
}

/**
 * The closed pill's rectangle in a `viewportWidth` × `viewportHeight` viewport
 * (CSS px, safe-area insets excluded), grown by `gap` on every side. The `gap`
 * defaults to 0 here. Use it to keep canvas content or hit areas out from
 * under the navigator.
 */
export function navRect(
  corner: NavCorner,
  viewportWidth: number,
  viewportHeight: number,
  options: NavGeometryOptions = {},
): NavRect {
  const gap = resolveGap(options.gap, 0);
  const width = NAV_FOOTPRINT.width + 2 * gap;
  const height = pillHeight(options.coarse) + 2 * gap;
  const near = NAV_FOOTPRINT.inset - gap;
  return {
    x: corner.endsWith("-left") ? near : viewportWidth - near - width,
    y: corner.startsWith("top-") ? near : viewportHeight - near - height,
    width,
    height,
  };
}

const SIDES = ["top", "right", "bottom", "left"] as const;

/**
 * The CSS that defines `--nav-clear-*` on `selector` for `corner`: `0px` on
 * untouched sides, and on touched sides `calc(<px> + env(safe-area-inset-<side>, 0px))`,
 * with a `(pointer: coarse)` override for the taller pill. The shell's
 * `PortfolioFrame` uses this. Portfolios don't need it. `selector` is inserted
 * verbatim, so pass a trusted selector only.
 */
export function navClearanceCss(selector: string, corner: NavCorner): string {
  const declare = (coarse: boolean, only?: "top" | "bottom") => {
    const clearance = navClearance(corner, { coarse });
    return SIDES.filter((side) => only === undefined || side === only)
      .map((side) =>
        clearance[side] === 0
          ? `--nav-clear-${side}:0px`
          : `--nav-clear-${side}:calc(${clearance[side]}px + env(safe-area-inset-${side}, 0px))`,
      )
      .join(";");
  };
  const vertical = corner.startsWith("top-") ? "top" : "bottom";
  return `${selector}{${declare(false)}}@media (pointer:coarse){${selector}{${declare(true, vertical)}}}`;
}
