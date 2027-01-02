"use client";

import { cn, ExternalLink, useProfile } from "@/portfolios/kit";

import { MASTHEAD, numberWord, pageIndex, PAGES, type PageId } from "./edition";
import { useEdition } from "./edition-context";
import frame from "./frame.module.css";
import { Jump } from "./parts";

/** The sticky row of section tabs — the paper's thumb index. */
export function FolioBar() {
  const { page, turnTo } = useEdition();
  const index = pageIndex(page);
  const previous = PAGES[index - 1];
  const next = PAGES[index + 1];

  return (
    <nav className={frame.bar} aria-label="Pages of this edition">
      <div className={frame.barInner}>
        <p className={frame.barBrand} aria-hidden>
          {MASTHEAD}
        </p>
        <ol className={frame.tabs}>
          {PAGES.map((entry) => (
            <li key={entry.id}>
              <Jump
                page={entry.id}
                arrow={null}
                variant="bare"
                className={frame.tab}
                data-tab={entry.id}
                aria-current={entry.id === page ? "page" : undefined}
                title={`${entry.id} · ${entry.section}`}
              >
                <span className={frame.tabCode}>{entry.id}</span>
                <span className={frame.tabName}>{entry.short}</span>
              </Jump>
            </li>
          ))}
        </ol>
        <div className={frame.turns}>
          <button
            type="button"
            className={frame.turn}
            disabled={!previous}
            onClick={() => previous && turnTo(previous.id)}
            aria-label={previous ? `Previous page: ${previous.id}, ${previous.section}` : "Previous page"}
            aria-keyshortcuts="ArrowLeft"
            title="Previous page (←)"
          >
            <span aria-hidden>←</span>
          </button>
          <button
            type="button"
            className={frame.turn}
            disabled={!next}
            onClick={() => next && turnTo(next.id)}
            aria-label={next ? `Next page: ${next.id}, ${next.section}` : "Next page"}
            aria-keyshortcuts="ArrowRight"
            title="Next page (→)"
          >
            <span aria-hidden>→</span>
          </button>
        </div>
      </div>
    </nav>
  );
}

const SKYLINE: Array<{ page: PageId; kicker: string }> = [
  { page: "B1", kicker: "Briefs" },
  { page: "B2", kicker: "Honors" },
  { page: "C1", kicker: "Classified" },
];

/** Teasers above the nameplate, pointing inside. */
function Skyline() {
  const profile = useProfile();
  const copy: Record<string, { figure: number; text: string }> = {
    B1: { figure: profile.counts.projects, text: "projects, filed by kind" },
    B2: { figure: profile.counts.achievements, text: `honors on file, ${numberWord(profile.counts.talks)} of them talks` },
    C1: { figure: profile.counts.skills, text: "skills, two lines apiece" },
  };
  return (
    <ul className={frame.skyline}>
      {SKYLINE.map((item) => {
        const { figure, text } = copy[item.page];
        return (
          <li key={item.page}>
            <Jump
              page={item.page}
              arrow={null}
              variant="bare"
              className={frame.sky}
              aria-label={`${item.kicker}, page ${item.page}: ${figure} ${text}`}
            >
              <span className={frame.skyFigure}>{figure}</span>
              <span className={frame.skyCopy}>
                <span className={frame.skyKicker}>
                  {item.kicker} <span className={frame.skyPage}>{item.page}</span>
                </span>
                <span className={frame.skyText}>{text}</span>
              </span>
            </Jump>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The nameplate. Full size with ears and skyline on the front page; a slim
 * running head on inside pages. It holds the page's single <h1>.
 */
export function Masthead() {
  const profile = useProfile();
  const { page, edition } = useEdition();
  const front = page === "A1";
  const { counts } = profile;

  return (
    <header className={cn(frame.masthead, !front && frame.compact)}>
      {front ? <Skyline /> : null}
      <div className={frame.nameplateRow}>
        {front ? (
          <div className={cn(frame.ear, frame.earLeft)}>
            <p className={frame.earKicker}>In this edition</p>
            <p>
              {counts.work} stories · {counts.projects} briefs · {counts.achievements} honors · {counts.skills} small ads
            </p>
          </div>
        ) : null}
        <h1 className={frame.nameplate}>
          <span className={frame.npTitle}>{MASTHEAD}</span>
          <span className={frame.npMotto}>
            The working life of <span className={frame.npName}>{profile.name}</span>, set in type
          </span>
        </h1>
        {front ? (
          <div className={cn(frame.ear, frame.earRight)}>
            <p className={frame.earKicker}>Letters to the editor</p>
            <p>
              <a href={`mailto:${profile.email}`} className={frame.earLink}>
                {profile.email}
              </a>
            </p>
          </div>
        ) : null}
      </div>
      <div className={frame.folioLine}>
        <span>
          Vol. {edition.volume} <span aria-hidden>·</span> No. {edition.number}
        </span>
        <span>Edition of {profile.now.label}</span>
        <span>Based in {profile.location.country}</span>
        <ExternalLink href={profile.website.href} className={frame.folioLink}>
          {profile.website.label}
        </ExternalLink>
      </div>
    </header>
  );
}
