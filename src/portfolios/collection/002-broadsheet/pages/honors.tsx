"use client";

import { cn, ExternalLink, hostOf, plural, useProfile, type Achievement } from "@/portfolios/kit";

import atoms from "../atoms.module.css";
import { honorAnchor, honorKindAnchor, monthYear, numberWord } from "../edition";
import { useEdition } from "../edition-context";
import pages from "../pages.module.css";
import { PageFoot, PageHead } from "../parts";

/**
 * B2 — the honors. The largest group is set as a results column (agate with
 * leaders); the rest as boxed notices, the way a paper prints announcements.
 */
export function Honors() {
  const profile = useProfile();
  const { edition } = useEdition();
  const [feature, ...notices] = edition.honorsByKind;

  return (
    <>
      <PageHead
        page="B2"
        title="Honors"
        deck={`${plural(profile.counts.achievements, "honor")} on file, in ${numberWord(edition.honorsByKind.length)} departments`}
      />
      <div className={cn(atoms.band, pages.honorsBand)}>
        {feature ? (
          <section
            id={honorKindAnchor(feature.kind)}
            tabIndex={-1}
            className={cn(pages.results, atoms.anchor, atoms.d4)}
            aria-labelledby={`${honorKindAnchor(feature.kind)}-title`}
          >
            <p className={atoms.kicker}>Results</p>
            <h3 id={`${honorKindAnchor(feature.kind)}-title`} className={pages.resultsTitle}>
              {feature.label} <span className={pages.groupCount}>{feature.items.length}</span>
            </h3>
            <ol className={pages.resultList}>
              {feature.items.map((achievement, index) => (
                <li key={achievement.id} id={honorAnchor(achievement)} tabIndex={-1} className={cn(pages.result, atoms.anchor)}>
                  <span className={pages.resultRank} aria-hidden>
                    {String(index + 1).padStart(2, "0")}
                  </span>
                  <span className={pages.resultTitle}>{achievement.title}</span>
                  <References achievement={achievement} />
                </li>
              ))}
            </ol>
          </section>
        ) : null}
        <div className={cn(pages.notices, atoms.d8)}>
          {notices.map((group) => (
            <section
              key={group.kind}
              id={honorKindAnchor(group.kind)}
              tabIndex={-1}
              className={cn(pages.noticeGroup, atoms.anchor)}
              aria-labelledby={`${honorKindAnchor(group.kind)}-title`}
            >
              <h3 id={`${honorKindAnchor(group.kind)}-title`} className={pages.noticeHeading}>
                {group.label} <span className={pages.groupCount}>{group.items.length}</span>
              </h3>
              <ul className={pages.noticeList}>
                {group.items.map((achievement) => (
                  <li key={achievement.id} id={honorAnchor(achievement)} tabIndex={-1} className={cn(pages.notice, atoms.anchor)}>
                    <p className={pages.noticeTitle}>{achievement.title}</p>
                    <References achievement={achievement} />
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
      <PageFoot page="B2" />
    </>
  );
}

function References({ achievement }: { achievement: Achievement }) {
  if (!achievement.references.length) return null;
  return (
    <span className={pages.honorRefs}>
      {achievement.references.map((reference) => (
        <ExternalLink key={reference.href} href={reference.href} className={pages.honorRef}>
          <span className="sr-only">{achievement.title}, </span>
          {reference.label}
          <span className={pages.honorHost}>
            {" "}
            {hostOf(reference.href)}
            {reference.postedOn ? `, posted ${monthYear(reference.postedOn)}` : ""}
          </span>
        </ExternalLink>
      ))}
    </span>
  );
}
