// M02 — Sequential vs parallel timing comparison.
// Fetches the same JSONPlaceholder records both ways, three rounds each, and reports
// real numbers. Exits non-zero when parallel does not clearly beat sequential, so the
// checkpoint cannot pass on a noisy run without anyone noticing.

import assert from "node:assert/strict";
import { withTimeout } from "./async-toolkit.mjs";

const BASE_URL = "https://jsonplaceholder.typicode.com/todos";
const IDS = [1, 2, 3, 4, 5];
const ROUNDS = 3;

async function fetchTodo(id) {
  const response = await fetch(`${BASE_URL}/${id}`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(`GET /todos/${id} failed with status ${response.status}`);
  }
  return response.json();
}

// One request at a time: each await blocks the next iteration.
async function sequential() {
  const todos = [];
  for (const id of IDS) {
    todos.push(await fetchTodo(id));
  }
  return todos;
}

// All requests in flight together: total time is roughly the slowest request, not the sum.
function parallel() {
  return Promise.all(IDS.map((id) => fetchTodo(id)));
}

async function timed(run) {
  const started = performance.now();
  const todos = await run();
  return { ms: performance.now() - started, todos };
}

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

const ms = (value) => `${value.toFixed(0)} ms`;

async function main() {
  console.log(
    `Sequential vs parallel — ${IDS.length} JSONPlaceholder requests per round, ${ROUNDS} rounds\n`,
  );

  const warmupStarted = performance.now();
  await fetchTodo(IDS[0]);
  console.log(`warm-up request: ${ms(performance.now() - warmupStarted)} (discarded)\n`);

  const rounds = [];
  for (let round = 1; round <= ROUNDS; round += 1) {
    const sequentialRun = await timed(sequential);
    const parallelRun = await timed(parallel);

    // Both paths must return the same records, or the comparison is meaningless.
    assert.deepEqual(
      sequentialRun.todos.map((todo) => todo.id),
      IDS,
    );
    assert.deepEqual(sequentialRun.todos, parallelRun.todos);

    rounds.push({ sequential: sequentialRun.ms, parallel: parallelRun.ms });
    console.log(
      `round ${round}: sequential ${ms(sequentialRun.ms)} | parallel ${ms(parallelRun.ms)} | ` +
        `${(sequentialRun.ms / parallelRun.ms).toFixed(1)}× faster`,
    );
  }

  const sequentialMedian = median(rounds.map((round) => round.sequential));
  const parallelMedian = median(rounds.map((round) => round.parallel));
  const speedup = sequentialMedian / parallelMedian;

  console.log(
    `\nmedian: sequential ${ms(sequentialMedian)} | parallel ${ms(parallelMedian)} | ` +
      `${speedup.toFixed(1)}× faster`,
  );
  console.log(
    `Parallel saved ${(sequentialMedian - parallelMedian).toFixed(0)} ms — ` +
      `about ${((1 - parallelMedian / sequentialMedian) * 100).toFixed(0)}% of wall-clock time.`,
  );

  assert.ok(
    parallelMedian < sequentialMedian * 0.75,
    `parallel (${ms(parallelMedian)}) was not at least 25% faster than ` +
      `sequential (${ms(sequentialMedian)}); re-run before trusting the numbers`,
  );
  console.log("\nAssertion passed: parallel is meaningfully faster than sequential.");
}

try {
  await withTimeout(main(), 120_000);
} catch (error) {
  console.error(`\nTiming comparison failed: ${error.message}`);
  process.exitCode = 1;
}
