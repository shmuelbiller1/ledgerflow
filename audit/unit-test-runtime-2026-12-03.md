# Unit test runtime (D-41, D-66), 3 Dec 2026

D-41 says the unit suite "runs past CI's 15-minute limit". That is no longer true. The question these
items asked, "make the 20 slowest tests faster", turns out not to be where the time goes.

## What CI spends

From the CI run of PR #1135 (`scripts/ci-timing.mjs` on the run's jobs):

- Each unit shard (4 of them, `timeout-minutes: 25`) **ran 5.5–7.3 minutes**. The timezone and
  currency shards ran 3.4–6.4 minutes.
- Each job **waited a median of 4.8 minutes (p90 5.8)** for a runner before it started.

So for a pull request, waiting for a runner costs about as much as running the tests. One cause was
found and is fixed in PR #1138. Every docs-only push to `main` (docs go straight to main) started the
whole matrix on main, about 40 jobs. Those jobs held runners that pull requests were queued for, and
they cancelled the main run of the code merge just before them.

## What the suite spends

The full suite was run locally against Postgres (1,746 files, `npm test` globs), with a reporter that
adds up each file's top-level test durations:

| | |
|---|---|
| Wall clock | 10 m 29 s |
| CPU (user) | 30 m 12 s |
| Time inside tests, all files | 758 s (12.6 min) |
| Time inside tests, slowest 20 files | 162 s |

About 58% of the CPU goes to starting a process and transpiling with tsx, once per file: roughly
0.6 CPU-seconds per file, times 1,746 files. Making the 20 slowest files instant would save about 40 s per
CI shard. Halving the per-file start would save about twice that.

## The 20 slowest files (time inside their tests)

| # | File | Seconds | Top-level tests |
|---|---|---|---|
| 1 | `src/tests/helpers/failureHarness.ts` | 23.9 | 11 |
| 2 | `src/tests/r5-every-report-speed.test.tsx` | 15.2 | 1 |
| 3 | `src/tests/l123-step2-reports.test.ts` | 14.5 | 1 |
| 4 | `src/tests/authz-inventory.test.ts` | 13.2 | 12 |
| 5 | `src/tests/magic-entry-lines.test.tsx` | 12.6 | 1 |
| 6 | `src/tests/report-speed-all-views.test.tsx` | 9.6 | 1 |
| 7 | `src/tests/l123-step3-balances.test.tsx` | 8.8 | 2 |
| 8 | `src/tests/security-sweep.test.ts` | 8.5 | 1 |
| 9 | `src/tests/sandbox-assistant.test.ts` | 6.4 | 2 |
| 10 | `src/tests/report-speed-12m.test.tsx` | 5.9 | 1 |
| 11 | `src/tests/cmd1-developer-writes.test.ts` | 5.8 | 1 |
| 12 | `src/tests/l123-step4-open-years.test.tsx` | 5.6 | 4 |
| 13 | `src/tests/assistant-model-eval.test.ts` | 4.7 | 22 |
| 14 | `src/tests/a231-utc-dates.test.ts` | 4.4 | 4 |
| 15 | `src/tests/sandbox-review.test.ts` | 4.3 | 1 |
| 16 | `src/tests/contact-file-import-view.test.tsx` | 4.3 | 18 |
| 17 | `src/tests/sandbox-step-admission.test.ts` | 4.0 | 1 |
| 18 | `src/tests/security-sec4-sandbox-agents.test.ts` | 3.7 | 1 |
| 19 | `src/tests/bank-statement-import-ui.test.tsx` | 3.5 | 17 |
| 20 | `src/tests/quality-ratchet.test.ts` | 3.4 | 1 |

Notes on the top of the list:

- `helpers/failureHarness.ts` is shared. Its `describeSaveFailures` scenarios (11) are counted under the helper
  file, and they run once for each screen that uses them.
- The report-speed checks (`r5-every-report-speed`, `report-speed-all-views`, `report-speed-12m`)
  are budgets: they build a large ledger on purpose. They are also the ones that fail under full-suite load
  (`r5-every-report-speed` failed in this run and passes alone, as it did on 3 Dec). They should not be made smaller.
- `magic-entry-lines.test.tsx` waits for the window's real 800 ms parse delay about 14 times. Fake
  timers would remove most of its 12.6 s, but React effects with fake timers are a known source of
  flaky tests. Not done here.
- `authz-inventory`, `security-sweep`, `quality-ratchet` and `bug-patterns` read the whole source tree.
  That is what they check.

## Recommendations (in order of value)

1. **Merge PR #1138**: docs pushes stop holding runners and cancelling main runs.
2. **Measure the per-file start on the CI runner** before changing it. Options: run tests with
   `--test-isolation=none` for pure files, or precompile with esbuild once per shard instead of tsx per
   file. Both change how tests are isolated, so they need the owner's decision. Default: not done.
3. Leave the slow files above as they are. Each one is slow because of what it checks, and 40 s
   per shard is not worth weakening them.

The reporter used is reproducible: a 20-line `--test-reporter` module that groups `test:pass` and
`test:fail` events by `data.file`, summing `details.duration_ms` at `nesting === 0`.
