# LedgerFlow CI strategy

The canonical workflow is [CI](../.github/workflows/ci.yml). CI is triggered for pull requests, pushes to `main`, and manual dispatch. The CI workflow must not substitute a hosting provider's green deployment status for successful validation.

## Required merge gates

In GitHub **Settings → Branches / Rules → Create ruleset** for `main`, require pull requests and these exact successful job names:

- `Lint, Typecheck, and Database rules`
- `Accounting & Security Test Suites (coverage gate)` (passes only when all four `Unit tests n/4` parts passed and their merged coverage meets the thresholds)
- `Production build`
- `Playwright E2E Smoke Suite` (passes only when all five browser shards passed, or the changed specs passed when the change only touched browser specs)

Also prevent bypass by automated contributors and require branches to be up to date before merging, if the repository settings allow it. Branch protection is an owner setting and is **not** changed by this PR. Until it is enabled, a red GitHub Actions run may coexist with a merged commit.

## Draft tier (owner, 9 Dec 2026)

A **draft** pull request runs the draft tier on every push; marking it **ready for review** runs the full tier
on the same commit, and every later push to a ready pull request runs the full tier again. A push to `main`
uses the separate `quick` tier: validate, the whole unit suite with its coverage gate, and the build (no
browsers, time zones or currencies). `tier=draft` is only a draft pull request.

| | Draft (draft tier) | Ready, `main`, by hand (full) |
|---|---|---|
| Lint, typecheck, database rules | yes | yes |
| Unit tests | changed area: import-reached tests, whole-code guards and tests naming a changed file (1, 2 or 4 shards) | the whole suite in four shards with the merged coverage gate |
| Production build | when a bundle input changed | when a bundle input changed |
| Browser tests | only the specs the change touched | all five shards (or the changed specs for a spec-only change) |
| Yen books (up to 3 jobs) | no | the unit tests the change reaches |
| security-cross-engine | only when its spec changed | yes |
| CodeQL, API fuzzing, SBOM | no | yes |

One run by hand is not a full run: the robot's pull request that refreshes `docs/OPEN.md`. GitHub does not start checks for it by itself, so
`open-registry-refresh.yml` starts them by hand, and until 25 Dec 2026 that meant all 27 jobs (218 to 240 runner-minutes) after every
merge, 16 times in 90 minutes, while the pull requests of nine agents waited. It now runs what its files need, as any pull request:
the documentation checks. A file that is not a document in that branch, or a comparison that fails, still runs everything.

Marking a draft ready does not cancel the draft's run of the same commit (a concurrency group of its own;
before 9 Dec it did, and the ready run then found nothing to reuse and ran everything again). The `reuse` job
waits for that run to finish (up to 35 minutes). If validate, all four unit shards and the build (when it ran)
passed, the ready run reuses validate, the unit shards and the build and the coverage gate names that run,
even if something else in the draft's run failed. For a draft-tier draft, validate and the build are still
reused when they passed, but its `(draft)` unit jobs never stand in for the full suite: the ready run always
starts all four unit shards and the coverage gate again. This is the cost of fewer unit tests on a draft:
a ready run can no longer reuse the unit result of a green draft on the same commit. The jobs the draft
skipped (yen books, browsers) do not wait for `reuse`: they start at once. A push is a new
commit, so it never reuses anything.

GitHub cannot merge a draft, so every merge has passed the full tier. `scripts/ci-change-scope.mjs`
(`applyTier`, `CI_TIER=draft`) decides; `node scripts/ci-change-scope.mjs --explain <files>` with
`CI_TIER=draft` shows the draft plan.

The draft's unit selection comes from `scripts/ci-affected-tests.mjs` (`selectDraftUnitTests`): the
import graph from the changed files plus the whole-code guards from `scripts/ready.mjs` and the tests
that name a changed file. A setup change, a deletion or an unreadable diff fails closed to the whole
suite. The shard count comes from the length of the shard list (`draft_unit_shard_count`), so the job
name and `TEST_SHARD` say `(draft) 1/1` for one shard and `1/2`, `2/2` for two; the step prints
"ran N of M files". Draft unit job names carry `(draft)` and the draft gate is named
`Accounting & Security Test Suites (draft, changed area only)` (and the browser gate
`Playwright E2E Smoke Suite (draft, changed specs only)`), so the required full gate names are missing
until the full run reports. A ready run always runs the whole unit suite and the coverage gate; a push
to main (`tier=quick`) keeps the full four unit shards and the coverage gate.

### P4.5 (OPEN-464) CI efficiency, 26 Dec 2026

Measured from the last 15 completed CI runs on `main` and 15 completed CI runs on pull requests
(26 Dec 2026): the four full unit shards took a median 14.8 min each on both `main` and pull requests,
while the six time-zone jobs took 11.1–11.2 min and the six currency jobs 11.2–11.7 min. Pull-request
runs had 9 of 15 cancelled by the next push; 33 of 56 started unit-shard jobs were cancelled. Browser
shards 1–5 took medians 13.1, 11.8, 11.8, 11.0 and 13.7 min. The unit suite was the biggest repeated
work on every draft push and every cancelled run. Draft PRs now run the changed-area unit tests; ready
PRs, main and the nightly run the full four-shard suite and coverage gate. A draft change that selects
only the whole-code guards (for example a browser-spec-only change) runs 2 shards in this repository,
saving 2 shard jobs; a broad change still reaches most of the suite and runs all 4, and setup, workflow
or dependency changes fail closed to the full suite. A draft-tier draft still reuses its passed validate
and build on a ready run, but not its unit result (see above). The measured saving per such draft push is
about 29.6 runner-minutes (two shards at the 14.8 min median); broad drafts save no unit-shard time.

Not done, because it would weaken a gate: running only a changed-area subset on ready PRs, skipping any
whole-code guard, or lowering the coverage gate, pixel threshold, timeout or shard count; no job is
deleted or marked optional. The browser shard weights were left alone because no shard exceeded the
slowest by more than 2.7 minutes and no fresh per-spec artifact data was used to rebalance them.

Why (measured 8 Dec, PR runs of CI): 72 runs, of which **38 were cancelled** by the next push to the same pull
request, 12 failed and 22 passed. Every one of them started 27 jobs, about 140 runner-minutes, on a public
repository that runs about 20 jobs at a time. Successful runs took a median of 21 minutes (11–49), most jobs
waiting about 5 minutes for a runner. The intermediate pushes were the queue.

## Yen and KWD books, and two time zones (owner, 27 Dec 2026)

| | A ready pull request | `main`, every six hours when it changed |
|---|---|---|
| Money | the tests the change reaches, on yen books | the whole suite on yen and on KWD books |
| Dates | the ordinary unit tests run on Los Angeles time | Los Angeles (with yen) and Auckland (with KWD) |

The second column is `books-and-time-zones.yml`. A failure there opens an issue, and that is fixed before new work. It also runs
by hand on any branch (Actions, "Books and time zones", "Run workflow"): do that before a risky change to money or dates is merged.
A push to `main` runs the ordinary unit tests in UTC, which is what the server uses.

Until 27 Dec every pull request ran four such sets: yen and KWD in UTC, Los Angeles and Auckland in dollars. They took 141 of about
280 machine minutes (37 full runs); now it is about 35. Of 251 failed runs between 17 and 27 Dec, 14 had passed the ordinary unit tests
and failed only there: about 3 for a currency, each of them on yen books too, and none for a date.

A failure in a run of two can come from the currency or from the time zone. To see which, repeat the test with only
`LF_TEST_CURRENCY=JPY` or only `TZ=America/Los_Angeles`.

## Merge-of-main tier (owner, 10 Dec 2026)

The owner asked: "when resolving merge conflicts the whole CI should not need to rerun." A push to a ready pull request runs the `merge` tier when all four of these hold (`changes` job, step `mergeonly`):
1. The push is a two-parent merge commit, and its first parent is the previous head (`github.event.before`).
2. Its other parent is in main.
3. Compared with the previous head, the merge touches only files main itself changed. A conflict resolution edits only those files; new work slipped into a merge commit fails this check.
4. The newest finished CI run of the previous head passed all five browser shards.

**What the merge tier runs.** Everything still tests the merged result:
- validate;
- the whole unit suite;
- the build;
- the run on yen books. It was already limited to the tests the pull request's own diff reaches.

Only the five browser shards and the cross-engine run shrink, to the browser specs the pull request changed (as in the draft tier).

**Why this is safe enough.**
- The pull request's own browser surface passed all five shards on its previous head.
- What main brought passed them in its own pull request.
- The nightly full tier on main runs everything again.

This is the same trade-off a push to main already makes.

**Fallback.** Any other push, or any error in the check (the step is `continue-on-error`), runs the full tier.

**Where it is defined and tested.**
- `scripts/ci-change-scope.mjs` `applyTier(scope, 'merge')`.
- `scripts/ci-change-scope.test.mjs` pins both the plan and the workflow wiring.

**Measured on 10 Dec, #1287.** The conflict-resolving merge changed 62 files, all of them files main had changed, so it qualifies as a merge-of-main push.

## Nightly full tier and balanced browser shards (owner, 9 Dec 2026)

**A push to main runs the quick set** (validate, the whole unit suite, the production build and its
provenance record). The pull request that was merged already passed the full tier on itself merged with
main, so a second full run on main only adds the case where another PR landed in between; the unit suite
catches most of those. Each merge used to start about 27 jobs (about 140 runner-minutes) that queued in
front of the open pull requests.

**The full tier runs on main every night at 02:17 UTC** (`schedule`) and whenever someone presses
Actions → CI → Run workflow. It has its own concurrency group, so a push to main does not cancel it. If
it fails, the `nightly_report` job opens the issue "Nightly full CI failed on main" (or comments on the
one already open) with the run and the failed jobs. **That issue is fixed before new work**: it is the
first place a browser failure from a merge shows up.

**Browser shards are balanced by measured time, not by test count.** `--shard=N/5` gave each shard the
same number of tests, but on 9 Dec (run 48359703815) they held 36.8, 26.7, 23.7, 28.9 and 18.6 minutes of
work: shard 1 took 10.5 minutes, shard 5 took 5.1, and the run waited for the slowest. Now each shard
asks Playwright for the full list of chromium spec files, and `scripts/e2e-shard-plan.mjs` gives it its
files from that list, longest first onto the lightest shard, weighted by `e2e/shard-timings.json`. On the
same measurements every shard gets 26.9 minutes of work (about 7 minutes with four workers). Every listed
file goes to exactly one shard (the five lists added up to all 1,188 tests in 169 files); a new spec with
no measurement counts as the median. Refresh the timings now and then from a full run's
`playwright-shard-N` artifacts:
`node scripts/e2e-shard-plan.mjs --update-timings test-results/playwright-results-*.json`.

**Measured and left alone:** the browser install takes 20 s per shard (42 s for three engines), mostly
system packages a cache would not skip, and the cross-engine job takes about 2 minutes including its own
45-second build; reusing the build job's output would make it wait for that job and finish later.

## What a change runs (measured 15 Nov 2026)

One script decides, and the workflow only reads its outputs: `scripts/ci-change-scope.mjs` classifies
the diff and `scripts/ci-change-scope.test.mjs` pins every case below. Ask what a real diff will start
without pushing anything:

```bash
node scripts/ci-change-scope.mjs --explain src/App.tsx docs/PLAN.md   # files, or
git diff --name-status --no-renames -z origin/main...HEAD | node scripts/ci-change-scope.mjs
```

| The change touches | Jobs that run | Jobs that report **skipped** |
|---|---|---|
| **Documentation only**: Markdown anywhere, or a non-code asset under `docs/` or `audit/` | `changes`, `docs_checks` (the unit tests that read a doc), `unit_gate`, `e2e` | `validate`, `unit` ×4, `build`, `e2e_shards` ×5, `e2e_targeted` |
| **Unit tests only** | `changes`, `validate`, `unit` ×4, `unit_gate`, `e2e` (plus `build` for the three bundle-invariant tests below) | `docs_checks`, `build`, browser jobs |
| **Browser specs only** | `changes`, `validate`, `unit` ×4, `unit_gate`, `e2e_targeted` (the changed specs), `e2e` | `docs_checks`, `build`, `e2e_shards` |
| **Screenshot baselines only** (`e2e/__screenshots__/`) | `changes`, `validate`, `unit` ×4, `unit_gate`, `e2e_shards` ×5, `e2e` | `docs_checks`, `build` |
| **Anything else**: application code, configuration, a workflow, a dependency, a migration | every job — 20 runners | — |

One exception runs through the table: the three tests that `npm run test:bundle` runs
(`stage6-footprint-optimization`, `pwa-bundle-optimization`, `server-bundle-boundary`) assert on
`dist/`, which exists only in the build job — the unit shards skip those assertions silently. A change
to one of them therefore always runs the build, and `scripts/ci-build-inputs.test.mjs` keeps
`BUNDLE_INVARIANT_TESTS` equal to the `test:bundle` command.

Three rules keep the table honest, each with a test rather than a comment:

1. **Documentation may not be read by a test we do not run.** "The tests that read a doc" was a
   shell `grep` until 15 Nov; it selected 18 files of which 11 read no document (73 of its 106 tests
   ran in files that never touch one) and it could not see `path.join('docs', ...)`. It is now
   `scripts/ci-doc-tests.mjs`: parsed string literals, so comments do not match and an assembled
   path does. 7 files, 32 tests. `scripts/ci-doc-tests.test.mjs` pins the list.
2. **A skipped build must be provably unable to change.** The `Production build` job runs when a
   bundle input changed and is skipped for docs, unit tests, specs and screenshots.
   `scripts/ci-build-inputs.test.mjs` walks the two entry graphs (`src/main.tsx`, `server.ts` —
   over 1,000 modules) and fails if any reachable module is a test, a spec or a document.
3. **A test that runs nowhere is the same defect as a change that runs no test.**
   `src/tests/test-discovery-guard.test.ts` (AUD-06) already proves the npm-script globs cover every
   test file under `src/`; `scripts/ci-build-inputs.test.mjs` adds the two halves that were missing —
   a `scripts/*.test.mjs` that no CI step names, and a test file the classifier would route as
   application code.

A **browser-spec change keeps the whole unit suite**, and that is not conservatism for its own sake:
`src/tests/browser-wait-guard.test.ts` reads every `e2e/*.spec.ts`, so a spec can fail a unit test.
Only the bundle build is skipped for a spec change. Pushes to `main` that change code, and manual
runs, always run everything.

**A push to `main` that changes only documentation starts no CI run** (3 Dec). Docs go straight to
`main` (owner, 23 Nov), and each such push used to start the whole matrix there. That run held runners
the open pull requests were queued for, and it cancelled the `main` run of the code merge just before
it (one CI group per ref), so that merge was never checked on `main`. `ci.yml`, `codeql.yml` and
`api-fuzz.yml` now carry a push `paths-ignore` naming exactly the files `isDocumentationPath` calls
documentation. `docs-main.yml` runs the tests that read a doc for those pushes on one runner.
`security-sbom.yml` (the secret scan) still runs on every push. `scripts/ci-change-scope.test.mjs`
keeps the four lists equal and checks them against the classifier.

What these details are worth, measured in this repository: a documentation-only change went from
20 runners to 4, and the docs runner from 18 files / 106 tests / 15.5 s to 7 files / 32 tests / 7.0 s
(sandbox, two cores — the CI runner is faster; the ratio is the point). The full audit, including
what is still expensive and why it was left alone, is
[`audit/ci-test-routing-2026-11-15.md`](../audit/ci-test-routing-2026-11-15.md).

## Why the suite runs in parts (22 Oct)

The strategy audit of 22 Oct (`audit/STRATEGY_AND_SPEED_AUDIT_2026-10-22.md`) measured the gate at **16.2 min**, of which
**14.0 min** was one step: the unit suite with coverage, run whole on one machine; the browser shards were 12.2 and 8.8 min.
Since 22 Oct:

- the unit suite runs as **four parts** (`node --test --test-shard=n/4`, `npm run test:shard:cov`), each writing its
  coverage as lcov; `scripts/coverage-merge.mjs` merges them (covered in any part = covered) and applies the same
  thresholds as `test:cov`, counting lines as Node does (checked: one run and the merged parts give the same
  percentages). Measured 22 Oct on the full suite (3,889 tests, the same in one run and in the four parts): one run
  81.66% lines / 79.19% branches / 82.60% functions; four parts merged 81.70 / **77.32** / 82.60. Branches come out
  about 2 points *lower* when merged (a block a part never entered is listed only where it was, and Node numbers
  blocks per run, so the merge matches them by line), so the gate is slightly stricter than one run, never laxer.
  `scripts/coverage-merge.test.mjs` keeps the two sets of thresholds equal;
- each currency runs in **three parts** (two until 26 Oct, when one part alone took 8 min and set the wait);
- the browser tests run in **five shards** (two before 22 Oct; four, then five on 24 Oct when shard 1 alone took 9 min against 5–6 for the others: Playwright splits by test count, not time). Playwright stays at `workers: 1` inside a shard: the tests
  in a shard share one dev server and one database, so more workers there would be a real isolation change, not a
  speed-up for free.

Locally nothing changes: `npm test` and `npm run test:cov` still run the whole suite.

## What each gate demonstrates

- Validation: lockfile consistency, TypeScript, ESLint, database migration application on clean PostgreSQL, row-level access rules, dependency audit. The unit suite and its coverage thresholds are the coverage-gate check above.
- Production build: the Vite client and bundled Express entrypoint can be built and produced as nonempty artifacts.
- Every six hours: the unit suite passes under both a far-ahead and far-behind local time zone.
- Playwright: UI workflows and visual comparisons on Linux Chromium against seeded guest data. These run on the dev server and **do not** establish that a Vercel deployment or live Supabase migration works.

Do not interpret green as a certification of all monetary or data-integrity behavior. Some routes and product features require additional integration and release tests.

## Visual changes

When CI reports screenshot mismatches, inspect the failed browser shard's diagnostics. Determine whether it is a real layout defect or an intentional change. Fix defects, **or** manually run **Refresh visual baselines** with an appropriate test-name filter. The selected cases are captured and compared again with pinned Linux Chromium. Candidate images are uploaded as `candidate-visual-baselines` and pushed to a review branch. When dispatching from an Arena branch, `publish_to_source_branch` can return them to that same branch without an artifact download; it never targets `main` or force-pushes. Review the actual candidates before asking for a merge. Do not increase pixel thresholds or make visual comparisons optional to accept a mismatch.

On an unsuccessful selected browser run, the rollup also decodes the available Playwright blobs to name specs with no terminal result. This is a diagnostic, not another gate. A failed assertion is a recorded result; a skipped or unreported test is not automatically a hang. If an upload is missing, inspect the shard's live reporter and logs rather than treating the artifact as complete evidence. Failures in the source and CI utility tests are annotated just like unit-shard failures; the original nonzero exit code still fails the validation job.

## Further release checks to add

1. Against a staging deployment, verify the production bundle starts, account access controls, server endpoints and document persistence.
2. Check migration history against staging/production using a read-only deployment check; do not use the clean-database test to assume production has applied a migration.
3. Add dedicated payment replay, multi-workspace isolation, document posting and period-close invariants against PostgreSQL.
4. Remove conditional `if (visible)` browser assertions in feature-critical flows and introduce stable screen selectors. The current lifecycle suite still has legacy navigation coverage requiring follow-up.
5. Ratchet coverage thresholds based on observed CI results. (The suppression metric was renamed `suppressionCount` on 22 Oct; the actual ESLint warning count is the `--max-warnings` ceiling below.)

## Automatic, downward-only ESLint warning ceiling

The existing package.json `lint:eslint` command is `eslint . --max-warnings 2`. (This line said 212 until
15 Nov 2026, when `eslint .` was measured at exactly two warnings, both `no-explicit-any` in
`src/server/auth/supabaseAuth.ts` and `src/server/db/pg/values.ts`. 212 was stale by an order of
magnitude, which made the ceiling look generous when it is effectively enforced.) This is a historical
quality ratchet, not an arbitrary tolerance. Never increase the budget to pass CI.

- Run `node scripts/eslint-warning-ratchet.mjs` to measure **actual ESLint diagnostics** and report possible improvement; it fails on regressions.
- Run `node scripts/eslint-warning-ratchet.mjs --update` to lower `package.json`'s maximum to the current actual warning count. It never raises the maximum.
- The `ESLint warning ratchet` workflow runs after **successful CI on main** (or manually from main) and proposes an improvement as a PR; protected main is never changed automatically. The workflow dispatches normal CI for the bot-created PR.
- GitHub **Settings → Actions → General → Allow GitHub Actions to create and approve pull requests** must be enabled to let the workflow open PRs using `GITHUB_TOKEN`. If unavailable, use the update script locally and open an ordinary PR.
- `quality-baseline.json`'s `suppressionCount` field (called `eslintWarnings` before 22 Oct) counts lint/TS suppression directives; it is separate from the **actual ESLint warnings** measured here. Do not conflate those values.
