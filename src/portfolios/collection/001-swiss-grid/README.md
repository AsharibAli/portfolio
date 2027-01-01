# 001 — Swiss Grid

> International Typographic Style on a strict twelve-column grid

**Genre:** Editorial & Print · **Route:** `/1` · **Palette:** bg `#f1efe9`, fg `#111111`, accent `#e4002b` (light) · **Navigator corner:** bottom-left

## Concept

International Typographic Style. One grotesk, a strict 12-column grid (4 on phones), flush-left rag, numbered sections, a single red. Typography and grid only — no decorative shapes (shapes belong to #8).

## Signature interactions

- Press G (or the Grid button) to overlay the 12 columns everything snaps to
- Sticky section numerals; project filter by normalized kind
- Hover rules extend in red

## Data mapping (honest)

- Hero index of real counts (roles/projects/awards/skills)
- Experience as a typographic table; every bullet + link
- Achievements grouped by kind

## Visual direction

Inter Tight 400–800; off-white paper, ink black, Swiss red; tabular numerals; generous gutters.

## Watch out

- Reference implementation — already built. Keep as is unless broken.

## Implementation notes

- **Structure.** `index.tsx` renders a sticky masthead (section index + grid toggle), a typographic hero and seven numbered sections. Everything sits on one CSS grid of 12 columns (4 below 900px) defined once in `swiss.module.css`; `fonts.ts` loads Inter Tight as the only family.
- **Signature interaction.** `G` (or the Grid button) toggles a fixed overlay of the actual columns the layout snaps to. Section numerals reveal on scroll via the kit's `useInView`; project kind filters are `aria-pressed` buttons with a live region announcing the result count.
- **Data mapping.** All content comes from `useProfile()`: the hero index uses `counts`, the vertical red line lists `currentWork` companies, highlights render `metric.display + metric.unit` when a single figure exists and the prose otherwise, achievements are grouped by `achievementKinds`, and education/experience use the normalized `period` labels. Location is shown as "Based in {country}" (never the city). Skills render one column per `skillGroups` entry; a name too long for its column wraps under a hanging indent with tighter leading than the item pitch, so the continuation never reads as a separate skill.
- **Accessibility & motion.** Skip link, one `h1`, labelled sections, visible red focus rings, and `prefers-reduced-motion` disables the hero rise and section reveals.
- **Known limitations.** The grid overlay is decorative (`aria-hidden`). Very long project titles can wrap to three lines in the 3-column grid at mid widths.
