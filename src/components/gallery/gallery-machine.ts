/**
 * Pure state machines for the homepage portfolio gallery:
 *
 * 1. `galleryReducer` — coordinates hover/focus preview, touch two-tap sheet,
 *    keyboard roving focus, and the 430ms colour-wipe navigation transition.
 *    Impossible states (sheet open with no active dot, hovering/re-entering
 *    while leaving, or uncancelled double-navigation timers) are unrepresentable.
 *
 * 2. `previewLoadReducer` — governs each thumbnail's intent-delayed load
 *    lifecycle (`waiting` -> `loading` -> `ready` | `missing`).
 */

export type InputModality = "pointer" | "touch" | "keyboard";

export interface WipeOrigin {
  readonly x: number;
  readonly y: number;
}

export interface PendingTouch {
  readonly id: number;
  readonly time: number;
  readonly armed: boolean;
}

export type GalleryPhase =
  | { readonly kind: "idle" }
  | { readonly kind: "previewing"; readonly activeId: number; readonly modality: InputModality }
  | {
      readonly kind: "sheet-open";
      readonly activeId: number;
      readonly announcement: string;
      readonly announcementNonce: number;
    }
  | { readonly kind: "leaving"; readonly targetId: number; readonly origin: WipeOrigin };

export interface GalleryState {
  readonly phase: GalleryPhase;
  readonly focusId: number | null;
  readonly pendingTouch: PendingTouch | null;
}

export type GalleryEvent =
  | { readonly type: "POINTER_OVER"; readonly id: number; readonly focusInsideField: boolean }
  | { readonly type: "POINTER_MOVE"; readonly id: number }
  | { readonly type: "FOCUS_DOT"; readonly id: number }
  | { readonly type: "KEY_NAVIGATE"; readonly nextId: number }
  | { readonly type: "TOUCH_DOWN"; readonly id: number; readonly time: number }
  | { readonly type: "POINTER_DOWN"; readonly id: number | null }
  | { readonly type: "OPEN_SHEET"; readonly id: number; readonly announcement: string }
  | { readonly type: "CLOSE_SHEET" }
  | { readonly type: "CLEAR_TOUCH" }
  | { readonly type: "START_LEAVE"; readonly id: number; readonly origin: WipeOrigin }
  | { readonly type: "CANCEL_LEAVE" }
  | { readonly type: "ESCAPE" };

export function createInitialGalleryState(firstId: number | null): GalleryState {
  return {
    phase: { kind: "idle" },
    focusId: firstId,
    pendingTouch: null,
  };
}

/** Active portfolio id for preview/glow, or null when idle or mid-wipe. */
export function getActiveGalleryId(phase: GalleryPhase): number | null {
  switch (phase.kind) {
    case "previewing":
    case "sheet-open":
      return phase.activeId;
    case "idle":
    case "leaving":
      return null;
    default: {
      const _exhaustive: never = phase;
      return _exhaustive;
    }
  }
}

export function galleryReducer(state: GalleryState, event: GalleryEvent): GalleryState {
  // While mid-wipe navigation is running, only Escape or explicit cancellation may interrupt it.
  if (state.phase.kind === "leaving") {
    if (event.type === "ESCAPE" || event.type === "CANCEL_LEAVE") {
      return {
        ...state,
        phase: { kind: "previewing", activeId: state.phase.targetId, modality: "pointer" },
        pendingTouch: null,
      };
    }
    return state;
  }

  switch (event.type) {
    case "POINTER_OVER": {
      // While keyboard navigation drives focus inside the field, a parked pointer
      // must not steal the preview away from the focused dot.
      if (
        state.phase.kind === "previewing" &&
        state.phase.modality === "keyboard" &&
        event.focusInsideField
      ) {
        return state;
      }
      if (state.phase.kind === "previewing" && state.phase.activeId === event.id && state.phase.modality === "pointer") {
        return state;
      }
      return {
        ...state,
        phase: { kind: "previewing", activeId: event.id, modality: "pointer" },
      };
    }

    case "POINTER_MOVE": {
      // Real mouse movement reclaims preview control from keyboard mode.
      if (state.phase.kind !== "previewing" || state.phase.modality !== "keyboard") {
        return state;
      }
      return {
        ...state,
        phase: { kind: "previewing", activeId: event.id, modality: "pointer" },
      };
    }

    case "FOCUS_DOT": {
      const modality: InputModality =
        state.phase.kind === "previewing" ? state.phase.modality : "keyboard";
      if (state.phase.kind === "sheet-open" && state.phase.activeId === event.id) {
        return { ...state, focusId: event.id };
      }
      return {
        ...state,
        focusId: event.id,
        phase: { kind: "previewing", activeId: event.id, modality },
      };
    }

    case "KEY_NAVIGATE": {
      return {
        ...state,
        focusId: event.nextId,
        phase: { kind: "previewing", activeId: event.nextId, modality: "keyboard" },
      };
    }

    case "TOUCH_DOWN": {
      const armed = state.phase.kind === "sheet-open" && state.phase.activeId === event.id;
      return {
        ...state,
        pendingTouch: { id: event.id, time: event.time, armed },
      };
    }

    case "POINTER_DOWN": {
      return {
        ...state,
        pendingTouch: null,
      };
    }

    case "CLEAR_TOUCH": {
      if (state.pendingTouch === null) return state;
      return { ...state, pendingTouch: null };
    }

    case "OPEN_SHEET": {
      const nextNonce =
        state.phase.kind === "sheet-open" ? state.phase.announcementNonce + 1 : 1;
      return {
        ...state,
        focusId: event.id,
        pendingTouch: null,
        phase: {
          kind: "sheet-open",
          activeId: event.id,
          announcement: event.announcement,
          announcementNonce: nextNonce,
        },
      };
    }

    case "CLOSE_SHEET": {
      if (state.phase.kind !== "sheet-open") return state;
      return {
        ...state,
        pendingTouch: null,
        phase: { kind: "previewing", activeId: state.phase.activeId, modality: "touch" },
      };
    }

    case "ESCAPE": {
      if (state.phase.kind !== "sheet-open") return state;
      return {
        ...state,
        pendingTouch: null,
        phase: { kind: "previewing", activeId: state.phase.activeId, modality: "touch" },
      };
    }

    case "START_LEAVE": {
      return {
        ...state,
        focusId: event.id,
        pendingTouch: null,
        phase: { kind: "leaving", targetId: event.id, origin: event.origin },
      };
    }

    case "CANCEL_LEAVE": {
      return state;
    }

    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
}

/* ── Thumbnail preview loader machine ────────────────────────────────── */

export type PreviewLoadState =
  | { readonly kind: "waiting" }
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly instant: boolean }
  | { readonly kind: "missing" };

export type PreviewLoadEvent =
  | { readonly type: "INTENT_ELAPSED" }
  | { readonly type: "LOADED" }
  | { readonly type: "FAILED" };

export function createInitialPreviewLoadState(options: {
  alreadyLoaded: boolean;
  alreadyPressed: boolean;
}): PreviewLoadState {
  if (options.alreadyLoaded) return { kind: "ready", instant: true };
  if (options.alreadyPressed) return { kind: "loading" };
  return { kind: "waiting" };
}

export function previewLoadReducer(
  state: PreviewLoadState,
  event: PreviewLoadEvent,
): PreviewLoadState {
  switch (event.type) {
    case "INTENT_ELAPSED":
      return state.kind === "waiting" ? { kind: "loading" } : state;
    case "LOADED":
      return state.kind === "ready" ? state : { kind: "ready", instant: false };
    case "FAILED":
      return { kind: "missing" };
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
}
