#!/usr/bin/env node
/**
 * Tiles portfolio screenshots into labelled contact sheets for side-by-side
 * review (quality, sameness, broken renders).
 *
 *   node scripts/portfolios/contact-sheet.mjs                 # all, from .portfolio-shots/NNN/1440w-0.png
 *   node scripts/portfolios/contact-sheet.mjs --ids=1-20 --source=390w-0.png --cols=5
 *   node scripts/portfolios/contact-sheet.mjs --source=previews # public/previews/<id>.webp
 *
 * Output: .portfolio-shots/contact/sheet-<n>.png (prints the paths).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import puppeteer from "puppeteer-core";

import { parseIdSpec, portfolioCount } from "./lib/ids.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(hit.indexOf("=") + 1) : fallback;
};

const ids = parseIdSpec(flag("ids", null), portfolioCount(root));
const source = flag("source", "1440w-0.png");
const cols = Number(flag("cols", 4));
const perSheet = Number(flag("per", cols * 3));
const tileWidth = Number(flag("tile", 420));

const { PORTFOLIOS } = await import(pathToFileURL(join(root, "src", "portfolios", "registry.ts")).href);

const tiles = ids.map((id) => {
  const entry = PORTFOLIOS[id - 1];
  const file =
    source === "previews"
      ? join(root, "public", "previews", `${id}.webp`)
      : join(root, ".portfolio-shots", String(id).padStart(3, "0"), source);
  return { id, title: entry?.title ?? "?", file, exists: existsSync(file) };
});

const outDir = join(root, ".portfolio-shots", "contact");
mkdirSync(outDir, { recursive: true });

const chrome = [
  process.env.CHROME_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
].find((candidate) => candidate && existsSync(candidate));
const browser = await puppeteer.launch({ executablePath: chrome, headless: true });
const page = await browser.newPage();

const sheets = [];
for (let start = 0; start < tiles.length; start += perSheet) {
  const group = tiles.slice(start, start + perSheet);
  const cells = group
    .map((tile) => {
      const image = tile.exists
        ? `<img src="data:image/${tile.file.endsWith(".webp") ? "webp" : "png"};base64,${readFileSync(tile.file).toString("base64")}">`
        : `<div class="missing">no screenshot</div>`;
      return `<figure>${image}<figcaption><b>${String(tile.id).padStart(3, "0")}</b> ${tile.title}</figcaption></figure>`;
    })
    .join("");
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    body{margin:0;padding:12px;background:#1b1b1b;font:13px system-ui,sans-serif;color:#eee}
    main{display:grid;grid-template-columns:repeat(${cols},${tileWidth}px);gap:12px}
    figure{margin:0;background:#2a2a2a;border-radius:6px;overflow:hidden}
    img{display:block;width:${tileWidth}px;height:${Math.round(tileWidth * 0.625)}px;object-fit:cover;object-position:top}
    .missing{width:${tileWidth}px;height:${Math.round(tileWidth * 0.625)}px;display:grid;place-items:center;color:#f66}
    figcaption{padding:6px 8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    b{color:#ffcf5c;margin-right:4px}
  </style></head><body><main>${cells}</main></body></html>`;
  const htmlPath = join(outDir, "sheet.html");
  writeFileSync(htmlPath, html);
  await page.setViewport({ width: cols * (tileWidth + 12) + 12, height: 400, deviceScaleFactor: 1 });
  await page.goto(pathToFileURL(htmlPath).href, { waitUntil: "load" });
  const file = join(outDir, `sheet-${sheets.length + 1}.png`);
  await page.screenshot({ path: file, fullPage: true });
  sheets.push(`${file}  (${group[0].id}–${group[group.length - 1].id}${group.some((t) => !t.exists) ? `, missing: ${group.filter((t) => !t.exists).map((t) => t.id).join(",")}` : ""})`);
}
await browser.close();
console.log(sheets.join("\n"));
