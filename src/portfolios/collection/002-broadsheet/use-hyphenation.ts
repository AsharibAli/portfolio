"use client";

import { useSyncExternalStore } from "react";

/**
 * Whether this browser actually hyphenates English (`hyphens: auto` is
 * accepted everywhere, but some builds ship without the dictionaries).
 * The edition justifies its columns only when it does: justified narrow
 * measures without hyphenation open rivers of white.
 *
 * `null` during SSR and hydration (the stylesheet then justifies).
 */
let cached: boolean | null = null;

function detect(): boolean {
  if (cached !== null) return cached;
  try {
    const probe = document.createElement("div");
    probe.lang = "en";
    probe.setAttribute("aria-hidden", "true");
    probe.style.cssText =
      "position:absolute;left:-9999px;top:0;visibility:hidden;width:5em;font:16px/20px serif;" +
      "overflow-wrap:normal;word-break:normal;white-space:normal;";
    probe.textContent = "internationalization incomprehensibilities";
    document.body.appendChild(probe);
    probe.style.setProperty("hyphens", "manual");
    probe.style.setProperty("-webkit-hyphens", "manual");
    const manual = probe.getBoundingClientRect().height;
    probe.style.setProperty("hyphens", "auto");
    probe.style.setProperty("-webkit-hyphens", "auto");
    const auto = probe.getBoundingClientRect().height;
    probe.remove();
    cached = auto > manual;
  } catch {
    cached = false;
  }
  return cached;
}

const subscribe = () => () => {};

export function useHyphenation(): boolean | null {
  return useSyncExternalStore(subscribe, detect, () => null);
}
