/**
 * Every date the record states, as one list of events, plus month maths over profile periods.
 * Pure: no React, no DOM, no clock; the only "now" is `profile.now` (the server's reference
 * date), so server and client agree. Honesty-critical: nothing here adds a date, a precision
 * or an event the data does not state.
 *
 *   import { datedEvents, monthsCovered, monthsOverlap, concurrency, recordStateAt } from "@/portfolios/kit/dated";
 *
 *   const events = useMemo(() => datedEvents(profile), [profile]);   // 46 today, oldest first
 *   events.filter((e) => e.kind === "posted")                       // the 32 profile.datedPosts
 *   monthsCovered(job.period)                                       // { first, last, months: 17, open: true }
 *   monthsOverlap(a.period, monthRange({ year: 2024, month: 0 }, { year: 2024, month: 11 }))  // months active in 2024
 *   recordStateAt(profile, "2023-12-15")                            // on | off | uncertain per record
 *
 * Rules, stated once:
 * - Roles keep the precision the data gives (month, or year when only a year is written).
 *   Studies are year precision, always. Posts are day precision: their date is when a post
 *   about something went up (`postedOn`), never the date of the thing itself, and they are
 *   always labelled as posts ("posted 3 Jun 2024").
 * - A record still running at `profile.now` (a role ending "Present", a study "in progress")
 *   has no end event: its start event says `ongoing: true` and `openEnd` holds the word to show.
 * - A year-only end in the current year (a study "2022 – 2026" read in 2026) is an end event
 *   with `relative: "now"` and the caption "ends this year": never past, never placed at a
 *   month, and the list sorts it at `profile.now` ("Today"), never before it.
 * - Month spans of periods: a year-only start counts from January and a year-only end through
 *   December (`scale.ts` `monthOrdinal` edges, the rule `monthScale.span` draws); "Present" is
 *   `profile.now`'s month. Pass `{ until: profile.now }` to stop at the reference month.
 *   Say the year rule wherever counted months are shown.
 * - Projects, undated achievements, highlights and personal facts (birth date, age) are never
 *   events. Nothing here reads `profile.facts`.
 */
import { daysInMonth, formatIsoDay, isCivilDate, parseIsoDay, toCivil, type DayInput } from "./calendar";
import type { DatedPost, Period, Profile, TimelineEvent } from "./profile";
import { fromMonthOrdinal, monthLabel, monthOrdinal, type MonthInput } from "./scale";
import { formatIsoDate, postedLabel } from "./utils";

/* ────────────────────────────────────────────────────────────────────────
 * Events
 * ──────────────────────────────────────────────────────────────────────── */

/** How precisely the data dates an event: a post to the day, a role to the month (or year), a study to the year. */
export type DatePrecision = "day" | "month" | "year";

/** "start" and "end" of a role or study; "posted": a dated post about a role or an achievement. */
export type DatedEventKind = "start" | "end" | "posted";

/**
 * Where the event's dated unit (its day, month or year) sits against `profile.now`: "past"
 * (wholly before), "now" (it contains the reference day: "ends this year", "starts this
 * month", posted today) or "future" (wholly after; only a role whose data gives a later end).
 */
export type DatedRelative = "past" | "now" | "future";

/** Fields every `DatedEvent` has. */
export interface DatedEventBase {
  /**
   * Unique and stable for the same data, and equal to `path`: "work/giaic/start",
   * "work/eduhub/end", "education/virtual-university/start", "work/giaic/bullet-3/link-1",
   * "achievements/<id>/reference-2". Post ids equal the matching `linkInventory` ids
   * (`./record`). Prefix with your folder's `pNNN-` and replace "/" for DOM ids.
   */
  id: string;
  /** Where the date lives in the record; the same string as `id`. */
  path: string;
  /** A short citation: "GIAIC, start", "Virtual University, end", "GIAIC, bullet 3, link 1", "Achievement: <title>, reference 2". */
  source: string;
  kind: DatedEventKind;
  precision: DatePrecision;
  year: number;
  /** 0–11, or null at year precision. */
  month: number | null;
  /** 1–31 at day precision, otherwise null. */
  day: number | null;
  /** The date at its own precision, as ISO text: "2024", "2025-07" or "2024-06-03" (`formatIsoDate` and `postedLabel` take it). */
  date: string;
  /** First and last day (YYYY-MM-DD) of the dated unit: the whole year, month, or the day itself. */
  from: string;
  to: string;
  /** Month ordinal (`year · 12 + month`, as `PartialDate.ordinal`) of the unit's first month: January for a year. */
  ordinal: number;
  /** Month ordinal of the unit's last month: December for a year, else `ordinal`. */
  lastOrdinal: number;
  /** The date at its precision, no verb: "2024", "Jul 2025", "3 Jun 2024". */
  label: string;
  /**
   * A ready, honest caption: "began Jul 2025", "ended 2022", "ends this year", "began this
   * month" (a running record that started in the reference month), "starts this month" (one
   * that is not marked running), "ends Jan 2027" (a future end), "posted 3 Jun 2024".
   */
  caption: string;
  relative: DatedRelative;
  /**
   * The day this event takes in `datedEvents` order (YYYY-MM-DD): `from`, except that an event
   * whose unit holds `profile.now` (`relative: "now"`) sorts at `asOf`, never before "Today".
   */
  sortDay: string;
  /** `profile.now.iso`, the reference day every `relative` and caption was computed against. */
  asOf: string;
  /** The `profileEntries` id of the record: "work-giaic", "education-virtual-university", "achievement-<id>". Work and education ids equal `TimelineEvent.id`. */
  recordId: string;
  /** The profile item id (`WorkItem.id`, `EducationItem.id`, `Achievement.id`), as `DatedPost.ownerId`. */
  ownerId: string;
  /** Role title, degree, or the post's title (`DatedPost.title`). */
  title: string;
  /** Company or school; for a work post its company; null for an achievement post. */
  org: string | null;
}

/** The start or end of a role or a study. */
export interface DatedSpanEvent extends DatedEventBase {
  kind: "start" | "end";
  recordKind: "work" | "education";
  /** The profile's own timeline entry (the same object as in `profile.timeline`): `periodLabel(event.timeline)`. */
  timeline: TimelineEvent;
  post: null;
  /** Start events only: the record runs on at `profile.now` and has no end event. False on ends. */
  ongoing: boolean;
  /** With `ongoing`: "Present" for a role, "in progress" for a study; otherwise null. */
  openEnd: "Present" | "in progress" | null;
  postIndex: null;
}

/** A dated post (one of `profile.datedPosts`): day precision, labelled as a post date. */
export interface DatedPostEvent extends DatedEventBase {
  kind: "posted";
  recordKind: "work" | "achievement";
  /** The role's timeline entry for a work post; null for an achievement post. */
  timeline: TimelineEvent | null;
  /** The profile's own `DatedPost` (same object as in `profile.datedPosts`): `href`, `host`, `posted`. */
  post: DatedPost;
  ongoing: false;
  openEnd: null;
  /**
   * 0-based position among this record's dated posts, oldest first. For an achievement 0 is
   * the date `Achievement.postedOn` holds; later ones are "posted again" (an ADD), never a new honour.
   */
  postIndex: number;
}

/** One dated event of the record; narrow on `kind` ("posted" → `DatedPostEvent`). */
export type DatedEvent = DatedSpanEvent | DatedPostEvent;

const PRECISION_RANK: Record<DatePrecision, number> = { year: 0, month: 1, day: 2 };
const KIND_RANK: Record<DatedEventKind, number> = { start: 0, end: 1, posted: 2 };
const UNIT_WORD: Record<DatePrecision, string> = { year: "year", month: "month", day: "day" };

interface Unit {
  precision: DatePrecision;
  year: number;
  month: number | null;
  day: number | null;
  date: string;
  from: string;
  to: string;
  ordinal: number;
  lastOrdinal: number;
  label: string;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function yearText(year: number): string {
  return formatIsoDay({ year, month: 0, day: 1 }).slice(0, -6);
}

function yearUnit(year: number): Unit {
  const y = yearText(year);
  return {
    precision: "year",
    year,
    month: null,
    day: null,
    date: y,
    from: `${y}-01-01`,
    to: `${y}-12-31`,
    ordinal: year * 12,
    lastOrdinal: year * 12 + 11,
    label: String(year),
  };
}

function monthUnit(year: number, month: number): Unit {
  const ym = `${yearText(year)}-${pad2(month + 1)}`;
  return {
    precision: "month",
    year,
    month,
    day: null,
    date: ym,
    from: `${ym}-01`,
    to: `${ym}-${pad2(daysInMonth(year, month))}`,
    ordinal: year * 12 + month,
    lastOrdinal: year * 12 + month,
    label: monthLabel({ year, month }),
  };
}

function dayUnit(iso: string): Unit {
  const { year, month, day } = toCivil(iso);
  return {
    precision: "day",
    year,
    month,
    day,
    date: iso,
    from: iso,
    to: iso,
    ordinal: year * 12 + month,
    lastOrdinal: year * 12 + month,
    label: formatIsoDate(iso, "day"),
  };
}

function relativeOf(unit: Unit, asOf: string): DatedRelative {
  if (unit.to < asOf) return "past";
  if (unit.from > asOf) return "future";
  return "now";
}

function spanCaption(kind: "start" | "end", unit: Unit, relative: DatedRelative, ongoing: boolean): string {
  // A running record (end "Present" / "in progress") has already begun, even in its start's own unit.
  if (relative === "now" && kind === "start" && ongoing) return `began this ${UNIT_WORD[unit.precision]}`;
  if (relative === "now") return `${kind === "start" ? "starts" : "ends"} this ${UNIT_WORD[unit.precision]}`;
  if (relative === "past") return `${kind === "start" ? "began" : "ended"} ${unit.label}`;
  return `${kind === "start" ? "starts" : "ends"} ${unit.label}`;
}

/**
 * Every dated event in the record, exactly once, in time order:
 *
 * - "start" of every role and study (6 + 3 today), and "end" of every role and study that is
 *   not running at `profile.now` (a role ending "Present" and a study "in progress" have none;
 *   their start says `ongoing` and `openEnd`). Roles: month precision (year when the data
 *   writes only a year). Studies: year precision, always.
 * - "posted" for every entry of `profile.datedPosts` (achievement references and work bullet
 *   links whose URL carries its publish date), day precision. A post date is when the post
 *   went up, never when the thing happened: show `caption` ("posted 3 Jun 2024") or `post.posted`.
 *
 * Order: by `sortDay` (the unit's first day; an event whose unit holds `profile.now` sorts at
 * `profile.now`), then coarser precision first, then start, end, posted, then data order.
 * A year-precision event sits at the start of its year in that order, but it is not dated to
 * January: draw it across its year (`from`…`to`, `ordinal`…`lastOrdinal`), never at a month.
 *
 * Pure and deterministic for a given profile; it builds new objects on each call, so derive it
 * once (`useMemo`, or at module scope from a server-built profile).
 *
 *   const events = datedEvents(profile);
 *   const in2024 = events.filter((e) => e.year === 2024);   // a year chapter (year-precision ones included)
 *   events.filter((e) => e.kind === "posted" && e.recordKind === "achievement" && e.postIndex > 0)  // "posted again"
 *   <li>{event.title} <small>{event.caption}</small></li>
 */
export function datedEvents(profile: Profile): DatedEvent[] {
  const asOf = profile.now.iso;
  const timelineById = new Map(profile.timeline.map((entry) => [entry.id, entry]));
  const events: Array<{ event: DatedEvent; seq: number }> = [];
  const push = (event: DatedEvent) => events.push({ event, seq: events.length });

  const spans = [
    ...profile.work.map((item) => ({
      recordKind: "work" as const,
      key: "work",
      ownerId: item.id,
      title: item.title,
      org: item.company,
      period: item.period,
      study: false,
    })),
    ...profile.education.map((item) => ({
      recordKind: "education" as const,
      key: "education",
      ownerId: item.id,
      title: item.degree,
      org: item.school,
      period: item.period,
      study: true,
    })),
  ];

  for (const span of spans) {
    const recordId = `${span.key}-${span.ownerId}`;
    const timeline = timelineById.get(recordId);
    if (!timeline) continue;
    const { start, end, current } = span.period;
    const unitOf = (date: Period["start"]): Unit =>
      span.study || date.month === null ? yearUnit(date.year) : monthUnit(date.year, date.month);

    const make = (kind: "start" | "end", unit: Unit): DatedSpanEvent => {
      const relative = relativeOf(unit, asOf);
      const path = `${span.key}/${span.ownerId}/${kind}`;
      const ongoing = kind === "start" && current;
      return {
        ...unit,
        id: path,
        path,
        source: `${span.org}, ${kind}`,
        kind,
        caption: spanCaption(kind, unit, relative, ongoing),
        relative,
        sortDay: relative === "now" ? asOf : unit.from,
        asOf,
        recordId,
        ownerId: span.ownerId,
        title: span.title,
        org: span.org,
        recordKind: span.recordKind,
        timeline,
        post: null,
        ongoing,
        openEnd: ongoing ? (span.study ? "in progress" : "Present") : null,
        postIndex: null,
      };
    };

    push(make("start", unitOf(start)));
    if (!current && !end.present) push(make("end", unitOf(end)));
  }

  // Where each dated link sits in the record (the `linkInventory` ids), keyed by owner and URL.
  const paths = new Map<string, Array<{ path: string; source: string }>>();
  const addPath = (key: string, path: string, source: string) => {
    const queue = paths.get(key);
    if (queue) queue.push({ path, source });
    else paths.set(key, [{ path, source }]);
  };
  for (const job of profile.work) {
    job.bullets.forEach((bullet, b) =>
      bullet.links.forEach((link, l) => {
        if (!link.postedOn) return;
        addPath(`work|${job.id}|${link.href}`, `work/${job.id}/bullet-${b + 1}/link-${l + 1}`, `${job.company}, bullet ${b + 1}, link ${l + 1}`);
      }),
    );
  }
  for (const achievement of profile.achievements) {
    achievement.references.forEach((reference, r) => {
      if (!reference.postedOn) return;
      addPath(
        `achievement|${achievement.id}|${reference.href}`,
        `achievements/${achievement.id}/reference-${r + 1}`,
        `Achievement: ${achievement.title}, reference ${r + 1}`,
      );
    });
  }

  const postCounts = new Map<string, number>();
  const companyOf = new Map(profile.work.map((job) => [job.id, job.company]));
  for (const post of profile.datedPosts) {
    if (!parseIsoDay(post.postedOn)) continue; // the profile only holds decoded YYYY-MM-DD dates
    const recordKind = post.kind === "work" ? ("work" as const) : ("achievement" as const);
    const recordId = `${recordKind}-${post.ownerId}`;
    const postIndex = postCounts.get(recordId) ?? 0;
    postCounts.set(recordId, postIndex + 1);
    const located = paths.get(`${recordKind}|${post.ownerId}|${post.href}`)?.shift();
    const path = located?.path ?? `${recordKind === "work" ? "work" : "achievements"}/${post.ownerId}/post-${postIndex + 1}`;
    const unit = dayUnit(post.postedOn);
    const relative = relativeOf(unit, asOf);
    push({
      ...unit,
      id: path,
      path,
      source: located?.source ?? `${post.title}, post ${postIndex + 1}`,
      kind: "posted",
      caption: postedLabel(post.postedOn, "day"),
      relative,
      sortDay: unit.from,
      asOf,
      recordId,
      ownerId: post.ownerId,
      title: post.title,
      org: recordKind === "work" ? (companyOf.get(post.ownerId) ?? null) : null,
      recordKind,
      timeline: recordKind === "work" ? (timelineById.get(recordId) ?? null) : null,
      post,
      ongoing: false,
      openEnd: null,
      postIndex,
    });
  }

  return events
    .sort(
      (a, b) =>
        (a.event.sortDay < b.event.sortDay ? -1 : a.event.sortDay > b.event.sortDay ? 1 : 0) ||
        PRECISION_RANK[a.event.precision] - PRECISION_RANK[b.event.precision] ||
        KIND_RANK[a.event.kind] - KIND_RANK[b.event.kind] ||
        a.seq - b.seq,
    )
    .map(({ event }) => event);
}

/* ────────────────────────────────────────────────────────────────────────
 * Month spans of periods
 * ──────────────────────────────────────────────────────────────────────── */

/** Whole months `first` through `last` (month ordinals, inclusive). `months` is 0 for an empty span. */
export interface MonthSpan {
  readonly first: number;
  readonly last: number;
  readonly months: number;
  /** The period runs on at `profile.now` (its end is "Present" / "in progress"). */
  readonly open: boolean;
}

/** A profile `Period` or a `MonthSpan` (from `monthsCovered` or `monthRange`). */
export type SpanInput = Period | MonthSpan;

function isSpan(input: SpanInput): input is MonthSpan {
  return "first" in input;
}

function makeSpan(first: number, last: number, open: boolean): MonthSpan {
  return { first, last: Math.max(first - 1, last), months: Math.max(0, last - first + 1), open };
}

/**
 * The calendar months a period covers, inclusive: a year-only start from its January, a
 * year-only end through its December (a study "2020 – 2022" covers 36 months), an open end
 * ("Present", "in progress") through `profile.now`'s month, which the period already holds.
 * `{ until }` clips the end (pass `profile.now` so a year-only end in the current year stops
 * at the reference month); a period that starts after `until` gives an empty span (months 0).
 * Unlike `Period.months` (a duration label's input) this counts every month touched, so state
 * the year rule next to any count it feeds.
 *
 *   monthsCovered(job.period)                          // Jul 2025 – Nov 2026 → { months: 17, … }
 *   monthsCovered(study.period, { until: profile.now }) // 2022 – 2026 read in Nov 2026 → 59
 */
export function monthsCovered(period: Period, options: { until?: MonthInput } = {}): MonthSpan {
  const first = monthOrdinal(period.start, "start");
  let last = period.end.present ? period.end.ordinal : monthOrdinal(period.end, "end");
  if (options.until !== undefined) last = Math.min(last, monthOrdinal(options.until, "start"));
  return makeSpan(first, last, period.current);
}

/** A span of whole months from `from` to `to` inclusive (swapped when reversed; a year-only `to` runs through December). */
export function monthRange(from: MonthInput, to: MonthInput): MonthSpan {
  const a = monthOrdinal(from, "start");
  const b = monthOrdinal(to, "end");
  return makeSpan(Math.min(a, b), Math.max(a, b), false);
}

function spanOf(input: SpanInput): MonthSpan {
  return isSpan(input) ? input : monthsCovered(input);
}

/** The months two periods or spans share, or null when they share none. */
export function overlapSpan(a: SpanInput, b: SpanInput): MonthSpan | null {
  const sa = spanOf(a);
  const sb = spanOf(b);
  if (sa.months === 0 || sb.months === 0) return null;
  const first = Math.max(sa.first, sb.first);
  const last = Math.min(sa.last, sb.last);
  return last < first ? null : makeSpan(first, last, sa.open && sb.open);
}

/**
 * Whole months two periods (or a period and a range) share, ≥ 0.
 *
 *   monthsOverlap(a.period, b.period)                                            // overlapping months
 *   monthsOverlap(job.period, monthRange({ year: 2024, month: 0 }, { year: 2024, month: 11 }))  // months active in 2024
 */
export function monthsOverlap(a: SpanInput, b: SpanInput): number {
  return overlapSpan(a, b)?.months ?? 0;
}

/** Whether a period or span covers a month (ordinal or `{ year, month }`), by the `monthsCovered` rule. */
export function periodContains(period: SpanInput, month: MonthInput): boolean {
  const span = spanOf(period);
  const ordinal = monthOrdinal(month, "start");
  return span.months > 0 && ordinal >= span.first && ordinal <= span.last;
}

/**
 * Months from a period's last covered month to `at`: 0 in the end month itself, 1 the month
 * after, negative while the end is still ahead. A year-only end counts from its December, so
 * a study "2022 – 2026" reads ≤ 0 through all of 2026. Null for a period still running
 * ("Present", "in progress"). Clamp it yourself: `Math.max(0, monthsSinceEnd(p, at) ?? 0) / 48`.
 */
export function monthsSinceEnd(period: Period, at: MonthInput): number | null {
  if (period.current || period.end.present) return null;
  return monthOrdinal(at, "start") - monthOrdinal(period.end, "end");
}

/** One month of `concurrency`. */
export interface ConcurrencyMonth {
  ordinal: number;
  year: number;
  /** 0–11. */
  month: number;
  /** How many of the periods cover this month. */
  count: number;
  /** Their indices in the input array, ascending. */
  running: number[];
}

/**
 * How many of `periods` run in each month, by the `monthsCovered` rule: one row per month from
 * `range.from` to `range.to` inclusive (default: the first to the last month any period
 * covers), oldest first. Empty input (or only empty spans) without a range gives [].
 *
 *   const rows = concurrency(profile.timeline.map((e) => e.period), { from: { year: 2020, month: 0 }, to: profile.now });
 *   rows.reduce((sum, row) => sum + row.count, 0)   // record-months in the envelope
 *   rows[i].running.map((index) => periodLabel(profile.timeline[index]))
 */
export function concurrency(periods: readonly SpanInput[], range?: { from: MonthInput; to: MonthInput }): ConcurrencyMonth[] {
  const spans = periods.map(spanOf);
  let first: number;
  let last: number;
  if (range) {
    const bounds = monthRange(range.from, range.to);
    first = bounds.first;
    last = bounds.last;
  } else {
    const filled = spans.filter((span) => span.months > 0);
    if (filled.length === 0) return [];
    first = Math.min(...filled.map((span) => span.first));
    last = Math.max(...filled.map((span) => span.last));
  }
  const rows: ConcurrencyMonth[] = [];
  for (let ordinal = first; ordinal <= last; ordinal += 1) {
    const running: number[] = [];
    spans.forEach((span, index) => {
      if (span.months > 0 && ordinal >= span.first && ordinal <= span.last) running.push(index);
    });
    const { year, month } = fromMonthOrdinal(ordinal);
    rows.push({ ordinal, year, month, count: running.length, running });
  }
  return rows;
}

/* ────────────────────────────────────────────────────────────────────────
 * State of each record on a day
 * ──────────────────────────────────────────────────────────────────────── */

/** "on": certainly running (or posted) on the day; "off": certainly not; "uncertain": the data's precision cannot tell. */
export type RecordStateValue = "on" | "off" | "uncertain";

/**
 * Where the day falls: "not-begun" (before the start's unit), "beginning" (inside the start's
 * month or year; for a post, its own day), "running" (after the start, before the end's unit;
 * for a post, any later day), "ending" (inside the end's month or year), "ended" (after it),
 * "beyond-record" (after `profile.now` and before the end's unit, or with no end: the record
 * cannot certify those days yet, even for a role whose data states a later end).
 */
export type RecordPhase = "not-begun" | "beginning" | "running" | "ending" | "ended" | "beyond-record";

/** One record's state on a day (see `recordStateAt`). */
export interface RecordState {
  /** The `recordId` for a role or study; the post event's `id` for a post. */
  id: string;
  /** The owning record's `profileEntries` id ("work-giaic", "achievement-<id>"). */
  recordId: string;
  subject: "work" | "education" | "post";
  state: RecordStateValue;
  phase: RecordPhase;
  /** The start event (for a post, the post event itself). */
  start: DatedEvent;
  /** The end event, or null for a record still running and for posts. */
  end: DatedEvent | null;
}

/**
 * The state of every dated record at the end of `day` (a `CivilDate` or "YYYY-MM-DD"): one row
 * per role and study, and one per dated post, in `datedEvents` order of their starts.
 *
 * - Roles and studies: "on" when the start's unit is wholly on or before the day and the end's
 *   unit has not begun; "off" before the start's unit or after the end's unit (also when a
 *   year-precision start outlasts a month-precision end); "uncertain" when the day falls
 *   inside the month or year a start or end is dated to (a role dated "Dec 2023" is uncertain
 *   on every December 2023 day and off from 1 Jan 2024), and on days after `profile.now`
 *   before the end's unit ("beyond-record": also for a role whose data gives a later end).
 * - Posts: "off" before their day, "on" from it (day precision is certain).
 *
 * Takes the profile or a `datedEvents` list (filter it first to restrict the records). An
 * invalid day string gives []: validate URL input with `parseIsoDay`. Pure; never reads
 * personal facts.
 *
 *   const states = recordStateAt(profile, day);
 *   const on = states.filter((s) => s.state === "on");
 *   className={state === "uncertain" ? styles.hatched : state === "on" ? styles.solid : undefined}
 */
export function recordStateAt(source: Profile | readonly DatedEvent[], day: DayInput): RecordState[] {
  // Days are compared as YYYY-MM-DD text, which orders correctly for years 0000–9999.
  const parsed = typeof day === "string" ? parseIsoDay(day) : day;
  if (!parsed || !isCivilDate(parsed) || parsed.year < 0 || parsed.year > 9999) return [];
  const iso = formatIsoDay(parsed);
  const events = isEventList(source) ? source : datedEvents(source);

  const ends = new Map<string, DatedEvent>();
  for (const event of events) if (event.kind === "end") ends.set(event.recordId, event);

  const states: RecordState[] = [];
  for (const event of events) {
    if (event.kind === "posted") {
      const phase: RecordPhase = iso < event.from ? "not-begun" : iso === event.from ? "beginning" : "running";
      states.push({
        id: event.id,
        recordId: event.recordId,
        subject: "post",
        state: phase === "not-begun" ? "off" : "on",
        phase,
        start: event,
        end: null,
      });
      continue;
    }
    if (event.kind !== "start") continue;
    const end = ends.get(event.recordId) ?? null;
    let phase: RecordPhase;
    if (iso < event.from) phase = "not-begun";
    // The end's unit is checked first: a year-precision start ("2023") can outlast a month-precision end ("Mar 2023").
    else if (end && iso > end.to) phase = "ended";
    else if (iso <= event.to) phase = "beginning"; // uncertain, also when the day lies in the end's unit too
    else if (end && iso >= end.from) phase = "ending";
    // Past the reference day and before any stated end: the record cannot certify it yet.
    else if (iso > event.asOf) phase = "beyond-record";
    else phase = "running";
    const state: RecordStateValue =
      phase === "running" ? "on" : phase === "not-begun" || phase === "ended" ? "off" : "uncertain";
    states.push({
      id: event.recordId,
      recordId: event.recordId,
      subject: event.recordKind,
      state,
      phase,
      start: event,
      end,
    });
  }
  return states;
}

function isEventList(source: Profile | readonly DatedEvent[]): source is readonly DatedEvent[] {
  return Array.isArray(source);
}
