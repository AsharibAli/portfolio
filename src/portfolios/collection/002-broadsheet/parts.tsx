"use client";

import Image from "next/image";
import type { AnchorHTMLAttributes, ReactNode } from "react";

import {
  avatarImage,
  cn,
  ExternalLink,
  hashString,
  hostOf,
  seededRandom,
  useProfile,
  type Link,
  type WorkItem,
} from "@/portfolios/kit";

import atoms from "./atoms.module.css";
import {
  ANCHOR,
  MASTHEAD,
  monthYear,
  numberWord,
  pageIndex,
  PAGES,
  storyAnchor,
  teaserAnchor,
  type PageId,
} from "./edition";
import { useEdition } from "./edition-context";

/* ── Jump lines ────────────────────────────────────────────────────────── */

interface JumpProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href" | "onClick"> {
  page: PageId;
  anchor?: string | null;
  /** Arrow glyph after ("forward"), before ("back") or none. */
  arrow?: "forward" | "back" | null;
  /** "line" = the red gothic jump line; "bare" = unstyled (caller styles it). */
  variant?: "line" | "bare";
  /** Runs just before the page turns (e.g. to set red-pencil marks). */
  onBeforeTurn?: () => void;
  children: ReactNode;
}

/**
 * "Continued on A2". A real link to the fragment (so it can be opened in a
 * new tab or shared); a plain click turns the page in place.
 */
export function Jump({
  page,
  anchor = null,
  arrow = "forward",
  variant = "line",
  onBeforeTurn,
  className,
  children,
  ...rest
}: JumpProps) {
  const { turnTo } = useEdition();
  return (
    <a
      {...rest}
      href={`#${anchor ?? page}`}
      data-to={page}
      className={cn(variant === "line" && atoms.jump, className)}
      onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        onBeforeTurn?.();
        turnTo(page, anchor);
      }}
    >
      {arrow === "back" ? <span className={cn(atoms.arrow, atoms.arrowBack)} aria-hidden /> : null}
      {children}
      {arrow === "forward" ? <span className={atoms.arrow} aria-hidden /> : null}
    </a>
  );
}

/* ── Read-more references ──────────────────────────────────────────────── */

export function Refs({ links, label = "Read more" }: { links: Link[]; label?: string }) {
  if (!links.length) return null;
  const stacked = links.length > 2;
  return (
    <p className={cn(atoms.refs, stacked && atoms.refsStacked)}>
      <span className={atoms.refsLabel}>{label}</span>
      {links.map((link) => (
        <ExternalLink key={`${link.href}-${link.label}`} href={link.href} className={atoms.ref}>
          <span className={atoms.refText}>
            <span className={atoms.refLabel}>{link.label}</span>
            <span className={atoms.refHost}>
              {" "}
              {hostOf(link.href)}
              {link.postedOn ? `, posted ${monthYear(link.postedOn)}` : ""}
            </span>
          </span>
        </ExternalLink>
      ))}
    </p>
  );
}

/* ── Stories ───────────────────────────────────────────────────────────── */

interface StoryProps {
  job: WorkItem;
  /** The page whose teaser jumped here — prints "Continued from …". */
  from?: PageId | null;
  /** "lead" = display headline and a drop cap. */
  size?: "lead" | "standard";
  className?: string;
  children?: ReactNode;
}

/** One work entry as a story: description verbatim, bullets as paragraphs, links as refs. */
export function Story({ job, from = null, size = "standard", className, children }: StoryProps) {
  const profile = useProfile();
  const { edition } = useEdition();
  const anchor = storyAnchor(job);
  const lead = size === "lead";
  const indexPage = edition.anchors.get(ANCHOR.challenges) ?? "A2";

  return (
    <article
      id={anchor}
      tabIndex={-1}
      className={cn(atoms.story, atoms.anchor, className)}
      aria-labelledby={`${anchor}-title`}
    >
      <div className={atoms.kicker}>
        {from ? (
          <Jump page={from} anchor={teaserAnchor(job)} arrow="back" className={atoms.jumpHead}>
            Continued from {from}
          </Jump>
        ) : null}
        <span>{job.badges.join(" · ")}</span>
      </div>
      <h3 id={`${anchor}-title`} className={cn(atoms.headline, lead && atoms.headlineLead)}>
        {job.title} at {job.company}
      </h3>
      <p className={atoms.deck}>
        {job.period.label} <span aria-hidden>·</span> {job.period.duration}
      </p>
      <p className={atoms.byline}>
        <span>By {profile.name}</span>
        <span className={atoms.bylineLinks}>
          <ExternalLink href={job.href} className={atoms.bylineLink}>
            {hostOf(job.href)}
          </ExternalLink>
          {job.email ? (
            <a href={`mailto:${job.email}`} className={cn(atoms.bylineLink, atoms.bylineEmail)}>
              {job.email}
            </a>
          ) : null}
        </span>
      </p>
      <div className={atoms.body}>
        <p className={atoms.para}>
          <span className={atoms.dateline}>{job.badges[0] ?? job.company} — </span>
          {job.description}
        </p>
        {job.bullets.map((bullet, index) => {
          const noteIndex = edition.challengeNotes.findIndex((entry) => entry.jobId === job.id && entry.text === bullet.text);
          const rows = edition.challengeRows.filter((row) => row.note === noteIndex);
          // Links that made it into the Challenge Index are printed there, with their figures.
          const tabled = new Set(rows.map((row) => row.href));
          const links = bullet.links.filter((link) => !tabled.has(link.href));
          return (
            <div key={index} className={atoms.item}>
              <p className={cn(atoms.para, atoms.indent)}>{bullet.text}</p>
              <Refs links={links} />
              {rows.length ? (
                <p className={atoms.refs}>
                  <Jump page={indexPage} anchor={ANCHOR.challenges}>
                    Participants for all {numberWord(rows.length)}: the Challenge Index
                  </Jump>
                </p>
              ) : null}
            </div>
          );
        })}
      </div>
      {children}
    </article>
  );
}

/* ── Page head and foot (inside pages) ─────────────────────────────────── */

export function PageHead({ page, title, deck }: { page: PageId; title: string; deck: ReactNode }) {
  return (
    <header className={atoms.pageHead}>
      <p className={atoms.pageFolio} aria-hidden>
        {page}
      </p>
      <h2 id={`bs-title-${page}`} tabIndex={-1} className={atoms.pageTitle}>
        <span className="sr-only">Page {page}: </span>
        {title}
      </h2>
      <p className={atoms.pageDeck}>{deck}</p>
    </header>
  );
}

export function PageFoot({ page }: { page: PageId }) {
  const profile = useProfile();
  const index = pageIndex(page);
  const previous = PAGES[index - 1];
  const next = PAGES[index + 1];
  return (
    <footer className={atoms.pageFoot}>
      <p className={atoms.footFolio}>
        {page} <span aria-hidden>·</span> {MASTHEAD} <span aria-hidden>·</span> Edition of {profile.now.label}
        <span className={atoms.keyHint}>
          {" "}
          <span aria-hidden>·</span> Turn pages with <kbd>←</kbd> <kbd>→</kbd>
        </span>
      </p>
      <nav className={atoms.footTurns} aria-label={`Turn from page ${page}`}>
        {previous ? (
          <Jump page={previous.id} arrow="back">
            {previous.id} {previous.section}
          </Jump>
        ) : null}
        {next ? (
          <Jump page={next.id}>
            Turn to {next.id} {next.section}
          </Jump>
        ) : (
          <Jump page="A1" arrow="back">
            Back to the front page
          </Jump>
        )}
      </nav>
    </footer>
  );
}

/* ── Halftone portrait ─────────────────────────────────────────────────── */

export function Halftone({ alt, sizes, preload = false }: { alt: string; sizes: string; preload?: boolean }) {
  return (
    <div className={atoms.halftoneFrame}>
      <div className={atoms.halftone}>
        <Image src={avatarImage} alt={alt} fill sizes={sizes} preload={preload} className={atoms.halftoneImage} />
        <span className={atoms.halftoneScreen} aria-hidden />
      </div>
    </div>
  );
}

/* ── Red pencil ────────────────────────────────────────────────────────── */

/**
 * A hand-drawn red ring, a little different for every seed: an ellipse
 * around the title (four jittered quarter arcs) whose stroke overshoots its
 * own start, the way a pen does.
 */
export function Pencil({ seed }: { seed: string }) {
  const rand = seededRandom(hashString(seed));
  const j = (amount: number) => Math.round((rand() - 0.5) * amount * 10) / 10;
  const k = 0.5523;
  const [cx, cy, rx, ry] = [100, 34, 108, 40];
  const point = (x: number, y: number, jitter = 5) => `${Math.round((x + j(jitter)) * 10) / 10} ${Math.round((y + j(jitter * 0.6)) * 10) / 10}`;
  const d = [
    `M ${point(cx - rx, cy + 3, 3)}`,
    `C ${point(cx - rx, cy - ry * k)}, ${point(cx - rx * k, cy - ry)}, ${point(cx, cy - ry)}`,
    `C ${point(cx + rx * k, cy - ry)}, ${point(cx + rx, cy - ry * k)}, ${point(cx + rx, cy)}`,
    `C ${point(cx + rx, cy + ry * k)}, ${point(cx + rx * k, cy + ry)}, ${point(cx, cy + ry)}`,
    `C ${point(cx - rx * k, cy + ry)}, ${point(cx - rx + 2, cy + ry * k)}, ${point(cx - rx + 2, cy - 4, 3)}`,
    `C ${point(cx - rx + 4, cy - 18, 3)}, ${point(cx - rx + 26, cy - ry + 4, 3)}, ${point(cx - rx + 52, cy - ry - 3, 4)}`,
  ].join(" ");
  return (
    <svg className={atoms.pencil} viewBox="-8 -6 216 80" preserveAspectRatio="none" aria-hidden focusable="false">
      <path d={d} pathLength={1} />
    </svg>
  );
}
