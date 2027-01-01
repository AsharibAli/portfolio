"use client";

import { Fragment } from "react";

import { Section } from "@/components/ui/section";

interface SummaryLink {
  label: string;
  url: string;
}

interface AboutSectionProps {
  summary: string;
  links?: readonly SummaryLink[];
}

const REGEX_SPECIALS = /[.*+?^${}()|[\]\\]/g;

/**
 * The summary in resume-data.json stays plain text — it is the same string the
 * page metadata, OpenGraph cards, and JSON-LD read — so links are applied as an
 * overlay here: split the sentence on the configured labels and anchor only
 * those spans. Labels that are absent from the text simply never match.
 */
function withLinks(summary: string, links: readonly SummaryLink[]) {
  if (!links.length) return summary;

  const hrefByLabel = new Map(links.map(({ label, url }) => [label, url]));
  const pattern = new RegExp(
    `(${links.map(({ label }) => label.replace(REGEX_SPECIALS, "\\$&")).join("|")})`,
    "g",
  );

  return summary.split(pattern).map((part, index) => {
    const href = hrefByLabel.get(part);
    if (!href) return <Fragment key={index}>{part}</Fragment>;
    return (
      <a
        key={index}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="link-hover font-medium text-foreground underline decoration-muted-foreground/40 underline-offset-4 hover:decoration-foreground"
      >
        {part}
      </a>
    );
  });
}

export function AboutSection({ summary, links = [] }: AboutSectionProps) {
  return (
    <Section className="card surface-panel p-5 sm:p-6">
      <h2 className="text-2xl font-semibold">About</h2>
      <p className="text-sm leading-relaxed text-muted-foreground sm:text-base sm:leading-normal print:text-[12px]">
        {withLinks(summary, links)}
      </p>
    </Section>
  );
}
