#!/usr/bin/env node
/**
 * Fast static checks for ONE portfolio: TypeScript (strict, project config)
 * and ESLint (Next + React Compiler rules) scoped to its folder, plus
 * heuristic warnings:
 *
 * - Trig rounding: trigonometry that reaches server-rendered markup unrounded
 *   (a hydration-mismatch risk; see lib/trig.mjs). Trig in .ts modules is
 *   followed through their exports into the files that import them.
 * - Kit reuse: a top-level function or const named like a kit export
 *   (`plural`, `pad`, `clamp`, `ease*`…, read from kit/index.ts and the
 *   by-path kit modules in BY_PATH_KIT_MODULES at run time: verbs, spatial,
 *   optics, timeline, rig, calendar, dated, color, polygon, graph…),
 *   a short helper with the body of `pad`/`clamp`/`lerp`/`smoothstep`, or a
 *   kit-only idiom (`"onbeforematch" in document.body`).
 * - Width queries: `useMediaQuery` with a (min|max)-width or range width query
 *   (AUTHORING pitfall 10: layout belongs in CSS).
 * - Fonts (portfolios /201 and up only): a next/font/google family in
 *   fonts.ts that is on the overused list or already used by 5+ of /1–/200.
 * - Study periods (portfolios /201 and up only): `.period.label` /
 *   `.period.end.label` read from an education or timeline record, which says
 *   "Present" for an ongoing study (use periodLabel or EducationItem.years).
 * - Single-key switch: a window/document key listener that matches single
 *   character keys without `isCharacterShortcutOff` (WCAG 2.1.4; use useKey).
 *
 *   node scripts/portfolios/check.mjs 47
 *
 * Exit code 0 = clean. Output lists every error with file:line. The
 * heuristics only warn: they never change the exit code. A justified
 * kit-reuse, width-query, font-overused, study-period or raw-character-key warning is silenced by a comment
 * on its line or the line above: `// check-ignore: width-query — gates the
 * WebGL scene only` (several rules: `check-ignore: kit-reuse, width-query`).
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { portfolioCount } from "./lib/ids.mjs";
import { acquireSlot } from "./lib/slots.mjs";
import { findUnroundedTrig } from "./lib/trig.mjs";

/**
 * Kit modules imported by path (`@/portfolios/kit/<name>`, not re-exported from kit/index.ts;
 * see its header) whose exports the kit-reuse warning also knows. Keep in sync with the header.
 * (Declared up here: the checks below run at the top level, before later declarations.)
 */
const BY_PATH_KIT_MODULES = [
  "verbs",
  "spatial",
  "optics",
  "timeline",
  "rig",
  // Added with /201–/365:
  "calendar",
  "dated",
  "relations",
  "voice",
  "source",
  "traits",
  "linebreak",
  "highlights",
  "braille",
  "words",
  "hex",
  "graph",
  "cluster",
  "polygon",
  "sampling",
  "color",
  "astro",
  "controls",
  "wheel",
  "shortcuts",
  "hotspots",
  "text-texture",
  "scenery",
];

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const id = Number(process.argv[2]);
const count = portfolioCount(root);
if (!Number.isInteger(id) || id < 1 || id > count) {
  console.error(`Usage: node scripts/portfolios/check.mjs <id 1-${count}>`);
  process.exit(2);
}

const collectionDir = join(root, "src", "portfolios", "collection");
const prefix = `${String(id).padStart(3, "0")}-`;
const folder = readdirSync(collectionDir).find((name) => name.startsWith(prefix));
if (!folder) {
  console.error(`No folder starting with ${prefix} in src/portfolios/collection`);
  process.exit(2);
}
const folderPath = join(collectionDir, folder);
const rel = (p) => relative(root, p).replaceAll("\\", "/");

// ── TypeScript: a throwaway tsconfig that only includes this portfolio ──
const checkDir = join(root, ".portfolio-check");
mkdirSync(checkDir, { recursive: true });
const tsconfigPath = join(checkDir, `tsconfig.${String(id).padStart(3, "0")}.json`);
writeFileSync(
  tsconfigPath,
  JSON.stringify(
    {
      extends: "../tsconfig.json",
      compilerOptions: { incremental: false, noEmit: true },
      include: [
        "../next-env.d.ts",
        "../src/types/**/*.d.ts",
        `../${rel(folderPath)}/**/*.ts`,
        `../${rel(folderPath)}/**/*.tsx`,
      ],
    },
    null,
    2,
  ),
);

// At most 5 typecheck+lint runs at once across every process (memory).
await acquireSlot(root, "check", 5);
const started = Date.now();
// TypeScript 7 (the native compiler). `typescript` itself is TypeScript 6's
// API, kept only for ESLint — see package.json.
const tsc = spawnSync(process.execPath, [join(root, "node_modules", "@typescript", "native", "bin", "tsc"), "-p", tsconfigPath, "--pretty", "false"], {
  cwd: root,
  encoding: "utf8",
});
const tsOutput = `${tsc.stdout ?? ""}${tsc.stderr ?? ""}`.trim();
const tsErrors = tsOutput ? tsOutput.split(/\r?\n/).filter((line) => /error TS\d+/.test(line)) : [];

// ── ESLint on the folder ──
const eslint = spawnSync(
  process.execPath,
  [join(root, "node_modules", "eslint", "bin", "eslint.js"), rel(folderPath), "--format", "json"],
  { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
);
let lintResults = [];
try {
  lintResults = JSON.parse(eslint.stdout || "[]");
} catch {
  lintResults = [];
}
const lintLines = lintResults.flatMap((result) =>
  result.messages.map(
    (message) =>
      `${rel(result.filePath)}:${message.line ?? 0}:${message.column ?? 0}: ${message.message.replace(/\s+/g, " ")} [${
        message.severity === 2 ? "Error" : "Warning"
      }/${message.ruleId ?? "parse"}]`,
  ),
);
const lintErrors = lintLines.filter((line) => /\[Error/.test(line));
const lintWarnings = lintLines.filter((line) => /\[Warning/.test(line));

// ── Heuristic: unrounded trig in server-rendered markup (warnings only) ──
let trigLines = [];
let trigFailure = "";
try {
  trigLines = findUnroundedTrig(root, folderPath).map(
    (warning) => `${rel(warning.file)}:${warning.line}:${warning.column}: ${warning.message} [Warning/trig-rounding]`,
  );
} catch (error) {
  trigFailure = String(error?.message ?? error).split("\n")[0];
}

// ── Heuristics: kit reuse, width queries, overused fonts (warnings only) ──
// A justified case is silenced with `// check-ignore: <rule> — reason` on the line or the line above.
const heuristicSections = [];
let ts = null;
const fileLines = new Map();
const ignored = (warning, rule) => {
  if (!fileLines.has(warning.file)) fileLines.set(warning.file, readFileSync(warning.file, "utf8").split(/\r?\n/));
  const lines = fileLines.get(warning.file);
  const marker = new RegExp(`check-ignore:\\s*([\\w-]+\\s*,\\s*)*${rule}(?![\\w-])`);
  return [lines[warning.line - 1], lines[warning.line - 2]].some((line) => line !== undefined && marker.test(line));
};
const runHeuristic = (label, rule, find) => {
  try {
    ts ??= createRequire(join(root, "package.json"))("typescript");
    const lines = find()
      .filter((warning) => !ignored(warning, rule))
      .map((warning) => `${rel(warning.file)}:${warning.line}:${warning.column}: ${warning.message} [Warning/${rule}]`);
    heuristicSections.push({ label, lines, failure: "" });
  } catch (error) {
    heuristicSections.push({ label, lines: [], failure: String(error?.message ?? error).split("\n")[0] });
  }
};
runHeuristic("Kit reuse", "kit-reuse", () => findKitReuse(ts, root, folderPath));
runHeuristic("Width queries", "width-query", () => findWidthQueries(ts, folderPath));
if (id >= fontBaseline().fromId) runHeuristic("Fonts", "font-overused", () => findOverusedFonts(collectionDir, folderPath));
if (id >= fontBaseline().fromId) runHeuristic("Study periods", "study-period", () => findStudyPeriodLabels(ts, folderPath));
runHeuristic("Single-key switch", "raw-character-key", () => findRawCharacterKeys(ts, folderPath));

console.log(`Portfolio ${id} (${folder}) — checked in ${((Date.now() - started) / 1000).toFixed(1)}s`);
console.log(`TypeScript: ${tsErrors.length ? `${tsErrors.length} error(s)` : "clean"}`);
for (const line of tsErrors) console.log(`  ${line.replace(root, "").replace(/^[\\/]/, "")}`);
if (tsc.status !== 0 && !tsErrors.length && tsOutput) console.log(tsOutput.slice(0, 2000));
console.log(`ESLint: ${lintErrors.length} error(s), ${lintWarnings.length} warning(s)`);
for (const line of lintLines) console.log(`  ${line.replace(root, "").replace(/^[\\/]/, "")}`);
if (eslint.status === 2) console.log((eslint.stderr ?? "").slice(0, 2000));
if (trigFailure) console.log(`Trig rounding (heuristic): skipped, ${trigFailure}`);
else console.log(`Trig rounding (heuristic): ${trigLines.length ? `${trigLines.length} warning(s)` : "clean"}`);
for (const line of trigLines) console.log(`  ${line}`);
for (const { label, lines, failure } of heuristicSections) {
  if (failure) console.log(`${label} (heuristic): skipped, ${failure}`);
  else console.log(`${label} (heuristic): ${lines.length ? `${lines.length} warning(s)` : "clean"}`);
  for (const line of lines) console.log(`  ${line}`);
}

process.exit(tsErrors.length || lintErrors.length || eslint.status === 2 ? 1 : 0);

// #region heuristics — function declarations only (hoisted), so the checks above can call them.

/** The font check runs for portfolios from this id up; /1–/200 are the baseline it counts. */
function fontBaseline() {
  return { fromId: 201, threshold: 5 };
}

/** .ts/.tsx files under `dir`, recursively, without .d.ts. */
function sourceFilesIn(dir) {
  const files = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(join(current, entry.name));
      else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith(".d.ts")) files.push(join(current, entry.name));
    }
  };
  walk(dir);
  return files;
}

function parseSource(ts, file, text) {
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(file, text ?? readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, kind);
}

function unwrapExpression(ts, node) {
  let current = node;
  while (
    current &&
    (ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isNonNullExpression(current) ||
      ts.isSatisfiesExpression?.(current) ||
      ts.isTypeAssertionExpression?.(current))
  )
    current = current.expression;
  return current;
}

/** Unwraps `Object.freeze(x)`, `memo(x)` and `forwardRef(x)` to x. */
function unwrapInitializer(ts, init) {
  let node = unwrapExpression(ts, init);
  while (node && ts.isCallExpression(node) && node.arguments.length === 1 && /^(Object\.freeze|(React\.)?(memo|forwardRef))$/.test(node.expression.getText()))
    node = unwrapExpression(ts, node.arguments[0]);
  return node;
}

/**
 * What a declaration's value is, coarsely: "function" (functions, arrows,
 * classes, memo/forwardRef components), "object" (object literals) or "value"
 * (everything else: numbers, strings, arrays, call results).
 */
function initializerKind(ts, init) {
  const node = unwrapInitializer(ts, init);
  if (!node) return "value";
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isClassExpression(node)) return "function";
  if (ts.isObjectLiteralExpression(node)) return "object";
  return "value";
}

/** A function's parameter counts: total, required (no default, not optional, not rest) and rest. */
function parameterCounts(fn) {
  const parameters = [...fn.parameters].filter((p) => p.name.getText() !== "this");
  return {
    total: parameters.length,
    required: parameters.filter((p) => !p.initializer && !p.questionToken && !p.dotDotDotToken).length,
    rest: parameters.some((p) => p.dotDotDotToken),
  };
}

/**
 * The runtime exports of src/portfolios/kit/index.ts, read with the
 * TypeScript parser (no type checker) and followed through `export *`,
 * `export { a as b } from` and local `export { x }`. Type-only exports are
 * skipped. Returns Map<name, { kind, module: label, keys }> where `keys` lists an
 * exported object literal's properties (the curves of `ease`).
 */
function kitExports(ts, root) {
  const cache = new Map();
  const resolveSpecifier = (from, specifier) => {
    const base = specifier.startsWith(".") ? resolve(dirname(from), specifier) : specifier.startsWith("@/") ? join(root, "src", specifier.slice(2)) : "";
    if (!base) return "";
    for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")])
      if (/\.tsx?$/.test(candidate) && existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    return "";
  };
  const exportsOf = (file) => {
    if (cache.has(file)) return cache.get(file);
    const result = new Map();
    cache.set(file, result);
    const source = parseSource(ts, file);
    const label = relative(root, file).replaceAll("\\", "/").replace(/^src\/portfolios\//, "").replace(/^src\//, "@/").replace(/\.tsx?$/, "");    const isExported = (node) => (ts.getModifiers?.(node) ?? node.modifiers ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    const isDefault = (node) => (ts.getModifiers?.(node) ?? node.modifiers ?? []).some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
    const local = new Map();
    const declare = (name, info, exported) => {
      // Overloads: keep the widest parameter list.
      const previous = local.get(name);
      if (previous?.params && info.params && previous.params.total > info.params.total) info.params = previous.params;
      local.set(name, info);
      if (exported) result.set(name, info);
    };
    for (const statement of source.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name)
        declare(statement.name.text, { kind: "function", module: label, keys: [], params: parameterCounts(statement) }, isExported(statement) && !isDefault(statement));
      else if (ts.isClassDeclaration(statement) && statement.name)
        declare(statement.name.text, { kind: "function", module: label, keys: [] }, isExported(statement) && !isDefault(statement));
      else if (ts.isEnumDeclaration(statement)) declare(statement.name.text, { kind: "object", module: label, keys: [] }, isExported(statement));
      else if (ts.isVariableStatement(statement))
        for (const declaration of statement.declarationList.declarations) {
          if (!ts.isIdentifier(declaration.name)) continue;
          const value = declaration.initializer ? unwrapInitializer(ts, declaration.initializer) : undefined;
          const keys = value && ts.isObjectLiteralExpression(value) ? value.properties.map((p) => p.name?.getText(source) ?? "").filter(Boolean) : [];
          const params = value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) ? parameterCounts(value) : undefined;
          declare(declaration.name.text, { kind: declaration.initializer ? initializerKind(ts, declaration.initializer) : "value", module: label, keys, params }, isExported(statement));
        }
    }
    for (const statement of source.statements) {
      if (!ts.isExportDeclaration(statement) || statement.isTypeOnly) continue;
      const specifier = statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier) ? statement.moduleSpecifier.text : "";
      const target = specifier ? resolveSpecifier(file, specifier) : "";
      const clause = statement.exportClause;
      if (!clause) {
        if (target) for (const [name, info] of exportsOf(target)) if (name !== "default" && !result.has(name)) result.set(name, info);
        continue;
      }
      if (ts.isNamespaceExport(clause)) {
        result.set(clause.name.text, { kind: "object", module: label, keys: [] });
        continue;
      }
      for (const element of clause.elements) {
        if (element.isTypeOnly) continue;
        const sourceName = (element.propertyName ?? element.name).text;
        // A name missing from a resolved module (or from this one) is a type; an unresolved module (an image) is a value.
        const info = specifier ? (target ? exportsOf(target).get(sourceName) : { kind: "value", module: specifier, keys: [] }) : local.get(sourceName);
        if (info) result.set(element.name.text, info);
      }
    }
    return result;
  };
  const all = new Map(exportsOf(join(root, "src", "portfolios", "kit", "index.ts")));
  // Kit modules served by path (not in the index, to keep the shared kit chunk small; see
  // kit/index.ts) are kit exports all the same: a folder must not redefine them either.
  // `three` and `shader` are left out: they may only be imported from a lazily loaded scene module.
  for (const name of BY_PATH_KIT_MODULES) {
    const file = resolveSpecifier(join(root, "src", "portfolios", "kit", "index.ts"), `./${name}`);
    if (!file) continue;
    for (const [exported, info] of exportsOf(file)) {
      if (exported !== "default" && !all.has(exported)) all.set(exported, { ...info, importFrom: `@/portfolios/kit/${name}` });
    }
  }
  return all;
}

/**
 * Kit reuse (audit pitfall #8): in every .ts/.tsx file of the folder,
 *  - a top-level function or const named like a kit export, when both are
 *    functions, both object literals or both plain values (so a local
 *    `const ease = "cubic-bezier(…)"` string is not confused with the kit's
 *    `ease` curves);
 *  - a top-level function or const named ease* (easeOutCubic…) holding a
 *    function or object of curves, pointed at `ease.<curve>`;
 *  - a short top-level helper whose whole body is the kit's pad, clamp, lerp
 *    or smoothstep (catches `pad2`, `two`, `clamp01`);
 *  - the kit-only idiom `"onbeforematch" in …` (hand-copied find-in-page).
 * Returns [{ file, line, column, message }].
 */
function findKitReuse(ts, root, folderPath) {
  const kit = kitExports(ts, root);
  const easeKeys = kit.get("ease")?.keys ?? [];
  const warnings = [];
  const compact = (text) => text.replace(/\s+/g, "").replace(/;+$/, "").replace(/^return/, "");
  const SHAPES = [
    { name: "pad", maxParams: 2, test: (body) => /^(String\(\w+\)|\w+\.toString\(\)|`\$\{\w+\}`)\.padStart\(\w+,(["'`])0\2\)$/.test(body), hint: (body) => { const width = /padStart\((\w+),/.exec(body)?.[1] ?? "2"; return `pad(n, ${width}) is String(n).padStart(${width}, "0")`; } },
    { name: "clamp", maxParams: 3, test: (body) => /^Math\.(min|max)\(([\w.]+,)?Math\.(max|min)\([\w.]+,[\w.]+\)(,[\w.]+)?\)$/.test(body) && /min[^]*max|max[^]*min/.test(body), hint: "clamp(value, min, max)" },
    { name: "lerp", maxParams: 3, test: (body) => /^(\w+)\+\((\w+)-\1\)\*\w+$|^\w+\*\(1-(\w+)\)\+\w+\*\3$/.test(body), hint: "lerp(from, to, t)" },
    { name: "smoothstep", maxParams: 3, test: (body) => /(\w+)\*\1\*\(3-2\*\1\)/.test(body), hint: "smoothstep(edge0, edge1, x)" },
  ].filter((shape) => kit.has(shape.name));
  const SHAPE_WORDS = new Set(["Math", "min", "max", "String", "toString", "padStart"]);
  const findable = kit.has("useFindableHidden") ? "useFindableHidden (or useTabs({ findable: true }))" : "useTabs({ findable: true })";

  for (const file of sourceFilesIn(folderPath)) {
    const text = readFileSync(file, "utf8");
    const source = parseSource(ts, file, text);
    const at = (position, message) => {
      const { line, character } = source.getLineAndCharacterOfPosition(position);
      warnings.push({ file, line: line + 1, column: character + 1, message });
    };
    for (const statement of source.statements) {
      const declarations = [];
      if (ts.isFunctionDeclaration(statement) && statement.name && statement.body) declarations.push({ name: statement.name, kind: "function", fn: statement });
      else if (ts.isVariableStatement(statement) && !(statement.declarationList.flags & ts.NodeFlags.Let))
        for (const declaration of statement.declarationList.declarations) {
          if (!ts.isIdentifier(declaration.name) || !declaration.initializer) continue;
          const kind = initializerKind(ts, declaration.initializer);
          const fn = unwrapInitializer(ts, declaration.initializer);
          declarations.push({ name: declaration.name, kind, fn: kind === "function" && fn && !ts.isClassExpression(fn) ? fn : null });
        }
      for (const { name, kind, fn } of declarations) {
        const local = name.text;
        const info = kit.get(local);
        const position = name.getStart(source);
        // Same name and kind, unless the local function needs more arguments than the kit's takes
        // (a canvas `roundRect(ctx, x, y, w, h, r)` is not the kit's `roundRect(rect, digits)`),
        // or takes fewer than the kit's requires (a `polar(radius, angle)` is not the kit's
        // `polar(cx, cy, r, angle)`; a no-argument `useActiveSection()` is not `useActiveSection(ids)`).
        const localParams = fn ? parameterCounts(fn) : null;
        const differentSignature =
          info?.params &&
          localParams &&
          !info.params.rest &&
          (localParams.required > info.params.total || (!localParams.rest && localParams.total < info.params.required));
        if (info && info.kind === kind && !differentSignature) {
          at(position, `\`${local}\` redefines the kit export \`${local}\` (${info.module}); import it from "${info.importFrom ?? "@/portfolios/kit"}" instead`);
          continue;
        }
        if (/^ease([A-Z_]|$)/.test(local) && kit.has("ease") && (kind === "function" || kind === "object")) {
          const key = local.length > 4 ? local[4].toLowerCase() + local.slice(5) : "";
          const use = easeKeys.includes(key) ? `\`ease.${key}\`` : `a curve from the kit's \`ease\` (${easeKeys.join(", ")})`;
          at(position, `\`${local}\` re-types an easing curve; use ${use} from "@/portfolios/kit", or keep it only if no kit curve fits`);
          continue;
        }
        if (!fn || !fn.body || fn.parameters.length === 0) continue;
        const statements = ts.isBlock(fn.body) ? fn.body.statements : null;
        if (statements && statements.length !== 1) continue;
        const body = compact((statements ? statements[0] : fn.body).getText(source));
        // Only self-contained helpers: a wrapper over fixed bounds or widths (`clampHome`) is a named policy.
        const parameterNames = new Set(fn.parameters.map((p) => p.name.getText(source)));
        if ((body.match(/(?<![\w$])[A-Za-z_][\w$]*/g) ?? []).some((word) => !SHAPE_WORDS.has(word) && !parameterNames.has(word))) continue;
        const shape = SHAPES.find((candidate) => fn.parameters.length <= candidate.maxParams && candidate.test(body));
        if (shape && shape.name !== local)
          at(position, `\`${local}\` re-implements the kit's \`${shape.name}\` (${typeof shape.hint === "function" ? shape.hint(body) : shape.hint}); import it from "@/portfolios/kit" instead`);
      }
    }
    for (const match of text.matchAll(/(["'`])onbeforematch\1\s+in\b/g))
      at(match.index, `hand-rolled find-in-page support check; the kit's ${findable} already upgrades hidden panels to hidden="until-found" and cleans up`);
  }
  return warnings;
}

/**
 * Width queries (AUTHORING pitfall 10): `useMediaQuery(…)` calls whose query
 * contains (min|max)-width or a range `width` comparison. The query may be a
 * literal, a template, a concatenation, a conditional, a const in the same
 * file, a property of a const object literal, or a const imported by name
 * from another file of the folder. Returns [{ file, line, column, message }].
 */
function findWidthQueries(ts, folderPath) {
  const WIDTH = /\((min|max)-(device-)?width\s*:|\bwidth\s*[<>]=?|[<>]=?\s*width\b/i;
  const files = sourceFilesIn(folderPath);
  const sources = new Map();
  const sourceOf = (file) => {
    if (!sources.has(file)) sources.set(file, parseSource(ts, file));
    return sources.get(file);
  };
  // Every `const NAME = …` in a file (first wins) and its named imports from the folder.
  const scopes = new Map();
  const scopeOf = (file) => {
    if (scopes.has(file)) return scopes.get(file);
    const source = sourceOf(file);
    const values = new Map();
    const imports = new Map();
    const visit = (node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && !values.has(node.name.text)) values.set(node.name.text, node.initializer);
      ts.forEachChild(node, visit);
    };
    visit(source);
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || !statement.moduleSpecifier.text.startsWith(".")) continue;
      const bindings = statement.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      const base = resolve(dirname(file), statement.moduleSpecifier.text);
      const target = [`${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")].find((candidate) => files.includes(candidate));
      if (target) for (const element of bindings.elements) imports.set(element.name.text, { file: target, name: (element.propertyName ?? element.name).text });
    }
    const scope = { values, imports };
    scopes.set(file, scope);
    return scope;
  };
  const lookup = (file, name, depth) => {
    const scope = scopeOf(file);
    if (scope.values.has(name)) return { file, node: scope.values.get(name) };
    const imported = scope.imports.get(name);
    if (imported && depth < 6) return lookup(imported.file, imported.name, depth + 1);
    return null;
  };
  const textOf = (file, expression, depth = 0) => {
    const node = unwrapExpression(ts, expression);
    if (!node || depth > 8) return "";
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isNumericLiteral(node)) return node.text;
    if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map((span) => `${textOf(file, span.expression, depth + 1) || "…"}${span.literal.text}`).join("");
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) return textOf(file, node.left, depth + 1) + textOf(file, node.right, depth + 1);
    if (ts.isConditionalExpression(node)) return `${textOf(file, node.whenTrue, depth + 1)} | ${textOf(file, node.whenFalse, depth + 1)}`;
    if (ts.isIdentifier(node)) {
      const found = lookup(file, node.text, 0);
      return found ? textOf(found.file, found.node, depth + 1) : "";
    }
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
      const found = lookup(file, node.expression.text, 0);
      const object = found && unwrapInitializer(ts, found.node);
      const property = object && ts.isObjectLiteralExpression(object) ? object.properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText() === node.name.text) : null;
      return property ? textOf(found.file, property.initializer, depth + 1) : "";
    }
    return "";
  };
  const warnings = [];
  for (const file of files) {
    if (!readFileSync(file, "utf8").includes("useMediaQuery")) continue;
    const source = sourceOf(file);
    const visit = (node) => {
      if (ts.isCallExpression(node) && node.arguments.length) {
        const callee = unwrapExpression(ts, node.expression);
        const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
        const query = name === "useMediaQuery" ? textOf(file, node.arguments[0]) : "";
        if (WIDTH.test(query)) {
          const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
          const shown = query.length > 60 ? `${query.slice(0, 57)}…` : query;
          warnings.push({
            file,
            line: line + 1,
            column: character + 1,
            message: `useMediaQuery("${shown}") is a width query: the server and first client render get its server value, so phones see the desktop tree until hydration. Choose layout in CSS (@media/@container); if it only gates behaviour, mark it \`// check-ignore: width-query — why\` (AUTHORING pitfall 10)`,
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return warnings;
}

/** Faces design-principles.md calls overused (matched on the family name). */
function overusedFontPatterns() {
  return [
    /^Fraunces$/,
    /^Playfair\b/,
    /^Cormorant\b/,
    /^Lora$/,
    /^Crimson\b/,
    /^Newsreader$/,
    /^Syne$/,
    /^Space (Grotesk|Mono)$/,
    /^IBM Plex\b/,
    /^Inter( Tight)?$/,
    /^DM (Sans|Serif\b)/,
    /^Outfit$/,
    /^Plus Jakarta Sans$/,
    /^Instrument (Sans|Serif)$/,
    /^Geist( Mono)?$/,
    /^Recoleta$/,
  ];
}

/** next/font/google families a fonts.ts imports: [{ family, line, column }]. */
function googleFontsIn(file) {
  if (!existsSync(file)) return [];
  const text = readFileSync(file, "utf8");
  const found = [];
  for (const match of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']next\/font\/google["']/g)) {
    const listStart = match.index + match[0].indexOf("{") + 1;
    for (const part of match[1].matchAll(/[^,]+/g)) {
      const name = part[0].trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0].trim();
      if (!/^[A-Z]\w*$/.test(name) || /^type\s/.test(part[0].trim())) continue;
      const offset = listStart + part.index + part[0].indexOf(name);
      const before = text.slice(0, offset).split("\n");
      found.push({ family: name.replaceAll("_", " "), line: before.length, column: before.at(-1).length + 1 });
    }
  }
  return found;
}

/**
 * Fonts (portfolios /201 and up): each next/font/google family in the
 * folder's fonts.ts that is on the overused list or already loaded by
 * `threshold`+ of /1–/200 (counted from their fonts.ts at run time).
 * Returns [{ file, line, column, message }].
 */
function findOverusedFonts(collectionDir, folderPath) {
  const { fromId, threshold } = fontBaseline();
  const counts = new Map();
  for (const name of readdirSync(collectionDir)) {
    const match = /^(\d{3})-/.exec(name);
    if (!match || Number(match[1]) < 1 || Number(match[1]) >= fromId) continue;
    for (const family of new Set(googleFontsIn(join(collectionDir, name, "fonts.ts")).map((font) => font.family)))
      counts.set(family, (counts.get(family) ?? 0) + 1);
  }
  const overused = overusedFontPatterns();
  const file = join(folderPath, "fonts.ts");
  const warnings = [];
  for (const { family, line, column } of googleFontsIn(file)) {
    const used = counts.get(family) ?? 0;
    const listed = overused.some((pattern) => pattern.test(family));
    if (!listed && used < threshold) continue;
    const why = listed ? `is on the overused-font list${used ? ` and already used by ${used} of /1–/${fromId - 1}` : ""}` : `is already used by ${used} of /1–/${fromId - 1}`;
    warnings.push({ file, line, column, message: `${family} ${why}; choose a face the collection hasn't spent, or give the reason in the README (inspiration/design-principles.md)` });
  }
  return warnings;
}

/**
 * Study periods (portfolios /201 and up): `.period.label`, `.period.end.label`
 * or `period.label` read from an education or timeline record. Those labels
 * say "Present" for an ongoing study, which the honesty rules forbid
 * (studies read "in progress"; `periodLabel(record)` or `EducationItem.years`).
 * Flagged when the receiver's text names a study or timeline item
 * (educ…, study, school, degree, timeline, event), or when the access sits in a
 * callback passed to `.map`/`.forEach`/… over such a list (`profile.education`,
 * `profile.timeline`). Returns [{ file, line, column, message }].
 */
function findStudyPeriodLabels(ts, folderPath) {
  const STUDY = /educ|stud(y|ies)|school|degree|timeline|event/i;
  const LIST = /education|timeline/i;
  const ITERATE = new Set(["map", "flatMap", "forEach", "filter", "find", "some", "every", "reduce", "toSorted", "sort"]);
  const warnings = [];
  for (const file of sourceFilesIn(folderPath)) {
    const text = readFileSync(file, "utf8");
    if (!/\bperiod\b/.test(text)) continue;
    const source = parseSource(ts, file, text);
    // Inside a callback handed to an iteration over profile.education / profile.timeline?
    const inStudyLoop = (node) => {
      for (let current = node.parent; current; current = current.parent) {
        if (!(ts.isArrowFunction(current) || ts.isFunctionExpression(current))) continue;
        const call = current.parent;
        if (!call || !ts.isCallExpression(call) || !call.arguments.includes(current)) continue;
        const callee = unwrapExpression(ts, call.expression);
        if (ts.isPropertyAccessExpression(callee) && ITERATE.has(callee.name.text) && LIST.test(callee.expression.getText(source))) return true;
      }
      return false;
    };
    // Inside the role branch of a kind guard: `kind === "education" ? periodLabel(e) : e.period.label`
    // or `kind === "work" ? e.period.label : …` / `kind === "work" && e.period.label`.
    const roleBranch = (node) => {
      for (let child = node, current = node.parent; current; child = current, current = current.parent) {
        const condition = ts.isConditionalExpression(current)
          ? current.condition
          : ts.isBinaryExpression(current) && current.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
            ? current.left
            : null;
        if (!condition || child === condition) continue;
        const test = condition.getText(source);
        const whenTrue = ts.isConditionalExpression(current) ? child === current.whenTrue : true;
        if (whenTrue && /kind\s*===?\s*["'`]work["'`]|kind\s*!==?\s*["'`]education["'`]/.test(test)) return true;
        if (!whenTrue && /kind\s*===?\s*["'`]education["'`]|kind\s*!==?\s*["'`]work["'`]/.test(test)) return true;
      }
      return false;
    };
    const visit = (node) => {
      if (ts.isPropertyAccessExpression(node) && node.name.text === "label") {
        // Find the `period` access: x.period.label, x.period.end.label, or a bare `period.label` / `period.end.label`.
        let target = unwrapExpression(ts, node.expression);
        if (ts.isPropertyAccessExpression(target) && target.name.text === "end") target = unwrapExpression(ts, target.expression);
        let receiver = null;
        let isPeriod = false;
        if (ts.isPropertyAccessExpression(target) && target.name.text === "period") {
          isPeriod = true;
          receiver = target.expression;
        } else if (ts.isIdentifier(target) && target.text === "period") isPeriod = true;
        const flagged =
          isPeriod && ((receiver && STUDY.test(receiver.getText(source))) || inStudyLoop(node)) && !roleBranch(node);
        if (flagged) {
          const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
          warnings.push({
            file,
            line: line + 1,
            column: character + 1,
            message: `\`${node.getText(source).slice(0, 60)}\` reads "Present" for an ongoing study; show periodLabel(record) (any role, study or TimelineEvent) or EducationItem.years, which say "in progress" (AUTHORING honesty rules)`,
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return warnings;
}

/**
 * Raw character keys (every portfolio): a keydown/keypress listener added to `window`,
 * `document` (or `ownerDocument`, `defaultView`, `globalThis`) whose handler matches a single
 * printable character ("m", "?", or the codes "KeyM" / "Digit1"), compared with ===/!==, in a
 * `case`, in an array literal, or through a same-file collection (`WALK_KEYS.has(key)`,
 * `MAP[event.key]`) that holds one-character keys, or through a same-file helper it calls
 * (`actionFor(event.key)` with `case "z":`), without consulting the collection's
 * single-key switch (`isCharacterShortcutOff`, `isCharacterShortcut`,
 * `singleKeyShortcutsEnabled`). Those shortcuts stay live when the visitor turns single-key
 * shortcuts off (WCAG 2.1.4): bind them with the kit's `useKey`, or return early on
 * `isCharacterShortcutOff(event)`. Listeners on an element (React `onKeyDown`, a focused stage)
 * are exempt and not inspected. Returns [{ file, line, column, message }].
 */
function findRawCharacterKeys(ts, folderPath) {
  // keyup only releases what a keydown started (useKey's keydown already honours the switch).
  const KEY_EVENTS = new Set(["keydown", "keypress"]);
  const GLOBAL_TARGET = /(^|\.)(window|document|ownerDocument|defaultView|globalThis|doc|win|view)$/;
  const SWITCH = /\b(isCharacterShortcutOff|isCharacterShortcut|singleKeyShortcutsEnabled)\b/;
  const CHAR = /^[^\p{C}\p{Z}]$/u;
  const CODE = /^(Key[A-Z]|Digit\d)$/;
  const isCharLiteral = (node) =>
    (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && (CHAR.test(node.text) || CODE.test(node.text));
  const EQUALITY = new Set([
    ts.SyntaxKind.EqualsEqualsEqualsToken,
    ts.SyntaxKind.EqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsToken,
  ]);
  const warnings = [];
  for (const file of sourceFilesIn(folderPath)) {
    const text = readFileSync(file, "utf8");
    if (!/addEventListener\(\s*["'`]key(down|up|press)/.test(text)) continue;
    const source = parseSource(ts, file, text);
    // Same-file declarations by name: functions, and consts holding a function or a collection.
    const declarations = new Map();
    const collect = (node) => {
      if (ts.isFunctionDeclaration(node) && node.name) declarations.set(node.name.text, node);
      else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) declarations.set(node.name.text, node.initializer);
      ts.forEachChild(node, collect);
    };
    collect(source);
    const functionOf = (node) => {
      let current = node && unwrapExpression(ts, node);
      if (current && ts.isIdentifier(current)) current = declarations.get(current.text);
      if (!current) return null;
      if (ts.isFunctionDeclaration(current) || ts.isArrowFunction(current) || ts.isFunctionExpression(current)) return current;
      // useEffectEvent(fn), useCallback(fn, deps): the wrapped function.
      if (ts.isCallExpression(current)) return current.arguments.map((arg) => unwrapExpression(ts, arg)).find((arg) => ts.isArrowFunction(arg) || ts.isFunctionExpression(arg)) ?? null;
      return null;
    };
    // A collection literal (array, Set, Map, object) holding a one-character string or key.
    const holdsCharacters = (init) => {
      let found = false;
      const scan = (node) => {
        if (found) return;
        if (isCharLiteral(node) && !ts.isPropertyAccessExpression(node.parent)) found = true;
        else if ((ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) && ts.isIdentifier(node.name) && CHAR.test(node.name.text)) found = true;
        else ts.forEachChild(node, scan);
      };
      const shape = unwrapExpression(ts, init);
      if (ts.isArrayLiteralExpression(shape) || ts.isObjectLiteralExpression(shape) || ts.isNewExpression(shape)) scan(shape);
      return found;
    };
    // `if (!(event.ctrlKey || event.metaKey)) return;`: a modifier shortcut, not a character key.
    const needsModifier = (f) => /!\s*\(?\s*[\w.]*\.(ctrlKey|metaKey)\b/.test(f.getText(source));
    const matchesCharacter = (fn) => {
      let found = false;
      const seen = new Set([fn]);
      const scan = (node) => {
        if (found) return;
        if (isCharLiteral(node)) {
          const parent = node.parent;
          if (
            (ts.isBinaryExpression(parent) && EQUALITY.has(parent.operatorToken.kind)) ||
            ts.isCaseClause(parent) ||
            ts.isArrayLiteralExpression(parent)
          ) {
            found = true;
            return;
          }
        }
        // WALK_KEYS.has(key) / KEYS.includes(key) / MAP[event.key] over a same-file collection.
        let collection = null;
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && /^(has|includes|get|indexOf)$/.test(node.expression.name.text))
          collection = unwrapExpression(ts, node.expression.expression);
        else if (ts.isElementAccessExpression(node)) collection = unwrapExpression(ts, node.expression);
        if (collection && ts.isIdentifier(collection)) {
          const init = declarations.get(collection.text);
          if (init && !ts.isFunctionDeclaration(init) && holdsCharacters(init)) {
            found = true;
            return;
          }
        }
        // actionFor(event.key): follow a same-file helper once (its `case "z":` counts).
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
          const helper = functionOf(node.expression);
          if (helper && !seen.has(helper) && !SWITCH.test(helper.getText(source)) && !needsModifier(helper)) {
            seen.add(helper);
            scan(helper);
          }
        }
        ts.forEachChild(node, scan);
      };
      scan(fn);
      return found;
    };
    const visit = (node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "addEventListener" &&
        node.arguments.length >= 2 &&
        ts.isStringLiteralLike(node.arguments[0]) &&
        KEY_EVENTS.has(node.arguments[0].text) &&
        GLOBAL_TARGET.test(node.expression.expression.getText(source).replace(/\s+/g, ""))
      ) {
        const fn = functionOf(node.arguments[1]);
        if (fn && !SWITCH.test(fn.getText(source)) && !needsModifier(fn) && matchesCharacter(fn)) {
          const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
          warnings.push({
            file,
            line: line + 1,
            column: character + 1,
            message: `a ${node.arguments[0].text} listener on ${node.expression.expression.getText(source)} matches single character keys but ignores the "Single-key shortcuts" switch (WCAG 2.1.4); bind them with useKey, or return early on isCharacterShortcutOff(event) from @/portfolios/kit/shortcuts`,
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return warnings;
}

// #endregion heuristics
