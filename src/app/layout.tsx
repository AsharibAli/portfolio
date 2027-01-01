import type { Metadata, Viewport } from "next";
import { Plus_Jakarta_Sans, Newsreader } from "next/font/google";

import "./globals.css";
import React from "react";
import Script from "next/script";
import { resumeData } from "@/lib/data";
import { THEME_CHROME, THEME_CHROME_SELECTOR } from "@/lib/theme-chrome";

const SITE_URL = "https://www.asharib.xyz";
const SITE_TITLE = "Asharib Ali | AI & Cloud-Native Developer, Tech Educator";

/**
 * Single source of truth for every description surface — meta, OpenGraph,
 * Twitter, Pinterest, and JSON-LD — read straight from the same field the
 * About section renders, so the two can never drift apart.
 */
const SITE_DESCRIPTION = resumeData.summary;

export const metadata: Metadata = {
  title: {
    default: SITE_TITLE,
    template: "%s | Asharib Ali",
  },
  description: SITE_DESCRIPTION,

  openGraph: {
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    url: SITE_URL,
    siteName: "Asharib Ali Portfolio",
    images: [
      {
        url: "/og.png",
        width: 1500,
        height: 500,
        alt: "Asharib Ali - AI & Cloud-Native Developer, Tech Educator",
        type: "image/png",
      },
    ],
    locale: "en_US",
    type: "profile",
    countryName: "Pakistan",
  },

  twitter: {
    card: "summary_large_image",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    images: ["/og.png"],
    creator: "@0xAsharib",
    site: "@0xAsharib",
  },

  metadataBase: new URL(SITE_URL),
  alternates: {
    canonical: "/",
    types: {
      "application/json": "/api/profile",
    },
  },

  manifest: "/manifest.json",

  keywords: [
    "Asharib Ali",
    "AI Engineer",
    "Blockchain Developer",
    "Full Stack Developer",
    "Agentic AI",
    "Cloud Native",
    "EduHub CTO",
    "EduChain",
    "GIAIC Teacher",
    "Tech Educator Pakistan",
    "AI Education",
    "Blockchain Education",
    "Web3 Developer",
    "Solidity Developer",
    "Next.js Developer",
    "TypeScript Developer",
    "Python Developer",
    "Tech Community Manager",
    "Programming Instructor",
    "Open Source Contributor",
    "Hackathon Winner",
    "GIAIC",
    "PIAIC",
    "Panaverse",
  ],
  authors: [{ name: "Asharib Ali", url: SITE_URL }],
  creator: "Asharib Ali",
  publisher: "Asharib Ali",
  category: "Technology",

  robots: {
    index: true,
    follow: true,
    nocache: false,
    googleBot: {
      index: true,
      follow: true,
      noimageindex: false,
      "max-video-preview": -1,
      "max-image-preview": "large",
      "max-snippet": -1,
    },
  },

  verification: {
    google: "1v-RJKSxgBsm7IcEXZVifYF0BCCKx9TjXOYQFKNDdOg",
  },

  other: {
    "pinterest-media": "/og.png",
    "pinterest-description": SITE_DESCRIPTION,

    "apple-mobile-web-app-capable": "yes",
    "apple-mobile-web-app-status-bar-style": "black-translucent",
    "apple-mobile-web-app-title": "Asharib Ali",

    "msapplication-TileColor": "#171311",
    "msapplication-navbutton-color": "#171311",

    "mobile-web-app-capable": "yes",
    "application-name": "Asharib Ali - AI & Cloud-Native Developer, Tech Educator",
    "format-detection": "telephone=no",
  },
};

export const viewport: Viewport = {
  colorScheme: "light dark",
  // As served, the light colour is on: without JavaScript the page has no data-theme and is
  // light. The pre-paint script switches the pair to the applied theme (src/lib/theme-chrome.ts).
  themeColor: [
    { media: "all", color: THEME_CHROME.light },
    { media: "not all", color: THEME_CHROME.dark },
  ],
};

const plusJakartaSans = Plus_Jakarta_Sans({
  subsets: ["latin"],
  // "optional" prevents the late font swap from re-triggering LCP on slow
  // connections; the metric-matched fallback keeps CLS at 0 either way.
  display: "optional",
  variable: "--font-sans",
});

const newsreader = Newsreader({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-serif",
});

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "Person",
    name: "Asharib Ali",
    url: SITE_URL,
    image: "https://avatars.githubusercontent.com/u/102221198?v=4",
    sameAs: [
      "https://github.com/AsharibAli",
      "https://www.linkedin.com/in/asharibali/",
      "https://x.com/0xAsharib",
      "https://asharibali.medium.com/",
      "https://www.youtube.com/@0xAsharib",
    ],
    jobTitle: "Founder & CTO at EduHub, Co-Founder & CTO at Safock",
    worksFor: [
      {
        "@type": "Organization",
        name: "EduHub",
        url: "https://eduhub.dev/",
      },
      {
        "@type": "Organization",
        name: "Safock",
        url: "https://safock.com/",
      },
    ],
    alumniOf: [
      {
        "@type": "EducationalOrganization",
        name: "PIAIC",
      },
    ],
    knowsAbout: [
      "Artificial Intelligence",
      "Blockchain Technology",
      "Full Stack Development",
      "Cloud Native Development",
      "Agentic AI",
      "Multi-Agent Systems",
      "OpenAI Agents SDK",
      "LangChain",
      "LangGraph",
      "Model Context Protocol (MCP)",
      "Retrieval-Augmented Generation (RAG)",
      "Kubernetes",
      "Helm",
      "Terraform",
      "Dapr",
      "Apache Kafka",
      "Event-Driven Architecture",
      "Web3",
      "Solidity",
      "Smart Contracts",
      "TypeScript",
      "Python",
      "React",
      "Next.js",
    ],
    description: SITE_DESCRIPTION,
    address: {
      "@type": "PostalAddress",
      addressCountry: "Pakistan",
    },
    email: "contact@asharib.xyz",
  };

  return (
    <html
      lang="en"
      className={`${plusJakartaSans.variable} ${newsreader.variable}`}
      suppressHydrationWarning
    >
      <head>
        {/* Runs before first paint so the saved theme, and the matching address-bar
            colour, apply without a flash (the theme-color metas precede it in <head>;
            see src/lib/theme-chrome.ts for why it switches their media, not content).
            Must stay a plain inline <script>: next/script does not emit
            beforeInteractive inline scripts into the static HTML. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `(() => {
  try {
    const savedTheme = localStorage.getItem("theme-preference");
    const nextTheme = savedTheme === "light" || savedTheme === "dark" ? savedTheme : "dark";
    document.documentElement.setAttribute("data-theme", nextTheme);
    const chrome = ${JSON.stringify(THEME_CHROME)}[nextTheme];
    document.querySelectorAll(${JSON.stringify(THEME_CHROME_SELECTOR)}).forEach((meta) => meta.setAttribute("media", meta.getAttribute("content") === chrome ? "all" : "not all"));
  } catch (e) {}
  window.dataLayer = window.dataLayer || [];
  window.gtag = function gtag() { window.dataLayer.push(arguments); };
  window.gtag("js", new Date());
  window.gtag("config", "G-8CXGRC7T09");
})();`,
          }}
        />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
        />
      </head>
      <body className="min-h-screen antialiased">
        {children}
        {/* gtag commands queue in dataLayer (stub above) until this loads. */}
        <Script
          src="https://www.googletagmanager.com/gtag/js?id=G-8CXGRC7T09"
          strategy="lazyOnload"
        />
      </body>
    </html>
  );
}
