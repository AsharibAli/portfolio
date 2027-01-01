"use client";

/**
 * Small persisted values (a chosen theme, a dismissed hint, recent items) that
 * hydrate cleanly, sync across tabs and never throw.
 */
import { useSyncExternalStore } from "react";

export type StorageArea = "local" | "session";

export interface StoredValueOptions<T> {
  /** The value on the server, during hydration, and whenever nothing valid is stored. */
  fallback: T;
  /** Default "local". "session" keeps the value for this tab only. */
  storage?: StorageArea;
  /**
   * Turns the stored string back into a value; return null (or throw) to use
   * `fallback`. Default: `JSON.parse`, accepted only when the result has the
   * same JSON kind as `fallback` (boolean, number, string, array, object). Pass
   * a real type guard for unions and object shapes, and always when
   * `fallback` is null.
   */
  parse?: (raw: string) => T | null;
  /** Default `JSON.stringify`. A non-string result (e.g. for `undefined`) clears the key. */
  serialize?: (value: T) => string;
}

export interface StoredValue<T> {
  /** Hook: `fallback` during SSR and hydration, then the stored value; re-renders on every change, in any tab. */
  useValue: () => T;
  /** The current value, for event handlers and effects (`fallback` on the server). */
  get: () => T;
  /** Stores a value, or an updater of the current one. T must not itself be a function. */
  set: (value: T | ((previous: T) => T)) => void;
  /** Removes the key, so the value reads as `fallback`. */
  clear: () => void;
}

/**
 * One key per area, shared by every store on it in this tab: the listeners,
 * and an in-memory copy used when storage refuses a write (disabled storage,
 * quota) so the value still works for this visit. `undefined` means "read
 * storage"; null means "cleared".
 */
interface Channel {
  listeners: Set<() => void>;
  memory: string | null | undefined;
}

const channels = new Map<string, Channel>();

function channelFor(area: StorageArea, key: string): Channel {
  const id = `${area}\u0000${key}`;
  let channel = channels.get(id);
  if (!channel) {
    channel = { listeners: new Set(), memory: undefined };
    channels.set(id, channel);
  }
  return channel;
}

function storageOf(area: StorageArea): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return area === "session" ? window.sessionStorage : window.localStorage;
  } catch {
    return null;
  }
}

function jsonKind(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

/**
 * A value persisted in localStorage (or sessionStorage) under `key`. Call it
 * once at module scope and prefix the key with the portfolio id:
 *
 *   const theme = createStoredValue<"day" | "night">("p137:theme", {
 *     fallback: "day",
 *     parse: (raw) => (raw === "day" || raw === "night" ? raw : null),
 *     serialize: (value) => value,
 *   });
 *   export const useTheme = theme.useValue;
 *   // in a handler: theme.set((t) => (t === "day" ? "night" : "day"));
 *
 * - Hydration safe: built on useSyncExternalStore with `fallback` as the
 *   server snapshot, so the server and hydration renders show `fallback` and
 *   the stored value follows right after. Never gate content on it.
 * - Snapshots are cached by the raw string, so a parsed object keeps its
 *   identity until the stored string changes, and a `set(v)` that changes
 *   the string makes `v` itself the next snapshot.
 * - Syncs other tabs through the `storage` event, and other stores on the
 *   same key in this tab directly.
 * - Never throws: every storage access, `parse` and `serialize` is guarded.
 *   When storage is unavailable, values live in memory for this visit.
 * - No DOM access at import or creation; each subscribed component holds a
 *   `storage` listener that is removed when it unsubscribes.
 */
export function createStoredValue<T>(key: string, options: StoredValueOptions<T>): StoredValue<T> {
  const { fallback, storage: area = "local", serialize = JSON.stringify } = options;
  const parse =
    options.parse ??
    ((raw: string): T | null => {
      const parsed: unknown = JSON.parse(raw);
      if (fallback === null || fallback === undefined) return parsed as T;
      return jsonKind(parsed) === jsonKind(fallback) ? (parsed as T) : null;
    });
  const channel = channelFor(area, key);
  let cache: { raw: string | null; value: T } = { raw: null, value: fallback };

  const readRaw = (): string | null => {
    if (typeof window === "undefined") return null;
    if (channel.memory !== undefined) return channel.memory;
    try {
      return storageOf(area)?.getItem(key) ?? null;
    } catch {
      return null;
    }
  };

  const get = (): T => {
    const raw = readRaw();
    if (raw === cache.raw) return cache.value;
    let value = fallback;
    if (raw !== null) {
      try {
        value = parse(raw) ?? fallback;
      } catch {
        value = fallback;
      }
    }
    cache = { raw, value };
    return value;
  };

  const notify = () => {
    channel.listeners.forEach((listener) => listener());
  };

  const write = (raw: string | null) => {
    try {
      const target = storageOf(area);
      if (!target) throw new Error("storage unavailable");
      if (raw === null) target.removeItem(key);
      else target.setItem(key, raw);
      channel.memory = undefined;
    } catch {
      channel.memory = raw;
    }
  };

  const set = (next: T | ((previous: T) => T)) => {
    if (typeof window === "undefined") return; // Server: nothing to persist, and nothing shared between requests.
    const value = typeof next === "function" ? (next as (previous: T) => T)(get()) : next;
    let raw: unknown;
    try {
      raw = serialize(value);
    } catch {
      return;
    }
    const stored = typeof raw === "string" ? raw : null;
    const before = readRaw();
    write(stored);
    // Keep the cached object when the string is unchanged, so its identity holds.
    if (stored !== cache.raw) cache = stored === null ? { raw: null, value: fallback } : { raw: stored, value };
    if (readRaw() !== before) notify();
  };

  const clear = () => {
    if (typeof window === "undefined") return;
    const before = readRaw();
    write(null);
    if (readRaw() !== before) notify();
  };

  const subscribe = (listener: () => void) => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== key) return;
      if (event.storageArea !== null && event.storageArea !== storageOf(area)) return;
      channel.memory = undefined;
      listener();
    };
    channel.listeners.add(listener);
    window.addEventListener("storage", onStorage);
    return () => {
      channel.listeners.delete(listener);
      window.removeEventListener("storage", onStorage);
    };
  };

  const getServerSnapshot = () => fallback;

  const useValue = (): T => useSyncExternalStore(subscribe, get, getServerSnapshot);

  return { useValue, get, set, clear };
}
