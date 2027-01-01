#!/usr/bin/env node
/**
 * Runs snap.mjs over many portfolios and aggregates every problem into one
 * report — the final QA pass across the collection.
 *
 *   node scripts/portfolios/sweep.mjs --port=3200                  # every portfolio
 *   node scripts/portfolios/sweep.mjs --ids=1-10,47 --widths=1440,390 --reduced
 *
 * Writes .portfolio-shots/sweep.json and prints a summary. Exit 1 if any
 * portfolio has errors (✗ lines) or incomplete coverage.
 */
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parseIdSpec, portfolioCount } from "./lib/ids.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const hit = args.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return fallback;
  return hit.includes("=") ? hit.slice(hit.indexOf("=") + 1) : true;
};
const ids = parseIdSpec(flag("ids", null), portfolioCount(root));
const port = flag("port", "3200");
const widths = flag("widths", "1440,834,390");
const concurrency = Number(flag("concurrency", 3));
const reduced = Boolean(flag("reduced", false));

function run(id) {
  return new Promise((resolvePromise) => {
    const snapArgs = [
      join(root, "scripts", "portfolios", "snap.mjs"),
      String(id),
      `--port=${port}`,
      `--widths=${widths}`,
      "--scroll=0",
      "--coverage",
      "--wait=1200",
    ];
    if (reduced) snapArgs.push("--reduced", "--out=" + join(".portfolio-shots", String(id).padStart(3, "0"), "reduced"));
    const child = spawn(process.execPath, snapArgs, { cwd: root, env: { ...process.env, NODE_NO_WARNINGS: "1" } });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("close", (code) => {
      const lines = output.split(/\r?\n/);
      const problems = lines.filter((line) => /^\s*✗/.test(line) || /^✗/.test(line));
      const coverage = lines.find((line) => line.includes("coverage (visible/in-DOM/total)")) ?? "";
      const coverageGaps = [...coverage.matchAll(/(\w+) (\d+)\/(\d+)\/(\d+)/g)]
        .filter(([, , , dom, total]) => dom !== total)
        .map(([, group, , dom, total]) => `${group} ${dom}/${total}`);
      const socials = /socials linked (\d+)\/(\d+)/.exec(coverage);
      if (socials && socials[1] !== socials[2]) coverageGaps.push(`socials ${socials[1]}/${socials[2]}`);
      resolvePromise({ id, ok: code === 0 && !coverageGaps.length, problems, coverageGaps, coverage: coverage.trim() });
    });
  });
}

const queue = [...ids];
const results = [];
await Promise.all(
  Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (queue.length) {
      const id = queue.shift();
      const result = await run(id);
      results.push(result);
      console.log(`${result.ok ? "✓" : "✗"} ${String(id).padStart(3, "0")}${result.ok ? "" : `  ${[...result.problems.map((p) => p.trim().slice(0, 160)), ...result.coverageGaps].join(" | ")}`}`);
    }
  }),
);

results.sort((a, b) => a.id - b.id);
mkdirSync(join(root, ".portfolio-shots"), { recursive: true });
writeFileSync(join(root, ".portfolio-shots", "sweep.json"), JSON.stringify(results, null, 2));
const failing = results.filter((result) => !result.ok);
console.log(`\n${results.length - failing.length}/${results.length} clean${failing.length ? ` — failing: ${failing.map((r) => r.id).join(", ")}` : ""}`);
process.exit(failing.length ? 1 : 0);
