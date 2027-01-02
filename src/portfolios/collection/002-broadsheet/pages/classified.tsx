"use client";

import { cn, pad, plural, useProfile } from "@/portfolios/kit";

import atoms from "../atoms.module.css";
import { adsAnchor, ANCHOR } from "../edition";
import { useEdition } from "../edition-context";
import pages from "../pages.module.css";
import { Jump, PageFoot, PageHead } from "../parts";

/**
 * "…, B1 ▸": the comma, the page and the arrow are glued, so a long tag list
 * never strands the page reference or the arrow alone on the next line.
 */
function PageRef({ page }: { page: string }) {
  return (
    <>
      {", "}
      <span className={pages.adPage}>
        {page}
        <span className={atoms.arrow} aria-hidden />
      </span>
    </>
  );
}

/**
 * C1 — the skills as two-line small ads under reversed category bars. An ad
 * whose skill is also a project tag sends the reader to B1 with those briefs
 * circled in red pencil. The Almanac runs at the foot of the same column
 * flow, so the columns balance (no empty rail) whatever the number of ads.
 */
export function Classified() {
  const profile = useProfile();
  const { edition, setMark } = useEdition();
  const briefsPage = "B1";

  return (
    <>
      <PageHead page="C1" title="Classified" deck={`${plural(profile.counts.skills, "skill")}, two lines apiece`} />
      <div className={atoms.band}>
        <div className={cn(pages.ads, atoms.d12)}>
          {edition.classified.map(({ group, ads }) => (
            <section
              key={group.id}
              id={adsAnchor(group)}
              tabIndex={-1}
              className={cn(pages.adGroup, atoms.anchor)}
              aria-labelledby={`${adsAnchor(group)}-title`}
            >
              <h3 id={`${adsAnchor(group)}-title`} className={pages.adCategory}>
                {group.label}
              </h3>
              <ul className={pages.adList}>
                {ads.map((ad) => (
                  <li key={ad.skill} className={cn(pages.ad, ad.projectIds.length > 0 && pages.adDisplay)}>
                    <p className={pages.adLine}>
                      <strong className={pages.adSkill}>{ad.skill}</strong>
                      <span className={pages.adBox}>Box {pad(ad.box, 2)}</span>
                    </p>
                    <p className={pages.adLine}>
                      {ad.projectIds.length ? (
                        <Jump
                          page={briefsPage}
                          arrow={null}
                          className={pages.adJump}
                          onBeforeTurn={() => setMark({ skill: ad.skill, tags: ad.tags, projectIds: ad.projectIds })}
                          aria-label={`${ad.skill}: ${plural(ad.projectIds.length, "brief")} tagged ${ad.tags.join(", ")} — circle them on page ${briefsPage}`}
                        >
                          {plural(ad.projectIds.length, "brief")} tagged {ad.tags.join(", ")}
                          <PageRef page={briefsPage} />
                        </Jump>
                      ) : (
                        <Jump
                          page="C2"
                          anchor={ANCHOR.desk}
                          arrow={null}
                          className={pages.adJump}
                          aria-label={`${ad.skill}: inquire within, page C2`}
                        >
                          Inquire within
                          <PageRef page="C2" />
                        </Jump>
                      )}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          ))}
          <aside
            id={ANCHOR.almanac}
            tabIndex={-1}
            className={cn(pages.almanac, atoms.anchor)}
            aria-labelledby="bs-almanac"
          >
            <h3 id="bs-almanac" className={cn(atoms.boxTitle, pages.almanacTitle)}>
              The Almanac
            </h3>
            <dl className={pages.almanacList}>
              {edition.almanac.map((item) => (
                <div key={item.id} className={pages.almanacItem}>
                  <dt>{item.title}</dt>
                  <dd>{item.description}</dd>
                </div>
              ))}
            </dl>
            <p className={cn(atoms.agate, pages.almanacNote)}>As listed in the résumé.</p>
          </aside>
        </div>
      </div>
      <PageFoot page="C1" />
    </>
  );
}
