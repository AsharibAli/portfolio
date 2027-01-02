"use client";

import { cn, ExternalLink, plural, useProfile, type WorkItem } from "@/portfolios/kit";

import atoms from "../atoms.module.css";
import { ANCHOR, excerpt, numberWord, pageInfo, storyAnchor, teaserAnchor, type PageId } from "../edition";
import { useEdition } from "../edition-context";
import pages from "../pages.module.css";
import { Halftone, Jump, PageFoot } from "../parts";

const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/** A1 — banner headline, lead story, halftone portrait, the numbers, and teasers that jump inside. */
export function FrontPage() {
  const profile = useProfile();
  const { edition } = useEdition();
  const { lead, current, past, metrics } = edition;
  const leadPage = edition.pageOfStory.get(current[0]?.id ?? "") ?? "A2";

  return (
    <>
      <div className={pages.bannerBlock}>
        <h2 id="bs-title-A1" tabIndex={-1} className={pages.banner}>
          {lead.headline}
        </h2>
        <p className={pages.bannerDeck}>{lead.deck}</p>
      </div>

      <div className={cn(atoms.band, pages.frontLead)}>
        <article className={cn(pages.leadStory, atoms.d8)} aria-labelledby="bs-title-A1">
          <p className={atoms.byline}>
            <span>By {profile.name}</span>
            <span>Based in {profile.location.country}</span>
          </p>
          <div className={cn(atoms.body, pages.leadBody)}>
            <p className={cn(atoms.para, atoms.dropcap)}>
              {profile.summaryParts.map((part, index) =>
                part.href ? (
                  <ExternalLink key={index} href={part.href} className={atoms.inlineLink}>
                    {part.text}
                  </ExternalLink>
                ) : (
                  <span key={index}>{part.text}</span>
                ),
              )}
            </p>
            <blockquote className={pages.pullQuote}>
              <p>“{profile.about}.”</p>
            </blockquote>
            {current.map((job) => {
              const cut = excerpt(job.description, 24);
              const page = edition.pageOfStory.get(job.id) ?? "A2";
              return (
                <p
                  key={job.id}
                  id={teaserAnchor(job)}
                  tabIndex={-1}
                  className={cn(atoms.para, atoms.indent, atoms.anchor)}
                >
                  <strong className={pages.runIn}>{job.company}.</strong> {cut.text}
                  {cut.cut ? "…" : ""}{" "}
                  <Jump page={page} anchor={storyAnchor(job)} className={pages.inlineJump}>
                    {job.company}, {page}
                  </Jump>
                </p>
              );
            })}
          </div>
          <p className={pages.continued}>
            <Jump page={leadPage}>Continued on {leadPage}</Jump>
          </p>
        </article>

        <figure className={cn(pages.photo, atoms.d4, atoms.t3)}>
          <Halftone
            alt={`Portrait of ${profile.name}`}
            preload
            sizes="(max-width: 699px) 92vw, (max-width: 1099px) 46vw, 30vw"
          />
          <figcaption className={atoms.caption}>
            <strong>{profile.name}</strong>
            {profile.facts.age !== null ? `, ${profile.facts.age}, ` : ", "}based in {profile.location.country}.
          </figcaption>
        </figure>

        <aside
          id={ANCHOR.numbers}
          tabIndex={-1}
          className={cn(pages.numbers, atoms.d12, atoms.t3, atoms.anchor)}
          aria-labelledby="bs-numbers"
        >
          <div className={pages.numbersHead}>
            <h3 id="bs-numbers" className={atoms.boxTitle}>
              By the numbers
            </h3>
            <p className={atoms.agate}>Figures as listed in the résumé.</p>
          </div>
          <dl className={pages.numberList}>
            {metrics.map((item) =>
              item.metric ? (
                <div key={item.id} className={pages.number}>
                  <dt className={pages.numberTitle}>{item.title}</dt>
                  <dd className={pages.numberValue}>
                    {item.metric.lead ? <span className={pages.numberLead}>{item.metric.lead} </span> : null}
                    <span className={pages.figure}>{item.metric.display}</span>{" "}
                    <span className={pages.unit}>{item.metric.unit}</span>
                  </dd>
                </div>
              ) : null,
            )}
          </dl>
        </aside>
      </div>

      <div className={pages.fold} aria-hidden />

      <div className={cn(atoms.band, pages.frontBelow)}>
        {past.map((job) => (
          <Teaser key={job.id} job={job} />
        ))}
        <InsideIndex />
        <ChallengeTeaser />
      </div>

      <PageFoot page="A1" />
    </>
  );
}

function Teaser({ job }: { job: WorkItem }) {
  const { edition } = useEdition();
  const page = edition.pageOfStory.get(job.id) ?? "A3";
  const cut = excerpt(job.description, 28);
  const anchor = teaserAnchor(job);
  return (
    <article
      id={anchor}
      tabIndex={-1}
      className={cn(pages.teaser, atoms.d3, atoms.t3, atoms.anchor)}
      aria-labelledby={`${anchor}-title`}
    >
      <p className={atoms.kicker}>{job.period.label}</p>
      <h3 id={`${anchor}-title`} className={pages.teaserTitle}>
        {job.title} at {job.company}
      </h3>
      <p className={cn(atoms.para, pages.teaserText)}>
        {cut.text}
        {cut.cut ? "…" : ""}
      </p>
      <p className={pages.continued}>
        <Jump page={page} anchor={storyAnchor(job)}>
          Continued on {page}
        </Jump>
      </p>
    </article>
  );
}

function InsideIndex() {
  const profile = useProfile();
  const { edition } = useEdition();
  const rows: Array<{ id: PageId; note: string }> = [
    { id: "A2", note: plural(edition.current.length, "story", "stories") },
    { id: "A3", note: `${plural(edition.past.length, "story", "stories")}, ${plural(profile.counts.education, "school")}` },
    { id: "B1", note: plural(profile.counts.projects, "project") },
    { id: "B2", note: plural(profile.counts.achievements, "honor") },
    { id: "C1", note: plural(profile.counts.skills, "skill") },
    { id: "C2", note: `${plural(profile.counts.socials, "bureau")}, one address` },
  ];
  return (
    <nav className={cn(pages.inside, atoms.d3, atoms.t3)} aria-labelledby="bs-inside">
      <h3 id="bs-inside" className={atoms.boxTitle}>
        Inside today
      </h3>
      <ol className={pages.insideList}>
        {rows.map((row) => (
          <li key={row.id}>
            <Jump page={row.id} arrow={null} variant="bare" className={pages.insideRow}>
              <span className={pages.insideCode}>{row.id}</span>
              <span className={pages.insideName}>{pageInfo(row.id).section}</span>
              <span className={pages.leader} aria-hidden />
              <span className={pages.insideNote}>{row.note}</span>
            </Jump>
          </li>
        ))}
      </ol>
    </nav>
  );
}

function ChallengeTeaser() {
  const { edition } = useEdition();
  const rows = [...edition.challengeRows].sort((a, b) => b.value - a.value || a.order - b.order);
  if (!rows.length) return null;
  const max = Math.max(1, rows[0].value);
  const page = edition.anchors.get(ANCHOR.challenges) ?? "A2";
  const company = edition.challengeNotes[0]?.company;
  return (
    <section className={cn(pages.market, atoms.d12)} aria-labelledby="bs-market">
      <div className={pages.marketHead}>
        <p className={atoms.kicker}>The Challenge Index{company ? ` · ${company}` : ""}</p>
        <h3 id="bs-market" className={pages.teaserTitle}>
          {capitalize(numberWord(rows.length))} coding challenges, from {rows[rows.length - 1].figure} to{" "}
          {rows[0].figure} participants
        </h3>
        <p className={pages.continued}>
          <Jump page={page} anchor={ANCHOR.challenges}>
            Full table and sources on {page}
          </Jump>
        </p>
      </div>
      <ol className={pages.marketBars}>
        {rows.map((row) => (
          <li key={row.id} className={pages.marketRow}>
            <span className={pages.marketName}>{row.name}</span>
            <span className={pages.marketTrack} aria-hidden>
              <span className={pages.marketBar} style={{ transform: `scaleX(${row.value / max})` }} />
            </span>
            <span className={pages.marketFigure}>{row.figure}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
