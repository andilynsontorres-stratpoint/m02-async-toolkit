# M02 — Async Toolkit

Reference build for Module 2: Modern JavaScript & Async/Await. Four small async utilities, each
proven by `node:assert` self-checks, plus a real sequential-vs-parallel timing comparison, a
callback-to-promises `node:fs` refactor, and an event-loop ordering demo.

Public repo: <https://github.com/andilynsontorres-stratpoint/m02-async-toolkit>

## Requirements

- Node.js 24 LTS. Run `nvm install && nvm use` (`.nvmrc` pins `24`).
- No dependencies, no `package.json`, no build step. Everything is `.mjs` and runs on the stock
  runtime.
- Network access to <https://jsonplaceholder.typicode.com> only for `fetch-timing.mjs`.

## Layout

| File | What it is |
| --- | --- |
| `async-toolkit.mjs` | `sleep`, `retry`, `withTimeout`, `mapLimit` + their self-checks |
| `fetch-timing.mjs` | Sequential vs parallel JSONPlaceholder fetches, measured |
| `fs-refactor.mjs` | Callback-style `node:fs` reader refactored to `fs/promises` |
| `event-loop-order.mjs` | Predicted-then-asserted ordering of ticks, microtasks and timers |
| `fixtures/report/` | Two `.txt` files and one `.md` file the refactor must ignore |
| `fixtures/report-errors/` | A directory named `trap.txt` to exercise the EISDIR path |

## Run

```sh
node async-toolkit.mjs
```

```
✓ sleep resolves after the requested delay and rejects bad input
✓ sleep aborts promptly when its signal fires
✓ retry returns the first success after two failures
✓ retry exhausts, keeps the cause, and actually waited between attempts
✓ retry stops on abort during backoff
✓ withTimeout passes through work that beats the deadline
✓ withTimeout rejects a slow promise and absorbs its late rejection
✓ withTimeout honours an abort signal before the deadline
✓ mapLimit caps concurrency at 3 and preserves input order
✓ mapLimit serialises at limit 1 and handles empty input
✓ mapLimit rethrows the first failure without running the whole list
✓ mapLimit rejects even when the thrown value is undefined

All async toolkit self-checks passed.
```

```sh
node fetch-timing.mjs
```

```
warm-up request: 217 ms (discarded)

round 1: sequential 328 ms | parallel 72 ms | 4.5× faster
round 2: sequential 322 ms | parallel 69 ms | 4.6× faster
round 3: sequential 320 ms | parallel 66 ms | 4.8× faster

median: sequential 322 ms | parallel 69 ms | 4.6× faster
```

```sh
node fs-refactor.mjs
node event-loop-order.mjs
```

Both print a `✓`/ordering report and exit non-zero if reality diverges from the assertions.

## Design decisions

- **Named exports only.** `import { retry } from "./async-toolkit.mjs"` keeps the API greppable and
  avoids the default-export-plus-properties pattern that makes tree-shaking and mocking murky.
- **Self-checks run only when executed directly.** The guard compares `process.argv[1]` with
  `import.meta.url` using `pathToFileURL`, which works on every Node 24 minor (unlike
  `import.meta.main`, which needs 24.2+) and keeps importing the module side-effect free.
- **`retry` uses exponential backoff with equal jitter.** Each wait is 50–100% of
  `delayMs * 2 ** attempt`, capped at 30 s. A plain `for` loop drives attempts because `forEach`
  cannot await — using it would fire every attempt simultaneously.
- **`withTimeout` cannot cancel a bare promise.** It stops *waiting* and rejects with
  `TimeoutError` (`code: "ETIMEDOUT"`); the underlying work keeps running unless you pass a
  `signal` that the operation itself respects (for example `fetch(url, { signal })`). The leftover
  promise is given a no-op catch so a late rejection is never reported as unhandled.
- **`mapLimit` is a worker pool, not chunked batches.** `min(limit, items.length)` workers pull the
  next index from a shared counter, so a slow item never stalls the other slots and results keep
  input order. The first rejection stops new work and is rethrown unchanged; a boolean `failed` flag
  records it, because `failure === undefined` would silently swallow a `throw undefined`.
- **Timing is asserted, not just printed.** The comparison fails if the parallel median is not at
  least 25% faster, so a noisy or broken run cannot masquerade as a pass.

## Event loop note

Microtasks (promise callbacks, `queueMicrotask`) drain before the next timer, and a
`setImmediate` scheduled inside a timer callback beats a nested `setTimeout(0)`. One surprise worth
knowing: **with a top-level `await`, `process.nextTick` did not run first** — the module keeps
resuming as microtasks and the tick queue drained after the `await` continuation. Inside a normal
callback the classic rule holds (tick before microtasks). `event-loop-order.mjs` asserts the phase
guarantees and prints which case occurred.

## Git workflow

Built on `feat/async-toolkit` with Conventional Commits, one commit per utility, then a pull request
merged into `main`. No direct pushes to `main`.
