#!/usr/bin/env node
/**
 * Reduced-motion audit. Opens each portfolio with prefers-reduced-motion: reduce
 * and reports what still moves:
 *
 *   entrance  finite CSS/WAAPI animations that move things (transform, position,
 *             clip-path, background-position…) still running ~300 ms after load
 *   loops     moving CSS/WAAPI animations still running 3 s after load
 *   change    share of pixels that differ between two frames 1.5 s apart —
 *             catches canvas and requestAnimationFrame loops the first two can't
 *             see (a ticking clock shows up as a few hundredths of a percent)
 *
 * Only the first viewport at 1440×900 is checked. Run against a production
 * server for speed:
 *
 *   pnpm build && pnpm start -p 3200
 *   node scripts/portfolios/motion-audit.mjs                 # every portfolio
 *   node scripts/portfolios/motion-audit.mjs 3,67 --port=3200
 *   node scripts/portfolios/motion-audit.mjs 101-200 --port=3200
 *   node scripts/portfolios/motion-audit.mjs 3 --motion      # control run, motion allowed
 *
 * Exits 1 when anything is flagged (except in a --motion control run).
 * Full results: .portfolio-check/motion-audit.json
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import puppeteer from "puppeteer-core";

import { parseIdSpec, portfolioCount } from "./lib/ids.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(hit.indexOf("=") + 1) : fallback;
};
const port = Number(flag("port", 3200));
// "3,67" or "101-200"; default: every portfolio in the registry.
const list = args.find((a) => /^\d[\d,-]*$/.test(a));
const ids = parseIdSpec(list ?? null, portfolioCount(root));
const concurrency = Number(flag("concurrency", 4));
const control = args.includes("--motion");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = [
  process.env.CHROME_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
].find((candidate) => candidate && existsSync(candidate));
if (!chrome) throw new Error("Chrome not found — set CHROME_PATH");

// One browser per worker: a tab that is not in front stops producing frames.
const launch = () =>
  puppeteer.launch({
    executablePath: chrome,
    headless: true,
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

// sharp comes with Next (it isn't a direct dependency), so resolve it from there.
const requireFromNext = createRequire(createRequire(import.meta.url).resolve("next/package.json"));
const sharp = requireFromNext("sharp");
const W = 360;
const H = 225;
const pixels = (buffer) => sharp(Buffer.from(buffer)).resize(W, H, { fit: "fill" }).removeAlpha().raw().toBuffer();
async function frameChange(a, b) {
  const [da, db] = await Promise.all([pixels(a), pixels(b)]);
  let changed = 0;
  for (let p = 0; p < da.length; p += 3) {
    if (Math.abs(da[p] - db[p]) + Math.abs(da[p + 1] - db[p + 1]) + Math.abs(da[p + 2] - db[p + 2]) > 60) changed += 1;
  }
  return changed / (W * H);
}

/** Runs in the page: every running animation with the properties it animates. */
function collectAnimations() {
  const IGNORE = new Set(["offset", "easing", "composite", "computedOffset"]);
  return document
    .getAnimations()
    .filter((animation) => animation.playState === "running")
    .map((animation) => {
      const effect = animation.effect;
      const timing = effect?.getComputedTiming?.() ?? {};
      const props = new Set();
      try {
        for (const frame of effect.getKeyframes()) {
          for (const key of Object.keys(frame)) if (!IGNORE.has(key)) props.add(key);
        }
      } catch {
        /* no keyframes */
      }
      const element = effect?.target;
      let target = "";
      if (element) {
        target = element.tagName.toLowerCase();
        const cls = typeof element.className === "string" ? element.className : (element.getAttribute?.("class") ?? "");
        if (cls) target += `.${cls.split(/\s+/)[0]}`;
      }
      return {
        label: animation.animationName || animation.transitionProperty || animation.id || animation.constructor.name,
        props: [...props].join("+"),
        duration: Math.round(Number(timing.duration) || 0),
        infinite: timing.iterations === Infinity,
        target,
      };
    });
}

const MOVING = /transform|translate|scale|rotate|^(left|top|right|bottom|inset)$|backgroundPosition|clipPath|offsetDistance/i;

async function audit(browser, id) {
  const page = await browser.newPage();
  try {
    if (!control) await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
    await page.setViewport({ width: 1440, height: 900 });
    await page.goto(`http://localhost:${port}/${id}`, { waitUntil: "load", timeout: 120_000 });
    await page.bringToFront();
    await sleep(300);
    const entrance = (await page.evaluate(collectAnimations)).filter(
      (a) => MOVING.test(a.props) && !a.infinite && a.duration >= 200,
    );
    await sleep(2700);
    const loops = (await page.evaluate(collectAnimations)).filter((a) => MOVING.test(a.props));
    const first = await page.screenshot({ type: "jpeg", quality: 70 });
    await sleep(1500);
    const second = await page.screenshot({ type: "jpeg", quality: 70 });
    return { id, entrance, loops, change: await frameChange(first, second) };
  } catch (error) {
    return { id, error: error.message.split("\n")[0] };
  } finally {
    await page.close().catch(() => {});
  }
}

const describe = (items) =>
  [...new Set(items.map((a) => `${a.label}(${a.props})@${a.target}${a.infinite ? " ∞" : ` ${a.duration}ms`}`))]
    .slice(0, 6)
    .join(", ");

const queue = [...ids];
const results = [];
await Promise.all(
  Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    let browser = await launch();
    while (queue.length) {
      const id = queue.shift();
      const result = await Promise.race([
        audit(browser, id),
        sleep(90_000).then(() => ({ id, error: "timed out after 90 s" })),
      ]);
      if (result.error) {
        await browser.close().catch(() => {});
        browser = await launch();
      }
      result.flagged = Boolean(result.error || result.entrance.length || result.loops.length || result.change > 0.005);
      results.push(result);
      console.log(
        `${result.flagged ? "⚑" : "·"} ${String(id).padStart(3)}` +
          (result.error
            ? ` ERROR ${result.error}`
            : ` change ${(result.change * 100).toFixed(2)}%` +
              (result.entrance.length ? ` | entrance ${result.entrance.length}: ${describe(result.entrance)}` : "") +
              (result.loops.length ? ` | loops ${result.loops.length}: ${describe(result.loops)}` : "")),
      );
    }
    await browser.close();
  }),
);

results.sort((a, b) => a.id - b.id);
const outDir = join(root, ".portfolio-check");
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, control ? "motion-audit-control.json" : "motion-audit.json"), JSON.stringify(results, null, 2));
const flagged = results.filter((r) => r.flagged).map((r) => r.id);
console.log(
  `\n${results.length - flagged.length}/${results.length} still ` +
    (control ? "with motion allowed (control run)" : "under reduced motion") +
    (flagged.length ? ` — flagged: ${flagged.join(", ")}` : ""),
);
process.exit(flagged.length && !control ? 1 : 0);
