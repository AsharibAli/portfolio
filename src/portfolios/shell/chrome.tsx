"use client";

import dynamic from "next/dynamic";
import Link, { useLinkStatus } from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useId, useReducer, useRef, useTransition } from "react";

import { getCategory, getPortfolio, PORTFOLIO_COUNT } from "@/portfolios/registry";
import { setSingleKeyShortcuts, useSingleKeyShortcuts } from "@/portfolios/kit/shortcuts";
import { pad } from "@/portfolios/kit/utils";
import { chromeOverlayReducer, INITIAL_CHROME_OVERLAY } from "@/portfolios/shell/chrome-machine";

import styles from "./chrome.module.css";

// The text view is only needed on demand — keep it out of every page's JS.
const ReaderView = dynamic(() => import("./reader").then((mod) => mod.ReaderView), { ssr: false });

function idFromPath(pathname: string | null): number | null {
  const match = /^\/(\d{1,3})\/?$/.exec(pathname ?? "");
  if (!match) return null;
  const id = Number(match[1]);
  return id >= 1 && id <= PORTFOLIO_COUNT ? id : null;
}

/**
 * A fixed-size bar along a navigator button's lower edge, shown while that button's navigation is
 * pending (a portfolio that was not prefetched yet). The portfolio routes deliberately have no
 * loading.tsx: a route-level fallback is prerendered into every page's static HTML, with the page
 * itself hidden until a script swaps it in, so visitors without JavaScript would see only the cover.
 */
function PendingBar({ pending }: { pending: boolean }) {
  return <span className={styles.pending} data-pending={pending || undefined} aria-hidden />;
}

/** PendingBar for a next/link: must render inside the Link. */
function LinkPending() {
  const { pending } = useLinkStatus();
  return <PendingBar pending={pending} />;
}

/**
 * The small navigator that floats over every portfolio: back to the index,
 * previous/next, shuffle, a plain text view of the whole profile, and the
 * collection-wide "Single-key shortcuts" switch (WCAG 2.1.4, read by the kit's
 * useKey and `isCharacterShortcutOff`; see kit/shortcuts.ts), mirrored on
 * `<html data-single-key-shortcuts>` for CSS. Rendered by the portfolios
 * layout, so it persists across portfolio hops.
 */
export function PortfolioChrome() {
  const id = idFromPath(usePathname());
  if (id === null) return null;
  return <Navigator key={id} id={id} />;
}

function Navigator({ id }: { id: number }) {
  const router = useRouter();
  const entry = getPortfolio(id);
  const category = getCategory(entry.category);
  const [overlay, dispatchOverlay] = useReducer(chromeOverlayReducer, INITIAL_CHROME_OVERLAY);
  const shortcutsOn = useSingleKeyShortcuts();
  const panelId = useId();
  const shortcutsHintId = useId();
  const rootRef = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);

  const menuOpen = overlay.kind === "menu";
  const readerOpen = overlay.kind === "reader";
  const hasMultiple = PORTFOLIO_COUNT > 1;
  const prev = id === 1 ? PORTFOLIO_COUNT : id - 1;
  const next = id === PORTFOLIO_COUNT ? 1 : id + 1;

  // Mirror the switch on <html data-single-key-shortcuts="on|off"> so any portfolio's CSS can hide
  // its single-key hints (`:global(html[data-single-key-shortcuts="off"]) .keyHint`). Set after
  // mount (the server renders no attribute) and removed when the navigator leaves.
  useEffect(() => {
    const html = document.documentElement;
    html.dataset.singleKeyShortcuts = shortcutsOn ? "on" : "off";
    return () => {
      delete html.dataset.singleKeyShortcuts;
    };
  }, [shortcutsOn]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        dispatchOverlay({ type: "POINTER_OUTSIDE" });
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      dispatchOverlay({ type: "ESCAPE" });
      toggleRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  // A random target is never prefetched, so the push runs in a transition whose pending state
  // drives the Shuffle button's bar until the next portfolio renders.
  const [shuffling, startShuffle] = useTransition();
  const shuffle = () => {
    if (!hasMultiple) return;
    let target = id;
    while (target === id) target = 1 + Math.floor(Math.random() * PORTFOLIO_COUNT);
    startShuffle(() => router.push(`/${target}`));
  };

  return (
    <>
      <nav
        ref={rootRef}
        aria-label="Portfolio collection"
        className={`${styles.root} ${styles[entry.nav]}`}
        data-overlay={overlay.kind}
        data-open={menuOpen || undefined}
      >
        <button
          ref={toggleRef}
          type="button"
          className={styles.toggle}
          aria-expanded={menuOpen}
          aria-controls={panelId}
          onClick={() => dispatchOverlay({ type: "TOGGLE_MENU" })}
        >
          <span className={styles.glyph} aria-hidden>
            {Array.from({ length: 9 }, (_, index) => (
              <i key={index} />
            ))}
          </span>
          <span className={styles.number}>
            <span className="sr-only">Portfolio </span>
            {pad(id)}
            <span className="sr-only">
              {" "}
              of {PORTFOLIO_COUNT}: {entry.title}. Open collection menu
            </span>
          </span>
        </button>

        <div id={panelId} className={styles.panel} hidden={!menuOpen}>
          <p className={styles.meta}>
            No. {pad(id)} <span aria-hidden>/</span> {PORTFOLIO_COUNT}
          </p>
          <p className={styles.title}>{entry.title}</p>
          <p className={styles.category}>{category.label}</p>

          <div className={styles.row}>
            {hasMultiple ? (
              <Link className={styles.button} href={`/${prev}`} aria-label={`Previous: portfolio ${prev}`}>
                <span aria-hidden>←</span> {pad(prev)}
                <LinkPending />
              </Link>
            ) : (
              <button type="button" className={styles.button} disabled aria-label="No previous portfolio yet">
                <span aria-hidden>←</span> {pad(id)}
              </button>
            )}
            <Link className={`${styles.button} ${styles.primary}`} href="/">
              {PORTFOLIO_COUNT === 1 ? "Index" : `All ${PORTFOLIO_COUNT}`}
              <LinkPending />
            </Link>
            {hasMultiple ? (
              <Link className={styles.button} href={`/${next}`} aria-label={`Next: portfolio ${next}`}>
                {pad(next)} <span aria-hidden>→</span>
                <LinkPending />
              </Link>
            ) : (
              <button type="button" className={styles.button} disabled aria-label="No next portfolio yet">
                {pad(id)} <span aria-hidden>→</span>
              </button>
            )}
          </div>
          <div className={styles.row}>
            <button
              type="button"
              className={styles.button}
              onClick={shuffle}
              disabled={!hasMultiple}
              aria-busy={shuffling || undefined}
            >
              Shuffle
              <PendingBar pending={shuffling} />
            </button>
            <button
              type="button"
              className={styles.button}
              onClick={() => dispatchOverlay({ type: "OPEN_READER" })}
            >
              Text view
            </button>
          </div>
          <div className={styles.row}>
            <button
              type="button"
              role="switch"
              aria-checked={shortcutsOn}
              aria-describedby={shortcutsHintId}
              className={`${styles.button} ${styles.switch}`}
              onClick={() => setSingleKeyShortcuts((on) => !on)}
            >
              <span>Single-key shortcuts</span>
              <span className={styles.state} aria-hidden>
                {shortcutsOn ? "On" : "Off"}
                <span className={styles.track} />
              </span>
            </button>
            <span id={shortcutsHintId} hidden>
              Portfolio shortcuts that use a single letter, number or symbol key
            </span>
          </div>
        </div>
      </nav>

      {readerOpen ? (
        <ReaderView
          onClose={() => {
            dispatchOverlay({ type: "CLOSE" });
            toggleRef.current?.focus();
          }}
        />
      ) : null}
    </>
  );
}
