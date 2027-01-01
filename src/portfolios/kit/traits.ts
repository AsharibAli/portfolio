/**
 * Key-addressed traits: a deterministic number per (seed, trait key), so adding, removing or
 * reordering traits never shifts the others (a `createRng` sequence would: one more draw moves
 * every later one).
 *
 *   const tilt = traitRandom(project.id, "tilt") * 8 - 4;      // same tilt everywhere, always
 *   const t = createTraits(project.id);
 *   const pores = t.int("pores", 3, 9), angle = t.range("striae", -20, 20), shape = t.pick("solid", SOLIDS);
 *
 * Construction (inspiration/techniques.md F3, inspiration/resources/generative-identity.md §1):
 * the seed is normalised (NFC, trimmed, lower-cased) and fed byte by byte as UTF-8 into a state
 * that starts at `0x6A09E667 ^ byteLength` (`h = imul(h ^ byte, 0xCC9E2D51); h = rotl(h, 13)`);
 * each trait then feeds a 0xFF separator (a byte UTF-8 never uses, so seed and key can't run
 * together) and the key's UTF-8 bytes into that state and finishes with MurmurHash3's `fmix32`
 * avalanche. The kit's `hashString` (FNV-1a) alone gives near-identical output for neighbouring
 * titles; `fmix32` makes every input bit flip about half the output bits. Our own code; the
 * constants are MurmurHash3's (public domain, Austin Appleby).
 *
 * Not cryptographic. Pure module: no React, no DOM, no clock, no Math.random. Deterministic
 * across server and client, so it is safe during render; numbers it returns are unrounded
 * floats: round every coordinate you print (geometry.ts `round`) before it reaches markup.
 */

/* ────────────────────────────────────────────────────────────────────────
 * Hashing
 * ──────────────────────────────────────────────────────────────────────── */

const TWO_POW_32 = 4294967296;

/**
 * MurmurHash3's 32-bit finalisation mix ("fmix32"): an avalanche over one uint32, returned as
 * a uint32. `fmix32(0) === 0`; `fmix32(0xdeadbeef) === 233162409`. Pure.
 *
 *   const bucket = fmix32(index) % 7;
 */
export function fmix32(value: number): number {
  let h = value >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

function feedByte(state: number, byte: number): number {
  const h = Math.imul(state ^ byte, 0xcc9e2d51);
  return ((h << 13) | (h >>> 19)) >>> 0;
}

/** Feeds the UTF-8 bytes of `text` (lone surrogates as U+FFFD, like TextEncoder). */
function feedText(state: number, text: string): number {
  let h = state;
  for (let i = 0; i < text.length; i += 1) {
    let code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
        i += 1;
      } else code = 0xfffd;
    } else if (code >= 0xd800 && code <= 0xdfff) code = 0xfffd;

    if (code < 0x80) h = feedByte(h, code);
    else if (code < 0x800) {
      h = feedByte(h, 0xc0 | (code >> 6));
      h = feedByte(h, 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      h = feedByte(h, 0xe0 | (code >> 12));
      h = feedByte(h, 0x80 | ((code >> 6) & 0x3f));
      h = feedByte(h, 0x80 | (code & 0x3f));
    } else {
      h = feedByte(h, 0xf0 | (code >> 18));
      h = feedByte(h, 0x80 | ((code >> 12) & 0x3f));
      h = feedByte(h, 0x80 | ((code >> 6) & 0x3f));
      h = feedByte(h, 0x80 | (code & 0x3f));
    }
  }
  return h;
}

function utf8Length(text: string): number {
  let length = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) length += 1;
    else if (code < 0x800) length += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        length += 4;
        i += 1;
      } else length += 3;
    } else length += 3;
  }
  return length;
}

/**
 * The seed as `traitHash` reads it: NFC-normalised, trimmed and lower-cased, so "Mavick",
 * " mavick " and "MAVICK" give the same traits. Pure.
 */
export function normalizeTraitSeed(seed: string | number): string {
  return String(seed).normalize("NFC").trim().toLowerCase();
}

/** The per-seed state every trait of that seed starts from (seed bytes fed, then the 0xFF separator). */
function seedState(seed: string | number): number {
  const text = normalizeTraitSeed(seed);
  const start = (0x6a09e667 ^ utf8Length(text)) >>> 0;
  return feedByte(feedText(start, text), 0xff);
}

/**
 * A uint32 (0 … 2³² − 1) for one trait of one seed. Deterministic and key-addressed: the value
 * for `(seed, "tilt")` depends only on those two strings, never on which other traits exist or
 * in what order they are read. The seed is normalised (`normalizeTraitSeed`); the key is used
 * exactly as given ("Tilt" ≠ "tilt"). A number seed is read as its decimal string. Pure.
 *
 *   const solid = SOLIDS[traitHash(tag, "solid") % SOLIDS.length];
 */
export function traitHash(seed: string | number, key: string): number {
  return fmix32(feedText(seedState(seed), key));
}

/**
 * `traitHash(seed, key) / 2³²`: a float in [0, 1) for one trait of one seed, uniform enough
 * for jitter, picks and thresholds. Unrounded: round anything derived from it before it
 * reaches markup. Pure.
 *
 *   const phaseMs = round(traitRandom(record.id, "blink.phase") * 3400, 0);
 */
export function traitRandom(seed: string | number, key: string): number {
  return traitHash(seed, key) / TWO_POW_32;
}

/* ────────────────────────────────────────────────────────────────────────
 * A seed's traits
 * ──────────────────────────────────────────────────────────────────────── */

/** Every trait of one seed, each addressed by its key (see `createTraits`). */
export interface Traits {
  /** The normalised seed (`normalizeTraitSeed`). */
  readonly seed: string;
  /** `traitHash(seed, key)`. */
  hash(key: string): number;
  /** `traitRandom(seed, key)`: [0, 1). */
  random(key: string): number;
  /** A float in [min, max). */
  range(key: string, min: number, max: number): number;
  /** An integer in [min, max], both ends included (bounds rounded inwards; swapped if reversed). */
  int(key: string, min: number, max: number): number;
  /** One item of a non-empty list (undefined for an empty one). */
  pick<T>(key: string, items: readonly [T, ...T[]]): T;
  pick<T>(key: string, items: readonly T[]): T | undefined;
  /** True with probability `p` (default 0.5). */
  chance(key: string, p?: number): boolean;
  /** A float in [−amount, amount) (default amount 1). */
  jitter(key: string, amount?: number): number;
}

/**
 * The traits of one seed, with the seed's state computed once (about 30 hash calls per mark,
 * 200 marks in well under a millisecond). Every method is key-addressed like `traitRandom`, so
 * `t.int("pores", 3, 9)` returns the same value whether or not "tilt" was read first, and adding
 * a trait later never changes an existing one. Stateless and pure: create it at module scope,
 * in render or in `useMemo`; the results are unrounded, so round before markup.
 *
 *   const t = createTraits(project.id);
 *   const d = svgPath(points.map(([x, y], i) => [x + t.jitter(`v${i}.x`, 2), y + t.jitter(`v${i}.y`, 2)]));
 */
export function createTraits(seed: string | number): Traits {
  const state = seedState(seed);
  const hash = (key: string): number => fmix32(feedText(state, key));
  const random = (key: string): number => hash(key) / TWO_POW_32;

  function pick<T>(key: string, items: readonly [T, ...T[]]): T;
  function pick<T>(key: string, items: readonly T[]): T | undefined;
  function pick<T>(key: string, items: readonly T[]): T | undefined {
    return items.length === 0 ? undefined : items[Math.floor(random(key) * items.length)];
  }

  return {
    seed: normalizeTraitSeed(seed),
    hash,
    random,
    range: (key, min, max) => min + (max - min) * random(key),
    int(key, min, max) {
      const lo = Math.ceil(Math.min(min, max));
      const hi = Math.floor(Math.max(min, max));
      if (hi < lo) return Math.round(min);
      return lo + Math.floor(random(key) * (hi - lo + 1));
    },
    pick,
    chance: (key, p = 0.5) => random(key) < p,
    jitter: (key, amount = 1) => (random(key) * 2 - 1) * amount,
  };
}
