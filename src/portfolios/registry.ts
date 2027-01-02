/**
 * The catalogue of every portfolio experience.
 *
 * Metadata only — no content. Every portfolio renders the same profile
 * (src/data/resume-data.json via `useProfile()`); this file says what each
 * one IS: its concept, its colours, and where the shared navigator sits.
 *
 * Consumed by: the gallery at "/", route metadata/viewport for /1…/N, the
 * collection navigator, and the route generator script. Keep it free of
 * imports so Node scripts can read it directly (type stripping).
 */

export const CATEGORIES = [
  { id: "editorial", label: "Editorial & Print", blurb: "Newsprint, magazines, books and the printed page." },
] as const;

export type CategoryId = (typeof CATEGORIES)[number]["id"];
export type Category = (typeof CATEGORIES)[number];

/** Corner where the shared collection navigator floats on this portfolio. */
export type NavCorner = "bottom-left" | "bottom-right" | "top-left" | "top-right";

export interface PortfolioEntry {
  id: number;
  /** Folder suffix: src/portfolios/collection/<NNN>-<slug> */
  slug: string;
  title: string;
  category: CategoryId;
  /** One evocative line (≤ ~70 chars), shown in previews and metadata. */
  tagline: string;
  palette: {
    /** Page background — also the browser theme colour. */
    bg: string;
    /** Primary text colour. */
    fg: string;
    /** Signature colour of the experience. */
    accent: string;
  };
  scheme: "light" | "dark";
  nav: NavCorner;
}

type Row = [
  id: number,
  slug: string,
  title: string,
  tagline: string,
  bg: string,
  fg: string,
  accent: string,
  scheme: "light" | "dark",
  nav?: NavCorner,
];

// Rows of ten — one row per category, in CATEGORIES order (ids 1–10 are the
// first category, 11–20 the second, …). The closing genre (361–365) has five.
const ROWS: Row[] = [
  // Editorial & Print
  [1, "swiss-grid", "Swiss Grid", "International Typographic Style on a strict twelve-column grid", "#f1efe9", "#111111", "#e4002b", "light"],
  [2, "broadsheet", "The Broadsheet", "A front-page edition of a career, set in columns and headlines", "#f3eee2", "#161616", "#8f1d1d", "light"],
];

export const PORTFOLIOS: readonly PortfolioEntry[] = ROWS.map(
  ([id, slug, title, tagline, bg, fg, accent, scheme, nav = "bottom-left"]) => ({
    id,
    slug,
    title,
    tagline,
    category: CATEGORIES[Math.floor((id - 1) / 10)].id,
    palette: { bg, fg, accent },
    scheme,
    nav,
  }),
);

export const PORTFOLIO_COUNT = PORTFOLIOS.length;

export function getPortfolio(id: number): PortfolioEntry {
  const entry = PORTFOLIOS[id - 1];
  if (!entry || entry.id !== id) throw new Error(`Unknown portfolio id: ${id}`);
  return entry;
}

export function getCategory(id: CategoryId): Category {
  const category = CATEGORIES.find((item) => item.id === id);
  if (!category) throw new Error(`Unknown category: ${id}`);
  return category;
}

/** Folder name of a portfolio inside src/portfolios/collection. */
export function portfolioFolder(entry: Pick<PortfolioEntry, "id" | "slug">): string {
  return `${String(entry.id).padStart(3, "0")}-${entry.slug}`;
}
