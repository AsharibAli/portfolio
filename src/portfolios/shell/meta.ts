import type { Metadata, Viewport } from "next";

import { TOTAL_DAYS } from "@/lib/launch";
import { getCategory, getPortfolio } from "@/portfolios/registry";
import { pad } from "@/portfolios/kit/utils";

/** Per-route metadata for every portfolio route (the root layout supplies the rest). */
export function portfolioMetadata(id: number): Metadata {
  const entry = getPortfolio(id);
  const category = getCategory(entry.category);
  const title = `${entry.title} — Portfolio ${pad(id)}`;
  const description = `${entry.tagline}. Experience ${id} of ${TOTAL_DAYS}: Asharib Ali's résumé reimagined (${category.label}).`;
  const image = { url: `/previews/og/${id}.jpg`, width: 1200, height: 630, alt: `${entry.title} — portfolio ${id} of ${TOTAL_DAYS}` };

  return {
    title,
    description,
    alternates: { canonical: `/${id}` },
    openGraph: {
      title: `${title} | Asharib Ali`,
      description,
      url: `/${id}`,
      siteName: "Asharib Ali Portfolio",
      type: "website",
      locale: "en_US",
      images: [image],
    },
    twitter: {
      card: "summary_large_image",
      title: `${title} | Asharib Ali`,
      description,
      images: [image.url],
      creator: "@0xAsharib",
      site: "@0xAsharib",
    },
  };
}

export function portfolioViewport(id: number): Viewport {
  const entry = getPortfolio(id);
  return { themeColor: entry.palette.bg, colorScheme: entry.scheme };
}
