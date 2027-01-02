# Asharib Ali — Portfolio

One résumé, 2 portfolio experiences across 1 genre, all rendered from a single source of truth: [`src/data/resume-data.json`](./src/data/resume-data.json).

## Routes

| Route | What it is |
| --- | --- |
| `/` | The interactive index of published experiences. Hover or tap a dot to preview, click to enter. |
| `/1` … `/2` | Individual portfolio experiences with a floating navigator (previous, next, shuffle, index, and plain **Text view**). |
| `/full`, `/quick`, `/api` | Classic views: detailed résumé page, quick card, and interactive JSON viewer. |
| `/api/profile`, `/api/profile.md` | Machine-readable profile as JSON and LLM-friendly Markdown. |

## Tech stack

Next.js 16.4 (App Router, static generation, Turbopack), React 19.3, Tailwind CSS 4 with CSS Modules, TypeScript 7, Motion, GSAP, Lenis, and three.js.

## Development

```bash
pnpm install
pnpm dev
```

Validate résumé data or run state-machine tests locally:

```bash
pnpm validate:data
pnpm test:machines
```

## Live

[www.asharib.xyz](https://www.asharib.xyz/)
