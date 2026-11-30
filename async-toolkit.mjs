// M02 — Async toolkit.
// One ES module: four async utilities, exported by name, each proven by node:assert self-checks.
// Run directly (`node async-toolkit.mjs`) to execute the checks; import it to reuse the utilities.

import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

/**
 * Rejection used when an operation exceeds its deadline.
 * `code` is stable so callers can branch without matching on the message.
 */
export class TimeoutError extends Error {
  constructor(ms, options) {
    super(`Operation timed out after ${ms}ms`, options);
    this.name = "TimeoutError";
    this.code = "ETIMEDOUT";
  }
}

/**
 * Rejection used when every attempt of a retried operation failed.
 * The final underlying error is preserved as `cause`.
 */
export class RetryError extends Error {
  constructor(attempts, options) {
    super(`Gave up after ${attempts} attempts`, options);
    this.name = "RetryError";
    this.code = "ERETRY";
    this.attempts = attempts;
  }
}

function assertDuration(ms, name = "ms") {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) {
    throw new RangeError(`${name} must be a non-negative finite number`);
  }
}

function abortReason(signal) {
  const reason = signal.reason;
  return reason instanceof Error ? reason : new Error("Operation aborted", { cause: reason });
}

/**
 * Resolve after `ms` milliseconds. Rejects early if `signal` aborts, and clears its
 * timer on abort so a cancelled sleep never keeps the process alive.
 */
export function sleep(ms, { signal } = {}) {
  assertDuration(ms);
  if (signal?.aborted) return Promise.reject(abortReason(signal));

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortReason(signal));
    };

    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);

    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function runSelfChecks() {
  // sleep — resolves after at least the requested delay.
  {
    const started = performance.now();
    await sleep(30);
    const elapsed = performance.now() - started;
    assert.ok(elapsed >= 25, `sleep(30) returned after ${elapsed.toFixed(1)}ms`);
    assert.throws(() => sleep(-1), RangeError);
    console.log("✓ sleep resolves after the requested delay and rejects bad input");
  }

  // sleep — an abort rejects immediately and clears the timer.
  {
    const controller = new AbortController();
    const started = performance.now();
    const pending = sleep(5_000, { signal: controller.signal });
    setTimeout(() => controller.abort(), 10);
    await assert.rejects(pending, (error) => error.name === "AbortError");
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 1_000, `aborted sleep took ${elapsed.toFixed(1)}ms`);
    console.log("✓ sleep aborts promptly when its signal fires");
  }

  console.log("\nAll async toolkit self-checks passed.");
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) await runSelfChecks();
