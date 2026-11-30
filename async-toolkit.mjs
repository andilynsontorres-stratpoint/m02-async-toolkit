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

/**
 * Call `fn(attempt)` until it resolves, up to `retries` retries after the first attempt.
 * Backoff is exponential with "equal jitter": each wait is between 50% and 100% of
 * `delayMs * 2 ** attempt`, which avoids a thundering herd of identical retries.
 *
 * A plain `for` loop drives the attempts on purpose — `forEach`/`map` cannot await, so a
 * retry built on them would fire every attempt at once.
 */
export async function retry(fn, { retries = 3, delayMs = 100, signal } = {}) {
  if (typeof fn !== "function") throw new TypeError("fn must be a function");
  if (!Number.isInteger(retries) || retries < 0) {
    throw new RangeError("retries must be a non-negative integer");
  }
  assertDuration(delayMs, "delayMs");

  for (let attempt = 0; ; attempt += 1) {
    if (signal?.aborted) throw abortReason(signal);

    try {
      return await fn(attempt);
    } catch (error) {
      if (signal?.aborted) throw abortReason(signal);
      if (attempt >= retries) throw new RetryError(attempt + 1, { cause: error });

      const base = Math.min(delayMs * 2 ** attempt, 30_000);
      const jittered = Math.round(base / 2 + Math.random() * (base / 2));
      await sleep(jittered, { signal });
    }
  }
}

/**
 * Settle with `promise`, or reject with `TimeoutError` after `ms`.
 *
 * A promise cannot be cancelled from the outside, so a timeout only stops *waiting*:
 * the work behind `promise` keeps running. Pass `{ signal }` and give that signal to
 * the operation itself (for example `fetch(url, { signal })`) when you need real
 * cancellation. The leftover promise gets a no-op catch so a late rejection is not
 * reported as unhandled.
 */
export async function withTimeout(promise, ms, { signal } = {}) {
  assertDuration(ms);
  if (promise === null || typeof promise?.then !== "function") {
    throw new TypeError("withTimeout expects a promise");
  }
  if (signal?.aborted) throw abortReason(signal);

  const pending = Promise.resolve(promise);
  pending.catch(() => {});

  let abortHandler;
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(ms)), ms);
  });

  try {
    if (!signal) return await Promise.race([pending, deadline]);

    const aborted = new Promise((_, reject) => {
      abortHandler = () => reject(abortReason(signal));
      signal.addEventListener("abort", abortHandler, { once: true });
    });
    return await Promise.race([pending, deadline, aborted]);
  } finally {
    clearTimeout(timer);
    if (abortHandler) signal.removeEventListener("abort", abortHandler);
  }
}

/**
 * Map an array through an async function with at most `limit` promises in flight.
 * Results keep their input order regardless of which task finishes first. The first
 * rejection stops new work and is rethrown once the in-flight tasks settle, so no
 * worker is left dangling and no rejection is swallowed.
 */
export async function mapLimit(items, limit, fn) {
  if (!Array.isArray(items)) throw new TypeError("items must be an array");
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError("limit must be a positive integer");
  }
  if (typeof fn !== "function") throw new TypeError("fn must be a function");

  const source = [...items];
  const results = new Array(source.length);
  let nextIndex = 0;
  // A boolean flag, not `failure === undefined`: `throw undefined` is legal JS and must
  // still reject instead of resolving with holes in the result array.
  let failed = false;
  let failure;

  const worker = async () => {
    while (!failed && nextIndex < source.length) {
      const index = nextIndex;
      nextIndex += 1;
      try {
        results[index] = await fn(source[index], index);
      } catch (error) {
        failed = true;
        failure = error;
      }
    }
  };

  const workers = Math.min(limit, source.length);
  await Promise.all(Array.from({ length: workers }, worker));

  if (failed) throw failure;
  return results;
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

  // retry — succeeds on the third attempt and reports every attempt.
  {
    const attempts = [];
    const value = await retry(
      (attempt) => {
        attempts.push(attempt);
        if (attempt < 2) throw new Error(`transient ${attempt}`);
        return "ok";
      },
      { retries: 3, delayMs: 5 },
    );
    assert.equal(value, "ok");
    assert.deepEqual(attempts, [0, 1, 2]);
    console.log("✓ retry returns the first success after two failures");
  }

  // retry — exhausts its retries, preserves the cause, and did not skip the backoff.
  {
    const started = performance.now();
    let calls = 0;
    await assert.rejects(
      retry(
        () => {
          calls += 1;
          throw new Error("still broken");
        },
        { retries: 2, delayMs: 40 },
      ),
      (error) => {
        assert.equal(error.code, "ERETRY");
        assert.equal(error.attempts, 3);
        assert.equal(error.cause.message, "still broken");
        return true;
      },
    );
    const elapsed = performance.now() - started;
    assert.equal(calls, 3);
    assert.ok(elapsed >= 50, `retry backoff totalled only ${elapsed.toFixed(1)}ms`);
    console.log("✓ retry exhausts, keeps the cause, and actually waited between attempts");
  }

  // retry — an abort during backoff stops the loop instead of burning retries.
  {
    const controller = new AbortController();
    const started = performance.now();
    const pending = retry(() => {
      throw new Error("nope");
    }, { retries: 5, delayMs: 1_000, signal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    await assert.rejects(pending, (error) => error.name === "AbortError");
    assert.ok(performance.now() - started < 1_000);
    console.log("✓ retry stops on abort during backoff");
  }

  // withTimeout — fast work wins the race.
  {
    const value = await withTimeout(sleep(5).then(() => "done"), 500);
    assert.equal(value, "done");
    console.log("✓ withTimeout passes through work that beats the deadline");
  }

  // withTimeout — slow work rejects with a stable code and leaves no unhandled rejection.
  {
    const started = performance.now();
    const never = new Promise((_, reject) => {
      setTimeout(() => reject(new Error("late failure")), 100);
    });
    await assert.rejects(withTimeout(never, 10), (error) => {
      assert.equal(error.code, "ETIMEDOUT");
      assert.equal(error.name, "TimeoutError");
      return true;
    });
    assert.ok(performance.now() - started < 100);
    // Let the late rejection land; a no-op catch inside withTimeout must absorb it.
    await sleep(120);
    console.log("✓ withTimeout rejects a slow promise and absorbs its late rejection");
  }

  // withTimeout — aborting the signal wins the race too.
  {
    const controller = new AbortController();
    const pending = withTimeout(new Promise(() => {}), 5_000, { signal: controller.signal });
    setTimeout(() => controller.abort(), 10);
    await assert.rejects(pending, (error) => error.name === "AbortError");
    console.log("✓ withTimeout honours an abort signal before the deadline");
  }

  // mapLimit — never exceeds the limit, keeps order, and puts every worker to use.
  {
    let active = 0;
    let peak = 0;
    const delays = [30, 5, 20, 1, 10];
    const results = await mapLimit(delays, 3, async (ms, index) => {
      active += 1;
      peak = Math.max(peak, active);
      try {
        await sleep(ms);
        return { index, ms };
      } finally {
        active -= 1;
      }
    });
    assert.equal(peak, 3, `expected 3 concurrent tasks, saw ${peak}`);
    assert.deepEqual(
      results.map((result) => result.index),
      [0, 1, 2, 3, 4],
    );
    console.log("✓ mapLimit caps concurrency at 3 and preserves input order");
  }

  // mapLimit — limit 1 is strictly sequential, and an empty input is a no-op.
  {
    let active = 0;
    let peak = 0;
    await mapLimit([10, 10, 10], 1, async () => {
      active += 1;
      peak = Math.max(peak, active);
      await sleep(5);
      active -= 1;
    });
    assert.equal(peak, 1);
    assert.deepEqual(await mapLimit([], 2, () => assert.fail("never called")), []);
    await assert.rejects(() => mapLimit([1], 0, () => {}), RangeError);
    console.log("✓ mapLimit serialises at limit 1 and handles empty input");
  }

  // mapLimit — the first failure propagates and stops scheduling new work.
  {
    const boom = new Error("boom");
    let started = 0;
    await assert.rejects(
      mapLimit(
        Array.from({ length: 10 }, (_, index) => index),
        2,
        async (index) => {
          started += 1;
          if (index === 2) throw boom;
          await sleep(5);
          return index;
        },
      ),
      (error) => error === boom,
    );
    assert.ok(started < 10, `all ${started} tasks ran after the failure`);
    console.log("✓ mapLimit rethrows the first failure without running the whole list");
  }

  // mapLimit — a non-Error rejection value (even undefined) still rejects, never holes.
  {
    await assert.rejects(
      mapLimit([1, 2, 3], 2, async () => {
        throw undefined;
      }),
      (reason) => reason === undefined,
    );
    console.log("✓ mapLimit rejects even when the thrown value is undefined");
  }

  console.log("\nAll async toolkit self-checks passed.");
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) await runSelfChecks();
