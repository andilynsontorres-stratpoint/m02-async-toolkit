// M02 — Event loop ordering, predicted first, then asserted.
// Run it and compare the console output with the prediction below. The assertions cover
// the parts that are guaranteed by the event loop phases; one genuinely surprising
// behaviour (nextTick under top-level await) is observed and explained, not asserted.

import assert from "node:assert/strict";
import { readFile } from "node:fs";
import { fileURLToPath } from "node:url";

// PREDICTION
//  Phase 1 — module body (no timers yet):
//   1. sync start                      — runs on the call stack.
//   2. top-level microtask A           — queued with queueMicrotask.
//   3. top-level microtask B           — queued with promise.then, after A.
//   4. after await                     — the await continuation, queued last of the three.
//   ?. top-level tick                  — process.nextTick is normally first, but with
//                                        top-level await the module keeps running as
//                                        microtasks and the tick queue drains after them.
//                                        Observed order: after "after await", before timers.
//  Phase 2 — timers phase:
//   5. stage timer (setTimeout 0)
//   6. tick inside timer               — nextTick drains before microtasks after a callback.
//   7. microtask inside timer
//   8. immediate (setImmediate)        — check phase; beats a nested setTimeout(0).
//   ?. readFile (poll phase)           — position vs the immediate is a race; presence is
//                                        asserted, its index is not.
//   9. nested timer                    — next timers phase.
//
// This is why `await` never blocks the loop: an await suspends only its own async function
// and schedules a microtask, while timers and I/O keep the loop turning.

const order = [];
const log = (label) => {
  order.push(label);
  console.log(label);
};

console.log("PREDICTED: sync → microtask A → microtask B → after await → (tick) → timer → tick → microtask → immediate → (readFile) → nested timer\n");

// --- Phase 1: microtasks vs timers across an await -------------------------
log("1 sync start");
queueMicrotask(() => log("2 top-level microtask A (queueMicrotask)"));
Promise.resolve().then(() => log("3 top-level microtask B (promise.then)"));
process.nextTick(() => log("? top-level tick (process.nextTick)"));

await null;

log("4 after await");

// --- Phase 2: one timer callback that schedules every other phase ----------
await new Promise((resolve) => {
  let pending = 3;
  const done = () => {
    if (--pending === 0) resolve();
  };

  setTimeout(() => {
    log("5 stage timer (setTimeout 0)");

    process.nextTick(() => log("6 tick inside timer (process.nextTick)"));
    queueMicrotask(() => log("7 microtask inside timer (queueMicrotask)"));

    setImmediate(() => {
      log("8 immediate (setImmediate)");
      done();
    });

    setTimeout(() => {
      log("9 nested timer (setTimeout 0)");
      done();
    }, 0);

    readFile(fileURLToPath(import.meta.url), "utf8", () => {
      order.push("? readFile (poll phase)");
      console.log("? readFile (poll phase)");
      done();
    });
  }, 0);
});

console.log("\nACTUAL ORDER:");
order.forEach((label, index) => console.log(`  ${String(index + 1).padStart(2)}. ${label}`));

const at = (label) => order.indexOf(label);

assert.equal(order[0], "1 sync start", "the module body must log first");
assert.ok(at("2 top-level microtask A (queueMicrotask)") < at("4 after await"));
assert.ok(at("3 top-level microtask B (promise.then)") < at("4 after await"));
assert.ok(at("2 top-level microtask A (queueMicrotask)") < at("3 top-level microtask B (promise.then)"));
assert.ok(at("? top-level tick (process.nextTick)") < at("5 stage timer (setTimeout 0)"), "the tick queue must drain before timers");
assert.ok(
  at("6 tick inside timer (process.nextTick)") < at("7 microtask inside timer (queueMicrotask)"),
  "nextTick must run before microtasks after a timer callback",
);
assert.ok(at("8 immediate (setImmediate)") < at("9 nested timer (setTimeout 0)"), "setImmediate must beat a nested timer");
assert.ok(at("? readFile (poll phase)") > 0, "the fs.readFile callback never ran");

console.log("\nAssertion passed: phase ordering matched. nextTick vs microtasks:");
console.log(
  `  after top-level await → tick ran ${at("? top-level tick (process.nextTick)") > at("4 after await") ? "after" : "before"} the await continuation`,
);
console.log("  inside a timer callback → tick ran first, as the classic rule says.");
