"use client";

import { useEffect, useEffectEvent, useId, useRef } from "react";

import { ExternalLink, useProfile } from "@/portfolios/kit";

import styles from "./reader.module.css";

/**
 * A plain, fully semantic rendering of the entire profile, opened from the
 * collection navigator on every portfolio. It is the universal accessible
 * alternative for the more experimental experiences (games, 3D, terminals).
 * Uses a native modal <dialog>, which provides focus containment, an inert
 * background, and Escape-to-close for free.
 */
export function ReaderView({ onClose }: { onClose: () => void }) {
  const profile = useProfile();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const handleClose = useEffectEvent(onClose);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    const root = document.documentElement;
    const previousOverflow = root.style.overflow;
    root.style.overflow = "hidden";
    const onDialogClose = () => handleClose();
    dialog.addEventListener("close", onDialogClose);
    return () => {
      dialog.removeEventListener("close", onDialogClose);
      root.style.overflow = previousOverflow;
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className={styles.reader}
      aria-labelledby={titleId}
      onClick={(event) => {
        // Clicking the backdrop (the <dialog> element itself outside its children) closes the modal.
        if (event.target === dialogRef.current) dialogRef.current.close();
      }}
    >
      <div className={styles.bar}>
        <span>Text view</span>
        <button type="button" className={styles.close} onClick={() => dialogRef.current?.close()} autoFocus>
          Close <span aria-hidden>✕</span>
        </button>
      </div>

      <article className={styles.article}>
        <header>
          <h1 id={titleId}>{profile.name}</h1>
          <p className={styles.lede}>{profile.about}</p>
          <p>
            {profile.summaryParts.map((part, index) =>
              part.href ? (
                <ExternalLink key={index} href={part.href}>
                  {part.text}
                </ExternalLink>
              ) : (
                <span key={index}>{part.text}</span>
              ),
            )}
          </p>
          <ul className={styles.inline}>
            <li>
              <ExternalLink href={profile.location.href}>{profile.location.label}</ExternalLink>
            </li>
            <li>
              <a href={`mailto:${profile.email}`}>{profile.email}</a>
            </li>
            <li>
              <ExternalLink href={profile.website.href}>{profile.website.label}</ExternalLink>
            </li>
          </ul>
          <ul className={styles.inline} aria-label="Social profiles">
            {profile.socials.map((social) => (
              <li key={social.key}>
                <ExternalLink href={social.href}>{social.name}</ExternalLink>
              </li>
            ))}
          </ul>
        </header>

        <section aria-labelledby={`${titleId}-highlights`}>
          <h2 id={`${titleId}-highlights`}>At a glance</h2>
          <dl className={styles.facts}>
            {profile.highlights.map((item) => (
              <div key={item.id}>
                <dt>{item.title}</dt>
                <dd>{item.description}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section aria-labelledby={`${titleId}-work`}>
          <h2 id={`${titleId}-work`}>Experience</h2>
          {profile.work.map((job) => (
            <article key={job.id} className={styles.entry}>
              <h3>
                {job.title} · <ExternalLink href={job.href}>{job.company}</ExternalLink>
              </h3>
              <p className={styles.muted}>
                {job.period.label} · {job.period.duration} · {job.badges.join(" · ")}
              </p>
              {job.email ? (
                <p className={styles.muted}>
                  Contact: <a href={`mailto:${job.email}`}>{job.email}</a>
                </p>
              ) : null}
              <p>{job.description}</p>
              <ul>
                {job.bullets.map((bullet, index) => (
                  <li key={index}>
                    {bullet.text}
                    {bullet.links.length ? (
                      <>
                        {" "}
                        (
                        {bullet.links.map((link, linkIndex) => (
                          <span key={link.href + linkIndex}>
                            {linkIndex ? ", " : null}
                            <ExternalLink href={link.href}>{link.label}</ExternalLink>
                          </span>
                        ))}
                        )
                      </>
                    ) : null}
                  </li>
                ))}
              </ul>
            </article>
          ))}
        </section>

        <section aria-labelledby={`${titleId}-education`}>
          <h2 id={`${titleId}-education`}>Education</h2>
          <ul>
            {profile.education.map((item) => (
              <li key={item.id}>
                <strong>{item.degree}</strong> — {item.school}{" "}
                <span className={styles.muted}>({item.period.label})</span>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby={`${titleId}-skills`}>
          <h2 id={`${titleId}-skills`}>Skills</h2>
          <dl className={styles.facts}>
            {profile.skillGroups.map((group) => (
              <div key={group.id}>
                <dt>{group.label}</dt>
                <dd>{group.skills.join(", ")}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section aria-labelledby={`${titleId}-projects`}>
          <h2 id={`${titleId}-projects`}>Projects</h2>
          <ul className={styles.projects}>
            {profile.projects.map((project) => (
              <li key={project.id}>
                <ExternalLink href={project.href}>
                  <strong>{project.title}</strong>
                </ExternalLink>{" "}
                <span className={styles.muted}>
                  {project.kind}
                  {project.tags.length ? ` · ${project.tags.join(", ")}` : ""}
                </span>
                <br />
                {project.description}
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby={`${titleId}-achievements`}>
          <h2 id={`${titleId}-achievements`}>Achievements</h2>
          <ul>
            {profile.achievements.map((achievement) => (
              <li key={achievement.id}>
                {achievement.title}
                {achievement.references.map((reference) => (
                  <span key={reference.href}>
                    {" "}
                    · <ExternalLink href={reference.href}>{reference.label}</ExternalLink>
                  </span>
                ))}
              </li>
            ))}
          </ul>
        </section>
      </article>
    </dialog>
  );
}
