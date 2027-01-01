/**
 * Words: tokens with source offsets, word counts and reading time, for concordances, word
 * swarms, reading-time itineraries and "365 words" pieces. Sentence numbers come from
 * `splitSentences` (./sentences), so a token's `sentence` agrees with the record's sentences.
 *
 *   wordTokens("I build. I teach Next.js.");
 *   // [{ text: "I", from: 0, to: 1, index: 0, sentence: 0 }, { text: "build", … },
 *   //  { text: "I", …, sentence: 1 }, { text: "teach", … }, { text: "Next.js", from: 17, to: 24, … }]
 *   wordCount("Cloud-native AI, 30k+ users");              // 5 ("Cloud", "native", "AI", "30k", "users")
 *   wordCount("Cloud-native AI, 30k+ users", { terms: true }); // 4 ("Cloud-native", "AI", "30k+", "users")
 *   readingTime(wordCount(text));                          // whole seconds at READING_WPM (230)
 *   formatReadingTime(170);                                // "2 min 50 s"
 *
 * Pure module: no React, no DOM, no clock. Safe during render. Import by path:
 * `import { wordTokens } from "@/portfolios/kit/words"` (not in the kit index).
 *
 * Honesty: reading time is a convention (words ÷ words a minute), not a measurement of anyone's
 * reading. Print the rule where it is shown ("at 230 words a minute"), as `READING_WPM_NOTE` does.
 */
import { splitSentences } from "./sentences";

/** Reading pace in words a minute shared by every reading-time figure in the collection. */
export const READING_WPM = 230;

/** The printed rule behind `readingTime`, to show beside any reading-time figure. */
export const READING_WPM_NOTE = `Reading times assume ${READING_WPM} words a minute, a common convention for adult silent reading of plain prose; they are estimates, not measurements.`;

/** One word of `wordTokens`. */
export interface WordToken {
  /** The word as written: `source.slice(from, to) === text`. */
  readonly text: string;
  /** UTF-16 offsets into the source string (end exclusive), ready for `Range.setStart/End` or `slice`. */
  readonly from: number;
  readonly to: number;
  /** Position among the tokens, 0-based. */
  readonly index: number;
  /** Sentence number, 0-based, as `splitSentences` divides the text (see `sentenceRanges`). */
  readonly sentence: number;
}

/** Options of `wordTokens` and `wordCount`. */
export interface WordTokenOptions {
  /**
   * `"auto"` (default): `Intl.Segmenter` word granularity (word-like segments only) where it
   * exists, the `"rule"` tokenizer otherwise. `"rule"`: always the built-in rule, identical in
   * every engine. Both follow the core of Unicode word boundaries (UAX #29), so for English
   * prose they agree; pick `"rule"` when a count or token list is server-rendered and must
   * match every browser to the token (ICU versions differ on emoji, CJK and rare scripts).
   */
  engine?: "auto" | "rule";
  /** Locale for `Intl.Segmenter`. Default "en"; keep it fixed (never the visitor's) so server and client agree. */
  locale?: string;
  /**
   * Keep technical terms whole: words joined by a hyphen ("cloud-native", "end-to-end") become
   * one token, and a run of "+" or "#" right after a word joins it ("30k+", "C++", "C#").
   * Dotted names ("Next.js", "e.g") and numbers ("1,500", "3.5") are one token either way.
   * Default false (plain UAX #29 words).
   */
  terms?: boolean;
}

/** One sentence of `sentenceRanges`: the trimmed text and where it sits in the source. */
export interface SentenceRange {
  readonly text: string;
  readonly from: number;
  readonly to: number;
}

/**
 * Fallback word pattern, the core of UAX #29 as ICU applies it for "en": runs of letters,
 * digits, marks and "_", joined by . ' ’ · between letters ("Node.js", "don't") and by
 * . , ; ' ’ between digits ("3.5", "1,000"). Letters and digits join ("30k", "v2").
 * Unlike ICU it keeps a run of CJK text as one word.
 */
const RULE_WORD = /[\p{L}\p{N}\p{M}_]+(?:(?:(?<=\p{L}\p{M}*)[.'’·](?=\p{L})|(?<=\p{N})[.,;'’](?=\p{N}))[\p{L}\p{N}\p{M}_]+)*/gu;
const TERM_JOINER = /^[-‐‑]$/u;
const TERM_SUFFIX = /^[+#]+/u;

interface Span {
  from: number;
  to: number;
}

function segmenterSpans(text: string, locale: string): Span[] | null {
  if (typeof Intl === "undefined" || typeof Intl.Segmenter !== "function") return null;
  let segmenter: Intl.Segmenter;
  try {
    segmenter = new Intl.Segmenter(locale, { granularity: "word" });
  } catch {
    segmenter = new Intl.Segmenter("en", { granularity: "word" });
  }
  const spans: Span[] = [];
  for (const part of segmenter.segment(text)) {
    if (part.isWordLike) spans.push({ from: part.index, to: part.index + part.segment.length });
  }
  return spans;
}

function ruleSpans(text: string): Span[] {
  return Array.from(text.matchAll(RULE_WORD), (match) => ({ from: match.index, to: match.index + match[0].length }));
}

function joinTerms(text: string, spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const span of spans) {
    const last = out[out.length - 1];
    if (last && TERM_JOINER.test(text.slice(last.to, span.from))) {
      last.to = span.to;
    } else {
      out.push({ ...span });
    }
  }
  for (const span of out) {
    const suffix = TERM_SUFFIX.exec(text.slice(span.to));
    if (suffix) span.to += suffix[0].length;
  }
  return out;
}

/**
 * The sentences of `text` as `splitSentences` divides them, with their offsets in `text`
 * (`text.slice(from, to) === sentence.text`; leading and trailing whitespace excluded).
 * Empty or blank text gives [].
 *
 *   sentenceRanges("I build. I teach.") // [{ text: "I build.", from: 0, to: 8 }, { text: "I teach.", from: 9, to: 17 }]
 */
export function sentenceRanges(text: string): SentenceRange[] {
  const out: SentenceRange[] = [];
  let cursor = 0;
  for (const sentence of splitSentences(text)) {
    const from = text.indexOf(sentence, cursor);
    if (from < 0) continue; // splitSentences returns trimmed slices in order, so this never happens.
    out.push({ text: sentence, from, to: from + sentence.length });
    cursor = from + sentence.length;
  }
  return out;
}

/**
 * The words of `text`, in order, with offsets, a running index and a sentence number.
 * Punctuation, spaces and symbols are not words; numbers are ("2024", "1,500", "30k").
 * See `WordTokenOptions` for the engine (Intl.Segmenter or the deterministic rule) and the
 * `terms` merge. Deterministic for a given engine; empty or non-string input gives [].
 * To count words in a DOM subtree, tokenize its `textContent` (the offsets then map onto its
 * text nodes in tree order, as `textRanges` in ./highlights expects).
 *
 *   wordTokens("Dr. Ada builds agents.").map((t) => t.text) // ["Dr", "Ada", "builds", "agents"]
 *   wordTokens(line, { engine: "rule", terms: true })       // the same on every engine
 */
export function wordTokens(text: string, options: WordTokenOptions = {}): WordToken[] {
  if (typeof text !== "string" || text.length === 0) return [];
  const engine = options.engine ?? "auto";
  let spans = (engine === "auto" ? segmenterSpans(text, options.locale ?? "en") : null) ?? ruleSpans(text);
  if (options.terms) spans = joinTerms(text, spans);

  const sentences = sentenceRanges(text);
  const tokens: WordToken[] = [];
  let sentence = 0;
  spans.forEach((span, index) => {
    // Move on once the token starts after the current sentence's end.
    while (sentence < sentences.length - 1 && span.from >= sentences[sentence].to) sentence += 1;
    tokens.push({ text: text.slice(span.from, span.to), from: span.from, to: span.to, index, sentence });
  });
  return tokens;
}

/**
 * Number of words in `text`, by the same rule as `wordTokens` (same options).
 *
 *   wordCount("Built 3 apps, e.g. Talkn.") // 5
 */
export function wordCount(text: string, options: WordTokenOptions = {}): number {
  return wordTokens(text, options).length;
}

/**
 * Reading time of `words` words at `wpm` words a minute (default `READING_WPM`, 230), in whole
 * seconds (rounded to the nearest second; at least 1 for any positive count). 0, negative or
 * non-finite counts give 0; a non-positive or non-finite `wpm` falls back to `READING_WPM`.
 * Sum the words of several texts first and convert once, so totals and parts agree.
 * A convention, not a measurement: print `READING_WPM_NOTE` (or the rule) beside it.
 *
 *   readingTime(652)     // 170 (2 min 50 s)
 *   readingTime(90, 180) // 30
 */
export function readingTime(words: number, wpm: number = READING_WPM): number {
  if (!Number.isFinite(words) || words <= 0) return 0;
  const pace = Number.isFinite(wpm) && wpm > 0 ? wpm : READING_WPM;
  return Math.max(1, Math.round((words * 60) / pace));
}

/**
 * Whole seconds as a short, locale-free duration: "45 s", "3 min", "2 min 50 s",
 * "1 h 5 min" (seconds are dropped from an hour or more). Non-finite or negative input reads "0 s".
 *
 *   formatReadingTime(readingTime(652)) // "2 min 50 s"
 */
export function formatReadingTime(seconds: number): string {
  const total = Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds) : 0;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return m > 0 ? `${h} h ${m} min` : `${h} h`;
  if (m > 0) return s > 0 ? `${m} min ${s} s` : `${m} min`;
  return `${s} s`;
}
