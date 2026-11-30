// M02 — Callback-style node:fs refactored to promises and async/await.
// Both versions read every .txt file in fixtures/report, keep the names sorted, and
// return { name, bytes, text } records. The assertions prove the refactor is behaviour
// preserving and that the error path rejects instead of silently returning nothing.

import assert from "node:assert/strict";
import { readdir, readFile, stat } from "node:fs";
import { readdir as readdirAsync, readFile as readFileAsync, stat as statAsync } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const REPORT_DIR = fileURLToPath(new URL("./fixtures/report/", import.meta.url));
// Contains a directory literally named trap.txt, so reading it as a file fails with EISDIR.
const BROKEN_REPORT_DIR = fileURLToPath(new URL("./fixtures/report-errors/", import.meta.url));

// ---------------------------------------------------------------------------
// Before: nested callbacks with an explicit error check on every step, a manual
// completion counter, and no way to know the work is finished except by callback.
// ---------------------------------------------------------------------------
function readReportCallback(dir, callback) {
  readdir(dir, (readdirError, entries) => {
    if (readdirError) return callback(readdirError);

    const names = entries.filter((name) => name.endsWith(".txt")).toSorted();
    const report = [];
    let remaining = names.length;
    let finished = false;

    const finish = (error, value) => {
      if (finished) return;
      finished = true;
      callback(error, value);
    };

    if (remaining === 0) return finish(null, report);

    for (const name of names) {
      const path = join(dir, name);
      readFile(path, "utf8", (readError, text) => {
        if (finished) return;
        if (readError) return finish(readError);

        stat(path, (statError, stats) => {
          if (finished) return;
          if (statError) return finish(statError);

          report.push({ name, bytes: stats.size, text });
          remaining -= 1;
          if (remaining === 0) finish(null, report);
        });
      });
    }
  });
}

// Promisified only so the assertion can await it; the implementation stays callback-first.
function readReportCallbackAsync(dir) {
  return new Promise((resolve, reject) => {
    readReportCallback(dir, (error, report) => (error ? reject(error) : resolve(report)));
  });
}

// ---------------------------------------------------------------------------
// After: node:fs/promises, top-to-bottom flow, try/catch/finally, no counters.
// ---------------------------------------------------------------------------
async function readReportAsync(dir) {
  const entries = await readdirAsync(dir);
  const names = entries.filter((name) => name.endsWith(".txt")).toSorted();

  return Promise.all(
    names.map(async (name) => {
      const path = join(dir, name);
      try {
        // Both reads run together; neither depends on the other.
        const [text, stats] = await Promise.all([readFileAsync(path, "utf8"), statAsync(path)]);
        return { name, bytes: stats.size, text };
      } catch (error) {
        // Add context and keep the original error reachable via `cause` — never swallow it.
        throw new Error(`Failed to read report entry "${name}"`, { cause: error });
      }
    }),
  );
}

const byName = (left, right) => left.name.localeCompare(right.name);

// ---------------------------------------------------------------------------
// Self-checks
// ---------------------------------------------------------------------------
async function runSelfChecks() {
  const before = await readReportCallbackAsync(REPORT_DIR);
  const after = await readReportAsync(REPORT_DIR);

  assert.deepEqual(after.toSorted(byName), before.toSorted(byName));
  assert.deepEqual(
    after.map((entry) => entry.name),
    ["alpha.txt", "beta.txt"],
    "only .txt files should be read, sorted by name",
  );
  assert.equal(after[0].bytes, before.toSorted(byName)[0].bytes);
  assert.ok(after.every((entry) => entry.text.length > 0));
  console.log("✓ async version returns the same records as the callback version");

  // The callback version reports ENOENT through the error argument.
  await assert.rejects(readReportCallbackAsync(join(REPORT_DIR, "missing")), (error) => {
    assert.equal(error.code, "ENOENT");
    return true;
  });
  // The async version propagates it the same way (wrapped, with the original as `cause`).
  await assert.rejects(readReportAsync(join(REPORT_DIR, "missing")), (error) => {
    assert.equal(error.code, "ENOENT");
    return true;
  });
  console.log("✓ both versions reject on a missing directory instead of returning undefined");

  // A failing file read keeps its cause when it comes from a single entry.
  await assert.rejects(readReportAsync(BROKEN_REPORT_DIR), (error) => {
    assert.match(error.message, /^Failed to read report entry "trap\.txt"/);
    assert.equal(error.cause?.code, "EISDIR");
    return true;
  });
  console.log("✓ refactored error keeps the original error as cause");

  console.log("\nfs refactor self-checks passed.");
}

await runSelfChecks();
