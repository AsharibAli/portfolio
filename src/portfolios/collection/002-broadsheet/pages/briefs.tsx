"use client";

import { cn, ExternalLink, plural, useProfile, type Project } from "@/portfolios/kit";

import atoms from "../atoms.module.css";
import { adsAnchor, briefAnchor, kindAnchor } from "../edition";
import { useEdition } from "../edition-context";
import pages from "../pages.module.css";
import { Jump, PageFoot, PageHead, Pencil } from "../parts";

/** B1 — every project as a news brief, filed by kind, in narrow ruled columns. */
export function Briefs() {
  const profile = useProfile();
  const { edition, mark } = useEdition();
  const marked = new Set(mark?.projectIds ?? []);

  return (
    <>
      <PageHead
        page="B1"
        title="Briefs"
        deck={`${plural(profile.counts.projects, "project")}, filed under ${plural(edition.projectsByKind.length, "kind")}`}
      />
      {mark ? <MarkNote /> : null}
      <nav className={pages.kindIndex} aria-label="Kinds of project">
        {edition.projectsByKind.map(({ kind, projects }) => (
          <Jump key={kind} page="B1" anchor={kindAnchor(kind)} arrow={null} variant="bare" className={pages.kindLink}>
            {kind} <span className={pages.kindCount}>{projects.length}</span>
          </Jump>
        ))}
      </nav>
      <div className={pages.briefs}>
        {edition.projectsByKind.map(({ kind, projects }) => (
          <section
            key={kind}
            id={kindAnchor(kind)}
            tabIndex={-1}
            className={cn(pages.kindGroup, atoms.anchor)}
            aria-labelledby={`${kindAnchor(kind)}-title`}
          >
            <h3 id={`${kindAnchor(kind)}-title`} className={pages.kindTitle}>
              {kind} <span className={pages.kindCount}>{projects.length}</span>
            </h3>
            {projects.map((project) => (
              <Brief key={project.id} project={project} marked={marked.has(project.id)} />
            ))}
          </section>
        ))}
      </div>
      <PageFoot page="B1" />
    </>
  );
}

function Brief({ project, marked }: { project: Project; marked: boolean }) {
  return (
    <article
      id={briefAnchor(project)}
      tabIndex={-1}
      className={cn(pages.brief, atoms.anchor)}
      data-marked={marked || undefined}
      aria-labelledby={`${briefAnchor(project)}-title`}
    >
      <h4 id={`${briefAnchor(project)}-title`} className={pages.briefTitle}>
        <ExternalLink href={project.href} className={pages.briefLink}>
          {project.title}
        </ExternalLink>
        {marked ? (
          <>
            <Pencil seed={project.id} />
            <span className="sr-only"> (circled)</span>
          </>
        ) : null}
      </h4>
      <p className={pages.briefText}>{project.description}</p>
      <p className={pages.briefMeta}>
        {project.tags.length ? <span>{project.tags.join(" · ")}</span> : null}
        <span className={pages.briefHost}>{project.host}</span>
      </p>
    </article>
  );
}

/** The note pinned above the briefs after following a classified ad here. */
function MarkNote() {
  const profile = useProfile();
  const { mark, setMark, edition } = useEdition();
  if (!mark) return null;
  const projects = profile.projects.filter((project) => mark.projectIds.includes(project.id));
  const group = edition.classified.find(({ ads }) => ads.some((ad) => ad.skill === mark.skill))?.group;
  return (
    <div className={pages.markNote}>
      <p className={pages.markLead}>
        <span className={pages.markKicker}>Circled in red</span> {plural(projects.length, "brief")} tagged{" "}
        {mark.tags.join(", ")}, from the ad for <strong>{mark.skill}</strong>.
      </p>
      <ul className={pages.markList}>
        {projects.map((project) => (
          <li key={project.id}>
            <Jump page="B1" anchor={briefAnchor(project)} arrow={null} variant="bare" className={atoms.inlineLink}>
              {project.title}
            </Jump>
          </li>
        ))}
      </ul>
      <div className={pages.markActions}>
        <button
          type="button"
          className={pages.markClear}
          onClick={() => {
            setMark(null);
            document.getElementById("bs-title-B1")?.focus({ preventScroll: true });
          }}
        >
          Rub out the marks
        </button>
        {group ? (
          <Jump page="C1" anchor={adsAnchor(group)} arrow="back">
            Back to the classifieds
          </Jump>
        ) : null}
      </div>
    </div>
  );
}
