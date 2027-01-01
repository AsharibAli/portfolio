"use client";

import { useMemo, useRef, useState, type ReactNode } from "react";

import {
  ExternalLink,
  pad,
  SocialIcon,
  useInView,
  useKey,
  useProfile,
  type ProjectKind,
} from "@/portfolios/kit";
import { useSingleKeyShortcuts } from "@/portfolios/kit/shortcuts";

import { grotesk } from "./fonts";
import styles from "./swiss.module.css";

/**
 * 001 — Swiss Grid.
 * The International Typographic Style: one grotesk, a strict twelve-column
 * grid, flush-left rag, numbered sections, and a single red. Press G (or the
 * Grid button) to reveal the columns everything snaps to.
 */
export default function SwissGrid() {
  const profile = useProfile();
  const [gridVisible, setGridVisible] = useState(false);
  const [kind, setKind] = useState<ProjectKind | "All">("All");

  useKey(["g", "G"], () => setGridVisible((value) => !value));
  const keysOn = useSingleKeyShortcuts();

  const projects = useMemo(
    () => (kind === "All" ? profile.projects : profile.projects.filter((project) => project.kind === kind)),
    [kind, profile.projects],
  );

  const sections = [
    { id: "profile", label: "Profile" },
    { id: "experience", label: "Experience" },
    { id: "projects", label: "Projects" },
    { id: "recognition", label: "Recognition" },
    { id: "skills", label: "Skills" },
    { id: "education", label: "Education" },
    { id: "contact", label: "Contact" },
  ] as const;

  return (
    <div className={`${grotesk.variable} ${styles.page}`}>
      <a className={styles.skip} href="#swiss-main">
        Skip to content
      </a>

      <header className={styles.masthead}>
        <span className={styles.mark} aria-hidden>
          {profile.initials}
        </span>
        <nav className={styles.toc} aria-label="Sections">
          {sections.map((section, index) => (
            <a key={section.id} href={`#${section.id}`}>
              <span className={styles.tocNumber}>{pad(index + 1, 2)}</span> {section.label}
            </a>
          ))}
        </nav>
        <button
          type="button"
          className={styles.gridToggle}
          aria-pressed={gridVisible}
          onClick={() => setGridVisible((value) => !value)}
        >
          Grid{keysOn ? <> <kbd>G</kbd></> : null}
        </button>
      </header>

      <main id="swiss-main" className={styles.main}>
        <section className={styles.hero} aria-labelledby="swiss-name">
          <p className={styles.heroMeta}>
            <ExternalLink href={profile.location.href} className={styles.metaLink}>
              Based in {profile.location.country}
            </ExternalLink>
            <span>{profile.now.label}</span>
          </p>
          <h1 id="swiss-name" className={styles.name}>
            <span>{profile.firstName}</span>
            <span>
              {profile.lastName}
              <span className={styles.full}>.</span>
            </span>
          </h1>
          <p className={styles.vertical}>
            <span className={styles.verticalLabel}>Now</span>{" "}
            {profile.currentWork.map((job) => job.company).join(" / ")}
          </p>
          <p className={styles.about}>{profile.about}.</p>
          <dl className={styles.index}>
            {[
              ["Roles", profile.counts.work],
              ["Projects", profile.counts.projects],
              ["Awards", profile.counts.achievements],
              ["Skills", profile.counts.skills],
            ].map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{pad(Number(value), 2)}</dd>
              </div>
            ))}
          </dl>
        </section>

        <Section id="profile" number={1} title="Profile">
          <p className={styles.lead}>
            {profile.summaryParts.map((part, index) =>
              part.href ? (
                <ExternalLink key={index} href={part.href} className={styles.inlineLink}>
                  {part.text}
                </ExternalLink>
              ) : (
                <span key={index}>{part.text}</span>
              ),
            )}
          </p>
          <dl className={styles.facts}>
            {profile.highlights.map((item) => (
              <div key={item.id} className={styles.fact}>
                <dt>{item.title}</dt>
                <dd>
                  {item.metric ? (
                    <>
                      <span className={styles.factFigure}>
                        {item.metric.lead ? `${item.metric.lead} ` : ""}
                        {item.metric.display}
                      </span>{" "}
                      {item.metric.unit}
                    </>
                  ) : (
                    item.description
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </Section>

        <Section id="experience" number={2} title="Experience">
          <ol className={styles.jobs}>
            {profile.work.map((job) => (
              <li key={job.id} className={styles.job}>
                <p className={styles.jobYears}>
                  <span>{job.period.start.label}</span>
                  <span aria-hidden>—</span>
                  <span>{job.period.end.label}</span>
                </p>
                <div className={styles.jobBody}>
                  <h3 className={styles.jobCompany}>
                    <ExternalLink href={job.href}>{job.company}</ExternalLink>
                  </h3>
                  <p className={styles.jobTitle}>
                    {job.title} · {job.badges.join(" · ")} · {job.period.duration}
                  </p>
                  {job.email ? (
                    <p className={styles.jobContact}>
                      <span className={styles.jobContactLabel}>Contact</span>
                      <a className={styles.jobEmail} href={`mailto:${job.email}`}>
                        {job.email}
                      </a>
                    </p>
                  ) : null}
                  <p className={styles.jobDescription}>{job.description}</p>
                  <ul className={styles.bullets}>
                    {job.bullets.map((bullet, index) => (
                      <li key={index}>
                        <span>{bullet.text}</span>
                        {bullet.links.length ? (
                          <span className={styles.bulletLinks}>
                            {bullet.links.map((link) => (
                              <ExternalLink key={link.href + link.label} href={link.href}>
                                {link.label}
                              </ExternalLink>
                            ))}
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              </li>
            ))}
          </ol>
        </Section>

        <Section id="projects" number={3} title="Projects">
          <div className={styles.filters} role="group" aria-label="Filter projects by kind">
            {(["All", ...profile.projectKinds.map((entry) => entry.kind)] as const).map((option) => {
              const count =
                option === "All"
                  ? profile.counts.projects
                  : (profile.projectKinds.find((entry) => entry.kind === option)?.count ?? 0);
              return (
                <button
                  key={option}
                  type="button"
                  className={styles.filter}
                  aria-pressed={kind === option}
                  onClick={() => setKind(option)}
                >
                  {option} <span className={styles.filterCount}>{count}</span>
                </button>
              );
            })}
          </div>
          <p className={styles.srOnly} aria-live="polite">
            Showing {projects.length} {kind === "All" ? "" : kind} project{projects.length === 1 ? "" : "s"}
          </p>
          <ol className={styles.projects}>
            {projects.map((project) => (
              <li key={project.id} className={styles.project}>
                <span className={styles.projectNumber}>{pad(project.index + 1, 2)}</span>
                <h3 className={styles.projectTitle}>
                  <ExternalLink href={project.href}>{project.title}</ExternalLink>
                </h3>
                <p className={styles.projectDescription}>{project.description}</p>
                <p className={styles.projectTags}>
                  <span className={styles.projectKind}>{project.kind}</span>
                  {project.tags.join(" / ")}
                </p>
              </li>
            ))}
          </ol>
        </Section>

        <Section id="recognition" number={4} title="Recognition">
          <div className={styles.awardGroups}>
            {profile.achievementKinds.map((group) => (
              <div key={group.kind} className={styles.awardGroup}>
                <h3 className={styles.awardHeading}>
                  {group.label} <span>{pad(group.count, 2)}</span>
                </h3>
                <ul className={styles.awards}>
                  {profile.achievements
                    .filter((achievement) => achievement.kind === group.kind)
                    .map((achievement) => (
                      <li key={achievement.id}>
                        {achievement.href ? (
                          <ExternalLink href={achievement.href}>{achievement.title}</ExternalLink>
                        ) : (
                          achievement.title
                        )}
                        {achievement.references.length > 1
                          ? achievement.references.slice(1).map((reference) => (
                              <ExternalLink key={reference.href} href={reference.href} className={styles.extraRef}>
                                {reference.label}
                              </ExternalLink>
                            ))
                          : null}
                      </li>
                    ))}
                </ul>
              </div>
            ))}
          </div>
        </Section>

        <Section id="skills" number={5} title="Skills">
          <div className={styles.skillGroups}>
            {profile.skillGroups.map((group) => (
              <div key={group.id}>
                <h3 className={styles.skillHeading}>{group.label}</h3>
                <ul className={styles.skills}>
                  {group.skills.map((skill) => (
                    <li key={skill}>{skill}</li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </Section>

        <Section id="education" number={6} title="Education">
          <ol className={styles.education}>
            {profile.education.map((item) => (
              <li key={item.id}>
                <span className={styles.eduYears}>{item.period.label}</span>
                <span className={styles.eduDegree}>{item.degree}</span>
                <span className={styles.eduSchool}>{item.school}</span>
              </li>
            ))}
          </ol>
        </Section>

        <Section id="contact" number={7} title="Contact">
          <a className={styles.email} href={`mailto:${profile.email}`}>
            {profile.email}
          </a>
          <ul className={styles.socials}>
            {profile.socials.map((social) => (
              <li key={social.key}>
                <ExternalLink href={social.href} className={styles.social}>
                  <SocialIcon social={social} className={styles.socialIcon} />
                  <span className={styles.socialName}>{social.name}</span>
                  <span className={styles.socialHandle}>{social.handle}</span>
                </ExternalLink>
              </li>
            ))}
          </ul>
          <p className={styles.colophon}>
            <ExternalLink href={profile.website.href}>{profile.website.label}</ExternalLink> · Set in Inter Tight on a
            twelve-column grid · {profile.now.year}
          </p>
        </Section>
      </main>

      <div className={styles.grid} data-visible={gridVisible || undefined} aria-hidden>
        {Array.from({ length: 12 }, (_, index) => (
          <span key={index} />
        ))}
      </div>
    </div>
  );
}

function Section({ id, number, title, children }: { id: string; number: number; title: string; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const inView = useInView(ref);
  return (
    <section ref={ref} id={id} className={styles.section} data-in-view={inView || undefined} aria-labelledby={`${id}-title`}>
      <div className={styles.sectionHead}>
        <span className={styles.sectionNumber} aria-hidden>
          {pad(number, 2)}
        </span>
        <h2 id={`${id}-title`} className={styles.sectionTitle}>
          {title}
        </h2>
      </div>
      <div className={styles.sectionBody}>{children}</div>
    </section>
  );
}
