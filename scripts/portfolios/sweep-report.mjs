#!/usr/bin/env node
/**
 * Turns .portfolio-shots/sweep.json into a failure report for CI: a Markdown
 * list of failing portfolios (appended to $GITHUB_STEP_SUMMARY when set,
 * printed otherwise) and a folder with sweep.json plus the screenshots of each
 * failing portfolio, ready to upload as an artifact.
 *
 *   node scripts/portfolios/sweep-report.mjs [--out=layout-report]
 */
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const outArg = process.argv.find((arg) => arg.startsWith("--out="));
const out = resolve(root, outArg ? outArg.slice("--out=".length) : "layout-report");
const shots = join(root, ".portfolio-shots");
const sweepFile = join(shots, "sweep.json");

if (!existsSync(sweepFile)) {
  console.error("No .portfolio-shots/sweep.json — the sweep didn't get far enough to write one.");
  process.exit(1);
}

const results = JSON.parse(readFileSync(sweepFile, "utf8"));
const failing = results.filter((result) => !result.ok);

mkdirSync(out, { recursive: true });
cpSync(sweepFile, join(out, "sweep.json"));
for (const { id } of failing) {
  const folder = String(id).padStart(3, "0");
  if (existsSync(join(shots, folder))) cpSync(join(shots, folder), join(out, folder), { recursive: true });
}

const lines = failing.map(({ id, problems = [], coverageGaps = [] }) => {
  const why = [...problems.map((problem) => problem.trim()), ...coverageGaps].join("; ");
  return `- **/${id}** — ${why || "the check crashed; see the job log"}`;
});
const markdown = [
  `### ${failing.length} of ${results.length} portfolios failed the layout check`,
  "",
  ...(lines.length ? lines : ["(none)"]),
  "",
  `Screenshots of each failing portfolio are in the **${out.split(/[\\/]/).pop()}** artifact.`,
  "",
].join("\n");

if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
else console.log(markdown);
