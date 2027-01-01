"use client";

/**
 * The collection-wide "Single-key shortcuts: on/off" switch (WCAG 2.1.4 Character Key
 * Shortcuts). Import by path: `@/portfolios/kit/shortcuts` (not re-exported from the kit index).
 *
 * The visitor flips it in the collection navigator's menu (shell/chrome.tsx). It is on by
 * default and kept in localStorage, so it holds across every portfolio and every visit, and
 * syncs between tabs. While it is off, the kit's `useKey` ignores every binding that would fire
 * on a single printable character (letters, digits, punctuation, symbols, Shift or not), so a
 * portfolio that binds its letter keys through `useKey` complies with nothing to do. Arrows,
 * Escape, Enter, Space, Tab, Home/End, PageUp/PageDown and function keys keep working.
 *
 * A portfolio that shows its own hint ("J / K to step", `aria-keyshortcuts`) shows it only
 * while the switch is on:
 *
 *   import { useSingleKeyShortcuts } from "@/portfolios/kit/shortcuts";
 *   const keysOn = useSingleKeyShortcuts();
 *   <button aria-keyshortcuts={keysOn ? "J" : undefined} onClick={next}>
 *     Next {keysOn ? <kbd>J</kbd> : null}
 *   </button>
 *
 * Gate `aria-keyshortcuts` the same way: announcing a key the switch has silenced is a dead
 * shortcut. For hints that live only in CSS, the navigator mirrors the switch on the document
 * element after mount, `<html data-single-key-shortcuts="on|off">` (absent on the server, at
 * hydration and on pages without the navigator), so a module can hide them:
 *
 *   :global(html[data-single-key-shortcuts="off"]) .keyHint { display: none; }
 *
 * Hide only hints for single-character keys: arrows, Escape and Enter keep working.
 *
 * A raw `keydown` listener that does not go through `useKey` checks `isCharacterShortcutOff`
 * (`check.mjs` warns about one that doesn't: rule `raw-character-key`). Shortcuts that are
 * active only while their own widget has focus (a listbox's type-ahead, a focused stage's
 * letter keys bound with `onKeyDown`) are exempt from 2.1.4 and need no check.
 */
import { createStoredValue } from "./storage";

/** The localStorage key of the switch. Shared by the whole collection; do not reuse it. */
export const SINGLE_KEY_SHORTCUTS_STORAGE_KEY = "collection:single-key-shortcuts";

const store = createStoredValue<boolean>(SINGLE_KEY_SHORTCUTS_STORAGE_KEY, {
  fallback: true,
  parse: (raw) => (raw === "true" ? true : raw === "false" ? false : null),
  serialize: (value) => (value ? "true" : "false"),
});

/** One code point that prints: not a control, format, separator (space) or unassigned character. */
const CHARACTER_KEY = /^[^\p{C}\p{Z}]$/u;

/**
 * Hook: true while single-key shortcuts are on. Hydration safe: true (the default) on the
 * server and in the hydration render, then the stored choice, re-rendering whenever it changes
 * in this or another tab. So a hint gated on it can show for one frame after hydration before
 * an "off" choice hides it; never gate content on it, only hints and `aria-keyshortcuts`.
 *
 *   const keysOn = useSingleKeyShortcuts();
 *   {keysOn ? <p className={s.hint}>Press <kbd>L</kbd> to switch the lead language</p> : null}
 */
export const useSingleKeyShortcuts: () => boolean = store.useValue;

/**
 * The current setting, for event handlers and effects (true on the server and when storage is
 * unavailable). Reads storage on each call, so it is always current; never call it in render
 * (use the hook there).
 */
export function singleKeyShortcutsEnabled(): boolean {
  return store.get();
}

/**
 * Turns single-key shortcuts on or off for the whole collection (persisted, synced to other
 * tabs). Takes a value or an updater: `setSingleKeyShortcuts((on) => !on)`. A no-op on the
 * server. Normally only the navigator's menu calls it; a portfolio may offer its own control
 * for the same setting, but must not keep a second, separate one.
 */
export function setSingleKeyShortcuts(value: boolean | ((previous: boolean) => boolean)): void {
  store.set(value);
}

/**
 * Pure. True when `key` (a `KeyboardEvent.key`) is a single printable character: a letter of
 * any case or script, a digit, punctuation or a symbol (one code point, so "é", "?", "€" and
 * an astral emoji count). False for " " (Space), named keys ("ArrowLeft", "Escape", "Enter",
 * "Tab", "Home", "PageUp", "F2", "Dead", "Unidentified"…) and the empty string.
 *
 *   isCharacterKey("j")         // true
 *   isCharacterKey("?")         // true
 *   isCharacterKey(" ")         // false
 *   isCharacterKey("ArrowLeft") // false
 */
export function isCharacterKey(key: string): boolean {
  return CHARACTER_KEY.test(key);
}

/** The parts of a keyboard event (DOM or React) these checks read. */
export interface ShortcutKeyEvent {
  readonly key: string;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
  readonly metaKey?: boolean;
}

/**
 * Pure. True when the event is a character-key shortcut in the WCAG 2.1.4 sense: a single
 * printable character (`isCharacterKey`) pressed without Ctrl, Alt or Meta. Shift does not
 * matter ("?" is Shift+/ on many layouts and still a character). AltGr arrives as Ctrl+Alt,
 * so AltGr characters are not shortcuts here.
 */
export function isCharacterShortcut(event: ShortcutKeyEvent): boolean {
  return !event.ctrlKey && !event.altKey && !event.metaKey && isCharacterKey(event.key);
}

/**
 * True when the event is a character-key shortcut (`isCharacterShortcut`) and the visitor has
 * turned single-key shortcuts off, so a page-wide handler must ignore it. For raw `keydown`
 * listeners only: `useKey` already applies it.
 *
 *   const onKeyDown = (event: KeyboardEvent) => {
 *     if (isCharacterShortcutOff(event)) return;
 *     if (event.key === "g") toggleGrid();
 *   };
 *
 * Call it from handlers (it reads storage), never during render.
 */
export function isCharacterShortcutOff(event: ShortcutKeyEvent): boolean {
  return isCharacterShortcut(event) && !store.get();
}
