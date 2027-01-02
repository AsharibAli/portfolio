"use client";

import { useEffect, useEffectEvent } from "react";

import { isTypingTarget } from "@/portfolios/kit";

/**
 * ← / → turn the page. The same guards as the kit's `useKey` (never while
 * typing, never with Ctrl/Meta/Alt, never a key someone else already
 * handled), but heard in the capture phase: in development, Next's dev tools
 * claim bare arrow keys at the document and stop them there, before a
 * bubbling `window` listener could hear them. Held keys don't repeat-turn.
 */
export function usePageKeys(onTurn: (step: 1 | -1) => void): void {
  const turn = useEffectEvent(onTurn);
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
      if (event.defaultPrevented || event.repeat) return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (isTypingTarget(event.target)) return;
      turn(event.key === "ArrowRight" ? 1 : -1);
    };
    window.addEventListener("keydown", listener, { capture: true });
    return () => window.removeEventListener("keydown", listener, { capture: true });
  }, []);
}
