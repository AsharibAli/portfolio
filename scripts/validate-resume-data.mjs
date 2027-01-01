#!/usr/bin/env node
/**
 * Checks src/data/resume-data.json against src/lib/resume-schema.ts without a
 * build — the same rules `next build` enforces when it loads the data.
 *
 *   pnpm validate:data
 *   node scripts/validate-resume-data.mjs path/to/other.json
 *
 * Exits 1 with a list of problems (or the position of a JSON syntax error).
 * Needs Node 22.18+ (it imports the TypeScript schema directly).
 */
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(import.meta.url), "..", "..");
const file = resolve(process.argv[2] ?? resolve(root, "src", "data", "resume-data.json"));
const source = relative(root, file).replaceAll("\\", "/");

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  console.error(`✗ Node ${process.versions.node} can't load the TypeScript schema — use Node 22.18 or newer.`);
  process.exit(2);
}

/**
 * Index of the first JSON syntax error in `text`, or null. JSON.parse's
 * message doesn't always say where (V8 often quotes a snippet instead).
 */
function syntaxErrorAt(text) {
  let i = 0;
  const fail = () => {
    throw i;
  };
  const space = () => {
    while (i < text.length && " \t\n\r".includes(text[i])) i += 1;
  };
  const string = () => {
    i += 1;
    while (i < text.length) {
      if (text[i] === '"') return void (i += 1);
      if (text[i] === "\\") i += 2;
      else if (text[i] < " ") fail();
      else i += 1;
    }
    fail();
  };
  const value = () => {
    space();
    if (text[i] === "{" || text[i] === "[") {
      const close = text[i] === "{" ? "}" : "]";
      i += 1;
      space();
      if (text[i] === close) return void (i += 1);
      for (;;) {
        if (close === "}") {
          space();
          if (text[i] !== '"') fail();
          string();
          space();
          if (text[i] !== ":") fail();
          i += 1;
        }
        value();
        space();
        if (text[i] === close) return void (i += 1);
        if (text[i] !== ",") fail();
        i += 1;
      }
    }
    if (text[i] === '"') return string();
    const literal = /^(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(text.slice(i, i + 64));
    if (!literal) fail();
    i += literal[0].length;
  };
  try {
    value();
    space();
    if (i < text.length) fail();
    return null;
  } catch (at) {
    if (typeof at === "number") return at;
    throw at;
  }
}

const raw = readFileSync(file, "utf8").replace(/^﻿/, "");
let data;
try {
  data = JSON.parse(raw);
} catch (error) {
  const position = syntaxErrorAt(raw);
  let where = "";
  if (position !== null) {
    const before = raw.slice(0, position).split("\n");
    const line = before.length;
    const column = before[before.length - 1].length + 1;
    const text = (raw.split("\n")[line - 1] ?? "").trimEnd();
    const indent = text.length - text.trimStart().length;
    where = ` at line ${line}, column ${column}:\n\n  ${text.trimStart()}\n  ${" ".repeat(Math.max(0, column - 1 - indent))}^`;
  }
  console.error(`✗ ${source} is not valid JSON${where}\n\n${error.message}`);
  process.exit(1);
}

const { validateResumeData } = await import("../src/lib/resume-schema.ts");
try {
  const resume = validateResumeData(data, source);
  const counts = [
    [resume.work.length, "jobs"],
    [resume.education.length, "schools"],
    [resume.projects.length, "projects"],
    [resume.achievements.length, "achievements"],
    [resume.skills.length, "skills"],
    [resume.contact.social.length, "social links"],
    [resume.keyHighlights.length, "highlights"],
  ]
    .map(([count, label]) => `${count} ${label}`)
    .join(", ");
  console.log(`✓ ${source} is valid — ${counts}`);
} catch (error) {
  if (error?.name !== "ResumeDataError") throw error;
  console.error(`✗ ${error.message}`);
  process.exit(1);
}
