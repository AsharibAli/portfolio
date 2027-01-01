"use client";

/**
 * Seekable timelines: a sequence of cues where the frame is a pure function of
 * time, SMPTE-style timecode, reading-pace word timings for captions, and a
 * player hook that drives the time on the kit's frame loop.
 *
 * Time is in seconds everywhere (cue starts and durations, `at(t)`, word
 * timings, the player's `time`); option names that end in `Ms` take
 * milliseconds. `createCueTimeline`, `formatTimecode`, `toFrame`, `fromFrame` and
 * `wordTimings` are pure (no DOM, no React state) and deterministic, so they
 * are safe during render, server render included; `useTimelinePlayer` is the
 * only hook. (Not to be confused with rig.ts `createTimeline`, a keyframed
 * value track: a cue timeline answers "which shots are on screen at t".)
 *
 *   const timeline = createCueTimeline(panels.map((p) => ({ id: p.id, start: p.start, duration: p.hold })));
 *   const player = useTimelinePlayer({ duration: timeline.duration, reducedMotionTime: timeline.duration });
 *   const [shot] = timeline.at(player.time);   // active cue(s) with local progress 0…1
 *   formatTimecode(player.time, 25);           // "00:12:07"
 */
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { usePrefersReducedMotion, useMounted } from "./hooks";
import { useFrameLoop } from "./loop";
import { isAbbreviation } from "./sentences";

/* ── Cues ────────────────────────────────────────────────────────────── */

/** One cue: a stable `id`, a `start` and a `duration` in seconds. Extra fields ride along untouched. */
export interface TimelineCue {
  readonly id: string;
  readonly start: number;
  readonly duration: number;
}

/** A cue active at some time, with where that time falls inside it. */
export interface ActiveCue<C extends TimelineCue = TimelineCue> {
  readonly cue: C;
  /** Index in `timeline.cues` (sorted order). */
  readonly index: number;
  /** Seconds since the cue's start, 0…duration. */
  readonly local: number;
  /** `local / duration`, 0…1 (1 for a zero-length cue). Unrounded. */
  readonly progress: number;
}

/** A validated, start-sorted cue sequence. Every query is pure and cheap (binary search). */
export interface CueTimeline<C extends TimelineCue = TimelineCue> {
  /** The cues sorted by start (ties keep their input order). */
  readonly cues: readonly C[];
  /** End of the last-ending cue, in seconds (0 when empty). */
  readonly duration: number;
  /**
   * Cues active at `t` (start ≤ t < end), in sorted order, each with its local
   * progress. At or after `duration` the cues ending at `duration` stay active
   * with progress 1, so the end frame shows the final state. A zero-length cue
   * is active only at exactly its start. Overlapping cues are all returned.
   */
  at(t: number): ActiveCue<C>[];
  /** Index of the latest-starting cue active at `t` (the "current shot"), or -1 in a gap / before the first cue. */
  cueIndexAt(t: number): number;
  /** Start of the cue with this id, or `undefined` for an unknown id. */
  startOf(id: string): number | undefined;
  /** Sorted index of the cue with this id, or -1. */
  indexOf(id: string): number;
  /** Start of the first cue starting strictly after `t`, or `undefined`. For "next shot" buttons. */
  nextStart(t: number): number | undefined;
  /**
   * Start of the last cue starting strictly before `t − 0.25 s` (so "previous"
   * pressed just after a cut goes to the shot before, like a media player),
   * or `undefined`. Pass `grace: 0` for the strict previous start.
   */
  previousStart(t: number, grace?: number): number | undefined;
}

/**
 * Builds a timeline from cues, validated and sorted by start. Overlapping cues
 * and gaps are allowed. Throws a `RangeError` for a duplicate or empty id, or a
 * start or duration that is negative or not finite (authoring bugs; the data
 * itself never produces them). Pure and deterministic; memoise it on the cue list.
 *
 *   const tl = createCueTimeline([{ id: "a", start: 0, duration: 2 }, { id: "b", start: 2, duration: 3 }]);
 *   tl.duration;                 // 5
 *   tl.at(2.5);                  // [{ cue: b, index: 1, local: 0.5, progress: 1/6 }]
 *   tl.cueIndexAt(5);            // 1 (the end frame)
 */
export function createCueTimeline<C extends TimelineCue>(input: readonly C[]): CueTimeline<C> {
  const seen = new Set<string>();
  for (const cue of input) {
    if (typeof cue.id !== "string" || cue.id === "") throw new RangeError("createCueTimeline: every cue needs a non-empty string id");
    if (seen.has(cue.id)) throw new RangeError(`createCueTimeline: duplicate cue id "${cue.id}"`);
    seen.add(cue.id);
    if (!Number.isFinite(cue.start) || cue.start < 0) throw new RangeError(`createCueTimeline: cue "${cue.id}" has a bad start ${cue.start}`);
    if (!Number.isFinite(cue.duration) || cue.duration < 0) {
      throw new RangeError(`createCueTimeline: cue "${cue.id}" has a bad duration ${cue.duration}`);
    }
  }
  // Array.prototype.sort is stable, so equal starts keep their input order.
  const cues: readonly C[] = Object.freeze([...input].sort((a, b) => a.start - b.start));
  const starts = cues.map((cue) => cue.start);
  const ends = cues.map((cue) => cue.start + cue.duration);
  // reach[i] = the latest end among cues 0…i: lets `at` stop scanning backwards early.
  const reach: number[] = [];
  ends.forEach((end, i) => reach.push(i === 0 ? end : Math.max(reach[i - 1] ?? end, end)));
  const duration = ends.length > 0 ? Math.max(...ends) : 0;
  const byId = new Map(cues.map((cue, index) => [cue.id, index] as const));

  /** Number of cues with start ≤ t (or < t when `strict`). */
  const countStarted = (t: number, strict: boolean) => {
    let lo = 0;
    let hi = starts.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const start = starts[mid] ?? 0;
      if (strict ? start < t : start <= t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  const activeAt = (t: number): number[] => {
    if (Number.isNaN(t) || cues.length === 0) return [];
    const atEnd = t >= duration;
    const time = atEnd ? duration : t;
    const found: number[] = [];
    for (let i = countStarted(time, false) - 1; i >= 0 && (reach[i] ?? 0) >= time; i -= 1) {
      const start = starts[i] ?? 0;
      const end = ends[i] ?? 0;
      const zero = end === start;
      if (zero ? time === start : time < end || (atEnd && end === duration)) found.push(i);
    }
    return found.reverse();
  };

  return {
    cues,
    duration,
    at(t) {
      return activeAt(t).map((index) => {
        const cue = cues[index] as C;
        const local = Math.min(cue.duration, Math.max(0, Math.min(t, duration) - cue.start));
        return { cue, index, local, progress: cue.duration > 0 ? local / cue.duration : 1 };
      });
    },
    cueIndexAt(t) {
      const active = activeAt(t);
      return active.length > 0 ? (active[active.length - 1] ?? -1) : -1;
    },
    startOf(id) {
      const index = byId.get(id);
      return index === undefined ? undefined : starts[index];
    },
    indexOf(id) {
      return byId.get(id) ?? -1;
    },
    nextStart(t) {
      if (Number.isNaN(t)) return undefined;
      return starts[countStarted(t, false)];
    },
    previousStart(t, grace = 0.25) {
      if (Number.isNaN(t)) return undefined;
      const index = countStarted(t - Math.max(0, grace), true) - 1;
      return index >= 0 ? starts[index] : undefined;
    },
  };
}

/* ── Frames and timecode ─────────────────────────────────────────────── */

/** fps as a positive integer (timecode counts whole frames). */
function wholeFps(fps: number): number {
  return Number.isFinite(fps) && fps >= 1 ? Math.round(fps) : 25;
}

/**
 * The frame number showing at `seconds` (floor, with a 1e-6 tolerance so
 * `toFrame(fromFrame(n))` is always `n`). Negative and `NaN` times give 0.
 * `fps` is rounded to a whole number (default 25).
 */
export function toFrame(seconds: number, fps = 25): number {
  if (!(seconds > 0)) return 0;
  return Math.floor(seconds * wholeFps(fps) + 1e-6);
}

/** Start time in seconds of frame `frame` at `fps` (default 25). Not rounded. */
export function fromFrame(frame: number, fps = 25): number {
  return Math.trunc(Number.isFinite(frame) ? frame : 0) / wholeFps(fps);
}

/** Options of `formatTimecode`. */
export interface TimecodeOptions {
  /** Prefix hours: "hh:mm:ss:ff". Default false ("mm:ss:ff"; minutes then run past 59 rather than wrap). */
  hours?: boolean;
}

/**
 * SMPTE-style non-drop timecode for `seconds` at a whole-number `fps`
 * (default 25): "mm:ss:ff", or "hh:mm:ss:ff" with `{ hours: true }`. Every
 * field is zero-padded to two digits; negative or `NaN` times show the zero
 * timecode. Deterministic, so it is safe in server-rendered markup. Show it in
 * tabular figures (`font-variant-numeric: tabular-nums`).
 *
 *   formatTimecode(134.5, 25);                 // "02:14:12"
 *   formatTimecode(134, 25, { hours: true });  // "00:02:14:00"
 */
export function formatTimecode(seconds: number, fps = 25, { hours = false }: TimecodeOptions = {}): string {
  const rate = wholeFps(fps);
  const frame = toFrame(seconds, rate);
  const ff = frame % rate;
  const totalSeconds = Math.floor(frame / rate);
  const ss = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const two = (value: number) => String(value).padStart(2, "0");
  if (!hours) return `${two(totalMinutes)}:${two(ss)}:${two(ff)}`;
  return `${two(Math.floor(totalMinutes / 60))}:${two(totalMinutes % 60)}:${two(ss)}:${two(ff)}`;
}

/* ── Word timings ────────────────────────────────────────────────────── */

/** One word of `wordTimings`: the text, where it sits in the source, and when it shows (seconds). */
export interface WordTiming {
  /** The word as written (a word-like segment: letters, digits, an apostrophe inside). */
  readonly word: string;
  /** Position in the source text: `text.slice(from, to) === word`. */
  readonly from: number;
  readonly to: number;
  /** When the word appears and when its hold ends, in seconds (rounded to the millisecond). */
  readonly start: number;
  readonly end: number;
  /**
   * Sentence number, 0-based: increases after ". ! ? …" (and CJK equivalents) or a blank line,
   * but not after the "." of an abbreviation or initial ("e.g.", "Dr.", "A."; `isAbbreviation`).
   * `splitSentences` also waits for a capital letter or digit, so a stop followed by a
   * lower-case word still counts here and not there.
   */
  readonly sentence: number;
  /** Pause after the word's hold, in seconds (punctuation that follows it); the next word starts at `end + pause`. */
  readonly pause: number;
}

/** Pauses after punctuation, in ms. A number sets both. */
export type PunctuationPause = number | { clause?: number; sentence?: number };

/** Options of `wordTimings`. */
export interface WordTimingOptions {
  /** Reading pace in words per minute; each word holds 60000 / wpm ms. Default 200. */
  wpm?: number;
  /** Fixed hold per word in ms; overrides `wpm` when set. */
  wordMs?: number;
  /** Extra ms per character (code point) of the word, for length-weighted holds. Default 0. */
  perCharMs?: number;
  /** Shortest hold of a word in ms. Default 0. */
  minWordMs?: number;
  /**
   * Pause after punctuation that follows a word, in ms: `clause` after , ; : – —
   * (and CJK ，、；：), `sentence` after . ! ? … (and 。！？) or a blank line. An
   * abbreviation's "." ("e.g.", "Dr.") adds no pause. Default `{ clause: 250, sentence: 500 }`.
   */
  pauseAfterPunctuation?: PunctuationPause;
  /** Time of the first word, in seconds. Default 0. */
  offset?: number;
  /** Locale for `Intl.Segmenter`. Default "en"; keep it fixed (never the visitor's) so server and client agree. */
  locale?: string;
}

const SENTENCE_END = /[.!?…。！？؟]/u;
/** A gap that is one "." and nothing else that could end a sentence. */
const ABBREVIATION_GAP = /^\.[^.!?…。！？؟]*$/u;
const CLAUSE_END = /[,;:–—，、；：]/u;
const BLANK_LINE = /\n[^\S\n]*\n/u;
/**
 * Fallback word pattern, the core of Unicode word boundaries (UAX #29): runs of
 * letters, digits, marks and "_", joined by . ' ’ : · between letters ("Node.js",
 * "don't") and by . , ; ' ’ between digits ("3.5", "1,000"). Unlike ICU it keeps a
 * run of CJK text as one word.
 */
const FALLBACK_WORD = /[\p{L}\p{N}\p{M}_]+(?:(?:(?<=\p{L}\p{M}*)[.'’:·](?=\p{L})|(?<=\p{N})[.,;'’](?=\p{N}))[\p{L}\p{N}\p{M}_]+)*/gu;

interface Segment {
  word: string;
  from: number;
}

/** Word-like segments of `text`: Intl.Segmenter when present, a fixed regular expression otherwise. */
function wordSegments(text: string, locale: string): Segment[] {
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    let segmenter: Intl.Segmenter;
    try {
      segmenter = new Intl.Segmenter(locale, { granularity: "word" });
    } catch {
      segmenter = new Intl.Segmenter("en", { granularity: "word" });
    }
    const words: Segment[] = [];
    for (const part of segmenter.segment(text)) {
      if (part.isWordLike) words.push({ word: part.segment, from: part.index });
    }
    return words;
  }
  return Array.from(text.matchAll(FALLBACK_WORD), (match) => ({ word: match[0], from: match.index }));
}

const ms = (value: number | undefined, fallback: number) =>
  value !== undefined && Number.isFinite(value) && value >= 0 ? value : fallback;

/**
 * Reading-pace timings for each word of `text`, for captions, karaoke-style
 * highlights or animatic holds. Words come from `Intl.Segmenter` (word
 * granularity, locale "en" by default) and fall back to a fixed Unicode regular
 * expression where it is missing; both are deterministic, so timings computed
 * during render match between server and client. Each word holds
 * `max(minWordMs, (wordMs ?? 60000/wpm) + perCharMs × characters)`, and the
 * punctuation between it and the next word adds a pause (the largest that
 * applies). Times are seconds rounded to the millisecond; the total is the last
 * word's `end`. Empty or word-free text gives `[]`.
 *
 * Feed it a timeline with `createCueTimeline(words.map((w, i) => ({ id: String(i), start: w.start, duration: w.end - w.start })))`,
 * or group by `sentence` for one caption card per sentence.
 *
 *   wordTimings("Hello, world.", { wpm: 120 });
 *   // [{ word: "Hello", start: 0, end: 0.5, pause: 0.25, sentence: 0, … },
 *   //  { word: "world", start: 0.75, end: 1.25, pause: 0.5, sentence: 0, … }]
 *   // A storyboard hold of 0.18 s + 0.045 s per character:
 *   wordTimings(note, { wordMs: 180, perCharMs: 45, pauseAfterPunctuation: { clause: 250, sentence: 500 } });
 */
export function wordTimings(text: string, options: WordTimingOptions = {}): WordTiming[] {
  const wpm = options.wpm !== undefined && Number.isFinite(options.wpm) && options.wpm > 0 ? options.wpm : 200;
  const baseMs = ms(options.wordMs, 60000 / wpm);
  const perCharMs = ms(options.perCharMs, 0);
  const minWordMs = ms(options.minWordMs, 0);
  const pause = options.pauseAfterPunctuation;
  const clauseMs = typeof pause === "number" ? ms(pause, 250) : ms(pause?.clause, 250);
  const sentenceMs = typeof pause === "number" ? ms(pause, 500) : ms(pause?.sentence, 500);
  const offsetMs = ms(options.offset === undefined ? 0 : options.offset * 1000, 0);
  if (typeof text !== "string" || text.length === 0) return [];

  const segments = wordSegments(text, options.locale ?? "en");
  const result: WordTiming[] = [];
  let clock = offsetMs;
  let sentence = 0;
  segments.forEach((segment, i) => {
    const to = segment.from + segment.word.length;
    const gap = text.slice(to, segments[i + 1]?.from ?? text.length);
    // "e.g." / "Dr." / an initial: one "." and no other stop is not a sentence end (as splitSentences).
    const abbreviated = ABBREVIATION_GAP.test(gap) && isAbbreviation(segment.word);
    const endsSentence = BLANK_LINE.test(gap) || (!abbreviated && SENTENCE_END.test(gap));
    const pauseMs = endsSentence ? sentenceMs : CLAUSE_END.test(gap) ? clauseMs : 0;
    const holdMs = Math.max(minWordMs, baseMs + perCharMs * Array.from(segment.word).length);
    const start = clock;
    const end = start + holdMs;
    result.push({
      word: segment.word,
      from: segment.from,
      to,
      start: Math.round(start) / 1000,
      end: Math.round(end) / 1000,
      sentence,
      pause: Math.round(pauseMs) / 1000,
    });
    clock = end + pauseMs;
    if (endsSentence) sentence += 1;
  });
  return result;
}

/* ── Player ──────────────────────────────────────────────────────────── */

/** Options of `useTimelinePlayer`. Times in seconds. */
export interface TimelinePlayerOptions {
  /** Length of the timeline in seconds (e.g. `timeline.duration`). ≤ 0 or `NaN` makes an inert player at 0. */
  duration: number;
  /** Wrap around at either end instead of stopping. Default false. */
  loop?: boolean;
  /** Start playing once mounted (never under reduced motion, never during SSR/hydration). Default false. */
  autoplay?: boolean;
  /** Where the playhead starts. Default 0. */
  initialTime?: number;
  /**
   * Where the playhead rests under reduced motion until the visitor moves it:
   * a meaningful end state (the last panel, the full caption). Default
   * `duration`. The player starts paused there; `play()` still works.
   */
  reducedMotionTime?: number;
  /** Frames per second for `frame`, `step()` and how often `time` re-renders. Default 25. */
  fps?: number;
  /** Pause while this element is off-screen (as `useFrameLoop`'s `target`; mounted before playing starts). */
  target?: RefObject<Element | null>;
  /** Called every animation frame while playing with the exact time, for canvas or CSS-variable writes without re-rendering. */
  onTick?: (time: number) => void;
  /** Called when playback reaches an end without `loop` and stops there. */
  onEnded?: () => void;
}

/** What `useTimelinePlayer` returns. */
export interface TimelinePlayer {
  /** Playhead in seconds, updated at most once per frame of `fps` (unrounded: round it for markup). */
  time: number;
  /** `toFrame(time, fps)`. */
  frame: number;
  /** `time / duration`, 0…1 (0 for an empty timeline). */
  progress: number;
  playing: boolean;
  /** Playback speed and direction: 1 normal, 2/4/8 fast, negative backwards. */
  rate: number;
  /** Play from the playhead; at the end (start, when backwards) it restarts from the other end. */
  play: () => void;
  pause: () => void;
  toggle: () => void;
  /** Move the playhead to `seconds` (clamped to 0…duration, wrapped with `loop`). Keeps playing if it was. */
  seek: (seconds: number) => void;
  /** Pause and move by whole frames (negative steps back), snapped to the frame grid. */
  step: (frames: number) => void;
  /**
   * Set the speed and direction (finite, non-zero; 0 or `NaN` are ignored: call `pause()` for K).
   * A `play()` in the same handler already uses the new direction, so J at the end plays
   * backwards from the end and L at the start plays forwards.
   */
  setRate: (rate: number) => void;
}

/**
 * A play / pause / seek / step transport for a timeline of `duration`
 * seconds, running on the kit's frame loop (`useFrameLoop`: paused while the
 * tab is hidden or `target` is off-screen, resuming without a jump; released
 * on unmount). The frame drawn is yours: compute it from `time` (`timeline.at`).
 *
 * - Hydration-safe: server and first client render return `initialTime`,
 *   paused. `autoplay` starts after mount, never under reduced motion.
 * - Reduced motion: starts paused at `reducedMotionTime` (default the end),
 *   which you choose as a meaningful still. Explicit `play()` still runs.
 * - `time` re-renders at most `fps` times a second; use `onTick` for smooth
 *   per-frame work.
 *
 * Keyboard (kept in the portfolio): the recommended J/K/L mapping with
 * `useKey` and `yieldToControls`, so Space on a button stays the button's:
 *
 *   useKey([" ", "k", "j", "l", "ArrowLeft", "ArrowRight", "Home", "End"], (event) => {
 *     const k = event.key.toLowerCase();
 *     if (k === " ") player.toggle();
 *     else if (k === "k") player.pause();
 *     else if (k === "l") { player.setRate(player.playing && player.rate > 0 ? Math.min(8, player.rate * 2) : 1); player.play(); }
 *     else if (k === "j") { player.setRate(player.playing && player.rate < 0 ? Math.max(-8, player.rate * 2) : -1); player.play(); }
 *     else if (k === "arrowleft") player.step(-1);
 *     else if (k === "arrowright") player.step(1);
 *     else player.seek(k === "home" ? 0 : duration);
 *   }, { preventDefault: true, yieldToControls: true });
 *
 * Pause on any other input that moves the playhead (dragging a scrubber, scroll).
 */
export function useTimelinePlayer({
  duration,
  loop = false,
  autoplay = false,
  initialTime = 0,
  reducedMotionTime,
  fps = 25,
  target,
  onTick,
  onEnded,
}: TimelinePlayerOptions): TimelinePlayer {
  const length = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const rateFps = wholeFps(fps);
  const reduced = usePrefersReducedMotion();
  const mounted = useMounted();

  // null = untouched: the time and play state then follow the defaults below.
  const [explicitTime, setExplicitTime] = useState<number | null>(null);
  const [explicitPlaying, setExplicitPlaying] = useState<boolean | null>(null);
  const [rate, setRateState] = useState(1);

  const clampTime = (value: number) => (Number.isFinite(value) ? Math.min(length, Math.max(0, value)) : 0);
  const defaultTime = clampTime(reduced ? (reducedMotionTime ?? length) : initialTime);
  const time = explicitTime === null ? defaultTime : clampTime(explicitTime);
  const playing = length > 0 && (explicitPlaying ?? (autoplay && mounted && !reduced));

  // The exact running time (state only re-renders once per frame of fps), and
  // the latest render values for the stable controls. Both written outside render.
  const exactRef = useRef<number | null>(null);
  const latestRef = useRef({ time, length, loop, rateFps, rate, playing });
  useEffect(() => {
    latestRef.current = { time, length, loop, rateFps, rate, playing };
  });

  const now = useCallback(() => {
    const latest = latestRef.current;
    const exact = exactRef.current;
    return exact === null ? latest.time : Math.min(latest.length, Math.max(0, exact));
  }, []);

  const commit = useCallback((value: number) => {
    exactRef.current = value;
    setExplicitTime(value);
  }, []);

  const placed = useCallback((value: number) => {
    const { length: total, loop: wraps } = latestRef.current;
    if (!Number.isFinite(value) || total <= 0) return 0;
    if (wraps && (value < 0 || value > total)) return ((value % total) + total) % total;
    return Math.min(total, Math.max(0, value));
  }, []);

  const seek = useCallback((seconds: number) => commit(placed(seconds)), [commit, placed]);

  const pause = useCallback(() => {
    setExplicitPlaying(false);
    commit(now());
  }, [commit, now]);

  const play = useCallback(() => {
    const { length: total, loop: wraps, rate: speed } = latestRef.current;
    if (total <= 0) return;
    const current = now();
    if (!wraps && speed > 0 && current >= total) commit(0);
    else if (!wraps && speed < 0 && current <= 0) commit(total);
    else commit(current);
    setExplicitPlaying(true);
  }, [commit, now]);

  const toggle = useCallback(() => {
    if (latestRef.current.playing) pause();
    else play();
  }, [pause, play]);

  const step = useCallback(
    (frames: number) => {
      setExplicitPlaying(false);
      const perSecond = latestRef.current.rateFps;
      const count = Number.isFinite(frames) ? Math.trunc(frames) : 0;
      commit(placed(fromFrame(toFrame(now(), perSecond) + count, perSecond)));
    },
    [commit, now, placed],
  );

  const setRate = useCallback((next: number) => {
    if (!Number.isFinite(next) || next === 0) return;
    // Seen at once by a play() in the same handler (it picks the end to restart from).
    latestRef.current = { ...latestRef.current, rate: next };
    setRateState(next);
  }, []);

  useFrameLoop(
    (_time, deltaMs) => {
      if (length <= 0) return false;
      const previous = exactRef.current ?? time;
      let next = previous + (deltaMs / 1000) * rate;
      let ended = false;
      if (next >= length || next <= 0) {
        if (loop) next = ((next % length) + length) % length;
        else {
          ended = (rate > 0 && next >= length) || (rate < 0 && next <= 0);
          next = Math.min(length, Math.max(0, next));
        }
      }
      exactRef.current = next;
      onTick?.(next);
      if (ended) {
        setExplicitTime(next);
        setExplicitPlaying(false);
        onEnded?.();
        return false;
      }
      if (toFrame(next, rateFps) !== toFrame(previous, rateFps) || explicitTime === null) setExplicitTime(next);
    },
    { active: playing, target, pauseWhenHidden: true },
  );

  return useMemo(
    () => ({
      time,
      frame: toFrame(time, rateFps),
      progress: length > 0 ? time / length : 0,
      playing,
      rate,
      play,
      pause,
      toggle,
      seek,
      step,
      setRate,
    }),
    [time, rateFps, length, playing, rate, play, pause, toggle, seek, step, setRate],
  );
}
