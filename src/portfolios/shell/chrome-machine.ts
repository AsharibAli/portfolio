/**
 * Pure overlay state machine for the floating portfolio navigator (`PortfolioChrome`).
 *
 * Guarantees mutual exclusion between the floating menu panel and the modal text
 * reader (`menu` and `reader` can never both be open at once).
 */

export type ChromeOverlayState =
  | { readonly kind: "closed" }
  | { readonly kind: "menu" }
  | { readonly kind: "reader" };

export type ChromeOverlayEvent =
  | { readonly type: "TOGGLE_MENU" }
  | { readonly type: "OPEN_READER" }
  | { readonly type: "CLOSE" }
  | { readonly type: "ESCAPE" }
  | { readonly type: "POINTER_OUTSIDE" };

export const INITIAL_CHROME_OVERLAY: ChromeOverlayState = { kind: "closed" };

export function chromeOverlayReducer(
  state: ChromeOverlayState,
  event: ChromeOverlayEvent,
): ChromeOverlayState {
  switch (event.type) {
    case "TOGGLE_MENU":
      return state.kind === "menu" ? { kind: "closed" } : { kind: "menu" };

    case "OPEN_READER":
      return { kind: "reader" };

    case "CLOSE":
      return state.kind === "closed" ? state : { kind: "closed" };

    case "ESCAPE":
      // Native <dialog> handles Escape while in `reader`; here Escape closes `menu`.
      return state.kind === "menu" ? { kind: "closed" } : state;

    case "POINTER_OUTSIDE":
      return state.kind === "menu" ? { kind: "closed" } : state;

    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
}
