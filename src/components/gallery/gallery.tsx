"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  memo,
  useEffect,
  useId,
  useMemo,
  useReducer,
  useRef,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";

import { ThemeToggle } from "@/components/theme-toggle";
import { TOTAL_DAYS } from "@/lib/launch";
import { useMediaQuery, usePrefersReducedMotion } from "@/portfolios/kit/hooks";
import {
  CATEGORIES,
  getCategory,
  getPortfolio,
  PORTFOLIO_COUNT,
  PORTFOLIOS,
  type PortfolioEntry,
} from "@/portfolios/registry";

import {
  createInitialGalleryState,
  createInitialPreviewLoadState,
  galleryReducer,
  getActiveGalleryId,
  previewLoadReducer,
} from "./gallery-machine";
import styles from "./gallery.module.css";
import { NEWEST_SIZES, PREVIEW_SIZES, decodeIds, previewSrc, previewSrcSet } from "./preview-ids";

/** Dots per row. Each row is one genre of up to ten portfolios; the closing genre holds five. */
const COLUMNS = 10;
const WIPE_DURATION_MS = 430;
const pad3 = (value: number) => String(value).padStart(3, "0");

const ONES = [
  "",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

/** 1 … 999 in words ("three hundred and sixty-five", "thirty-seven") for the headline copy. */
function inWords(value: number): string {
  const hundreds = Math.floor(value / 100);
  const rest = value % 100;
  const restWords =
    rest < 20 ? ONES[rest] : `${TENS[Math.floor(rest / 10)]}${rest % 10 ? `-${ONES[rest % 10]}` : ""}`;
  if (!hundreds) return restWords;
  const head = hundreds === 1 ? "a hundred" : `${ONES[hundreds]} hundred`;
  return rest ? `${head} and ${restWords}` : head;
}

const capitalize = (text: string) => (text ? text.charAt(0).toUpperCase() + text.slice(1) : "");

/* ── Colour helpers: pick a dot colour that reads on the gallery itself ── */

function luminance(hex: string): number {
  const value = hex.replace("#", "");
  const full = value.length === 3 ? value.replace(/(.)/g, "$1$1") : value;
  const channels = [0, 2, 4].map((offset) => parseInt(full.slice(offset, offset + 2), 16) / 255);
  const [r, g, b] = channels.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** The first of accent → bg → fg that stands out on `surface`. */
function dotColour(palette: { bg: string; fg: string; accent: string }, surface: string): string {
  const candidates = [palette.accent, palette.bg, palette.fg];
  return (
    candidates.find((colour) => contrast(colour, surface) >= 3) ??
    candidates.reduce((best, colour) => (contrast(colour, surface) > contrast(best, surface) ? colour : best))
  );
}

/** Text colour on the palette's bg: its fg when that reads (4.5:1), else black or white. */
function inkOn(palette: { bg: string; fg: string }): string {
  if (contrast(palette.fg, palette.bg) >= 4.5) return palette.fg;
  return contrast("#000000", palette.bg) >= contrast("#ffffff", palette.bg) ? "#000000" : "#ffffff";
}

/** `--pf-ink` only where it differs from fg (one palette today); CSS falls back to --pf-fg. */
const inkStyle = (palette: { bg: string; fg: string }): { "--pf-ink"?: string } => {
  const ink = inkOn(palette);
  return ink === palette.fg ? {} : { "--pf-ink": ink };
};

const GALLERY_DARK = "#171412";
const GALLERY_LIGHT = "#f9f7f4";

/* ── The index, computed once at module scope: identical on the server and the client ── */

interface DotSpec {
  entry: PortfolioEntry;
  style: CSSProperties;
  label: string;
}

interface Genre {
  id: string;
  label: string;
  row: number;
  first: number;
  last: number;
  dots: DotSpec[];
}

const GENRES: Genre[] = CATEGORIES.map((category) => ({
  category,
  entries: PORTFOLIOS.filter((entry) => entry.category === category.id).sort((a, b) => a.id - b.id),
}))
  .filter(({ entries }) => entries.length > 0)
  .map(({ category, entries }, row) => ({
    id: category.id,
    label: category.label,
    row,
    first: entries[0].id,
    last: entries[entries.length - 1].id,
    dots: entries.map((entry, column) => ({
      entry,
      style: {
        "--wave": row + column,
        "--dot-dark": dotColour(entry.palette, GALLERY_DARK),
        "--dot-light": dotColour(entry.palette, GALLERY_LIGHT),
        "--pf-bg": entry.palette.bg,
        "--pf-fg": entry.palette.fg,
        "--pf-accent": entry.palette.accent,
        ...inkStyle(entry.palette),
      } as CSSProperties,
      label: `${entry.id}. ${entry.title} — ${category.label}. ${entry.tagline}.`,
    })),
  }));

const ORDER = GENRES.flatMap((genre) => genre.dots.map((dot) => dot.entry.id));
const PLACE = new Map(
  GENRES.flatMap((genre) => genre.dots.map((dot, column) => [dot.entry.id, { row: genre.row, column }] as const)),
);
const FULL_GENRES = GENRES.filter((genre) => genre.dots.length === COLUMNS).length;
const SHORT_GENRES = GENRES.filter((genre) => genre.dots.length !== COLUMNS);
const GENRES_PER_SWATCH_ROW = GENRES.length > 10 ? 2 : 1;
const SWATCH_COLUMNS = COLUMNS * GENRES_PER_SWATCH_ROW;
const SWATCH_ROWS = Math.max(1, Math.ceil(GENRES.length / GENRES_PER_SWATCH_ROW));

/** The dot of `row` nearest `column`: a shorter row clamps to its last dot. */
function dotAt(row: number, column: number): number {
  const { dots } = GENRES[row];
  return dots[Math.min(column, dots.length - 1)].entry.id;
}

/** Where a key moves the roving focus from `id`, or null when the key isn't the field's. */
function nextDot(id: number, key: string, toEnds: boolean): number | null {
  const place = PLACE.get(id);
  const index = ORDER.indexOf(id);
  if (!place || index < 0 || !GENRES.length) return null;
  const lastRow = GENRES.length - 1;
  const row = GENRES[place.row].dots;
  switch (key) {
    case "ArrowRight":
      return ORDER[(index + 1) % ORDER.length];
    case "ArrowLeft":
      return ORDER[(index - 1 + ORDER.length) % ORDER.length];
    case "ArrowDown":
      return dotAt(place.row === lastRow ? 0 : place.row + 1, place.column);
    case "ArrowUp":
      return dotAt(place.row === 0 ? lastRow : place.row - 1, place.column);
    case "PageDown":
      return dotAt(Math.min(place.row + 5, lastRow), place.column);
    case "PageUp":
      return dotAt(Math.max(place.row - 5, 0), place.column);
    case "Home":
      return toEnds ? ORDER[0] : row[0].entry.id;
    case "End":
      return toEnds ? ORDER[ORDER.length - 1] : row[row.length - 1].entry.id;
    default:
      return null;
  }
}

/** How long the pointer or focus rests on a dot before network work starts for it. */
const INTENT_DELAY = 120;

const preloaded = new Set<number>();
const loadedPreviews = new Set<number>();
const missingPreviews = new Set<number>();
const pressedPreviews = new Set<number>();

function hasPreview(id: number, known: Set<number> | null): boolean {
  return !missingPreviews.has(id) && (known === null || known.has(id));
}

function preloadAround(id: number, known: Set<number> | null) {
  for (const neighbour of [id - 1, id + 1, id - COLUMNS, id + COLUMNS]) {
    if (!PLACE.has(neighbour) || preloaded.has(neighbour) || !hasPreview(neighbour, known)) continue;
    preloaded.add(neighbour);
    const image = new Image();
    image.decoding = "async";
    image.fetchPriority = "low";
    image.onload = () => loadedPreviews.add(neighbour);
    image.onerror = () => missingPreviews.add(neighbour);
    image.sizes = PREVIEW_SIZES;
    image.srcset = previewSrcSet(neighbour);
    image.src = previewSrc(neighbour);
  }
}

function randomPortfolio(exclude: number | null): number | null {
  if (!ORDER.length) return null;
  if (ORDER.length < 2) return ORDER[0];
  let id = exclude;
  while (id === exclude) id = ORDER[Math.floor(Math.random() * ORDER.length)];
  return id ?? ORDER[0];
}

function dotIdOf(target: EventTarget | null): number | null {
  const element = target instanceof Element ? target.closest<HTMLElement>("[data-id]") : null;
  const id = Number(element?.dataset.id);
  return PLACE.has(id) ? id : null;
}

const COUNT_WORDS = PORTFOLIO_COUNT > 0 ? capitalize(inWords(PORTFOLIO_COUNT)) : "";
const COUNT_CUT = COUNT_WORDS.lastIndexOf(" ");

/** The design that leads the page while the year runs; null once every day is out. */
const NEWEST = PORTFOLIO_COUNT > 0 && PORTFOLIO_COUNT < TOTAL_DAYS ? getPortfolio(PORTFOLIO_COUNT) : null;

interface GalleryProps {
  name: string;
  about: string;
  /** Ids with a preview thumbnail, as ranges ("1-200"); null when unknown. */
  previews?: string | null;
}

export function Gallery({ name, about, previews = null }: GalleryProps) {
  const router = useRouter();
  const reducedMotion = usePrefersReducedMotion();
  const touchFirst = useMediaQuery("(hover: none)");
  const hintId = useId();
  const touchHintId = useId();
  const indexTitleId = useId();
  const knownPreviews = useMemo(() => (previews === null ? null : decodeIds(previews)), [previews]);

  const firstId = ORDER[0] ?? null;
  const [state, dispatch] = useReducer(galleryReducer, firstId, createInitialGalleryState);
  const { phase, focusId, pendingTouch } = state;
  const active = getActiveGalleryId(phase);
  const sheetOpen = phase.kind === "sheet-open";
  const leaving = phase.kind === "leaving" ? phase : null;

  const galleryRef = useRef<HTMLDivElement>(null);
  const fieldRef = useRef<HTMLOListElement>(null);
  const glowRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLElement>(null);

  // ── The lens: dots near the pointer bloom into their own colour. ──────
  useEffect(() => {
    const field = fieldRef.current;
    if (!field || reducedMotion || PORTFOLIO_COUNT === 0) return;
    const elements = Array.from(field.querySelectorAll<HTMLElement>("[data-id]"));
    let centres: Array<{ x: number; y: number }> = [];
    let cell = 40;
    const measure = () => {
      const box = field.getBoundingClientRect();
      centres = elements.map((element) => {
        const rect = element.getBoundingClientRect();
        return { x: rect.left - box.left + rect.width / 2, y: rect.top - box.top + rect.height / 2 };
      });
      cell = elements[0]?.getBoundingClientRect().width || cell;
    };
    measure();
    const resizeObserver = new ResizeObserver(measure);
    resizeObserver.observe(field);

    const eased = new Float32Array(elements.length);
    const written: string[] = elements.map(() => "");
    let target = { x: 0, y: 0, inside: false };
    let frame = 0;

    const tick = () => {
      frame = 0;
      let moving = false;
      const radius = cell * 2.6;
      for (let i = 0; i < elements.length; i += 1) {
        let goal = 0;
        if (target.inside) {
          const dx = centres[i].x - target.x;
          const dy = centres[i].y - target.y;
          const k = Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy) / radius);
          goal = k * k * (3 - 2 * k);
        }
        const next = eased[i] + (goal - eased[i]) * 0.22;
        const settled = Math.abs(goal - next) < 0.002;
        if (!settled) moving = true;
        const value = settled ? goal : next;
        if (value !== eased[i]) {
          eased[i] = value;
          const text = value.toFixed(2);
          if (text !== written[i]) {
            written[i] = text;
            elements[i].style.setProperty("--t", text);
          }
        }
      }
      if (moving) frame = requestAnimationFrame(tick);
    };
    const kick = () => {
      if (!frame) frame = requestAnimationFrame(tick);
    };
    const onMove = (event: globalThis.PointerEvent) => {
      if (event.pointerType === "touch") return;
      if (!field.hasAttribute("data-settled")) field.setAttribute("data-settled", "");
      const box = field.getBoundingClientRect();
      target = { x: event.clientX - box.left, y: event.clientY - box.top, inside: true };
      kick();
    };
    const onLeave = () => {
      target = { ...target, inside: false };
      kick();
    };
    field.addEventListener("pointermove", onMove);
    field.addEventListener("pointerleave", onLeave);
    return () => {
      cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      field.removeEventListener("pointermove", onMove);
      field.removeEventListener("pointerleave", onLeave);
      elements.forEach((element) => element.style.removeProperty("--t"));
    };
  }, [reducedMotion]);

  // The glow follows the active dot.
  useEffect(() => {
    const glow = glowRef.current;
    const field = fieldRef.current;
    if (!glow || !field) return;
    if (active === null) {
      glow.removeAttribute("data-on");
      return;
    }
    const dot = field.querySelector<HTMLElement>(`[data-id="${active}"]`);
    if (!dot) return;
    const box = field.getBoundingClientRect();
    const rect = dot.getBoundingClientRect();
    glow.style.setProperty("--gx", `${Math.round(rect.left - box.left + rect.width / 2)}px`);
    glow.style.setProperty("--gy", `${Math.round(rect.top - box.top + rect.height / 2)}px`);
    glow.style.setProperty("--glow", getPortfolio(active).palette.accent);
    glow.setAttribute("data-on", "");
  }, [active]);

  // Network work waits for intent.
  useEffect(() => {
    if (active === null) return;
    const timer = window.setTimeout(() => {
      router.prefetch(`/${active}`);
      preloadAround(active, knownPreviews);
    }, INTENT_DELAY);
    return () => window.clearTimeout(timer);
  }, [active, router, knownPreviews]);

  // Owned navigation timer for the colour wipe: cancelled on unmount or Escape.
  const leavingTargetId = leaving?.targetId ?? null;
  useEffect(() => {
    if (leavingTargetId === null) return;
    const timer = window.setTimeout(() => {
      router.push(`/${leavingTargetId}`);
    }, WIPE_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [leavingTargetId, router]);

  // The phone sheet reserves its own height.
  useEffect(() => {
    const gallery = galleryRef.current;
    const sheet = sheetRef.current;
    const field = fieldRef.current;
    if (!sheetOpen || active === null || !gallery || !sheet || !field) return;
    if (!window.matchMedia("(max-width: 699px)").matches) return;
    const bottom = parseFloat(getComputedStyle(sheet).bottom) || 8;
    gallery.style.setProperty("--sheet-h", `${Math.ceil(sheet.offsetHeight + bottom + 16)}px`);
    const frame = requestAnimationFrame(() => {
      field
        .querySelector<HTMLElement>(`[data-id="${active}"]`)
        ?.scrollIntoView({ block: "nearest", behavior: reducedMotion ? "auto" : "smooth" });
    });
    return () => {
      cancelAnimationFrame(frame);
      gallery.style.removeProperty("--sheet-h");
    };
  }, [sheetOpen, active, reducedMotion]);

  // Escape closes the mobile sheet or cancels an in-flight colour wipe.
  const escapeActive = phase.kind === "sheet-open" || phase.kind === "leaving";
  useEffect(() => {
    if (!escapeActive) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") dispatch({ type: "ESCAPE" });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [escapeActive]);

  const dotElement = (id: number) => fieldRef.current?.querySelector<HTMLElement>(`[data-id="${id}"]`) ?? null;
  const settle = () => fieldRef.current?.setAttribute("data-settled", "");

  const enter = (id: number) => {
    if (phase.kind === "leaving") return;
    router.prefetch(`/${id}`);
    const origin = dotElement(id);
    if (reducedMotion || !origin) {
      router.push(`/${id}`);
      return;
    }
    const rect = origin.getBoundingClientRect();
    const x = Math.round(Math.min(Math.max(rect.left + rect.width / 2, 0), window.innerWidth));
    const y = Math.round(Math.min(Math.max(rect.top + rect.height / 2, 0), window.innerHeight));
    dispatch({ type: "START_LEAVE", id, origin: { x, y } });
  };

  const onFieldPointerDown = (event: PointerEvent<HTMLOListElement>) => {
    settle();
    const id = dotIdOf(event.target);
    if (event.pointerType === "touch" && id !== null) {
      dispatch({ type: "TOUCH_DOWN", id, time: event.timeStamp });
    } else {
      dispatch({ type: "POINTER_DOWN", id });
    }
    if (id !== null) {
      pressedPreviews.add(id);
      router.prefetch(`/${id}`);
    }
  };

  const onFieldPointerOver = (event: PointerEvent<HTMLOListElement>) => {
    if (event.pointerType === "touch") return;
    const id = dotIdOf(event.target);
    if (id === null) return;
    const focusInsideField = Boolean(fieldRef.current?.contains(document.activeElement));
    dispatch({ type: "POINTER_OVER", id, focusInsideField });
  };

  const onFieldPointerMove = (event: PointerEvent<HTMLOListElement>) => {
    if (event.pointerType === "touch") return;
    const id = dotIdOf(event.target);
    if (id !== null) dispatch({ type: "POINTER_MOVE", id });
  };

  const onFieldFocus = (event: FocusEvent<HTMLOListElement>) => {
    const id = dotIdOf(event.target);
    if (id !== null) dispatch({ type: "FOCUS_DOT", id });
  };

  const onFieldClick = (event: MouseEvent<HTMLOListElement>) => {
    const id = dotIdOf(event.target);
    const touch = pendingTouch;
    dispatch({ type: "CLEAR_TOUCH" });
    if (id === null) return;
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const tapped = touch !== null && touch.id === id && event.detail !== 0 && event.timeStamp - touch.time < 800;
    if (tapped && !touch.armed) {
      const entry = getPortfolio(id);
      dispatch({
        type: "OPEN_SHEET",
        id,
        announcement: `Previewing ${id}, ${entry.title}. ${entry.tagline}. Activate again to open.`,
      });
      return;
    }
    enter(id);
  };

  const onFieldKeyDown = (event: KeyboardEvent<HTMLOListElement>) => {
    if (focusId === null) return;
    if (event.altKey || event.shiftKey) return;
    if ((event.ctrlKey || event.metaKey) && event.key !== "Home" && event.key !== "End") return;
    const next = nextDot(focusId, event.key, event.ctrlKey || event.metaKey);
    if (next === null) return;
    event.preventDefault();
    settle();
    dispatch({ type: "KEY_NAVIGATE", nextId: next });
    const element = dotElement(next);
    element?.focus({ preventScroll: true });
    element?.scrollIntoView({ block: "nearest", behavior: "instant" });
  };

  const surprise = () => {
    const id = randomPortfolio(active);
    if (id === null) return;
    enter(id);
  };

  const activeEntry = active !== null ? getPortfolio(active) : null;
  // The newest card already shows its own design, so only another dot's preview takes its place.
  const newestShown = NEWEST !== null && (activeEntry === null || activeEntry.id === NEWEST.id);
  const leavingEntry = leaving ? getPortfolio(leaving.targetId) : null;

  // For the complete collection; until then the newest design takes this place.
  const overviewSummary = (() => {
    if (SHORT_GENRES.length) {
      const trailingCount = SHORT_GENRES[SHORT_GENRES.length - 1].dots.length;
      return `${capitalize(inWords(FULL_GENRES))} genres of ten portfolios, and ${inWords(trailingCount)} in the closing genre. Each portfolio is built from the same single JSON file; only the experience changes.`;
    }
    return `${capitalize(inWords(GENRES.length))} genres of ten portfolios each. Each portfolio is built from the same single JSON file; only the experience changes.`;
  })();

  return (
    <div
      ref={galleryRef}
      className={styles.gallery}
      data-gallery-state={phase.kind}
      data-leaving={leaving ? "" : undefined}
    >
      <div className={styles.grain} aria-hidden />

      <header className={styles.topbar}>
        <div className={styles.brand}>
          <span className={styles.wordmark}>{name}</span>
          <span className={styles.collection}>{TOTAL_DAYS} Days of Portfolio</span>
        </div>
        <nav className={styles.classic} aria-label="Classic views">
          <span className={styles.classicLabel}>Classic</span>
          <Link href="/full">Full</Link>
          <Link href="/quick">Quick</Link>
          <Link href="/api">API</Link>
          <ThemeToggle className={styles.theme} />
        </nav>
      </header>

      <main className={styles.stage}>
        <section className={styles.hero} aria-labelledby="gallery-title">
          <h1 id="gallery-title" className={styles.title}>
            {NEWEST ? (
              <>
                One résumé. <span className={styles.phrase}>A new portfolio every day.</span>
              </>
            ) : (
              <>
                One résumé. {COUNT_WORDS.slice(0, COUNT_CUT + 1)}
                <span className={styles.nowrap}>{COUNT_WORDS.slice(COUNT_CUT + 1)}</span> portfolios.
              </>
            )}
          </h1>
          <div className={styles.heroSide}>
            <p className={styles.lede}>
              {about}.{" "}
              {NEWEST
                ? "For a whole year, the same résumé comes back as something new: newspapers, terminals, games, shaders, stick figures, 3D worlds. No repeats."
                : "Every dot renders the same data as a different experience: newspapers, terminals, games, shaders, stick figures, 3D worlds."}
              {PORTFOLIO_COUNT > 1 ? (
                <>
                  {" "}
                  <span className={styles.forPointer}>Hover over a dot to preview, click to step inside.</span>
                  <span className={styles.forTouch}>Tap a dot to preview, tap again to step inside.</span>
                </>
              ) : null}
            </p>
            {firstId !== null && PORTFOLIO_COUNT > 1 ? (
              <div className={styles.actions}>
                <button type="button" className={styles.primaryButton} onClick={surprise}>
                  Surprise me
                </button>
                <Link href={`/${firstId}`} className={styles.secondaryLink} prefetch={false}>
                  Start at {pad3(firstId)}
                </Link>
              </div>
            ) : null}
          </div>
        </section>

        {NEWEST ? (
          <section
            className={styles.newest}
            data-covered={newestShown ? undefined : ""}
            aria-label="Newest portfolio"
          >
            <div className={styles.newestBody}>
              <PreviewFrame entry={NEWEST}>
                {hasPreview(NEWEST.id, knownPreviews) ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    className={styles.frameImage}
                    data-ready
                    sizes={NEWEST_SIZES}
                    srcSet={previewSrcSet(NEWEST.id)}
                    src={previewSrc(NEWEST.id)}
                    alt={`Opening screen of ${NEWEST.title}`}
                    width={960}
                    height={600}
                    fetchPriority="high"
                  />
                ) : null}
              </PreviewFrame>
              <div className={styles.previewMeta}>
                <span className={styles.previewNumber}>Newest · No. {pad3(NEWEST.id)}</span>
                <span>{getCategory(NEWEST.category).label}</span>
              </div>
              <h2 className={styles.previewTitle}>{NEWEST.title}</h2>
              <p className={styles.previewTagline}>{NEWEST.tagline}</p>
              <div className={styles.previewActions}>
                <OpenLink id={NEWEST.id} onOpen={enter} />
              </div>
            </div>
          </section>
        ) : null}

        <section className={styles.index} aria-labelledby={indexTitleId}>
          <div className={styles.indexHead}>
            <h2 id={indexTitleId} className={styles.indexTitle}>
              {NEWEST ? `Day ${NEWEST.id} of ${TOTAL_DAYS}` : `${capitalize(inWords(GENRES.length))} genres`}
            </h2>
            <p id={hintId} className={styles.hint}>
              <span className={styles.hintGroup}>
                <kbd>←</kbd>
                <kbd>→</kbd>
                <kbd>↑</kbd>
                <kbd>↓</kbd> move
              </span>{" "}
              <span className={styles.hintGroup}>
                <kbd>PgUp</kbd>
                <kbd>PgDn</kbd> jump
              </span>{" "}
              <span className={styles.hintGroup}>
                <kbd>Enter</kbd> open
              </span>
            </p>
            <p id={touchHintId} hidden>
              Tap a dot to preview it, tap again to open.
            </p>
          </div>

          <div className={styles.fieldWrap}>
            <div ref={glowRef} className={styles.glow} aria-hidden>
              <div className={styles.glowDisc} />
            </div>
            <ol
              ref={fieldRef}
              className={styles.field}
              aria-label={`${PORTFOLIO_COUNT} ${PORTFOLIO_COUNT === 1 ? "portfolio" : "portfolios"} in ${GENRES.length} ${GENRES.length === 1 ? "genre" : "genres"}`}
              aria-describedby={touchFirst ? touchHintId : hintId}
              onKeyDown={onFieldKeyDown}
              onPointerDown={onFieldPointerDown}
              onPointerOver={onFieldPointerOver}
              onPointerMove={onFieldPointerMove}
              onFocus={onFieldFocus}
              onClick={onFieldClick}
            >
              {GENRES.map((genre) => (
                <li key={genre.id} className={styles.genre}>
                  <h3 id={`genre-${genre.id}`} className={styles.genreLabel}>
                    <span className={styles.genreRange}>
                      {genre.first === genre.last ? pad3(genre.first) : `${pad3(genre.first)}–${pad3(genre.last)}`}
                    </span>
                    <span className={styles.genreName}>{genre.label}</span>
                  </h3>
                  <ol className={styles.dots} aria-labelledby={`genre-${genre.id}`}>
                    {genre.dots.map((dot) => (
                      <Dot
                        key={dot.entry.id}
                        dot={dot}
                        active={active === dot.entry.id}
                        tabbable={focusId === dot.entry.id}
                      />
                    ))}
                  </ol>
                </li>
              ))}
            </ol>
          </div>
          <p className={styles.srOnly} role="status" aria-live="polite" aria-atomic="true">
            {phase.kind === "sheet-open" ? (
              <span key={phase.announcementNonce}>{phase.announcement}</span>
            ) : null}
          </p>
        </section>

        <aside
          ref={sheetRef}
          className={styles.preview}
          data-open={sheetOpen && activeEntry ? "" : undefined}
          data-covered={newestShown ? "" : undefined}
          aria-label={activeEntry ? `Preview of portfolio ${activeEntry.id}` : "Collection overview"}
        >
          {activeEntry ? (
            <div className={styles.previewBody}>
              <PreviewFrame entry={activeEntry}>
                {hasPreview(activeEntry.id, knownPreviews) ? (
                  <PreviewImage
                    key={activeEntry.id}
                    id={activeEntry.id}
                    alt={`${activeEntry.title} — opening screen`}
                  />
                ) : null}
              </PreviewFrame>
              <div className={styles.previewMeta}>
                <span className={styles.previewNumber}>No. {pad3(activeEntry.id)}</span>
                <span>{getCategory(activeEntry.category).label}</span>
              </div>
              <h2 className={styles.previewTitle}>{activeEntry.title}</h2>
              <p className={styles.previewTagline}>{activeEntry.tagline}</p>
              <div className={styles.previewActions}>
                <OpenLink id={activeEntry.id} onOpen={enter} />
                <button
                  type="button"
                  className={styles.sheetClose}
                  onClick={() => dispatch({ type: "CLOSE_SHEET" })}
                >
                  Close
                </button>
              </div>
            </div>
          ) : NEWEST ? null : (
            <div className={styles.overview}>
              <Mosaic />
              <p className={styles.overviewTitle}>Pick a dot in the index to preview it.</p>
              <p className={styles.overviewText}>{overviewSummary}</p>
            </div>
          )}
        </aside>
      </main>

      <footer className={styles.footer}>
        <span>
          Same data, machine-readable: <a href="/api/profile">JSON</a> · <a href="/api/profile.md">Markdown</a>
        </span>
        <span>Design &amp; code © {name}</span>
      </footer>

      {leaving && leavingEntry ? (
        <div
          className={styles.wipe}
          style={
            {
              "--x": `${leaving.origin.x}px`,
              "--y": `${leaving.origin.y}px`,
              "--pf-bg": leavingEntry.palette.bg,
              "--pf-fg": leavingEntry.palette.fg,
            } as CSSProperties
          }
          aria-hidden
        >
          <span className={styles.wipeNumber}>{pad3(leavingEntry.id)}</span>
          <span className={styles.wipeTitle}>{leavingEntry.title}</span>
        </div>
      ) : null}
    </div>
  );
}

interface DotProps {
  dot: DotSpec;
  active: boolean;
  tabbable: boolean;
}

const Dot = memo(function Dot({ dot, active, tabbable }: DotProps) {
  const { entry } = dot;
  return (
    <li className={styles.cell}>
      <a
        href={`/${entry.id}`}
        className={styles.dot}
        style={dot.style}
        data-id={entry.id}
        data-active={active || undefined}
        aria-label={dot.label}
        tabIndex={tabbable ? 0 : -1}
      />
    </li>
  );
});

/** A preview's picture frame: the portfolio's number and title in its own colours, behind the image. */
function PreviewFrame({ entry, children }: { entry: PortfolioEntry; children: ReactNode }) {
  return (
    <div
      className={styles.frame}
      style={
        {
          "--pf-bg": entry.palette.bg,
          "--pf-fg": entry.palette.fg,
          "--pf-accent": entry.palette.accent,
          ...inkStyle(entry.palette),
        } as CSSProperties
      }
    >
      <div className={styles.frameFallback} aria-hidden>
        <span className={styles.frameNumber}>{pad3(entry.id)}</span>
        <span className={styles.frameTitle}>{entry.title}</span>
      </div>
      {children}
    </div>
  );
}

function OpenLink({ id, onOpen }: { id: number; onOpen: (id: number) => void }) {
  return (
    <Link
      href={`/${id}`}
      prefetch={false}
      className={styles.openButton}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
        event.preventDefault();
        onOpen(id);
      }}
    >
      Open No. {pad3(id)} <span aria-hidden>→</span>
    </Link>
  );
}

function Mosaic() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context || !GENRES.length) return;
    const draw = () => {
      const { width, height } = canvas.getBoundingClientRect();
      if (!width || !height) return;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, height);
      const gap = (width / SWATCH_COLUMNS) * 0.16;
      const seam = gap * 3;
      const cellWidth =
        (width - seam * (GENRES_PER_SWATCH_ROW - 1) - gap * (SWATCH_COLUMNS - GENRES_PER_SWATCH_ROW)) /
        SWATCH_COLUMNS;
      const cellHeight = (height - gap * (SWATCH_ROWS - 1)) / SWATCH_ROWS;
      const blockWidth = COLUMNS * cellWidth + (COLUMNS - 1) * gap;
      const radius = Math.min(cellWidth, cellHeight) * 0.2;
      const strip = cellHeight * 0.26;
      context.lineWidth = 1;
      context.strokeStyle = "rgb(127 127 127 / 0.28)";
      GENRES.forEach((genre) => {
        const left = (genre.row % GENRES_PER_SWATCH_ROW) * (blockWidth + seam);
        const y = Math.floor(genre.row / GENRES_PER_SWATCH_ROW) * (cellHeight + gap);
        genre.dots.forEach(({ entry }, column) => {
          const x = left + column * (cellWidth + gap);
          context.save();
          context.beginPath();
          context.roundRect(x, y, cellWidth, cellHeight, radius);
          context.clip();
          context.fillStyle = entry.palette.bg;
          context.fillRect(x, y, cellWidth, cellHeight);
          context.fillStyle = entry.palette.accent;
          context.fillRect(x, y + cellHeight - strip, cellWidth, strip);
          context.restore();
          context.beginPath();
          context.roundRect(x + 0.5, y + 0.5, cellWidth - 1, cellHeight - 1, radius);
          context.stroke();
        });
      });
      canvas.dataset.ready = "";
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  return (
    <canvas
      ref={canvasRef}
      className={styles.mosaic}
      style={{ aspectRatio: `${SWATCH_COLUMNS} / ${SWATCH_ROWS}` }}
      aria-hidden
    />
  );
}

function PreviewImage({ id, alt }: { id: number; alt: string }) {
  const [loadState, dispatchLoad] = useReducer(
    previewLoadReducer,
    { alreadyLoaded: loadedPreviews.has(id), alreadyPressed: pressedPreviews.has(id) },
    createInitialPreviewLoadState,
  );

  useEffect(() => {
    if (loadState.kind !== "waiting") return;
    const timer = window.setTimeout(() => dispatchLoad({ type: "INTENT_ELAPSED" }), INTENT_DELAY);
    return () => window.clearTimeout(timer);
  }, [loadState.kind]);

  if (loadState.kind === "waiting" || loadState.kind === "missing") return null;
  const ready = loadState.kind === "ready";
  const instant = loadState.kind === "ready" && loadState.instant;

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      className={styles.frameImage}
      data-load-state={loadState.kind}
      data-ready={ready || undefined}
      data-instant={instant || undefined}
      sizes={PREVIEW_SIZES}
      srcSet={previewSrcSet(id)}
      src={previewSrc(id)}
      alt={alt}
      width={960}
      height={600}
      decoding="async"
      fetchPriority="high"
      onLoad={() => {
        loadedPreviews.add(id);
        dispatchLoad({ type: "LOADED" });
      }}
      onError={() => {
        missingPreviews.add(id);
        dispatchLoad({ type: "FAILED" });
      }}
    />
  );
}
