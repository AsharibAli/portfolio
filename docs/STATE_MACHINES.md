# State machines in the portfolio application

This catalog documents every state machine in the core application so developers (DX) and coding or browser agents (AX) can read one file per domain instead of reconstructing transitions from scattered hooks and effects.

Every extracted machine is a zero-dependency TypeScript discriminated union with an exhaustive `switch` reducer (`const _exhaustive: never`) and exposes a semantic `data-*` attribute on its root element for deterministic testing and automation.

Run all pure state machine unit tests in under a second:

```bash
pnpm test:machines
```

## Explicit state machines

| Machine | Module | Consumer | States | DOM attribute |
| --- | --- | --- | --- | --- |
| Homepage gallery interaction | `src/components/gallery/gallery-machine.ts` | `src/components/gallery/gallery.tsx` | `idle`, `previewing`, `sheet-open`, `leaving` | `data-gallery-state` |
| Thumbnail preview loader | `src/components/gallery/gallery-machine.ts` | `PreviewImage` in `gallery.tsx` | `waiting`, `loading`, `ready` (`instant: boolean`), `missing` | `data-load-state` |
| Portfolio navigator overlay | `src/portfolios/shell/chrome-machine.ts` | `src/portfolios/shell/chrome.tsx` | `closed`, `menu`, `reader` | `data-overlay` |
| Clipboard copy feedback | `src/lib/clipboard-machine.ts` | `src/components/json-display.tsx` | `idle`, `copied` (`nonce`), `failed` (`nonce`) | `data-copy-state` |
| Lazy WebGL/3D scene loader | `src/portfolios/kit/lazy-scene.ts` | WebGL/Three.js portfolios | `idle`, `loading`, `ready` (`handle: H`), `failed` (`reason`), `unsupported` | `data-scene` (caller convention) |
| Classic command palette | `src/components/command-menu.tsx` | `src/components/detailed-view.tsx` | `closed`, `open`, `printing` | `data-menu-state` |
| Flowise chatbot bootstrap | `src/components/chatbot.tsx` | `ViewControlsOverlay`, `not-found.tsx` | `unconfigured`, `idle`, `ready` | `data-chatbot-state` |

## Deliberately kept imperative (already clean external stores or hot-path loops)

These four modules already isolate their state behind small, tested interfaces with zero impossible-state leaks; wrapping them in React reducers would add indirection without benefit:

- **Theme store (`src/components/theme-toggle.tsx`):** Reads `<html data-theme="light|dark">` via `useSyncExternalStore` + `MutationObserver`, staying synchronized with the root layout's pre-paint script.
- **Single-key shortcuts store (`src/portfolios/kit/shortcuts.ts`):** Cross-tab `localStorage`-backed external store (`on | off`) synced to `<html data-single-key-shortcuts>`.
- **Procedural Web Audio engine (`src/portfolios/kit/audio.ts`):** Encapsulated `AudioContext` lifecycle (`idle`, `running`, `suspended`, `disposed`) exposed through `useAudioEngine()` and `useSyncExternalStore`.
- **Frame loop (`src/portfolios/kit/loop.ts`):** Orthogonal 60fps animation controller (`stopped | running | sleeping | destroyed` combined with tab visibility and viewport intersection), kept allocation-free inside `requestAnimationFrame`.

## Why this architecture elevates UX, DX, and AX together

- **UX:** Cancels the 430ms gallery wipe on Escape or unmount, blocks double navigation mid-wipe, eliminates overlapping copy reset timers, surfaces clipboard errors visually and via `aria-live="polite"`, closes the command dialog cleanly before `window.print()`, adds backdrop click-to-close on `ReaderView`, and prevents double chatbot initialization across client navigations.
- **DX:** Impossible states (such as `sheet-open` with no active dot, `menu` and `reader` open simultaneously, or `LazyScene` with `status === "ready"` and `handle === null`) fail at compile time instead of surfacing in production.
- **AX:** Pure transition tables live in dedicated `*-machine.ts` files, `pnpm test:machines` verifies every transition without browser startup, and `data-*` state attributes let browser agents inspect UI state deterministically.
