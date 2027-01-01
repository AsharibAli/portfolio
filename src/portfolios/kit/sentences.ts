/**
 * Sentence rules shared by the record (`splitSentences`, re-exported from ./record) and the
 * caption timings (`wordTimings` in ./timeline), so a summary split into sentences and the
 * same text grouped by `WordTiming.sentence` agree about abbreviations.
 *
 *   splitSentences("I build. I teach, e.g. AI.") // ["I build.", "I teach, e.g. AI."]
 *   isAbbreviation("Dr")                         // true
 *
 * Pure module with no imports: no React, no DOM, no clock. Safe during render.
 */

const ABBREVIATIONS = new Set([
  "e.g", "i.e", "etc", "vs", "mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "no", "inc", "ltd",
  "co", "approx", "dept", "est", "fig", "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep",
  "sept", "oct", "nov", "dec",
]);

/**
 * True when a "." after `word` is an abbreviation's stop, not a sentence end: a listed
 * abbreviation ("e.g", "Dr", "Inc", "etc", month short names; any case, without the final
 * ".") or a single-letter initial ("A"). The rule `splitSentences` uses; `wordTimings`
 * (./timeline) applies it too.
 *
 *   isAbbreviation("e.g") // true;  isAbbreviation("built") // false
 */
export function isAbbreviation(word: string): boolean {
  const lower = word.toLowerCase();
  return ABBREVIATIONS.has(lower) || /^\p{L}$/u.test(lower);
}

/**
 * Splits prose into sentences, deterministically (no `Intl.Segmenter`, whose rules vary by
 * engine): a break follows ".", "!" or "?" (and any closing quote or bracket) when whitespace
 * and then a capital letter, digit or opening quote come next, unless the word before the
 * stop is an abbreviation or initial (`isAbbreviation`: "e.g.", "Dr.", "Inc.", "A."). Each
 * sentence is trimmed; empty input gives []. Text without a break comes back whole.
 *
 *   splitSentences("I build. I teach 1,500+ students.") // ["I build.", "I teach 1,500+ students."]
 */
export function splitSentences(text: string): string[] {
  const out: string[] = [];
  const pattern = /[.!?]+["'”’)\]]*(?=\s+["“‘(]?[\p{Lu}\p{N}])/gu;
  let from = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const before = text.slice(from, match.index);
    const lastWord = /([\p{L}.]+)$/u.exec(before)?.[1] ?? "";
    if (isAbbreviation(lastWord)) continue;
    const end = match.index + match[0].length;
    const sentence = text.slice(from, end).trim();
    if (sentence) out.push(sentence);
    from = end;
  }
  const tail = text.slice(from).trim();
  if (tail) out.push(tail);
  return out;
}
