#!/usr/bin/env node
/**
 * Makes the small homepage previews (public/previews/480/<id>.webp) from the existing 960×600
 * captures, without capturing again. capture-previews.mjs does this itself for the ids it
 * captures; run this one for previews captured before it did, or after editing a capture by hand.
 *
 *   node scripts/portfolios/preview-small.mjs              (every portfolio that has a capture)
 *   node scripts/portfolios/preview-small.mjs --ids=1-200
 */
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import puppeteer from "puppeteer-core";

import { parseIdSpec, portfolioCount } from "./lib/ids.mjs";
import { writeSmallPreviews } from "./lib/preview-small.mjs";
import { acquireSlot } from "./lib/slots.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const spec = process.argv.slice(2).find((a) => a.startsWith("--ids="))?.slice("--ids=".length) ?? null;
const previewDir = join(root, "public", "previews");
const ids = parseIdSpec(spec, portfolioCount(root)).filter((id) => existsSync(join(previewDir, `${id}.webp`)));

const chrome = [
  process.env.CHROME_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
].find((candidate) => candidate && existsSync(candidate));
if (!chrome) throw new Error("Chrome not found — set CHROME_PATH");

const release = await acquireSlot(root, "chrome", 5);
const browser = await puppeteer.launch({ executablePath: chrome, headless: true });
let results = [];
try {
  results = await writeSmallPreviews(browser, previewDir, ids);
} finally {
  await browser.close();
  release();
}
const failed = results.filter((line) => line.startsWith("✗"));
for (const line of failed) console.log(line);
console.log(`${results.length - failed.length}/${results.length} small previews written to public/previews/480/`);
process.exit(failed.length ? 1 : 0);
