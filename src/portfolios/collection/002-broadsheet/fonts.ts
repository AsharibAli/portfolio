import { Libre_Caslon_Display, Newsreader, Oswald } from "next/font/google";

/** Nameplate, banner headlines, big numerals and drop caps. */
export const display = Libre_Caslon_Display({
  subsets: ["latin"],
  display: "swap",
  weight: "400",
  fallback: ["Iowan Old Style", "Georgia", "serif"],
  variable: "--bs-display",
});

/**
 * Body copy, story headlines and decks: a variable serif drawn for reading
 * news on screen, with optical sizes (agate to headline) and true italics.
 */
export const text = Newsreader({
  subsets: ["latin"],
  display: "swap",
  style: ["normal", "italic"],
  axes: ["opsz"],
  fallback: ["Iowan Old Style", "Georgia", "serif"],
  variable: "--bs-text",
});

/** Condensed gothic for kickers, folios, tabs, agate and jump lines. */
export const gothic = Oswald({
  subsets: ["latin"],
  display: "swap",
  fallback: ["Arial Narrow", "sans-serif"],
  variable: "--bs-gothic",
});
