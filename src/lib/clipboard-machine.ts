/**
 * Pure clipboard feedback state machine.
 *
 * Prevents overlapping reset timers, models failure explicitly instead of
 * swallowing errors silently, and tracks a monotonic `nonce` so repeated
 * copy attempts re-trigger screen-reader announcements cleanly.
 */

export type CopyState =
  | { readonly kind: "idle" }
  | { readonly kind: "copied"; readonly nonce: number }
  | { readonly kind: "failed"; readonly nonce: number };

export type CopyEvent =
  | { readonly type: "SUCCEEDED" }
  | { readonly type: "FAILED" }
  | { readonly type: "RESET" };

export const INITIAL_COPY_STATE: CopyState = { kind: "idle" };

export function copyReducer(state: CopyState, event: CopyEvent): CopyState {
  const nextNonce = state.kind === "idle" ? 1 : state.nonce + 1;
  switch (event.type) {
    case "SUCCEEDED":
      return { kind: "copied", nonce: nextNonce };
    case "FAILED":
      return { kind: "failed", nonce: nextNonce };
    case "RESET":
      return state.kind === "idle" ? state : INITIAL_COPY_STATE;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
}
