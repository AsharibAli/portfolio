/**
 * Whose voice a line of the record is in, so a piece can quote the person's own first-person
 * words as theirs (a balloon, an interview answer, "in their words") and set everything else
 * as the record speaking, verbatim either way.
 *
 *   const lines = voicedLines(profile);
 *   lines.filter((l) => l.voice === "first-person");   // about, summary sentences, role descriptions…
 *   isFirstPerson("I've worked as a Founder & CTO");    // true
 *   isFirstPerson("Built JAMIAT website and dashboard"); // false: subjectless, the record's voice
 *
 * The rule (printed as `VOICE_RULE`): every line in resume-data.json was written by its owner,
 * so any line may be quoted verbatim as "the record". A line is in the person's own,
 * first-person voice only when it is prose (the about line, a summary sentence, a role, project
 * or highlight description, a role bullet, an achievement title) and contains a first-person
 * singular word: "I", "I'm", "I've", "I'd", "I'll", "me", "my", "mine" or "myself", as a whole
 * word ("I" in capitals only, apostrophes straight or curly). Prose without one is subjectless
 * or third person ("Built JAMIAT website…", "A quiz app for…") and stays in the record's voice:
 * never put it in the person's mouth or add an "I". Names, titles, companies, schools, badges,
 * skills, tags, handles, link labels, emails and dates are labels, never speech.
 *
 * Detection is lexical, not grammatical: a capital "I" used as a Roman numeral ("Part I") would
 * read as first person, and reported speech would too. The data has neither today; the kit
 * tests list every first-person line for review.
 *
 * Pure module: no React, no DOM, no clock. Built on `recordLines` (./record), so ids, order and
 * the `personal`/`sensitive` flags are the same; cached per profile and frozen.
 */
import type { Profile } from "./profile";
import { recordLines, type RecordLine, type RecordLineField } from "./record";

/** "first-person": the person's own words; "record": prose in the record's voice; "label": not prose. */
export type Voice = "first-person" | "record" | "label";

/** The voice rule in one paragraph, for a page's Help, legend or colophon. Use it verbatim. */
export const VOICE_RULE =
  "Only lines the record writes in the first person (with I, me or my) are set as the person speaking; " +
  "every other line is quoted as the record, word for word, and nothing is reworded or put in anyone's mouth.";

/** The first-person singular words the rule looks for (frozen; matched as whole words). */
export const FIRST_PERSON_WORDS: readonly string[] = Object.freeze([
  "I",
  "I'm",
  "I've",
  "I'd",
  "I'll",
  "me",
  "my",
  "mine",
  "myself",
]);

// "I" and its contractions in capitals only; me/my/mine/myself in any case. A word may not
// continue with a letter, digit, hyphen or apostrophe-letter ("I-9", "my-app" are not pronouns).
const FIRST_PERSON = /(?<![\p{L}\p{N}_'’-])(?:I(?:['’](?:m|ve|d|ll))?|[Mm][Ee]|[Mm][Yy]|[Mm][Ii][Nn][Ee]|[Mm][Yy][Ss][Ee][Ll][Ff])(?![\p{L}\p{N}_-]|['’]\p{L})/gu;

/**
 * The first-person words in `text`, in order, exactly as written ("I've", "my"); [] when none.
 * Pure.
 *
 *   firstPersonWords("I am teaching Agentic AI to my students") // ["I", "my"]
 */
export function firstPersonWords(text: string): string[] {
  return [...text.matchAll(FIRST_PERSON)].map((match) => match[0]);
}

/**
 * True when `text` holds a first-person singular word (`FIRST_PERSON_WORDS`, whole words).
 * Says nothing about whether the text is prose: use `voiceOf` for a record line. Pure.
 */
export function isFirstPerson(text: string): boolean {
  return firstPersonWords(text).length > 0;
}

const PROSE_FIELDS: ReadonlySet<RecordLineField> = new Set<RecordLineField>(["about", "sentence", "description", "bullet"]);

/**
 * True when a record line is prose under the rule: about, summary sentences, descriptions
 * (role, project, highlight), bullets, and achievement titles (which read as statements:
 * "NED University Invited me to speak on Web3"). Every other field is a label. Pure.
 */
export function isProseLine(line: Pick<RecordLine, "field" | "section">): boolean {
  return PROSE_FIELDS.has(line.field) || (line.field === "title" && line.section === "achievements");
}

/**
 * The voice of one record line: "label" unless `isProseLine`, then "first-person" when it holds
 * a first-person word, else "record". Pure.
 *
 *   voiceOf(line) === "first-person" ? <Balloon>{line.text}</Balloon> : <Quote cite={line.source}>{line.text}</Quote>
 */
export function voiceOf(line: Pick<RecordLine, "field" | "section" | "text">): Voice {
  if (!isProseLine(line)) return "label";
  return isFirstPerson(line.text) ? "first-person" : "record";
}

/** A `recordLines` line with its voice (see `voicedLines`). */
export interface VoicedLine extends RecordLine {
  readonly voice: Voice;
  /** The first-person words found, as written ("I've", "my"); empty unless `voice` is "first-person". */
  readonly firstPerson: readonly string[];
  /**
   * The line sits in a field the record gives the person to describe themself: the about line,
   * a summary sentence or a role description. Independent of `voice` (a self-description
   * written without "I" is still "record" voice).
   */
  readonly selfDescription: boolean;
}

const cache = new WeakMap<Profile, readonly VoicedLine[]>();

/**
 * Every `recordLines` line (same ids, order and flags) with its `voice`, the first-person words
 * that decided it and whether it is a self-description. Personal highlight lines keep
 * `personal`/`sensitive` and still belong in one plain personal list, whatever their voice.
 * Deterministic; cached per profile object and frozen, so it is safe in render.
 *
 *   const spoken = voicedLines(profile).filter((l) => l.voice === "first-person" && !l.personal);
 *   const answer = voicedLines(profile).find((l) => l.id === `work/${key}/description`);
 */
export function voicedLines(profile: Profile): readonly VoicedLine[] {
  const cached = cache.get(profile);
  if (cached) return cached;
  const result = Object.freeze(
    recordLines(profile).map<VoicedLine>((line) => {
      const prose = isProseLine(line);
      const words = prose ? firstPersonWords(line.text) : [];
      return Object.freeze({
        ...line,
        voice: !prose ? "label" : words.length ? "first-person" : "record",
        firstPerson: Object.freeze(words),
        selfDescription:
          line.field === "about" || line.field === "sentence" || (line.section === "work" && line.field === "description"),
      });
    }),
  );
  cache.set(profile, result);
  return result;
}

/**
 * The lines a piece may set as the person speaking: `voicedLines` with voice "first-person",
 * minus personal highlight lines, in record order. Quote each whole and verbatim, with
 * `line.source` as its attribution. Filters the cached `voicedLines` (a new array per call).
 *
 *   firstPersonLines(profile).map((l) => <blockquote key={l.id}>{l.text}<cite>{l.source}</cite></blockquote>)
 */
export function firstPersonLines(profile: Profile): readonly VoicedLine[] {
  return voicedLines(profile).filter((line) => line.voice === "first-person" && !line.personal);
}
