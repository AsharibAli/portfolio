/**
 * Braille cells as Unicode characters (U+2800–U+28FF): an uncontracted (grade 1) English
 * encoder after Unified English Braille, and dot-column encoders that use the 8-dot cells as
 * pixels (sparklines, tallies, dot runs).
 *
 *   brailleText("Hello, 2024!")   // "⠠⠓⠑⠇⠇⠕⠂⠀⠼⠃⠚⠃⠙⠖"
 *   brailleCells("Ok")            // [{ char: "⠠", dots: [6], role: "capital", from: 0, to: 1, … }, …]
 *   brailleCell([1, 2, 3, 5])     // "⠗" (r)
 *   cellDots("⠗")                 // [1, 2, 3, 5]
 *   dotColumns([[true], [true, true], [], [true, true, true, true]]) // "⣠⢸" two cells, bottom-up
 *   columnBars([0, 1, 2, 4])      // "⢀⣼" heights as dot columns, two columns a cell
 *
 * Honesty and accessibility. This is uncontracted braille: every print letter gets a cell.
 * Most braille readers read contracted (grade 2) braille, so the output is a letter-by-letter
 * rendering, not how a braille book or a refreshable display set to contracted braille would
 * show the text; print `BRAILLE_TEXT_NOTE` wherever the text encoder's output is shown.
 * Dot-column output is a picture made of braille patterns, not braille text: print
 * `BRAILLE_PATTERN_NOTE` and mark it `aria-hidden` (screen readers would read the patterns as
 * letters), with the values in words or a table beside it. Visible braille is decoration for
 * sighted readers, and that holds for the text encoder too: screen readers read each U+28xx
 * cell aloud ("braille pattern dots-1-2-5"), so mark every `brailleText` / `brailleCells`
 * rendering `aria-hidden` with the print text beside it in the DOM, or give it `role="img"`
 * and an `aria-label` naming it ("Uncontracted braille of the heading above"). A blind visitor
 * reads braille through their own display from the print text, never from these cells.
 *
 *   <p>{line}</p>
 *   <p className={s.braille} aria-hidden="true">{brailleText(line)}</p>
 *   <small>{BRAILLE_TEXT_NOTE}</small>
 *
 * Rules covered (Rules of Unified English Braille, 2013/2024): letters; the capital indicator
 * (dot 6), the capitalized-word indicator (6, 6) for a run of two or more capitals and the
 * capitals terminator (6, 3) when lower-case letters follow in the same word; the numeric
 * indicator (3456) with digits a–j, a "." or "," between digits staying in numeric mode; the
 * grade 1 indicator (56) before a lower-case a–j right after a digit; common punctuation and
 * symbols (see `BRAILLE_SYMBOLS`); accents as modifiers before the letter (acute, grave,
 * circumflex, diaeresis, tilde, cedilla). Not covered: contractions, typeforms (bold, italic),
 * capitals passages (each word gets its own indicator, which UEB also allows), Nemeth or
 * mathematical layout, other languages' codes. Characters outside the table become
 * `UNKNOWN_CELL` (dots 1–6, role "unknown"), so every print character still has a cell.
 *
 * Pure module: no React, no DOM, no clock. Safe during render. Import by path:
 * `import { brailleText } from "@/portfolios/kit/braille"` (not in the kit index).
 */

/** The blank cell U+2800 (no dots): a braille space. */
export const BLANK_CELL = "⠀";
/** The full 6-dot cell (dots 1–6) used for characters this table does not cover. */
export const UNKNOWN_CELL = "⠿";

/** Printed note for any uncontracted text output (`brailleText`, `brailleCells`). */
export const BRAILLE_TEXT_NOTE =
  "Uncontracted (grade 1) Unified English Braille, one cell per print letter. Most braille readers read contracted (grade 2) braille, so this shows the letters, not how a braille book would spell the text.";
/** Printed note for dot-column pictures (`dotColumns`, `columnBars`). */
export const BRAILLE_PATTERN_NOTE =
  "The dots are Unicode braille patterns used as pixels, not braille text.";

/**
 * The cell with the given raised dots (1–8; 1–3 down the left column, 4–6 down the right,
 * 7 and 8 under them, left then right). Other numbers are ignored; no dots gives `BLANK_CELL`.
 *
 *   brailleCell([1, 2, 3, 5]) // "⠗"
 */
export function brailleCell(dots: Iterable<number>): string {
  let bits = 0;
  for (const dot of dots) {
    if (Number.isInteger(dot) && dot >= 1 && dot <= 8) bits |= 1 << (dot - 1);
  }
  return String.fromCharCode(0x2800 + bits);
}

/**
 * The raised dots of a braille cell, ascending (1–8). Anything that is not one cell of
 * U+2800–U+28FF gives [].
 *
 *   cellDots("⠗") // [1, 2, 3, 5]
 */
export function cellDots(cell: string): number[] {
  if (cell.length !== 1) return [];
  const bits = cell.charCodeAt(0) - 0x2800;
  if (bits < 0 || bits > 0xff) return [];
  const dots: number[] = [];
  for (let dot = 1; dot <= 8; dot += 1) if (bits & (1 << (dot - 1))) dots.push(dot);
  return dots;
}

/** "dots 1 2 3 5", "dot 6", "no dots": a cell's dots in words, for names and tooltips. */
export function describeDots(cell: string): string {
  const dots = cellDots(cell);
  if (dots.length === 0) return "no dots";
  return `${dots.length === 1 ? "dot" : "dots"} ${dots.join(" ")}`;
}

/* ── Tables ──────────────────────────────────────────────────────────── */

/** Dot patterns as digit strings ("1235" = dots 1, 2, 3, 5), one entry per cell. */
type Pattern = readonly string[];

const cells = (pattern: Pattern) => pattern.map((dots) => brailleCell(Array.from(dots, Number))).join("");

const LETTER_DOTS: Readonly<Record<string, string>> = {
  a: "1", b: "12", c: "14", d: "145", e: "15", f: "124", g: "1245", h: "125", i: "24", j: "245",
  k: "13", l: "123", m: "134", n: "1345", o: "135", p: "1234", q: "12345", r: "1235", s: "234",
  t: "2345", u: "136", v: "1236", w: "2456", x: "1346", y: "13456", z: "1356",
};
const DIGIT_LETTER = "jabcdefghi"; // 0 → j, 1 → a … 9 → i

const CAPITAL = cells(["6"]);
const CAPITAL_WORD = cells(["6", "6"]);
const CAPITALS_TERMINATOR = cells(["6", "3"]);
const NUMERIC = cells(["3456"]);
const GRADE_1 = cells(["56"]);

/**
 * Punctuation and symbols of the text encoder, print character → braille, from the UEB
 * symbol lists. Quotes: “ and ” are the double quotes (236 / 356); a straight " takes the
 * opening or closing form from its neighbours; ‘ is the opening single quote (6, 236); ’ and '
 * are the apostrophe (3) between letters and otherwise ’ closes a single quote (6, 356).
 */
export const BRAILLE_SYMBOLS: Readonly<Record<string, string>> = Object.freeze({
  ",": cells(["2"]),
  ".": cells(["256"]),
  ";": cells(["23"]),
  ":": cells(["25"]),
  "!": cells(["235"]),
  "?": cells(["236"]),
  "'": cells(["3"]),
  "-": cells(["36"]),
  "‐": cells(["36"]),
  "‑": cells(["36"]),
  "–": cells(["6", "36"]),
  "—": cells(["5", "6", "36"]),
  "…": cells(["256", "256", "256"]),
  "“": cells(["236"]),
  "”": cells(["356"]),
  "‘": cells(["6", "236"]),
  "(": cells(["5", "126"]),
  ")": cells(["5", "345"]),
  "[": cells(["46", "126"]),
  "]": cells(["46", "345"]),
  "{": cells(["456", "126"]),
  "}": cells(["456", "345"]),
  "/": cells(["456", "34"]),
  "\\": cells(["456", "16"]),
  "@": cells(["4", "1"]),
  "&": cells(["4", "12346"]),
  "#": cells(["456", "1456"]),
  "%": cells(["46", "356"]),
  "*": cells(["5", "35"]),
  "+": cells(["5", "235"]),
  "=": cells(["5", "2356"]),
  "<": cells(["4", "126"]),
  ">": cells(["4", "345"]),
  $: cells(["4", "234"]),
  "€": cells(["4", "15"]),
  "£": cells(["4", "123"]),
  _: cells(["46", "36"]),
  "~": cells(["4", "35"]),
  "|": cells(["456", "1256"]),
  "•": cells(["456", "256"]),
  "°": cells(["45", "245"]),
  "©": cells(["45", "14"]),
});

const OPEN_DOUBLE = cells(["236"]);
const CLOSE_DOUBLE = cells(["356"]);
const APOSTROPHE = cells(["3"]);
const CLOSE_SINGLE = cells(["6", "356"]);

/** Accent modifiers (combining mark → braille), written before the letter they sit on. */
const ACCENTS: Readonly<Record<string, string>> = {
  "́": cells(["45", "34"]), // acute
  "̀": cells(["45", "16"]), // grave
  "̂": cells(["45", "146"]), // circumflex
  "̈": cells(["45", "25"]), // diaeresis
  "̃": cells(["45", "12456"]), // tilde
  "̧": cells(["45", "12346"]), // cedilla
};

/* ── Text encoder ────────────────────────────────────────────────────── */

/** What a cell of `brailleCells` stands for. */
export type BrailleRole =
  | "letter"
  | "digit"
  | "capital" // capital indicator, capitalized-word indicator or capitals terminator
  | "numeric" // numeric indicator
  | "grade1" // grade 1 indicator (a–j after a digit)
  | "accent"
  | "punctuation"
  | "space"
  | "newline"
  | "unknown";

/** One cell of `brailleCells`, mapped back to the print text. */
export interface BrailleCellInfo {
  /** The cell (one U+2800–U+28FF character), or "\n" for a line break (role "newline"). */
  readonly char: string;
  /** Its raised dots, ascending (`cellDots(char)`). */
  readonly dots: readonly number[];
  readonly role: BrailleRole;
  /** The print character(s) this cell belongs to: `text.slice(from, to)` (UTF-16 offsets). */
  readonly from: number;
  readonly to: number;
  /**
   * A short name for tooltips and labels: the letter ("r"), digit ("2"), symbol name or
   * indicator ("capital", "number", "grade 1", "space", "acute accent").
   */
  readonly label: string;
}

const isUpper = (ch: string) => ch !== ch.toLowerCase() && ch === ch.toUpperCase();
const SPACE = /^[ \t  -   　]$/u;

interface Unit {
  base: string; // the base character, NFD (an ASCII letter, digit, symbol, space…)
  marks: string[]; // combining marks after it
  from: number;
  to: number;
}

/** Splits `text` into base characters with their combining marks, keeping source offsets. */
function units(text: string): Unit[] {
  const out: Unit[] = [];
  let offset = 0;
  for (const ch of text) {
    const from = offset;
    offset += ch.length;
    const decomposed = ch.normalize("NFD");
    const [base, ...marks] = Array.from(decomposed);
    if (/^\p{M}$/u.test(base) && out.length > 0) {
      // A combining mark written separately: attach it to the previous character.
      const last = out[out.length - 1];
      last.marks.push(base, ...marks);
      last.to = offset;
      continue;
    }
    out.push({ base, marks, from, to: offset });
  }
  return out;
}

const SYMBOL_NAMES: Readonly<Record<string, string>> = {
  ",": "comma", ".": "full stop", ";": "semicolon", ":": "colon", "!": "exclamation mark",
  "?": "question mark", "'": "apostrophe", "’": "apostrophe", "-": "hyphen", "‐": "hyphen",
  "‑": "hyphen", "–": "dash", "—": "long dash", "…": "ellipsis", "“": "opening quote",
  "”": "closing quote", '"': "quote", "‘": "opening single quote", "(": "opening parenthesis",
  ")": "closing parenthesis", "[": "opening bracket", "]": "closing bracket", "{": "opening brace",
  "}": "closing brace", "/": "slash", "\\": "backslash", "@": "at sign", "&": "ampersand",
  "#": "number sign", "%": "percent", "*": "asterisk", "+": "plus", "=": "equals",
  "<": "less than", ">": "greater than", $: "dollar", "€": "euro", "£": "pound", _: "underscore",
  "~": "tilde", "|": "vertical bar", "•": "bullet", "°": "degree", "©": "copyright",
};
const ACCENT_NAMES: Readonly<Record<string, string>> = {
  "́": "acute accent", "̀": "grave accent", "̂": "circumflex",
  "̈": "diaeresis", "̃": "tilde", "̧": "cedilla",
};

/**
 * Encodes `text` as uncontracted (grade 1) Unified English Braille, one entry per cell, each
 * mapped back to the print character it comes from (`from`/`to`) with its dots, role and a
 * label for tooltips ("r", "capital", "number"). Spaces become `BLANK_CELL`, line breaks stay
 * "\n" (role "newline"); characters outside the table become `UNKNOWN_CELL` (role "unknown").
 * Deterministic. See the module header for the rules covered and for `BRAILLE_TEXT_NOTE`.
 * Rendered cells are `aria-hidden` (a cell-by-cell tooltip view too); the print text stays in
 * the DOM beside them.
 *
 *   brailleCells("Hi 2b").map((c) => c.char).join("") // "⠠⠓⠊⠀⠼⠃⠰⠃"
 */
export function brailleCells(text: string): BrailleCellInfo[] {
  if (typeof text !== "string" || text.length === 0) return [];
  const list = units(text);
  const out: BrailleCellInfo[] = [];
  const push = (chars: string, role: BrailleRole, from: number, to: number, label: string) => {
    for (const char of chars) out.push({ char, dots: cellDots(char), role, from, to, label });
  };
  const letterOf = (unit: Unit | undefined) => {
    if (!unit) return null;
    const lower = unit.base.toLowerCase();
    return LETTER_DOTS[lower] !== undefined ? lower : null;
  };
  const isLetterUnit = (unit: Unit | undefined) => letterOf(unit) !== null;
  const isDigitUnit = (unit: Unit | undefined) => !!unit && /^[0-9]$/.test(unit.base);

  let numeric = false; // inside a number (numeric mode)
  let capsWord = false; // inside a capitalized-word run
  for (let i = 0; i < list.length; i += 1) {
    const unit = list[i];
    const { base, from, to } = unit;
    const prev = list[i - 1];
    const next = list[i + 1];

    if (isDigitUnit(unit)) {
      capsWord = false;
      if (!numeric) push(NUMERIC, "numeric", from, to, "number");
      numeric = true;
      const letter = DIGIT_LETTER[Number(base)];
      push(cells([LETTER_DOTS[letter]]), "digit", from, to, base);
      continue;
    }
    // "." and "," between digits keep numeric mode (decimal point, digit group separator).
    if (numeric && (base === "." || base === ",") && isDigitUnit(next)) {
      push(BRAILLE_SYMBOLS[base], "punctuation", from, to, base === "." ? "decimal point" : "comma");
      continue;
    }

    const letter = letterOf(unit);
    if (letter) {
      const upper = isUpper(base);
      if (upper) {
        if (!capsWord) {
          // A run of two or more capitals in this letter sequence takes the word indicator.
          let run = 0;
          for (let j = i; j < list.length && isLetterUnit(list[j]) && isUpper(list[j].base); j += 1) run += 1;
          if (run >= 2) {
            push(CAPITAL_WORD, "capital", from, to, "capital word");
            capsWord = true;
          } else {
            push(CAPITAL, "capital", from, to, "capital");
          }
        }
      } else {
        if (capsWord) {
          push(CAPITALS_TERMINATOR, "capital", from, to, "capitals terminator");
          capsWord = false;
        }
        // A lower-case a–j right after a digit would read as a digit.
        if (numeric && "abcdefghij".includes(letter)) push(GRADE_1, "grade1", from, to, "grade 1");
      }
      numeric = false;
      for (const mark of unit.marks) {
        const accent = ACCENTS[mark];
        if (accent) push(accent, "accent", from, to, ACCENT_NAMES[mark] ?? "accent");
      }
      push(cells([LETTER_DOTS[letter]]), "letter", from, to, letter);
      continue;
    }

    // Anything else ends numeric mode and a capitalized-word run.
    numeric = false;
    capsWord = false;
    if (base === "\n" || base === "\r") {
      if (base === "\r" && next?.base === "\n") continue; // CRLF: one break
      push("\n", "newline", from, to, "line break");
      continue;
    }
    if (SPACE.test(base)) {
      push(BLANK_CELL, "space", from, to, "space");
      continue;
    }
    if (base === '"') {
      const opening = !prev || SPACE.test(prev.base) || prev.base === "\n" || "([{".includes(prev.base);
      push(opening ? OPEN_DOUBLE : CLOSE_DOUBLE, "punctuation", from, to, opening ? "opening quote" : "closing quote");
      continue;
    }
    if (base === "’" || base === "'") {
      const between = isLetterUnit(prev) && isLetterUnit(next);
      if (base === "'" || between) {
        push(APOSTROPHE, "punctuation", from, to, "apostrophe");
      } else {
        push(CLOSE_SINGLE, "punctuation", from, to, "closing single quote");
      }
      continue;
    }
    const symbol = BRAILLE_SYMBOLS[base];
    if (symbol) {
      push(symbol, "punctuation", from, to, SYMBOL_NAMES[base] ?? base);
      continue;
    }
    push(UNKNOWN_CELL, "unknown", from, to, base);
  }
  return out;
}

/**
 * `text` as uncontracted (grade 1) braille: `brailleCells(text)` joined. Spaces are
 * `BLANK_CELL`, line breaks stay "\n". Print `BRAILLE_TEXT_NOTE` with it, and render it
 * `aria-hidden` beside the print text (or `role="img"` with an `aria-label` naming it as a
 * braille rendering of that text): screen readers would otherwise read every cell aloud.
 *
 *   brailleText("UEB 3.5") // "⠠⠠⠥⠑⠃⠀⠼⠉⠲⠑"
 */
export function brailleText(text: string): string {
  return brailleCells(text)
    .map((cell) => cell.char)
    .join("");
}

/* ── Dot columns (patterns as pixels) ────────────────────────────────── */

/** Dots of a column, bottom first: 8-dot cells use four rows, 6-dot cells three. */
const COLUMN_DOTS: Readonly<Record<3 | 4, readonly [readonly number[], readonly number[]]>> = {
  4: [
    [7, 3, 2, 1],
    [8, 6, 5, 4],
  ],
  3: [
    [3, 2, 1],
    [6, 5, 4],
  ],
};

/** Options of `dotColumns` and `columnBars`. */
export interface DotColumnOptions {
  /** Dot rows per cell: 4 (8-dot cells, default) or 3 (6-dot cells, dots 1–6 only). */
  rows?: 3 | 4;
}

/**
 * Packs dot columns into cells, two columns a cell (left, then right), left to right. Each
 * column lists its dots bottom first (`true` = raised); entries past `rows` are ignored. An odd
 * count leaves the last cell's right column blank; [] gives "". Bottom-first bits for 8-dot
 * cells: left column 0x40, 0x04, 0x02, 0x01, right column 0x80, 0x20, 0x10, 0x08.
 * The output is a picture, not braille text: `aria-hidden`, with `BRAILLE_PATTERN_NOTE`.
 *
 *   dotColumns([[true], [true, true]]) // "⣠" (dot 7 left; dots 8 and 6 right)
 */
export function dotColumns(columns: readonly (readonly boolean[])[], options: DotColumnOptions = {}): string {
  const rows = options.rows === 3 ? 3 : 4;
  const [left, right] = COLUMN_DOTS[rows];
  let out = "";
  for (let i = 0; i < columns.length; i += 2) {
    const dots: number[] = [];
    columns[i].forEach((on, row) => {
      if (on && row < rows) dots.push(left[row]);
    });
    (columns[i + 1] ?? []).forEach((on, row) => {
      if (on && row < rows) dots.push(right[row]);
    });
    out += brailleCell(dots);
  }
  return out;
}

/** Options of `columnBars`. */
export interface ColumnBarOptions extends DotColumnOptions {
  /** The value drawn as a full column. Default: the largest value (at least 1). */
  max?: number;
  /**
   * Keep every positive value visible with at least one dot (default true), so a small count
   * never reads as zero. With false, heights are plain `round(value / max × rows)`.
   */
  keepNonZero?: boolean;
}

/**
 * Values as bar heights, one dot column per value, bottom-up, two columns a cell: a braille
 * sparkline. Height = `round(value / max × rows)`, clamped to 0…rows; positive values keep at
 * least one dot unless `keepNonZero: false`; 0, negative and non-finite values are empty
 * columns. A height is a rounded picture of the value: give the exact values in words or a
 * table beside it, and print `BRAILLE_PATTERN_NOTE`.
 *
 *   columnBars([0, 1, 2, 4])          // "⢀⣼" heights 0, 1, 2, 4 (max 4)
 *   columnBars([3, 5], { max: 5 })    // heights 2 and 4
 */
export function columnBars(values: readonly number[], options: ColumnBarOptions = {}): string {
  const rows = options.rows === 3 ? 3 : 4;
  const finite = values.filter((value) => Number.isFinite(value));
  const max = options.max !== undefined && Number.isFinite(options.max) && options.max > 0
    ? options.max
    : Math.max(1, ...finite);
  const keep = options.keepNonZero ?? true;
  const columns = values.map((value) => {
    let height = Number.isFinite(value) && value > 0 ? Math.round((value / max) * rows) : 0;
    if (keep && Number.isFinite(value) && value > 0) height = Math.max(1, height);
    height = Math.min(rows, Math.max(0, height));
    return Array.from({ length: rows }, (_, row) => row < height);
  });
  return dotColumns(columns, { rows });
}
