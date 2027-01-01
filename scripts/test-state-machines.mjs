#!/usr/bin/env node
/**
 * Unit tests for every explicit pure state machine in the application, and for the launch calendar.
 * Runs directly on Node 24's built-in test runner and TypeScript type-stripping
 * with zero extra dev dependencies:
 *
 *   pnpm test:machines
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = join(root, "src");

// Resolve `@/...` path aliases and extensionless `.ts`/`.tsx` imports for Node's native loader.
registerHooks({
  resolve(specifier, context, nextResolve) {
    let target = specifier;
    if (specifier.startsWith("@/")) {
      target = join(srcDir, specifier.slice(2));
    } else if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL) {
      target = resolve(dirname(fileURLToPath(context.parentURL)), specifier);
    } else {
      return nextResolve(specifier, context);
    }

    for (const candidate of [target, `${target}.ts`, `${target}.tsx`, join(target, "index.ts")]) {
      if (existsSync(candidate)) {
        return { url: pathToFileURL(candidate).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
});

const gallery = await import("@/components/gallery/gallery-machine");
const chrome = await import("@/portfolios/shell/chrome-machine");
const clipboard = await import("@/lib/clipboard-machine");
const launch = await import("@/lib/launch");

describe("referenceDate", () => {
  it("is today's date in Karachi, and never before Day 1", () => {
    const at = (iso) => launch.referenceDate(new Date(iso));
    assert.equal(at("2026-12-31T16:30:00Z"), "2027-01-01"); // Day 1, published the evening before
    assert.equal(at("2027-01-01T18:59:59Z"), "2027-01-01"); // one second to midnight in Karachi
    assert.equal(at("2027-01-01T19:00:00Z"), "2027-01-02"); // midnight there, still January 1 in UTC
    assert.equal(at("2027-12-31T08:00:00Z"), "2027-12-31"); // Day 365
  });
});

describe("galleryReducer", () => {
  it("starts idle with focus on first portfolio id", () => {
    const state = gallery.createInitialGalleryState(1);
    assert.deepEqual(state.phase, { kind: "idle" });
    assert.equal(state.focusId, 1);
    assert.equal(gallery.getActiveGalleryId(state.phase), null);
  });

  it("prevents a parked pointer from stealing preview while keyboard focus is inside the field", () => {
    let state = gallery.createInitialGalleryState(1);
    state = gallery.galleryReducer(state, { type: "KEY_NAVIGATE", nextId: 5 });
    assert.deepEqual(state.phase, { kind: "previewing", activeId: 5, modality: "keyboard" });

    // Parked mouse triggers pointerover on dot 2 -> ignored while focus stays inside field.
    const afterParkedHover = gallery.galleryReducer(state, {
      type: "POINTER_OVER",
      id: 2,
      focusInsideField: true,
    });
    assert.equal(afterParkedHover, state);

    // Real mouse movement reclaims control.
    const afterMouseMove = gallery.galleryReducer(state, { type: "POINTER_MOVE", id: 2 });
    assert.deepEqual(afterMouseMove.phase, { kind: "previewing", activeId: 2, modality: "pointer" });
  });

  it("handles touch two-tap arming and closes sheet cleanly on Escape", () => {
    let state = gallery.createInitialGalleryState(1);
    state = gallery.galleryReducer(state, { type: "TOUCH_DOWN", id: 3, time: 100 });
    assert.deepEqual(state.pendingTouch, { id: 3, time: 100, armed: false });

    state = gallery.galleryReducer(state, {
      type: "OPEN_SHEET",
      id: 3,
      announcement: "Previewing 3",
    });
    assert.equal(state.phase.kind, "sheet-open");
    assert.equal(state.phase.announcementNonce, 1);

    // Second touch on the same dot marks it armed.
    state = gallery.galleryReducer(state, { type: "TOUCH_DOWN", id: 3, time: 400 });
    assert.equal(state.pendingTouch?.armed, true);

    // Escape closes sheet back to previewing without losing active dot.
    state = gallery.galleryReducer(state, { type: "ESCAPE" });
    assert.deepEqual(state.phase, { kind: "previewing", activeId: 3, modality: "touch" });
  });

  it("locks transitions while leaving and lets Escape cancel the wipe", () => {
    let state = gallery.createInitialGalleryState(1);
    state = gallery.galleryReducer(state, {
      type: "START_LEAVE",
      id: 7,
      origin: { x: 100, y: 200 },
    });
    assert.equal(state.phase.kind, "leaving");
    assert.equal(gallery.getActiveGalleryId(state.phase), null);

    // Stray hover or second leave is ignored mid-wipe.
    assert.equal(
      gallery.galleryReducer(state, { type: "POINTER_OVER", id: 8, focusInsideField: false }),
      state,
    );
    assert.equal(
      gallery.galleryReducer(state, { type: "START_LEAVE", id: 9, origin: { x: 0, y: 0 } }),
      state,
    );

    // Escape cancels the wipe cleanly.
    const cancelled = gallery.galleryReducer(state, { type: "ESCAPE" });
    assert.deepEqual(cancelled.phase, { kind: "previewing", activeId: 7, modality: "pointer" });
  });
});

describe("previewLoadReducer", () => {
  it("transitions waiting -> loading -> ready and supports instant cache hits", () => {
    const instant = gallery.createInitialPreviewLoadState({
      alreadyLoaded: true,
      alreadyPressed: false,
    });
    assert.deepEqual(instant, { kind: "ready", instant: true });

    let state = gallery.createInitialPreviewLoadState({
      alreadyLoaded: false,
      alreadyPressed: false,
    });
    assert.deepEqual(state, { kind: "waiting" });
    state = gallery.previewLoadReducer(state, { type: "INTENT_ELAPSED" });
    assert.deepEqual(state, { kind: "loading" });
    state = gallery.previewLoadReducer(state, { type: "LOADED" });
    assert.deepEqual(state, { kind: "ready", instant: false });
    state = gallery.previewLoadReducer(state, { type: "FAILED" });
    assert.deepEqual(state, { kind: "missing" });
  });
});

describe("chromeOverlayReducer", () => {
  it("keeps menu and reader strictly mutually exclusive", () => {
    let state = chrome.INITIAL_CHROME_OVERLAY;
    state = chrome.chromeOverlayReducer(state, { type: "TOGGLE_MENU" });
    assert.deepEqual(state, { kind: "menu" });

    state = chrome.chromeOverlayReducer(state, { type: "OPEN_READER" });
    assert.deepEqual(state, { kind: "reader" });

    // Pointer outside should not close modal reader; only CLOSE does.
    assert.equal(chrome.chromeOverlayReducer(state, { type: "POINTER_OUTSIDE" }), state);
    state = chrome.chromeOverlayReducer(state, { type: "CLOSE" });
    assert.deepEqual(state, { kind: "closed" });
  });
});

describe("copyReducer", () => {
  it("increments nonce on rapid retries, models failure explicitly, and resets to idle", () => {
    let state = clipboard.INITIAL_COPY_STATE;
    state = clipboard.copyReducer(state, { type: "SUCCEEDED" });
    assert.deepEqual(state, { kind: "copied", nonce: 1 });

    state = clipboard.copyReducer(state, { type: "SUCCEEDED" });
    assert.deepEqual(state, { kind: "copied", nonce: 2 });

    state = clipboard.copyReducer(state, { type: "FAILED" });
    assert.deepEqual(state, { kind: "failed", nonce: 3 });

    state = clipboard.copyReducer(state, { type: "RESET" });
    assert.deepEqual(state, { kind: "idle" });
  });
});
