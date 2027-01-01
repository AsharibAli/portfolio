#!/usr/bin/env node
/**
 * Render a portfolio in headless Chrome and report what a reviewer needs:
 * screenshots, console/page errors (incl. hydration), failed requests,
 * horizontal overflow (with the offending elements), interactive elements
 * stuck under the collection navigator (pinned, or unable to scroll clear of
 * it; a warning, at every width), and
 * data coverage.
 *
 *   node scripts/portfolios/snap.mjs 47
 *   node scripts/portfolios/snap.mjs 47 --widths=1440,834,390 --scroll=3 --coverage
 *   node scripts/portfolios/snap.mjs 31 --actions='[{"type":"help","into":"input"},{"press":"Enter"},{"wait":600},{"shot":"help"}]'
 *   node scripts/portfolios/snap.mjs 47 --reduced --full
 *
 * Flags
 *   --port=3100           dev/prod server port (env SNAP_PORT also works)
 *   --path=/47            override the URL path (default "/<id>")
 *   --widths=1440,390     viewport widths (≤ 700 is emulated as a touch phone)
 *   --height=900          desktop viewport height (phones use 844)
 *   --wait=1500           ms to wait after load before measuring
 *   --scroll=2            extra screenshots at evenly spaced scroll positions
 *   --full                also capture a full-page screenshot (capped at 6000px)
 *   --reduced             emulate prefers-reduced-motion: reduce
 *   --coverage            check that every resume item is rendered
 *   --actions=JSON|@file  interaction script, run on the first width (see below)
 *   --actions-all         run the actions on every width
 *   --no-shots            diagnostics only
 *   --out=DIR             default .portfolio-shots/<NNN>
 *
 * Actions (array, executed in order):
 *   {"click": "<selector>"}         CSS, or "text=Label", or "aria=Accessible name"
 *   {"tap": "<selector>"}           touch tap (use with a phone width)
 *   {"hover": "<selector>"}
 *   {"type": "text", "into": "<selector>"}   focuses then types ("\n" = Enter)
 *   {"press": "Enter"}              any KeyboardEvent key name
 *   {"mouse": [x, y]}               move the mouse to viewport coordinates
 *   {"drag": [x1, y1, x2, y2]}
 *   {"scroll": 1200}                window.scrollTo(0, y)
 *   {"scrollTo": "<selector>"}      scrollIntoView
 *   {"wait": 800}
 *   {"shot": "name"}                viewport screenshot → action-<name>.png
 *   {"eval": "document.title"}      evaluates in the page and prints the result
 */
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import puppeteer from "puppeteer-core";

import { acquireSlot } from "./lib/slots.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

// ── Arguments ───────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const hit = args.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return fallback;
  return hit.includes("=") ? hit.slice(hit.indexOf("=") + 1) : true;
};
const id = Number(args.find((a) => /^\d+$/.test(a)));
/**
 * Accepts "/full", "full", or "home" (= "/"). Git Bash on Windows rewrites
 * arguments that start with "/" into Windows paths ("C:/Program Files/Git/full"),
 * so undo that mangling too.
 */
function normalizePath(raw) {
  if (raw === null || raw === undefined) return null;
  let value = String(raw).replaceAll("\\", "/");
  const mangled = /^[A-Za-z]:\/.*?\/Git(\/.*)?$/i.exec(value);
  if (mangled) value = mangled[1] ?? "/";
  if (value === "home" || value === "") return "/";
  return value.startsWith("/") ? value : `/${value}`;
}
const path = normalizePath(flag("path", Number.isInteger(id) ? `/${id}` : null));
if (!path) {
  console.error("Usage: node scripts/portfolios/snap.mjs <id> [--flags]  (or --path=home | --path=full)");
  process.exit(2);
}
const port = Number(flag("port", process.env.SNAP_PORT ?? 3100));
const widths = String(flag("widths", "1440,390")).split(",").map(Number).filter(Boolean);
const desktopHeight = Number(flag("height", 900));
const waitMs = Number(flag("wait", 1500));
const scrollShots = Number(flag("scroll", 2));
const full = Boolean(flag("full", false));
const reduced = Boolean(flag("reduced", false));
const coverage = Boolean(flag("coverage", false));
const noShots = Boolean(flag("no-shots", false));
const actionsAll = Boolean(flag("actions-all", false));
const label = Number.isInteger(id) ? String(id).padStart(3, "0") : path.replace(/[^a-z0-9]+/gi, "_") || "root";
const outDir = resolve(root, String(flag("out", join(".portfolio-shots", label))));
let actions = [];
const rawActions = flag("actions", null);
if (rawActions) {
  const text = String(rawActions).startsWith("@") ? readFileSync(String(rawActions).slice(1), "utf8") : String(rawActions);
  actions = JSON.parse(text);
}
mkdirSync(outDir, { recursive: true });

// ── Chrome ──────────────────────────────────────────────────────────────
const chromeCandidates = [
  process.env.CHROME_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].filter(Boolean);
const executablePath = chromeCandidates.find((candidate) => existsSync(candidate));
if (!executablePath) {
  console.error("Chrome not found. Set CHROME_PATH.");
  process.exit(2);
}

const NOISE = [
  /Download the React DevTools/i,
  /\[HMR\]/,
  /\[Fast Refresh\]/,
  /webpack-hmr|turbopack-hmr|__nextjs_original-stack-frame/i,
  /was preloaded using link preload but not used/i,
  /favicon\.ico/i,
  /GPU stall due to ReadPixels/i,
  /Automatic fallback to software WebGL/i,
  /WebGL.*(performance|warning)/i,
];
const isNoise = (text) => NOISE.some((pattern) => pattern.test(text));
const toSelector = (selector) =>
  selector.startsWith("text=")
    ? `::-p-text(${selector.slice(5)})`
    : selector.startsWith("aria=")
      ? `::-p-aria(${selector.slice(5)})`
      : selector;

// ── Coverage needles from the single source of truth ───────────────────
function coverageNeedles() {
  const data = JSON.parse(readFileSync(join(root, "src", "data", "resume-data.json"), "utf8"));
  const items = [];
  const add = (group, text) => items.push({ group, text: String(text).trim() });
  add("name", data.name);
  add("email", data.contact.email);
  for (const job of data.work) add("work", job.company);
  // A role's contact address must be shown AND linked (mailto:).
  for (const job of data.work) if (job.email) items.push({ group: "workEmail", text: job.email.trim(), mailto: true });
  for (const entry of data.education) add("education", entry.school);
  for (const project of data.projects) add("projects", project.title);
  for (const achievement of data.achievements) add("achievements", achievement.title);
  for (const skill of data.skills) add("skills", skill);
  const socials = data.contact.social.map((social) => ({ name: social.name, url: social.url.trim() }));
  return { items, socials };
}
const normalize = (value) =>
  String(value)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\s+/g, " ")
    .trim();

// ── Run ─────────────────────────────────────────────────────────────────
const url = `http://localhost:${port}${path}`;
// Fonts this portfolio imports from next/font/google, lower-cased the way
// Turbopack names their internal modules ("Spectral_SC" → "spectral_sc").
const ownFonts = new Set();
if (Number.isInteger(id)) {
  const collection = join(root, "src", "portfolios", "collection");
  const folderName = existsSync(collection)
    ? readdirSync(collection).find((name) => name.startsWith(`${String(id).padStart(3, "0")}-`))
    : null;
  const walk = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? walk(join(dir, entry.name)) : /\.(t|j)sx?$/.test(entry.name) ? [join(dir, entry.name)] : [],
    );
  if (folderName) {
    for (const file of walk(join(collection, folderName))) {
      for (const match of readFileSync(file, "utf8").matchAll(/import\s*\{([^}]+)\}\s*from\s*["']next\/font\/google["']/g)) {
        for (const name of match[1].split(",")) ownFonts.add(name.trim().split(/\s+as\s+/)[0].toLowerCase());
      }
    }
  }
}

/**
 * The dev server also broadcasts other routes' compile issues as console
 * errors on every page. Returns true when an error clearly belongs to a
 * different portfolio (another folder, or a Google font this one never imports).
 */
function isForeignConsoleError(text) {
  if (!Number.isInteger(id)) return false;
  // While another route's build error is showing, Next's dev overlay locks
  // scrolling with <body style="overflow:hidden"> before React hydrates the
  // shared root layout — a dev-only mismatch that no portfolio causes.
  if (/hydrated but some attributes|didn't match/i.test(text) && /<body/.test(text) && /overflow/.test(text)) return true;
  const own = `collection/${String(id).padStart(3, "0")}-`;
  const folders = [...text.matchAll(/collection\/\d{3}-[a-z0-9-]+/g)].map((match) => match[0]);
  if (folders.length) return !folders.some((folder) => folder.startsWith(own));
  const font = /internal\/font\/google\/([a-z0-9_]+?)_[0-9a-f]{6,}\.module\.css/.exec(text);
  if (font) return !ownFonts.has(font[1]);
  return false;
}

// At most 5 headless browsers at once across every process (memory).
const releaseSlot = await acquireSlot(root, "chrome", 5);
const browser = await puppeteer.launch({
  executablePath,
  headless: true,
  args: ["--no-first-run", "--no-default-browser-check", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--hide-scrollbars"],
});

const report = [];
let failed = false;

try {
  for (const [widthIndex, width] of widths.entries()) {
    const phone = width <= 700;
    const height = phone ? 844 : desktopHeight;
    const page = await browser.newPage();
    await page.setViewport({ width, height, deviceScaleFactor: 1, isMobile: phone, hasTouch: phone });
    if (reduced) await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);

    const consoleErrors = [];
    const foreignConsole = [];
    const consoleWarnings = [];
    const pageErrors = [];
    const badResponses = [];
    page.on("console", (message) => {
      const text = message.text();
      if (isNoise(text)) return;
      if (message.type() === "error") (isForeignConsoleError(text) ? foreignConsole : consoleErrors).push(text);
      else if (message.type() === "warn") consoleWarnings.push(text);
    });
    page.on("pageerror", (error) => pageErrors.push(String(error?.stack ?? error).split("\n").slice(0, 4).join(" | ")));
    page.on("response", (response) => {
      const status = response.status();
      if (status >= 400 && !isNoise(response.url())) badResponses.push(`${status} ${response.url()}`);
    });
    page.on("requestfailed", (request) => {
      const reason = request.failure()?.errorText ?? "failed";
      if (!/ERR_ABORTED/.test(reason) && !isNoise(request.url())) badResponses.push(`${reason} ${request.url()}`);
    });

    const started = Date.now();
    let status = 0;
    // The supervised dev server restarts itself when it grows too large; ride
    // through that window instead of failing the run.
    let navigationError = null;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      try {
        const response = await page.goto(url, { waitUntil: "load", timeout: 180_000 });
        status = response?.status() ?? 0;
        navigationError = null;
        if ((status === 502 || status === 503) && attempt < 39) {
          await new Promise((r) => setTimeout(r, 3000));
          continue;
        }
        break;
      } catch (error) {
        navigationError = error;
        if (!/ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|ERR_EMPTY_RESPONSE|ERR_CONNECTION_CLOSED|ECONNREFUSED/.test(error.message)) break;
        if (attempt === 0) console.error("(dev server unavailable — waiting for it to come back)");
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
    if (navigationError) {
      report.push(`✗ [${width}px] navigation failed: ${navigationError.message}`);
      failed = true;
      await page.close();
      continue;
    }
    try {
      await page.waitForNetworkIdle({ idleTime: 500, timeout: 20_000 });
    } catch {
      /* long-polling or streaming; carry on */
    }
    await page.evaluate(() => document.fonts?.ready);
    await new Promise((r) => setTimeout(r, waitMs));
    const loadSeconds = ((Date.now() - started) / 1000).toFixed(1);

    // Next.js dev overlay (build/runtime errors): only a rendered dialog
    // counts — the shadow root always carries the overlay's CSS.
    // The dev server broadcasts a build error in ANY route to EVERY open page,
    // and many portfolios are edited in parallel. Attribute the error to a
    // portfolio folder: only this route's own errors fail the run; another
    // portfolio's transient error is reported as a warning and its overlay is
    // removed so the screenshots show this page.
    const readOverlay = () =>
      page.evaluate(() => {
        const root = document.querySelector("nextjs-portal")?.shadowRoot;
        if (!root) return "";
        const dialog = root.querySelector(
          "[data-nextjs-dialog], [data-nextjs-dialog-overlay], [data-nextjs-error-overlay], [role='dialog']",
        );
        const text = dialog instanceof HTMLElement ? dialog.innerText.replace(/\s+/g, " ").trim() : "";
        return text.slice(0, 1500);
      });
    const removeOverlay = () => page.evaluate(() => document.querySelectorAll("nextjs-portal").forEach((node) => node.remove()));
    const ownFolder = Number.isInteger(id) ? `collection/${String(id).padStart(3, "0")}-` : null;
    let overlay = await readOverlay();
    let foreignOverlay = "";
    const folders = [...overlay.matchAll(/collection\/(\d{3})-[a-z0-9-]+/g)].map((match) => match[0]);
    if (overlay && folders.length && ownFolder && !folders.some((folder) => folder.startsWith(ownFolder))) {
      foreignOverlay = `${[...new Set(folders)].join(", ")} — ${overlay.slice(0, 160)}`;
      overlay = "";
    }
    if (foreignOverlay) await removeOverlay();
    const clearForeign = async () => {
      const text = await readOverlay();
      if (!text) return;
      const found = [...text.matchAll(/collection\/(\d{3})-[a-z0-9-]+/g)].map((match) => match[0]);
      if (found.length && ownFolder && !found.some((folder) => folder.startsWith(ownFolder))) {
        if (!foreignOverlay) foreignOverlay = `${[...new Set(found)].join(", ")} — ${text.slice(0, 160)}`;
        await removeOverlay();
      }
    };

    // Layout diagnostics.
    const layout = await page.evaluate(() => {
      const doc = document.documentElement;
      const viewportWidth = doc.clientWidth;
      const overflowX = doc.scrollWidth > viewportWidth + 1;
      const offenders = [];
      if (overflowX) {
        for (const element of document.body.querySelectorAll("*")) {
          const rect = element.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
          if (rect.right > viewportWidth + 1 || rect.left < -1) {
            const style = getComputedStyle(element);
            if (style.position === "fixed" && style.visibility === "hidden") continue;
            const name =
              element.tagName.toLowerCase() +
              (element.id ? `#${element.id}` : "") +
              (typeof element.className === "string" && element.className
                ? `.${element.className.trim().split(/\s+/).slice(0, 2).join(".")}`
                : "");
            offenders.push(
              `${name} [${Math.round(rect.left)}→${Math.round(rect.right)}px] "${(element.textContent ?? "").trim().slice(0, 40)}"`,
            );
            if (offenders.length >= 6) break;
          }
        }
      }
      return {
        viewportWidth,
        scrollWidth: doc.scrollWidth,
        scrollHeight: doc.scrollHeight,
        overflowX,
        offenders,
        domNodes: document.getElementsByTagName("*").length,
        title: document.title,
        h1: [...document.querySelectorAll("h1")].map((h) => h.textContent?.trim().slice(0, 60)),
        mains: document.querySelectorAll("main").length,
      };
    });

    // Interactive elements the collection navigator (shell/chrome.tsx) sits
    // on top of, measured at the top of the page. A hit only counts when the
    // element is the topmost thing under the pill at some probe point
    // (hit-testing respects clipping and stacking), so clipped carousel items
    // and controls already covered by another layer are not reported.
    // Only controls that can't scroll clear of the pill are problems: pinned
    // ones (fixed/sticky, or in a non-scrolling fixed-viewport app) and ones
    // too close to the end of the page or of their scroller. In-flow controls
    // that the next scroll moves out from under the pill are only counted.
    const underNavigator = await page.evaluate(() => {
      const nav = document.querySelector('nav[aria-label="Portfolio collection"]');
      if (!nav) return null;
      const box = nav.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) return null;
      const interactive = [
        "a[href]",
        "button",
        'input:not([type="hidden"])',
        "select",
        "textarea",
        "summary",
        '[tabindex]:not([tabindex="-1"])',
        ...["button", "link", "tab", "slider", "checkbox", "switch", "menuitem", "option"].map((role) => `[role="${role}"]`),
      ].join(", ");
      const clean = (text) => (text ?? "").replace(/\s+/g, " ").trim();
      const accessibleName = (element) => {
        const ids = element.getAttribute("aria-labelledby");
        if (ids) {
          const text = clean(ids.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" "));
          if (text) return text;
        }
        const label = clean(element.getAttribute("aria-label"));
        if (label) return label;
        if (element.labels?.length) {
          const text = clean([...element.labels].map((node) => node.textContent).join(" "));
          if (text) return text;
        }
        const text = clean(element.innerText ?? element.textContent);
        if (text) return text;
        const inner = element.querySelector("img[alt], [aria-label], svg title");
        const innerName = clean(inner?.getAttribute("alt") ?? inner?.getAttribute("aria-label") ?? inner?.textContent);
        if (innerName) return innerName;
        return clean(element.getAttribute("title") ?? element.getAttribute("placeholder") ?? element.getAttribute("value"));
      };
      const pinnedBy = (element) => {
        for (let node = element; node && node !== document.body; node = node.parentElement) {
          const position = getComputedStyle(node).position;
          if (position === "fixed" || position === "sticky") return position;
        }
        return "in flow";
      };
      // How far scrolling down (the scrollers around it, then the page unless a
      // fixed/sticky ancestor pins it) can still move the element up, in px.
      const scrollRoom = (element) => {
        const page = document.scrollingElement ?? document.documentElement;
        let room = 0;
        for (let node = element.parentElement; node && node !== page && node !== document.body; node = node.parentElement) {
          const style = getComputedStyle(node);
          if (/^(auto|scroll|overlay)$/.test(style.overflowY)) room += Math.max(0, node.scrollHeight - node.clientHeight - node.scrollTop);
          if (style.position === "fixed" || style.position === "sticky") return room;
        }
        return room + Math.max(0, page.scrollHeight - page.clientHeight - page.scrollTop);
      };
      // Matched only through tabindex: a focusable scroll region or panel, not a control.
      const tabindexOnly = (element) => !element.matches(interactive.replace('[tabindex]:not([tabindex="-1"]), ', ""));
      const navArea = box.width * box.height;
      const reported = new Set();
      const hits = [];
      let clearable = 0;
      for (const element of document.querySelectorAll(interactive)) {
        if (nav.contains(element) || element.closest("[inert]")) continue;
        // A control nested in one already reported (a button inside a link) adds nothing.
        const outer = element.parentElement?.closest(interactive);
        if (outer && reported.has(outer)) continue;
        const rect = element.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) continue;
        const left = Math.max(rect.left, box.left);
        const right = Math.min(rect.right, box.right);
        const top = Math.max(rect.top, box.top);
        const bottom = Math.min(rect.bottom, box.bottom);
        if (right - left < 1 || bottom - top < 1) continue;
        // A large focusable region that the pill only clips at a corner is still usable.
        if (tabindexOnly(element) && rect.width * rect.height > 4 * navArea) continue;
        if (element.checkVisibility && !element.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) continue;
        const probes = [
          [(left + right) / 2, (top + bottom) / 2],
          [left + 1, top + 1],
          [right - 1, top + 1],
          [left + 1, bottom - 1],
          [right - 1, bottom - 1],
        ];
        // Topmost hit below the navigator must be this control (or its content).
        const painted = probes.some(([x, y]) => {
          const below = document.elementsFromPoint(x, y).find((node) => !nav.contains(node));
          return Boolean(below) && (below === element || element.contains(below));
        });
        if (!painted) continue;
        reported.add(element);
        // Scrolling down by (rect.bottom - box.top) lifts the element above the pill.
        if (scrollRoom(element) >= rect.bottom - box.top + 1) {
          clearable += 1;
          continue;
        }
        const role = element.getAttribute("role");
        const tag = element.tagName.toLowerCase() + (role ? `[role=${role}]` : "");
        const pinned = pinnedBy(element);
        hits.push(
          `${tag} "${accessibleName(element).slice(0, 60)}" [${Math.round(rect.left)},${Math.round(rect.top)} ${Math.round(rect.width)}×${Math.round(rect.height)}] ${Math.round((((right - left) * (bottom - top)) / (rect.width * rect.height)) * 100)}% covered · ${pinned === "in flow" ? "in flow, can't scroll clear" : pinned}`,
        );
      }
      return {
        rect: `[${Math.round(box.left)},${Math.round(box.top)} ${Math.round(box.width)}×${Math.round(box.height)}]`,
        hits,
        clearable,
      };
    });

    const shots = [];
    if (!noShots) {
      const top = join(outDir, `${width}w-0.png`);
      await clearForeign();
      await page.screenshot({ path: top });
      shots.push(top);
      const maxScroll = layout.scrollHeight - height;
      if (scrollShots > 0 && maxScroll > 50) {
        for (let k = 1; k <= scrollShots; k += 1) {
          const y = Math.round((k / scrollShots) * maxScroll);
          await page.evaluate((target) => window.scrollTo({ top: target, behavior: "instant" }), y);
          await new Promise((r) => setTimeout(r, 700));
          const file = join(outDir, `${width}w-${k}.png`);
          await clearForeign();
          await page.screenshot({ path: file });
          shots.push(file);
        }
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
        await new Promise((r) => setTimeout(r, 300));
      }
      if (full) {
        const file = join(outDir, `${width}w-full.png`);
        const capped = Math.min(layout.scrollHeight, 6000);
        await clearForeign();
        await page.screenshot({ path: file, clip: { x: 0, y: 0, width, height: capped }, captureBeyondViewport: true });
        shots.push(file);
      }
    }

    // Interaction script.
    const actionLog = [];
    if (actions.length && (widthIndex === 0 || actionsAll)) {
      for (const [index, action] of actions.entries()) {
        try {
          if (action.click) await page.click(toSelector(action.click));
          else if (action.tap) await page.tap(toSelector(action.tap));
          else if (action.hover) await page.hover(toSelector(action.hover));
          else if (action.type !== undefined) {
            if (action.into) await page.click(toSelector(action.into));
            await page.keyboard.type(String(action.type), { delay: 12 });
          } else if (action.press) await page.keyboard.press(action.press);
          else if (action.mouse) await page.mouse.move(action.mouse[0], action.mouse[1], { steps: 8 });
          else if (action.drag) {
            const [x1, y1, x2, y2] = action.drag;
            await page.mouse.move(x1, y1);
            await page.mouse.down();
            await page.mouse.move(x2, y2, { steps: 16 });
            await page.mouse.up();
          } else if (action.scroll !== undefined)
            await page.evaluate((y) => window.scrollTo({ top: y, behavior: "instant" }), Number(action.scroll));
          else if (action.scrollTo)
            await page.$eval(toSelector(action.scrollTo), (element) => element.scrollIntoView({ block: "center" }));
          else if (action.wait) await new Promise((r) => setTimeout(r, Number(action.wait)));
          else if (action.shot && !noShots) {
            const file = join(outDir, `${widths.length > 1 && actionsAll ? `${width}w-` : ""}action-${action.shot}.png`);
            await clearForeign();
            await page.screenshot({ path: file });
            shots.push(file);
          } else if (action.eval) {
            const value = await page.evaluate(action.eval);
            actionLog.push(`  eval #${index}: ${JSON.stringify(value)?.slice(0, 400)}`);
          }
          if (!action.wait && !action.shot && !action.eval) await new Promise((r) => setTimeout(r, 150));
        } catch (error) {
          actionLog.push(`  ✗ action #${index} ${JSON.stringify(action)} → ${error.message.split("\n")[0]}`);
        }
      }
    }

    // Data coverage (first width only).
    let coverageReport = null;
    if (coverage && widthIndex === 0) {
      const { items, socials } = coverageNeedles();
      const found = await page.evaluate(() => {
        // Text nodes only — never <script> (the RSC payload carries the raw
        // JSON, which would make every item look "rendered").
        const skip = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"]);
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
          acceptNode: (node) => (skip.has(node.parentElement?.tagName ?? "") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
        });
        // A text node continues the previous one, with no space, when the two are
        // siblings separated only by <wbr> or comments: that is how the browser renders
        // "HTML/" <wbr> "CSS/" (and how React splits adjacent JSX text), so a name
        // broken that way still counts. Every other boundary gets a space.
        const continues = (node, prev) => {
          let sibling = node.previousSibling;
          while (sibling && (sibling.nodeType === Node.COMMENT_NODE || sibling.nodeName === "WBR")) sibling = sibling.previousSibling;
          return sibling !== null && sibling === prev;
        };
        let text = "";
        let prev = null;
        while (walker.nextNode()) {
          const node = walker.currentNode;
          text += (prev && continues(node, prev) ? "" : " ") + (node.nodeValue ?? "");
          prev = node;
        }
        const parts = [text];
        const attrs = [...document.querySelectorAll("[aria-label],[alt],[title]")]
          .map((element) => [element.getAttribute("aria-label"), element.getAttribute("alt"), element.getAttribute("title")].join(" "))
          .join(" ");
        return {
          visible: document.body.innerText,
          all: `${parts.join(" ")} ${attrs}`,
          hrefs: [...document.querySelectorAll("a[href]")].map((a) => a.getAttribute("href")),
        };
      });
      const visible = normalize(found.visible);
      const all = normalize(found.all);
      const mailtos = new Set(
        found.hrefs
          .filter((href) => /^mailto:/i.test(href ?? ""))
          .map((href) => decodeURIComponent(href.slice(7).split("?")[0]).trim().toLowerCase()),
      );
      const groups = {};
      const missing = [];
      for (const item of items) {
        const needle = normalize(item.text);
        let state = visible.includes(needle) ? "visible" : all.includes(needle) ? "dom" : "missing";
        let note = "";
        if (item.mailto && state !== "missing" && !mailtos.has(item.text.toLowerCase())) {
          state = "missing";
          note = " (shown but not a mailto: link)";
        }
        groups[item.group] ??= { total: 0, visible: 0, dom: 0 };
        groups[item.group].total += 1;
        if (state === "visible") groups[item.group].visible += 1;
        if (state !== "missing") groups[item.group].dom += 1;
        if (state === "missing") missing.push(`${item.group}: ${item.text}${note}`);
      }
      const hrefs = new Set(found.hrefs.map((href) => (href ?? "").trim().replace(/\/$/, "")));
      const socialMissing = socials.filter((social) => !hrefs.has(social.url.replace(/\/$/, ""))).map((social) => social.name);
      coverageReport = { groups, missing, socialMissing, socialTotal: socials.length };
    }

    // ── Print ──
    const problems = consoleErrors.length + pageErrors.length + (overlay ? 1 : 0) + (layout.overflowX ? 1 : 0) + (status >= 400 ? 1 : 0);
    if (problems) failed = true;
    report.push(
      `${problems ? "✗" : "✓"} [${width}×${height}${phone ? " touch" : ""}${reduced ? " reduced-motion" : ""}] ${url} → HTTP ${status} in ${loadSeconds}s · title "${layout.title}" · h1 ${JSON.stringify(layout.h1)} · <main>×${layout.mains} · ${layout.domNodes} nodes · page ${layout.scrollWidth}×${layout.scrollHeight}`,
    );
    if (overlay) report.push(`  ✗ Next.js error overlay: ${overlay}`);
    if (foreignOverlay) report.push(`  ! ignored a build error from another portfolio being edited in parallel (not yours — do not touch it): ${foreignOverlay}`);
    for (const error of pageErrors) report.push(`  ✗ page error: ${error}`);
    if (foreignConsole.length) report.push(`  ! ignored ${foreignConsole.length} console error(s) broadcast from other portfolios being edited in parallel (not yours): ${foreignConsole[0].replace(/\s+/g, " ").slice(0, 140)}`);
    for (const error of consoleErrors.slice(0, 8)) report.push(`  ✗ console.error: ${error.replace(/\s+/g, " ").slice(0, 500)}`);
    if (consoleErrors.length > 8) report.push(`  … ${consoleErrors.length - 8} more console errors`);
    for (const warning of consoleWarnings.slice(0, 4)) report.push(`  ! console.warn: ${warning.replace(/\s+/g, " ").slice(0, 300)}`);
    for (const bad of badResponses.slice(0, 6)) report.push(`  ! request: ${bad}`);
    if (layout.overflowX) {
      report.push(`  ✗ horizontal overflow: content is ${layout.scrollWidth}px wide in a ${layout.viewportWidth}px viewport`);
      for (const offender of layout.offenders) report.push(`      ${offender}`);
    }
    if (underNavigator?.hits.length) {
      report.push(
        `  ! ${underNavigator.hits.length} interactive element(s) stuck under the navigator ${underNavigator.rect} (pinned, or unable to scroll clear of it): move them, reserve that corner, or set the registry entry's nav corner`,
      );
      for (const hit of underNavigator.hits.slice(0, 8)) report.push(`      ${hit}`);
      if (underNavigator.hits.length > 8) report.push(`      … ${underNavigator.hits.length - 8} more`);
    }
    if (underNavigator?.clearable) {
      report.push(`  · ${underNavigator.clearable} in-flow control(s) pass under the navigator at the top but scroll clear of it (fine)`);
    }
    report.push(...actionLog);
    if (coverageReport) {
      const summary = Object.entries(coverageReport.groups)
        .map(([group, stats]) => `${group} ${stats.visible}/${stats.dom}/${stats.total}`)
        .join(" · ");
      report.push(`  coverage (visible/in-DOM/total): ${summary} · socials linked ${coverageReport.socialTotal - coverageReport.socialMissing.length}/${coverageReport.socialTotal}`);
      if (coverageReport.missing.length) report.push(`  ✗ missing from page: ${coverageReport.missing.join(" | ")}`);
      if (coverageReport.socialMissing.length) report.push(`  ✗ social links missing: ${coverageReport.socialMissing.join(", ")}`);
    }
    for (const shot of shots) report.push(`  📷 ${shot}`);
    await page.close();
  }
} finally {
  await browser.close();
  releaseSlot();
}

console.log(report.join("\n"));
process.exit(failed ? 1 : 0);
