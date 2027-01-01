/**
 * Lead verbs of résumé lines, from one reviewed lexicon instead of a guess per portfolio.
 *
 *   leadVerb("Built JAMIAT website and dashboard")       // { word: "Built", lemma: "build", form: "past", start: 0 }
 *   leadVerb("Building the first AI OS…")                 // { word: "Building", lemma: "build", form: "progressive", … }
 *   leadVerb("150k+ visitors and distributed $50k+…")     // null: a verbless line
 *   verbOf("taught")                                      // { lemma: "teach", form: "past" }
 *
 * Honesty bar: a `null` means "this line has no lead verb we can vouch for", never "guess
 * one". Portfolios show such lines as statements (a held card, a plain pose), and they must
 * never invent a verb, a gesture or a sentence for them. Words outside `VERB_LEXICON` are
 * never verbs here; add them to the table (reviewed, with every form) instead of matching
 * suffixes like "-ed" in a portfolio.
 *
 * Pure module: no React, no DOM, no clock. Same input → same output on server and client,
 * so these are safe during render.
 */

/** Which inflection of the lemma the word is. A past participle ("Backed by…") reads "past". */
export type VerbForm = "past" | "present" | "progressive" | "base";

/** One reviewed lexicon entry: the lemma and every spelling of each form (lower case). */
export interface VerbEntry {
  /** Dictionary form, US spelling: "build", "organize", "co-found". */
  readonly lemma: string;
  /** Bare forms: ["organize", "organise"]. */
  readonly base: readonly string[];
  /** Simple past and past participle: ["built"], ["wrote", "written"]. */
  readonly past: readonly string[];
  /** Third-person singular present: ["builds"]. */
  readonly present: readonly string[];
  /** The -ing form: ["building"]. Includes gerunds ("Teaching 1,500 students"). */
  readonly progressive: readonly string[];
}

/** What `leadVerb` found at the start of a line. */
export interface LeadVerb {
  /** The word exactly as written in the text, e.g. "Built" (use it to highlight). */
  word: string;
  /** The lexicon lemma, e.g. "build". */
  lemma: string;
  form: VerbForm;
  /** UTF-16 offset of `word` in the text (after any leading punctuation or emoji). */
  start: number;
}

/*
 * The table: one verb per line, "base past present progressive [participle]". A column may
 * hold spelling variants separated by "/" (US first: "organize/organise"). Regular forms
 * were generated, then every line was read by hand (doubling: planned, shipped, debugged,
 * bootstrapped; British -ise variants; irregulars such as built, taught, led, won, grew).
 * A word belongs to the first entry and form that lists it: "found" is the past of "find"
 * (listed first), so the bare verb "found" is not matched, while "founded" is; and a word
 * that is both base and past ("set", "cut", "read", "run", "broadcast", "forecast") reads "base".
 */
const TABLE = `
accelerate accelerated accelerates accelerating
accomplish accomplished accomplishes accomplishing
achieve achieved achieves achieving
acquire acquired acquires acquiring
adapt adapted adapts adapting
address addressed addresses addressing
administer administered administers administering
advance advanced advances advancing
advise advised advises advising
advocate advocated advocates advocating
align aligned aligns aligning
allocate allocated allocates allocating
amplify amplified amplifies amplifying
analyze/analyse analyzed/analysed analyzes/analyses analyzing/analysing
answer answered answers answering
apply applied applies applying
appoint appointed appoints appointing
architect architected architects architecting
arrange arranged arranges arranging
assemble assembled assembles assembling
assess assessed assesses assessing
assign assigned assigns assigning
assist assisted assists assisting
attain attained attains attaining
attend attended attends attending
attract attracted attracts attracting
audit audited audits auditing
augment augmented augments augmenting
author authored authors authoring
automate automated automates automating
award awarded awards awarding
back backed backs backing
balance balanced balances balancing
become became becomes becoming become
begin began begins beginning begun
benchmark benchmarked benchmarks benchmarking
boost boosted boosts boosting
bootstrap bootstrapped bootstraps bootstrapping
brainstorm brainstormed brainstorms brainstorming
brand branded brands branding
bridge bridged bridges bridging
bring brought brings bringing
broadcast broadcast/broadcasted broadcasts broadcasting
budget budgeted budgets budgeting
build built builds building
calculate calculated calculates calculating
capture captured captures capturing
centralize/centralise centralized/centralised centralizes/centralises centralizing/centralising
chair chaired chairs chairing
champion championed champions championing
chart charted charts charting
choose chose chooses choosing chosen
clarify clarified clarifies clarifying
co-author co-authored co-authors co-authoring
co-create co-created co-creates co-creating
co-design co-designed co-designs co-designing
co-found co-founded co-founds co-founding
co-host co-hosted co-hosts co-hosting
co-lead co-led co-leads co-leading
co-organize/co-organise co-organized/co-organised co-organizes/co-organises co-organizing/co-organising
co-teach co-taught co-teaches co-teaching
co-write co-wrote co-writes co-writing co-written
coach coached coaches coaching
code coded codes coding
collaborate collaborated collaborates collaborating
collect collected collects collecting
combine combined combines combining
commission commissioned commissions commissioning
communicate communicated communicates communicating
compete competed competes competing
compile compiled compiles compiling
complete completed completes completing
compose composed composes composing
compute computed computes computing
conceive conceived conceives conceiving
conceptualize/conceptualise conceptualized/conceptualised conceptualizes/conceptualises conceptualizing/conceptualising
conduct conducted conducts conducting
configure configured configures configuring
connect connected connects connecting
consolidate consolidated consolidates consolidating
construct constructed constructs constructing
consult consulted consults consulting
containerize/containerise containerized/containerised containerizes/containerises containerizing/containerising
contribute contributed contributes contributing
control controlled controls controlling
convert converted converts converting
coordinate coordinated coordinates coordinating
correct corrected corrects correcting
craft crafted crafts crafting
create created creates creating
cultivate cultivated cultivates cultivating
curate curated curates curating
customize/customise customized/customised customizes/customises customizing/customising
cut cut cuts cutting
debug debugged debugs debugging
decrease decreased decreases decreasing
define defined defines defining
delegate delegated delegates delegating
deliver delivered delivers delivering
demonstrate demonstrated demonstrates demonstrating
deploy deployed deploys deploying
design designed designs designing
detect detected detects detecting
develop developed develops developing
devise devised devises devising
diagnose diagnosed diagnoses diagnosing
digitize/digitise digitized/digitised digitizes/digitises digitizing/digitising
direct directed directs directing
discover discovered discovers discovering
distribute distributed distributes distributing
document documented documents documenting
double doubled doubles doubling
draft drafted drafts drafting
draw drew draws drawing drawn
drive drove drives driving driven
earn earned earns earning
edit edited edits editing
educate educated educates educating
elevate elevated elevates elevating
eliminate eliminated eliminates eliminating
embed embedded embeds embedding
empower empowered empowers empowering
enable enabled enables enabling
encourage encouraged encourages encouraging
engage engaged engages engaging
engineer engineered engineers engineering
enhance enhanced enhances enhancing
enroll/enrol enrolled enrolls/enrols enrolling
ensure ensured ensures ensuring
establish established establishes establishing
evaluate evaluated evaluates evaluating
examine examined examines examining
exceed exceeded exceeds exceeding
execute executed executes executing
expand expanded expands expanding
experiment experimented experiments experimenting
explain explained explains explaining
explore explored explores exploring
extend extended extends extending
extract extracted extracts extracting
facilitate facilitated facilitates facilitating
feature featured features featuring
finalize/finalise finalized/finalised finalizes/finalises finalizing/finalising
find found finds finding
fine-tune fine-tuned fine-tunes fine-tuning
finish finished finishes finishing
fix fixed fixes fixing
forecast forecast/forecasted forecasts forecasting
formalize/formalise formalized/formalised formalizes/formalises formalizing/formalising
formulate formulated formulates formulating
foster fostered fosters fostering
found founded founds founding
fund funded funds funding
fundraise fundraised fundraises fundraising
gain gained gains gaining
gather gathered gathers gathering
generate generated generates generating
give gave gives giving given
govern governed governs governing
graduate graduated graduates graduating
grow grew grows growing grown
guide guided guides guiding
handle handled handles handling
harden hardened hardens hardening
help helped helps helping
hire hired hires hiring
hold held holds holding
host hosted hosts hosting
identify identified identifies identifying
illustrate illustrated illustrates illustrating
implement implemented implements implementing
improve improved improves improving
increase increased increases increasing
incubate incubated incubates incubating
influence influenced influences influencing
initiate initiated initiates initiating
innovate innovated innovates innovating
inspect inspected inspects inspecting
inspire inspired inspires inspiring
install installed installs installing
instruct instructed instructs instructing
integrate integrated integrates integrating
interview interviewed interviews interviewing
introduce introduced introduces introducing
invent invented invents inventing
invest invested invests investing
investigate investigated investigates investigating
invite invited invites inviting
join joined joins joining
judge judged judges judging
launch launched launches launching
lead led leads leading
learn learned/learnt learns learning
lecture lectured lectures lecturing
leverage leveraged leverages leveraging
license licensed licenses licensing
localize/localise localized/localised localizes/localises localizing/localising
maintain maintained maintains maintaining
make made makes making
manage managed manages managing
map mapped maps mapping
market marketed markets marketing
master mastered masters mastering
maximize/maximise maximized/maximised maximizes/maximises maximizing/maximising
measure measured measures measuring
meet met meets meeting
mentor mentored mentors mentoring
merge merged merges merging
migrate migrated migrates migrating
minimize/minimise minimized/minimised minimizes/minimises minimizing/minimising
mobilize/mobilise mobilized/mobilised mobilizes/mobilises mobilizing/mobilising
model modeled/modelled models modeling/modelling
moderate moderated moderates moderating
modernize/modernise modernized/modernised modernizes/modernises modernizing/modernising
monitor monitored monitors monitoring
motivate motivated motivates motivating
navigate navigated navigates navigating
negotiate negotiated negotiates negotiating
nominate nominated nominates nominating
nurture nurtured nurtures nurturing
obtain obtained obtains obtaining
onboard onboarded onboards onboarding
open opened opens opening
operate operated operates operating
optimize/optimise optimized/optimised optimizes/optimises optimizing/optimising
orchestrate orchestrated orchestrates orchestrating
organize/organise organized/organised organizes/organises organizing/organising
outperform outperformed outperforms outperforming
overhaul overhauled overhauls overhauling
oversee oversaw oversees overseeing overseen
own owned owns owning
participate participated participates participating
partner partnered partners partnering
perform performed performs performing
pilot piloted pilots piloting
pioneer pioneered pioneers pioneering
pitch pitched pitches pitching
plan planned plans planning
practice/practise practiced/practised practices/practises practicing/practising
prepare prepared prepares preparing
present presented presents presenting
prioritize/prioritise prioritized/prioritised prioritizes/prioritises prioritizing/prioritising
produce produced produces producing
program programmed programs programming
promote promoted promotes promoting
propose proposed proposes proposing
prototype prototyped prototypes prototyping
provide provided provides providing
publish published publishes publishing
qualify qualified qualifies qualifying
raise raised raises raising
reach reached reaches reaching
read read reads reading
rebuild rebuilt rebuilds rebuilding
receive received receives receiving
recognize/recognise recognized/recognised recognizes/recognises recognizing/recognising
recommend recommended recommends recommending
record recorded records recording
recruit recruited recruits recruiting
redesign redesigned redesigns redesigning
reduce reduced reduces reducing
refactor refactored refactors refactoring
refine refined refines refining
release released releases releasing
render rendered renders rendering
reorganize/reorganise reorganized/reorganised reorganizes/reorganises reorganizing/reorganising
report reported reports reporting
represent represented represents representing
research researched researches researching
resolve resolved resolves resolving
restructure restructured restructures restructuring
retain retained retains retaining
revamp revamped revamps revamping
review reviewed reviews reviewing
revitalize/revitalise revitalized/revitalised revitalizes/revitalises revitalizing/revitalising
rewrite rewrote rewrites rewriting rewritten
run ran runs running run
save saved saves saving
scale scaled scales scaling
schedule scheduled schedules scheduling
secure secured secures securing
seek sought seeks seeking
select selected selects selecting
sell sold sells selling
serve served serves serving
set set sets setting
ship shipped ships shipping
show showed shows showing shown
showcase showcased showcases showcasing
simplify simplified simplifies simplifying
solve solved solves solving
source sourced sources sourcing
speak spoke speaks speaking spoken
spearhead spearheaded spearheads spearheading
specialize/specialise specialized/specialised specializes/specialises specializing/specialising
spin spun spins spinning
sponsor sponsored sponsors sponsoring
standardize/standardise standardized/standardised standardizes/standardises standardizing/standardising
start started starts starting
steer steered steers steering
streamline streamlined streamlines streamlining
strengthen strengthened strengthens strengthening
structure structured structures structuring
study studied studies studying
submit submitted submits submitting
summarize/summarise summarized/summarised summarizes/summarises summarizing/summarising
supervise supervised supervises supervising
support supported supports supporting
surpass surpassed surpasses surpassing
survey surveyed surveys surveying
sustain sustained sustains sustaining
synthesize/synthesise synthesized/synthesised synthesizes/synthesises synthesizing/synthesising
tailor tailored tailors tailoring
teach taught teaches teaching
test tested tests testing
track tracked tracks tracking
train trained trains training
transform transformed transforms transforming
translate translated translates translating
triple tripled triples tripling
troubleshoot troubleshot/troubleshooted troubleshoots troubleshooting
tutor tutored tutors tutoring
undertake undertook undertakes undertaking undertaken
unify unified unifies unifying
update updated updates updating
upgrade upgraded upgrades upgrading
use used uses using
utilize/utilise utilized/utilised utilizes/utilises utilizing/utilising
validate validated validates validating
verify verified verifies verifying
visualize/visualise visualized/visualised visualizes/visualises visualizing/visualising
volunteer volunteered volunteers volunteering
win won wins winning
work worked works working
write wrote writes writing written
`;

function parseTable(table: string): VerbEntry[] {
  return table
    .trim()
    .split("\n")
    .map((line) => {
      const [base = "", past = "", present = "", progressive = "", participle] = line.trim().split(/\s+/);
      const split = (column: string) => column.split("/").filter(Boolean);
      const bases = split(base);
      return Object.freeze({
        lemma: bases[0] ?? "",
        base: Object.freeze(bases),
        past: Object.freeze([...split(past), ...(participle ? split(participle) : [])]),
        present: Object.freeze(split(present)),
        progressive: Object.freeze(split(progressive)),
      });
    });
}

/**
 * The reviewed résumé-verb lexicon (frozen), alphabetical by lemma: about 330 lemmas with
 * every form, US and British spellings. The single source for `leadVerb` and `verbOf`;
 * print it (or the lemmas a page uses) under "How verbs are read" so the rule is visible.
 *
 *   VERB_LEXICON.find((entry) => entry.lemma === "teach") // { base: ["teach"], past: ["taught"], … }
 */
export const VERB_LEXICON: readonly VerbEntry[] = Object.freeze(parseTable(TABLE));

/** word (lower case) → its entry and form; the first entry and form listing a word keep it. */
const WORDS: ReadonlyMap<string, { lemma: string; form: VerbForm }> = (() => {
  const map = new Map<string, { lemma: string; form: VerbForm }>();
  const forms: readonly VerbForm[] = ["base", "past", "present", "progressive"];
  for (const entry of VERB_LEXICON) {
    for (const form of forms) {
      for (const word of entry[form]) if (!map.has(word)) map.set(word, { lemma: entry.lemma, form });
    }
  }
  return map;
})();

/**
 * Lemmas whose bare (base) form at the start of a line reads as a noun or adjective far more
 * often than as a command: "Design lead…", "Research assistant…", "Complete Urdu Translation…",
 * "Open Campus…", "Host of…", "Lead instructor for…". `leadVerb` returns null for their base
 * form; their other forms ("Designed", "Researching", "Completed", "Led") still count.
 */
export const NOUN_LIKE_BASE: ReadonlySet<string> = new Set([
  "answer", "architect", "author", "award", "back", "balance", "benchmark", "boost", "brand",
  "bridge", "budget", "chair", "champion", "chart", "coach", "code", "complete", "control",
  "correct", "craft", "decrease", "design", "direct", "document", "double", "draft", "engineer",
  "experiment", "feature", "fund", "graduate", "guide", "handle", "help", "host", "increase",
  "interview", "judge", "lead", "co-lead", "lecture", "license", "map", "market", "master", "mentor", "model",
  "monitor", "open", "own", "partner", "pilot", "pitch", "plan", "practice", "present", "program",
  "prototype", "raise", "reach", "record", "release", "report", "research", "review", "scale",
  "schedule", "secure", "showcase", "source", "sponsor", "structure", "study", "support", "survey",
  "test", "track", "train", "triple", "tutor", "update", "use", "volunteer", "work",
]);

function normalizeWord(word: string): string {
  return word.toLowerCase().replace(/[’‘]/g, "'");
}

/**
 * Looks one word up in `VERB_LEXICON`, any case: verbOf("Taught") → { lemma: "teach", form:
 * "past" }; null for a word the lexicon doesn't list. A plain lookup, not a parser: it knows
 * nothing about position, so "design" in "UI design" still returns the verb. Use `leadVerb`
 * for a line's lead verb; use this for find-as-you-type ("taught" finds teach) or inside
 * your own reviewed matching. Pure.
 */
export function verbOf(word: string): { lemma: string; form: VerbForm } | null {
  const hit = WORDS.get(normalizeWord(word.trim()));
  return hit ? { lemma: hit.lemma, form: hit.form } : null;
}

/** Leading characters skipped before the first word: spaces, punctuation, bullets, arrows, emoji. */
const SKIPPABLE = /[\s\p{P}\p{Extended_Pictographic}‍️⃣→⇒►▶▸▪▫◦‣★☆✓✔]/u;
/** Punctuation that starts a non-word token ("#1", "%", "@handle", "& more"): never skipped. */
const SYMBOL_START = /[#%@&]/;
const WORD = /^\p{L}[\p{L}\p{M}]*(?:['’-]\p{L}[\p{L}\p{M}]*)*/u;
const ALNUM = /[\p{L}\p{N}]/u;
/** The next word is Title Case ("Teacher", "Your", "Manager"): the line is a name or title, not a verb phrase. */
const NEXT_TITLE_WORD = /^\s+\p{Lu}\p{Ll}/u;

/**
 * The lead verb of a résumé line, from the reviewed `VERB_LEXICON`, or null for a verbless
 * line. Reads the first word after leading spaces, punctuation, bullets and emoji, any case.
 *
 * Returns null (a verbless line, shown as a statement; never a guessed verb) when the first
 * word:
 *  - is not a word: a number or symbol ("150k+", "$8k+", "#1", "90%");
 *  - is an acronym, i.e. all capitals ("OC", "NED"), or runs into digits ("Q1");
 *  - is not in the lexicon ("Top", "Winner", "Student", "Multiple", "I've");
 *  - is hyphenated and not listed as a whole ("Built-in", "Award-winning");
 *  - is a bare base form in `NOUN_LIKE_BASE` ("Design lead…", "Lead instructor for 1,500+
 *    students…", "Complete Urdu Translation…");
 *  - is a bare base form or an -ing form followed by a Title Case word, which marks a name or
 *    title ("Lead Teacher", "Exceed Xounity 2025…", "Build Your Dream Startup…", "Engineering
 *    Manager…", "Founding Engineer…", "Training Program…"). An -ing verb with a named object
 *    ("Teaching Python…") is then null too: a statement is the safe reading.
 * Past forms keep a Title Case object ("Built Tarbiyah LMS platform…" is a verb), and "Backed
 * by…" reads as "past" (a participle). Past forms used as adjectives ("Distributed
 * systems…", "Licensed Practical Nurse") still read as verbs, so review the table's output for
 * new data, and print the rule beside any verb view.
 *
 * Pure and deterministic, so it is safe during render. Keep the text before `start` (bullets,
 * emoji) when you mark the word, so the line stays verbatim:
 *
 *   const lead = leadVerb(bullet.text);
 *   const pose = lead ? POSES[lead.lemma] ?? POSES.statement : POSES.statement;
 *   <p>
 *     {lead ? (
 *       <>
 *         {bullet.text.slice(0, lead.start)}
 *         <mark>{lead.word}</mark>
 *         {bullet.text.slice(lead.start + lead.word.length)}
 *       </>
 *     ) : bullet.text}
 *   </p>
 */
export function leadVerb(text: string): LeadVerb | null {
  let start = 0;
  // Iterate by code point so surrogate-pair emoji are skipped whole.
  for (const char of text) {
    if (SYMBOL_START.test(char) || !SKIPPABLE.test(char)) break;
    start += char.length;
  }
  const rest = text.slice(start);
  const match = WORD.exec(rest);
  if (!match) return null;
  const word = match[0];
  const after = rest.slice(word.length);
  if (after && ALNUM.test(after[0] ?? "")) return null; // "Q1", "B4Business"
  if (word.length > 1 && word === word.toUpperCase()) return null; // acronym
  const hit = WORDS.get(normalizeWord(word));
  if (!hit) return null;
  if (hit.form === "base" && NOUN_LIKE_BASE.has(hit.lemma)) return null;
  if ((hit.form === "base" || hit.form === "progressive") && NEXT_TITLE_WORD.test(after)) return null;
  return { word, lemma: hit.lemma, form: hit.form, start };
}
