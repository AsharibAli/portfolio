/**
 * Portfolio ids for the tool scripts. The registry is the only place that
 * knows how many portfolios exist, so no script hardcodes the count.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Highest portfolio id in src/portfolios/registry.ts. Read as text (rows look
 * like `[47, "inbox", …]`) so scripts don't have to import TypeScript.
 */
export function portfolioCount(root) {
  const source = readFileSync(join(root, "src", "portfolios", "registry.ts"), "utf8");
  let max = 0;
  for (const match of source.matchAll(/^\s*\[(\d+),\s*"/gm)) max = Math.max(max, Number(match[1]));
  if (!max) throw new Error("Could not read the portfolio count from src/portfolios/registry.ts");
  return max;
}

/**
 * "1-10,47" → [1…10, 47]. An empty spec means every portfolio. Ids outside
 * 1…count are dropped.
 */
export function parseIdSpec(spec, count) {
  if (!spec || spec === true) return Array.from({ length: count }, (_, index) => index + 1);
  return String(spec)
    .split(",")
    .flatMap((part) => {
      const [a, b] = part.split("-").map(Number);
      return b ? Array.from({ length: b - a + 1 }, (_, index) => a + index) : [a];
    })
    .filter((id) => Number.isInteger(id) && id >= 1 && id <= count);
}
