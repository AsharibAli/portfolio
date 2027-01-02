"use client";

import { cn, ExternalLink, SocialIcon, useProfile } from "@/portfolios/kit";

import atoms from "../atoms.module.css";
import { ANCHOR, MASTHEAD } from "../edition";
import pages from "../pages.module.css";
import { PageFoot, PageHead } from "../parts";

/** C2 — the back page: the address for letters, the bureaus (socials), the wire and the colophon. */
export function Letters() {
  const profile = useProfile();
  const wire = [
    { label: "JSON", href: profile.endpoints.json },
    { label: "Markdown", href: profile.endpoints.markdown },
    { label: "llms.txt", href: profile.endpoints.llms },
  ];

  return (
    <>
      <PageHead page="C2" title="Letters" deck="How to reach the editor, and where else the work is published" />
      <div className={cn(atoms.band, pages.lettersBand)}>
        <section
          id={ANCHOR.desk}
          tabIndex={-1}
          className={cn(pages.desk, atoms.anchor, atoms.d6)}
          aria-labelledby="bs-desk"
        >
          <p className={atoms.kicker}>The letters desk</p>
          <h3 id="bs-desk" className={pages.deskTitle}>
            Write to {profile.firstName}
          </h3>
          <a className={pages.email} href={`mailto:${profile.email}`}>
            {profile.email}
          </a>
          <dl className={pages.deskFacts}>
            <div>
              <dt>Online edition</dt>
              <dd>
                <ExternalLink href={profile.website.href} className={atoms.inlineLink}>
                  {profile.website.label}
                </ExternalLink>
              </dd>
            </div>
            <div>
              <dt>Based in</dt>
              <dd>{profile.location.country}</dd>
            </div>
          </dl>
        </section>

        <section
          id={ANCHOR.bureaus}
          tabIndex={-1}
          className={cn(pages.bureaus, atoms.anchor, atoms.d6)}
          aria-labelledby="bs-bureaus"
        >
          <h3 id="bs-bureaus" className={atoms.boxTitle}>
            Bureaus
          </h3>
          <ul className={pages.bureauList}>
            {profile.socials.map((social) => (
              <li key={social.href}>
                <ExternalLink href={social.href} className={pages.bureau}>
                  <SocialIcon social={social} className={pages.bureauIcon} />
                  <span className={pages.bureauName}>{social.name}</span>
                  <span className={pages.bureauHandle}>{social.handle}</span>
                </ExternalLink>
              </li>
            ))}
          </ul>
        </section>

        <section className={cn(pages.wire, atoms.d6)} aria-labelledby="bs-wire">
          <h3 id="bs-wire" className={atoms.boxTitle}>
            On the wire
          </h3>
          <p className={pages.wireText}>The same edition, machine-readable:</p>
          <ul className={pages.wireList}>
            {wire.map((item) => (
              <li key={item.href}>
                <a href={item.href} className={pages.wireLink}>
                  {item.label} <span className={pages.wirePath}>{item.href}</span>
                </a>
              </li>
            ))}
          </ul>
        </section>

        <section className={cn(pages.colophon, atoms.d6)} aria-labelledby="bs-colophon">
          <h3 id="bs-colophon" className={atoms.boxTitle}>
            Colophon
          </h3>
          <p>
            {MASTHEAD} is set in Libre Caslon Display, Newsreader and Oswald, on newsprint the colour of old
            cream. Every story, brief, honor and ad in this edition is drawn from one résumé file; the counts are
            counted, not claimed.
          </p>
        </section>
      </div>
      <p className={pages.endmark}>
        <span aria-hidden>— 30 —</span>
        <span className="sr-only">End of the edition.</span>
      </p>
      <PageFoot page="C2" />
    </>
  );
}
