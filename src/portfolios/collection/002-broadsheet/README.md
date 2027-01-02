# 002 — The Broadsheet

> A front-page edition of a career, set in columns and headlines

**Genre:** Editorial & Print · **Route:** `/2` · **Palette:** bg `#f3eee2`, fg `#161616`, accent `#8f1d1d` (light) · **Navigator corner:** bottom-left

## Concept

A broadsheet newspaper front page and inside pages: an invented masthead (never 'Times', 'Post', 'Herald'; no blackletter NYT look), edition line = profile.now (label it 'Edition of …'), multi-column stories, jump lines ('Continued on A4') that flip to inside pages.

## Signature interactions

- Click a 'Continued on …' jump to turn to that page (tabs A1, A2, B1… as section pages)
- Lead headline computed from data (e.g., three roles at once, from currentWork)
- Classifieds column: the skills as two-line small ads
- A 'Challenge Index' table: GIAIC challenges with their participant counts (from the bullet link labels)

## Data mapping (honest)

- Stories = work entries (description verbatim, bullets as paragraphs, links as 'Read more' refs)
- Every byline is the person; no third-party quotes, no weather box
- Projects as a 'Briefs' column; achievements as a 'Honors' column

## Visual direction

Libre Caslon Display/Text + Oswald kickers; newsprint cream, ink, one deep red for rules; column rules, drop caps, hairlines, halftone-treated avatar (CSS filter/duotone via SVG).

## Watch out

- Column layout must collapse to one column on phones without overflow
- Keep text-wrap: balance on headlines; justify only with hyphens: auto

## Implementation notes

### How it works

- **One edition, seven pages.** *The Daily Vitae* prints seven section pages: A1 Front Page, A2 Current
  Posts, A3 The Record, B1 Briefs, B2 Honors, C1 Classified and C2 Letters (`edition.ts` lists them and
  derives everything they print). All seven are rendered on the server and the client alike; only the
  current one is visible and the rest carry `hidden`. Everything stays in the DOM (and in the text view),
  and nothing about the first render depends on the client.
- **Turning the page** (`leaf.ts`). On a turn, the paper that is showing (masthead and current page) is
  cloned into a fixed, `inert`, `aria-hidden` "leaf" that sits exactly where the reader saw it. The clone
  loses its ids, its `hidden` pages, its `<main>` and its `<h1>`. React then swaps the page underneath, a
  layout effect lands on the target (scroll and focus) before paint, and WAAPI swings the leaf away on its
  spine: `rotateY` with a perspective taken from the viewport width, a darkening gloss on the turning
  sheet and a fading shadow on the page below. Forward turns hinge on the left, back turns on the right.
  Only transform and opacity animate, so it stays cheap on phones. Reduced motion: the page simply changes.
- **Jump lines are real links** (`Jump` in `parts.tsx`): `href="#A2"`, `#story-giaic`, `#brief-…`. A
  plain click turns the page in place and calls `history.pushState`; modified clicks open a new tab. On
  load, a fragment (`/2#B2`, `/2#story-giaic`) opens on that page, and Back/Forward (`popstate`) turn the
  paper back. Each jump lands on a target that takes focus and a brief red "marker" wash. Pointing at (or
  focusing) any jump underlines the tab of the page it leads to, in red, so the reader sees where it goes.
- **Layout grammar** (`atoms.module.css`). Pages are built from *bands*: 12-column grids on desktop, 6 on
  tablets, 1 on phones. Each cell draws a hairline column rule on its left and a cut-off rule along its
  top, inset by half a gutter; the band clips its outer 2px, so rules only ever appear *between* cells,
  whatever the wrap. Story text sits in CSS multi-columns (`column-width`), so it collapses to a single
  column on phones by itself.
- **Halftone portrait.** The avatar goes grey at half brightness and is summed (`mix-blend-mode:
  plus-lighter`) with a rotated radial dot screen; a `contrast(30)` threshold then makes dots that grow
  with darkness, and the result multiplies onto the newsprint inside an isolated frame. Hovering coarsens
  the screen like a loupe (only when motion is allowed).
- **Justify only with hyphenation** (`use-hyphenation.ts`). After hydration a probe checks whether the
  browser really hyphenates English. Columns stay justified with `hyphens: auto` when it does and fall back
  to ragged-right when it doesn't, so narrow measures never open rivers. Headlines use
  `text-wrap: balance`.
- **Page keys** (`use-page-keys.ts`). ← and → turn pages. The listener applies the same guards as the
  kit's `useKey` (never while typing, never with a modifier, never a key already handled, no auto-repeat)
  but listens in the capture phase: in development, Next's dev tools take bare arrow keys at the document
  and stop them there, before a bubbling `window` listener could hear them.

### Controls

- Tabs in the sticky folio bar (A1…C2, codes only on phones); ← / → buttons in the bar on desktop;
  "Turn to …" links in every page foot (which also print the key hint where a keyboard is likely).
- Keys: `←` `→` turn to the previous / next page.
- "Continued on A2", "Safock, A2", the skyline teasers above the nameplate, Inside Today, the chronology
  and the classified ads all turn to the page they name; "Continued from A1" jumps back to the teaser.
- C1 → B1: an ad whose skill names project tags ("11 briefs tagged TypeScript, B1") turns to B1 and
  circles those briefs in red pencil (a seeded, hand-drawn SVG ring per brief). A note lists them, with
  "Rub out the marks" and a way back to the classifieds.
- Challenge Index: "As listed" / "By participants" ordering (`aria-pressed`, `aria-sort`).
- Touch: every link and control is at least 44px tall on coarse pointers; long "Read more" stacks become
  ruled 44px rows.

### Data mapping decisions

- **Lead headline** comes from `currentWork`: "{name} holds {n in words} posts at once" (with fallbacks
  for one or no current role); the deck lists the roles. The lead story is the `summary` with its links,
  then the `about` line as a pull quote (his own words), then one run-in paragraph per current role that
  jumps to its full story on A2.
- **One calendar** (A2, beside the lead story): each current post drawn from its start month to the
  edition date on a shared axis, with the stretch they all overlap hatched ("All three held at once since
  Jul 2025" = the latest start among them). Periods and durations come straight from `period`.
- **Stories** (A2 current roles, A3 past roles): headline "{title} at {company}"; deck = period and
  duration; byline "By {name}" and the company's host; the description verbatim behind a dateline taken
  from the first badge ("REMOTE —"). Each bullet is a paragraph, its links set as "Read more" refs (host,
  plus "posted Mon YYYY" when the URL encodes a post date).
- **Challenge Index**: every bullet link whose label reads "Name (N participants)". The figure appears
  exactly as written ("5k+") and bars are drawn to its lower bound. Footnote marks (*, †) tie each row to
  the verbatim bullet it came from. Those links are printed in the table, not twice in the story, which
  points to the table instead. "Coding challenges" is the bullets' own wording.
- **Briefs**: all projects grouped by `projectKinds` (title linked, description, tags, `host`).
  **Honors**: grouped by `achievementKinds`; the largest group is set as a results column, the rest as
  boxed notices, every reference linked. **Classified**: each skill is a two-line ad under its
  `skillGroups` category, with a box number = its position in the data; the second line counts the
  projects whose tags the skill names literally, or says "Inquire within, C2" (the letters desk).
  The ads and the Almanac share one balanced column flow (`column-width`), so every column ends
  near the same line whatever the number of skills (checked from 20 to 88 ads), with no empty rail
  beside the ads. A long name drops its box number to the right edge of the next line; the page
  reference and its arrow ("…, B1 ▸") are glued to the last word so they never wrap alone.
  **Almanac** (C1, at the foot of the last column): the highlights without a single figure,
  verbatim. **By the numbers** (A1): the highlights that have a `metric`, as lead + display + unit.
- **Honest furniture.** The skyline counts honors and talks (`counts.talks`) rather than "hackathon
  wins": five honors *name* a hackathon win while a highlight says "Won 7 hackathons", and printing both
  counts side by side would read as a contradiction. "Vol. V" = years since the first work start, counted
  inclusively; "No. N" = day of the year of `profile.now`; "Edition of {now.label}". The caption is
  "{name}, {age}, based in {country}". No weather, no price, no quotes from anyone else.

### Known limitations

- Typography: the brief suggests Libre Caslon Text for body copy. During the first build, the shared
  Turbopack dev server cached a failed download of one Libre Caslon Text file and answered HTTP 500 for
  the route until a server restart, which this build cannot do. Body, headlines and decks are therefore
  set in **Newsreader**, a variable serif drawn for reading news on screen (optical sizes, true italics);
  the colophon names it. Libre Caslon Display (nameplate, banner, folios, numerals) and Oswald (kickers,
  agate) are as briefed.
- Snap's coverage counts only A1 as "visible", because the other six pages are `hidden` until turned to.
  Every item is in the DOM and every page can be reached by tab, key, jump or fragment.
- Browsers without English hyphenation get ragged-right columns instead of justified ones (by design).
