#!/usr/bin/env node
/**
 * Keeps a `next dev` server alive for portfolio development and review:
 *  - restarts it if it exits or stops answering;
 *  - restarts it when it grows past a memory ceiling (Turbopack's caches grow
 *    without bound while ~100 routes compile; snap.mjs rides through restarts).
 * Logs to .portfolio-check/dev-server.log.
 *
 *   node scripts/portfolios/dev-server.mjs                     # port 3100, 6 GB ceiling
 *   PORT=3200 MAX_DEV_MB=6000 node scripts/portfolios/dev-server.mjs
 */
import { execFile, spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const port = Number(process.env.PORT ?? 3100);
const maxMb = Number(process.env.MAX_DEV_MB ?? 6000);
const windows = process.platform === "win32";
mkdirSync(join(root, ".portfolio-check"), { recursive: true });
const log = createWriteStream(join(root, ".portfolio-check", "dev-server.log"), { flags: "a" });
const stamp = () => new Date().toISOString();

let child = null;
let stopping = false;
let failures = 0;
let lastRestart = Date.now();

function run(file, args) {
  return new Promise((resolvePromise) => {
    execFile(file, args, { windowsHide: true, timeout: 30_000 }, (error, stdout) => resolvePromise(error ? "" : String(stdout).trim()));
  });
}

/** Kill a process and all of its descendants. */
async function killTree(pid) {
  if (!pid) return;
  if (windows) await run("taskkill", ["/PID", String(pid), "/T", "/F"]);
  else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* already gone */
      }
    }
  }
}

/** PID and private memory (MB) of whatever listens on the port. */
async function listener() {
  if (!windows) return null;
  const out = await run("powershell", [
    "-NoProfile",
    "-Command",
    `$c = Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; if ($c) { $p = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue; if ($p) { "$($p.Id) $([int]($p.PrivateMemorySize64/1MB))" } }`,
  ]);
  const [pid, mb] = out.split(/\s+/).map(Number);
  return pid ? { pid, mb } : null;
}

async function start() {
  // A force-killed dev server can leave its lock behind; nothing else holds it now.
  const lock = join(root, ".next", "dev", "lock");
  if (existsSync(lock)) {
    try {
      unlinkSync(lock);
    } catch {
      /* in use — next dev will report it */
    }
  }
  log.write(`\n[${stamp()}] starting next dev on :${port}\n`);
  child = spawn(process.execPath, [join(root, "node_modules", "next", "dist", "bin", "next"), "dev", "-p", String(port)], {
    cwd: root,
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", NODE_OPTIONS: "--max-old-space-size=6144" },
    stdio: ["ignore", "pipe", "pipe"],
    detached: !windows,
  });
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  child.on("exit", (code, signal) => {
    log.write(`[${stamp()}] next dev exited (code ${code}, signal ${signal})\n`);
    child = null;
    if (!stopping) setTimeout(start, 3000);
  });
}

async function restart(reason) {
  log.write(`[${stamp()}] restarting: ${reason}\n`);
  lastRestart = Date.now();
  const pid = child?.pid;
  const holder = await listener();
  await killTree(pid);
  if (holder && holder.pid !== pid) await killTree(holder.pid);
}

async function watch() {
  if (!child) return;
  // Health.
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 90_000);
    // Probe a real page, not a static file: a cached CSS/PostCSS build error
    // (e.g. Tailwind's content scan racing a file rename) 500s every page
    // while static files keep answering 200.
    const response = await fetch(`http://localhost:${port}/1`, { signal: controller.signal });
    clearTimeout(timer);
    failures = response.status < 500 ? 0 : failures + 1;
  } catch {
    failures += 1;
  }
  if (failures >= 3) {
    failures = 0;
    await restart("health check failed 3x");
    return;
  }
  // Memory ceiling (at most one memory restart every 10 minutes).
  const holder = await listener();
  if (holder && holder.mb > maxMb && Date.now() - lastRestart > 10 * 60_000) {
    await restart(`memory ${holder.mb} MB > ${maxMb} MB`);
  }
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => {
    stopping = true;
    await killTree(child?.pid);
    setTimeout(() => process.exit(0), 500);
  });
}

// If an orphaned server from a previous supervisor still holds the port, clear it first.
const orphan = await listener();
if (orphan) {
  log.write(`[${stamp()}] clearing orphaned listener ${orphan.pid} on :${port}\n`);
  await killTree(orphan.pid);
}
await start();
setInterval(() => {
  watch().catch((error) => log.write(`[${stamp()}] watch error: ${error.message}\n`));
}, 60_000);
console.log(`Supervising next dev on http://localhost:${port} (ceiling ${maxMb} MB; log: .portfolio-check/dev-server.log)`);
