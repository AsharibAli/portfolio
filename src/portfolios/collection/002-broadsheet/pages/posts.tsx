"use client";

import { useState } from "react";

import { cn, ExternalLink, MONTH_SHORT, useProfile, type WorkItem } from "@/portfolios/kit";

import atoms from "../atoms.module.css";
import { ANCHOR, monthYear, numberWord, storyAnchor } from "../edition";
import { useEdition } from "../edition-context";
import pages from "../pages.module.css";
import { Jump, PageFoot, PageHead, Story } from "../parts";

const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/** Desktop spans for the items of a news band, in order (12-column grid). */
const NEWS_SPANS = [atoms.d4, atoms.d8, atoms.d5, atoms.d7, atoms.d6, atoms.d6, atoms.d6, atoms.d6];

type BandItem = { kind: "story"; job: WorkItem } | { kind: "index" };

/** A2 — the posts held now, in full, with the Challenge Index beside them. */
export function CurrentPosts() {
  const profile = useProfile();
  const { edition } = useEdition();
  const { current, lead } = edition;
  const tableJob = edition.challengeNotes[0]?.jobId;

  const items: BandItem[] = [];
  for (const job of current) {
    items.push({ kind: "story", job });
    if (job.id === tableJob) items.push({ kind: "index" });
  }
  if (tableJob && !current.some((job) => job.id === tableJob) && edition.anchors.get(ANCHOR.challenges) === "A2") {
    items.push({ kind: "index" });
  }

  return (
    <>
      <PageHead
        page="A2"
        title="Current Posts"
        deck={`${capitalize(numberWord(current.length))} posts, held at once as of ${profile.now.label}`}
      />
      <div className={pages.jumpHead}>
        <Jump page="A1" anchor={null} arrow="back">
          Continued from A1
        </Jump>
        <p className={pages.jumpHeadline}>{lead.headline}</p>
      </div>
      <div className={cn(atoms.band, pages.newsBand)}>
        {items.map((item, index) =>
          item.kind === "story" ? (
            <Story key={item.job.id} job={item.job} size={index === 0 ? "lead" : "standard"} className={NEWS_SPANS[index]}>
              {index === 0 ? <OneCalendar /> : null}
            </Story>
          ) : (
            <ChallengeIndex key="challenge-index" className={NEWS_SPANS[index]} />
          ),
        )}
      </div>
      <PageFoot page="A2" />
    </>
  );
}

/** A3 — earlier posts, the schools, and a chronology that jumps to each. */
export function Record() {
  const profile = useProfile();
  const { edition } = useEdition();
  const [first, ...rest] = edition.past;

  return (
    <>
      <PageHead
        page="A3"
        title="The Record"
        deck={`Earlier posts, ${profile.counts.education} schools and a chronology from ${profile.span.firstYear}`}
      />
      <div className={cn(atoms.band, pages.newsBand)}>
        {first ? <Story job={first} from="A1" size="lead" className={atoms.d7} /> : null}
        <Chronology className={atoms.d5} />
        {rest.map((job) => (
          <Story key={job.id} job={job} from="A1" className={atoms.d4} />
        ))}
        <Schools className={atoms.d4} />
      </div>
      <PageFoot page="A3" />
    </>
  );
}

/**
 * The lead story's chart: every post held now, drawn on one calendar from the
 * earliest start to the edition date, with the stretch they all overlap
 * hatched in red. Periods only; nothing here is estimated.
 */
function OneCalendar() {
  const profile = useProfile();
  const { edition } = useEdition();
  const jobs = [...edition.current].sort((a, b) => a.period.start.ordinal - b.period.start.ordinal);
  const first = jobs[0];
  const last = jobs[jobs.length - 1];
  if (!first || !last || jobs.length < 2) return null;

  const from = first.period.start.ordinal;
  const to = Math.max(...jobs.map((job) => job.period.end.ordinal)) + 1;
  const at = (ordinal: number) => ((ordinal - from) / Math.max(1, to - from)) * 100;
  const years: number[] = [];
  for (let year = first.period.start.year + 1; year * 12 < to; year += 1) {
    const x = at(year * 12);
    if (x > 14 && x < 84) years.push(year);
  }

  return (
    <aside className={pages.calendar} aria-labelledby="bs-calendar">
      <h4 id="bs-calendar" className={atoms.boxTitle}>
        One calendar
      </h4>
      <p className={pages.calDeck}>
        All {numberWord(jobs.length)} held at once since {last.period.start.label}
      </p>
      <div className={pages.calPlot}>
        <span className={pages.calBand} style={{ left: `${at(last.period.start.ordinal)}%` }} aria-hidden />
        <ol className={pages.calRows}>
          {jobs.map((job) => (
            <li key={job.id} className={pages.calRow}>
              <p className={pages.calLabel}>
                <strong>{job.company}</strong> since {job.period.start.label}
                <span className={pages.calSpan}>{job.period.duration}</span>
              </p>
              <span className={pages.calTrack} aria-hidden>
                <span
                  className={pages.calBar}
                  style={{ left: `${at(job.period.start.ordinal)}%`, right: `${100 - at(job.period.end.ordinal + 1)}%` }}
                />
              </span>
            </li>
          ))}
        </ol>
        <p className={pages.calAxis} aria-hidden>
          <span className={pages.calTick} style={{ left: "0%" }}>
            {first.period.start.label}
          </span>
          {years.map((year) => (
            <span key={year} className={pages.calTick} style={{ left: `${at(year * 12)}%` }}>
              {year}
            </span>
          ))}
          <span className={pages.calTick} style={{ left: "100%" }}>
            {MONTH_SHORT[profile.now.month]} {profile.now.year}
          </span>
        </p>
      </div>
    </aside>
  );
}

function ChallengeIndex({ className }: { className?: string }) {
  const { edition } = useEdition();
  const [order, setOrder] = useState<"listed" | "size">("listed");
  const rows =
    order === "listed"
      ? edition.challengeRows
      : [...edition.challengeRows].sort((a, b) => b.value - a.value || a.order - b.order);
  const max = Math.max(1, ...edition.challengeRows.map((row) => row.value));
  const company = edition.challengeNotes[0]?.company ?? "";
  const storyJob = edition.challengeNotes[0]?.jobId;
  const story = edition.current.find((job) => job.id === storyJob) ?? edition.past.find((job) => job.id === storyJob);

  return (
    <section
      id={ANCHOR.challenges}
      tabIndex={-1}
      className={cn(pages.challenge, atoms.anchor, className)}
      aria-labelledby="bs-challenge-title"
    >
      <p className={atoms.kicker}>Markets{company ? ` · ${company}` : ""}</p>
      <h3 id="bs-challenge-title" className={pages.challengeTitle}>
        The Challenge Index
      </h3>
      <p className={pages.challengeDeck}>
        {capitalize(numberWord(rows.length))} coding challenges organized{company ? ` at ${company}` : ""}, with the
        participant figure given for each.
      </p>
      <div className={pages.sortBar} role="group" aria-label="Order the Challenge Index">
        <span className={pages.sortLabel} aria-hidden>
          Order
        </span>
        <button
          type="button"
          className={pages.sortButton}
          aria-pressed={order === "listed"}
          onClick={() => setOrder("listed")}
        >
          As listed
        </button>
        <button
          type="button"
          className={pages.sortButton}
          aria-pressed={order === "size"}
          onClick={() => setOrder("size")}
        >
          By participants
        </button>
      </div>
      <table className={pages.challengeTable}>
        <caption className="sr-only">
          The Challenge Index: {rows.length} challenges and their participant figures,{" "}
          {order === "size" ? "largest first" : "in the order listed"}.
        </caption>
        <thead>
          <tr>
            <th scope="col">Challenge</th>
            <th scope="col" aria-sort={order === "size" ? "descending" : "none"}>
              Participants
            </th>
            <th scope="col">Source</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <th scope="row" className={pages.challengeName}>
                {row.name}
                <sup className={pages.noteMark}>{edition.challengeNotes[row.note]?.mark}</sup>
              </th>
              <td className={pages.challengeFigure}>
                <span className={pages.tableTrack} aria-hidden>
                  <span className={pages.tableBar} style={{ transform: `scaleX(${row.value / max})` }} />
                </span>
                <span className={pages.tableFigure}>{row.figure}</span>
              </td>
              <td className={pages.challengeSource}>
                <ExternalLink href={row.href} className={pages.tableLink}>
                  <span className="sr-only">{row.name}: </span>
                  {row.host}
                  {row.postedOn ? <span className={pages.tablePosted}> posted {monthYear(row.postedOn)}</span> : null}
                </ExternalLink>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <ol className={pages.notes}>
        {edition.challengeNotes.map((note) => (
          <li key={note.mark}>
            <span className={pages.noteMark}>{note.mark}</span> {note.text}
          </li>
        ))}
      </ol>
      <p className={atoms.agate}>
        Figures as written in the source labels; “k+” reads as “at least”. Bars are drawn to those lower bounds.
        {story ? (
          <>
            {" "}
            <Jump page={edition.pageOfStory.get(story.id) ?? "A2"} anchor={storyAnchor(story)} arrow={null} variant="bare" className={atoms.inlineLink}>
              Back to the {story.company} story
            </Jump>
          </>
        ) : null}
      </p>
    </section>
  );
}

function Chronology({ className }: { className?: string }) {
  const profile = useProfile();
  const { edition } = useEdition();
  return (
    <section
      id={ANCHOR.chronology}
      tabIndex={-1}
      className={cn(pages.chronology, atoms.anchor, className)}
      aria-labelledby="bs-chronology"
    >
      <h3 id="bs-chronology" className={atoms.boxTitle}>
        Chronology
      </h3>
      <ol className={pages.chronoList}>
        {profile.timeline.map((event) => {
          const job = event.kind === "work" ? profile.work.find((item) => `work-${item.id}` === event.id) : undefined;
          const page = job ? (edition.pageOfStory.get(job.id) ?? "A3") : "A3";
          const anchor = job ? storyAnchor(job) : ANCHOR.schools;
          return (
            <li key={event.id} className={pages.chronoItem}>
              <span className={pages.chronoYear}>{event.period.start.year}</span>
              <span className={pages.chronoBody}>
                <span className={pages.chronoLine}>
                  <span className={pages.chronoTitle}>{event.title}</span>
                  <span className={pages.chronoOrg}>, {event.org}</span>
                </span>
                <span className={pages.chronoPeriod}>
                  {event.kind === "work" ? "Post" : "School"} <span aria-hidden>·</span> {event.period.label}
                </span>
              </span>
              <Jump
                page={page}
                anchor={anchor}
                className={pages.chronoJump}
                aria-label={`${event.org}, on page ${page}`}
              >
                {page}
              </Jump>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Schools({ className }: { className?: string }) {
  const profile = useProfile();
  return (
    <section
      id={ANCHOR.schools}
      tabIndex={-1}
      className={cn(pages.schools, atoms.anchor, className)}
      aria-labelledby="bs-schools"
    >
      <p className={atoms.kicker}>Education</p>
      <h3 id="bs-schools" className={atoms.headline}>
        Schools
      </h3>
      <ol className={pages.schoolList}>
        {profile.education.map((entry) => (
          <li key={entry.id} className={pages.school}>
            <p className={pages.schoolDegree}>{entry.degree}</p>
            <p className={pages.schoolName}>{entry.school}</p>
            <p className={pages.schoolPeriod}>
              {entry.period.label} <span aria-hidden>·</span> {entry.period.duration}
            </p>
          </li>
        ))}
      </ol>
    </section>
  );
}
