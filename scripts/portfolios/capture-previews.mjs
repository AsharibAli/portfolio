#!/usr/bin/env node
/**
 * Captures the opening screen of every portfolio for the homepage previews
 * and for per-portfolio Open Graph images:
 *
 *   public/previews/<id>.webp     960×600  (homepage hover preview)
 *   public/previews/480/<id>.webp 480×300  (the same, scaled down for the phone sheet)
 *   public/previews/og/<id>.jpg   1200×630 (social cards)
 *
 * Run against a production server for speed and fidelity:
 *
 *   pnpm build && pnpm start -p 3200
 *   node scripts/portfolios/capture-previews.mjs --port=3200
 *   node scripts/portfolios/capture-previews.mjs --port=3200 --ids=4,17,63
 *
 * Captures use prefers-reduced-motion so intros, typewriters and loaders
 * settle into their final state, fast-forward any finite animation that is
 * left, and hide the shared collection navigator.
 *
 * `next start` only serves public/ files that existed at build time: a new
 * preview 404s on the running server until the next build.
 */
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import puppeteer from "puppeteer-core";

import { parseIdSpec, portfolioCount } from "./lib/ids.mjs";
import { writeSmallPreviews } from "./lib/preview-small.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(hit.indexOf("=") + 1) : fallback;
};
const port = Number(flag("port", 3200));
// --ids=4,17,63 or --ids=101-200; default: every portfolio in the registry.
const ids = parseIdSpec(flag("ids", null), portfolioCount(root));
const concurrency = Number(flag("concurrency", 4));
const settleMs = Number(flag("wait", 2500));

const outDir = join(root, "public", "previews");
const ogDir = join(outDir, "og");
mkdirSync(ogDir, { recursive: true });

const chrome = [
  process.env.CHROME_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
].find((candidate) => candidate && existsSync(candidate));
if (!chrome) throw new Error("Chrome not found — set CHROME_PATH");

/**
 * Each worker drives its own browser with one tab at a time: a tab that is not
 * in front stops producing frames, so its entrance animations stall at frame 0
 * and a screenshot of it can wait forever.
 */
const launch = () =>
  puppeteer.launch({
    executablePath: chrome,
    headless: true,
    // Heavily animated pages can take a while to yield a frame.
    protocolTimeout: 300_000,
    args: [
      "--hide-scrollbars",
      "--enable-unsafe-swiftshader",
      "--ignore-gpu-blocklist",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-backgrounding-occluded-windows",
    ],
  });

/** Jump every finite animation and transition to its end state (infinite loops keep running). */
function settleAnimations() {
  for (const animation of document.getAnimations()) {
    try {
      const timing = animation.effect?.getComputedTiming();
      if (timing && Number.isFinite(timing.endTime) && animation.playState !== "finished") animation.finish();
    } catch {
      /* an animation that cannot finish (e.g. scroll-driven) stays as it is */
    }
  }
}

const HIDE_CHROME = `nav[aria-label="Portfolio collection"]{display:none!important}`;

/**
 * One screenshot in a fresh page at a fixed viewport. Resizing a live page to
 * a new device-pixel ratio can stall the compositor on animated portfolios,
 * so each output gets its own page.
 */
async function shot(browser, id, viewport, file, type, quality) {
  const page = await browser.newPage();
  try {
    await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
    await page.setViewport(viewport);
    await page.goto(`http://localhost:${port}/${id}`, { waitUntil: "load", timeout: 120_000 });
    await page.addStyleTag({ content: HIDE_CHROME });
    await page.evaluate(() => document.fonts?.ready);
    await page.bringToFront();
    await new Promise((r) => setTimeout(r, settleMs));
    await page.evaluate(settleAnimations);
    // Two frames for the finished state to paint.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.screenshot({ path: file, type, quality });
  } finally {
    await page.close();
  }
}

async function capture(browser, id) {
  const jobs = [
    // Homepage preview: 1280×800 CSS px rendered at 0.75 DPR → 960×600.
    () => shot(browser, id, { width: 1280, height: 800, deviceScaleFactor: 0.75 }, join(outDir, `${id}.webp`), "webp", 72),
    // Social card: 1200×630 at 1 DPR.
    () => shot(browser, id, { width: 1200, height: 630, deviceScaleFactor: 1 }, join(ogDir, `${id}.jpg`), "jpeg", 78),
  ];
  for (const job of jobs) {
    try {
      await job();
    } catch {
      try {
        await job(); // one retry
      } catch (error) {
        return `✗ ${id}: ${error.message.split("\n")[0]}`;
      }
    }
  }
  return `✓ ${id}`;
}

const queue = [...ids];
const results = [];
await Promise.all(
  Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    const browser = await launch();
    try {
      while (queue.length) {
        const id = queue.shift();
        const result = await capture(browser, id);
        results.push(result);
        console.log(result);
      }
    } finally {
      await browser.close();
    }
  }),
);
// The phone sheet's 480 px previews, scaled from the captures just taken. The homepage only lists
// an id whose two sizes both exist, so a capture without its small copy is not shown.
const captured = results.filter((line) => line.startsWith("✓")).map((line) => Number(line.slice(2)));
const smallFailed = [];
if (captured.length) {
  const browser = await launch();
  try {
    const small = await writeSmallPreviews(browser, outDir, captured);
    smallFailed.push(...small.filter((line) => line.startsWith("✗")));
  } finally {
    await browser.close();
  }
}
const failed = results.filter((line) => line.startsWith("✗"));
console.log(`\n${results.length - failed.length}/${results.length} captured${failed.length ? ` — failed: ${failed.join(", ")}` : ""}`);
if (smallFailed.length) console.log(`small previews failed: ${smallFailed.join(", ")}`);
process.exit(failed.length || smallFailed.length ? 1 : 0);
