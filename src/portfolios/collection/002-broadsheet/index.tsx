"use client";

import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ComponentType } from "react";

import { cn, usePrefersReducedMotion, useProfile } from "@/portfolios/kit";

import { buildEdition, pageIndex, PAGES, resolveFragment, type PageId } from "./edition";
import { EditionContext, type EditionApi, type Mark } from "./edition-context";
import { display, gothic, text } from "./fonts";
import frame from "./frame.module.css";
import { cancelArrivals, clearLeaf, flagArrival, freezeLeaf, playLeaf, type Direction } from "./leaf";
import { FolioBar, Masthead } from "./masthead";
import { Briefs } from "./pages/briefs";
import { Classified } from "./pages/classified";
import { FrontPage } from "./pages/front";
import { Honors } from "./pages/honors";
import { Letters } from "./pages/letters";
import { CurrentPosts, Record } from "./pages/posts";
import { useHyphenation } from "./use-hyphenation";
import { usePageKeys } from "./use-page-keys";

/**
 * 002 — The Broadsheet.
 * A front-page edition of a career: nameplate, banner headline, ruled
 * columns, and jump lines ("Continued on A2") that turn the page. Seven
 * section pages (A1 … C2), one visible at a time; each turn swings a frozen
 * copy of the old page away on its spine. Fragments (#B1, #story-…) deep-link
 * and the browser's back button turns back.
 */

const VIEWS: Record<PageId, ComponentType> = {
  A1: FrontPage,
  A2: CurrentPosts,
  A3: Record,
  B1: Briefs,
  B2: Honors,
  C1: Classified,
  C2: Letters,
};

const LEAF_CLASSES = { sheet: frame.sheet, gloss: frame.gloss, shade: frame.shade };

interface Turn {
  page: PageId;
  anchor: string | null;
  /** Increments on every turn; 0 = the first render (nothing to scroll). */
  seq: number;
  animate: boolean;
  direction: Direction;
}

interface TurnOptions {
  /** Add a history entry (false for back/forward and deep links). */
  push?: boolean;
  /** Skip the leaf animation. */
  instant?: boolean;
}

export default function Broadsheet() {
  const profile = useProfile();
  const edition = useMemo(() => buildEdition(profile), [profile]);
  const reducedMotion = usePrefersReducedMotion();
  const [turn, setTurn] = useState<Turn>({ page: "A1", anchor: null, seq: 0, animate: false, direction: "forward" });
  const [mark, setMark] = useState<Mark | null>(null);
  const hyphenates = useHyphenation();
  const paperRef = useRef<HTMLDivElement>(null);
  const leafRef = useRef<HTMLDivElement>(null);

  function turnTo(page: PageId, anchor: string | null = null, { push = true, instant = false }: TurnOptions = {}) {
    const leaf = leafRef.current;
    const paper = paperRef.current;
    clearLeaf(leaf);
    if (push) {
      const fragment = `#${anchor ?? page}`;
      try {
        if (window.location.hash !== fragment) window.history.pushState(null, "", fragment);
      } catch {
        /* history unavailable (sandboxed frame): turning still works */
      }
    }
    const changing = page !== turn.page;
    const direction: Direction = pageIndex(page) >= pageIndex(turn.page) ? "forward" : "back";
    const animate = changing && !instant && !reducedMotion && Boolean(leaf && paper);
    if (animate && leaf && paper) freezeLeaf(paper, leaf, direction, LEAF_CLASSES);
    setTurn((previous) => ({ page, anchor, seq: previous.seq + 1, animate, direction }));
  }

  // After React has swapped the page (before paint): land on the target, then
  // swing the frozen leaf away to reveal it.
  useLayoutEffect(() => {
    if (turn.seq === 0) return;
    const anchored = turn.anchor ? document.getElementById(turn.anchor) : null;
    const target = anchored ?? document.getElementById(`bs-title-${turn.page}`);
    if (anchored) anchored.scrollIntoView({ block: "start", behavior: "instant" });
    else window.scrollTo({ top: 0, behavior: "instant" });
    if (target) {
      target.focus({ preventScroll: true });
      if (anchored) flagArrival(anchored);
    }
    const leaf = leafRef.current;
    if (turn.animate && leaf) playLeaf(leaf, turn.direction, () => clearLeaf(leaf));
  }, [turn]);

  // Back / forward buttons turn the paper too.
  const onHistory = useEffectEvent(() => {
    const resolved = resolveFragment(window.location.hash, edition.anchors);
    if (resolved) turnTo(resolved.page, resolved.anchor, { push: false });
  });
  // A shared link like /2#B2 opens on that page.
  const onArrive = useEffectEvent(() => {
    if (!window.location.hash) return;
    const resolved = resolveFragment(window.location.hash, edition.anchors);
    if (resolved) turnTo(resolved.page, resolved.anchor, { push: false, instant: true });
  });

  useEffect(() => {
    const handler = () => onHistory();
    window.addEventListener("popstate", handler);
    const arrival = window.setTimeout(() => onArrive(), 0);
    const leaf = leafRef.current;
    return () => {
      window.removeEventListener("popstate", handler);
      window.clearTimeout(arrival);
      clearLeaf(leaf);
      cancelArrivals();
    };
  }, []);

  // ← → turn the page (the folio bar and every page foot show the same moves).
  usePageKeys((step) => {
    const target = PAGES[pageIndex(turn.page) + step];
    if (target) turnTo(target.id);
  });

  const api: EditionApi = {
    edition,
    page: turn.page,
    turnTo: (page, anchor = null) => turnTo(page, anchor),
    mark,
    setMark,
  };

  return (
    <EditionContext.Provider value={api}>
      <div
        lang="en"
        data-page={turn.page}
        data-hyphens={hyphenates === false ? "off" : undefined}
        className={cn(display.variable, text.variable, gothic.variable, frame.root)}
      >
        <a
          className={frame.skip}
          href="#bs-main"
          onClick={(event) => {
            // Move focus without adding a history entry (Back turns pages here).
            event.preventDefault();
            const main = document.getElementById("bs-main");
            main?.focus({ preventScroll: true });
            main?.scrollIntoView({ block: "start", behavior: "instant" });
          }}
        >
          Skip to the page
        </a>
        <FolioBar />
        <div ref={paperRef} className={frame.paper}>
          <Masthead />
          <main id="bs-main" tabIndex={-1} className={frame.main}>
            {PAGES.map(({ id }) => {
              const View = VIEWS[id];
              return (
                <section
                  key={id}
                  id={`page-${id}`}
                  className={frame.page}
                  hidden={id !== turn.page}
                  aria-labelledby={`bs-title-${id}`}
                >
                  <View />
                </section>
              );
            })}
          </main>
        </div>
        <div ref={leafRef} className={frame.leaf} aria-hidden inert />
      </div>
    </EditionContext.Provider>
  );
}
