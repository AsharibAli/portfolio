/**
 * A tiny cross-process semaphore built on lock files, so that no matter how
 * many people (or agents) run the portfolio tools at once, only `max` heavy
 * runs (headless Chrome, tsc + eslint) execute concurrently.
 */
import { closeSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";

function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

/**
 * Waits for one of `max` slots named `name`, then returns a release function.
 * Slots held by dead processes, or older than `staleMs`, are reclaimed.
 */
export async function acquireSlot(root, name, max, { staleMs = 12 * 60_000, pollMs = 1200 } = {}) {
  const dir = join(root, ".portfolio-check", "locks", name);
  mkdirSync(dir, { recursive: true });
  const started = Date.now();
  let announced = false;

  for (;;) {
    for (let index = 0; index < max; index += 1) {
      const file = join(dir, `slot-${index}.lock`);
      try {
        const fd = openSync(file, "wx");
        writeSync(fd, String(process.pid));
        closeSync(fd);
        let released = false;
        const release = () => {
          if (released) return;
          released = true;
          try {
            unlinkSync(file);
          } catch {
            /* already gone */
          }
        };
        process.on("exit", release);
        for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
          process.on(signal, () => {
            release();
            process.exit(130);
          });
        }
        if (announced) console.error(`(got a ${name} slot after ${Math.round((Date.now() - started) / 1000)}s)`);
        return release;
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
        try {
          const owner = Number(readFileSync(file, "utf8"));
          const age = Date.now() - statSync(file).mtimeMs;
          if (!isAlive(owner) || age > staleMs) unlinkSync(file);
        } catch {
          /* raced with the owner releasing it */
        }
      }
    }
    if (!announced && Date.now() - started > 2000) {
      console.error(`(waiting for a free ${name} slot — at most ${max} run at once to protect memory)`);
      announced = true;
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs + Math.floor(Math.random() * 600)));
  }
}
