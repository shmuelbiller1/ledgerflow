# Load test (C-20)

Measured 2026-10-07 on the local test database (PostgreSQL 16, no network), one workspace with 200,000 entries (two lines each) and 25 accounts. Run it again with `LF_TEST_DATABASE_URL=… npx tsx scripts/load-test.ts 200000 --write`.

| What | Result |
| --- | --- |
| Seeding 200,000 entries (one SQL statement) | 11.9 s |
| The app's query for the newest 20,000 entries, 1,000 a request, one after another | 20 requests, 689 ms in the database (first page 9.2 ms, last 54.7 ms) |
| The same, four requests at a time | 417 ms in the database |
| Size of those 20,000 rows | 6.2 MB of JSON before compression |
| Reading them in the browser (JSON parse) | 59 ms |
| Every account's balance from them (as the reports do) | 23.7 ms |
| All Data Health checks on them | 95.2 ms |
| Every account's balance over all 200,000 entries, worked out by the database | 270 ms |

What it means:

- Over the internet each request also waits for the round trip (about 50–150 ms to the hosted database). One after another, 20 requests add 20 round trips; four at a time, about 5. The app now asks four at a time.
- Later pages cost more in the database than the first (each skips the rows before it); at 20,000 rows that stays small.
- The browser holds at most 20,000 entries, newest first, and says so when there are more. Working every balance out in the database from all 200,000 entries took 0.3 s in this run (a first run on a cold database takes several times longer; the lines sit inside each entry's JSON). Reports over a workspace this size should get their balances from the database instead of holding every entry in the browser (L-123).

# Tax screens on 50,000 invoice lines (D-37)

Measured 2026-12-04 in the browser test environment (Node 22, jsdom, 2 CPUs), three runs of `npx tsx --test src/tests/d37-tax-load.test.tsx`. One Israeli workspace with two VAT registrations (Tel Aviv on the books, Eilat on the `world:eilat` label) and 10,000 March invoices of 5 lines each: 50,000 lines of ₪200.00. 5,000 invoices go to Haifa at 18%, 2,500 into Eilat (zero rate) and 2,500 are by the Eilat dealer in Eilat (exempt).

| What | Budget (`perf/budgets.json` → `tax`) | Result (three runs) |
| --- | --- | --- |
| Each line's tax worked out, as the invoice form does (`resolveLineTax`), and the invoice totals saved from it | 1,000 ms for the 50,000 lines | 379–448 ms (about 8 µs a line) |
| The VAT return for both registrations, as the VAT report screen does (`israelVatReturn`) | 250 ms | 25–36 ms |
| The VAT report screen opening on those 10,000 invoices (first render, figures on screen) | 1,000 ms | 58–74 ms |

The test also checks the answers, worked out by hand: Tel Aviv's taxable sales ₪5,000,000.00, output VAT ₪900,000.00, zero-rated sales ₪2,500,000.00 and ₪900,000.00 to pay; Eilat's exempt sales ₪2,500,000.00. A slow run fails the test. On a CI runner the limit is three times the budget, as for the report screens (R-5).

What it means:

- Line tax is the slowest part, and that is because there are 50,000 lines in one go. The invoice form resolves a few lines at a time, so this is the cost of re-checking a whole year's invoices, not of typing one.
- The return and the screen stay well under the 1 s report budget at this size.

# Bundle size per route (D-62)

`npm run bundle:routes` (after `LF_ROUTE_MANIFEST=1 npx vite build`) lists, for each of the 234 lazy screens in `src/config/registry.tsx`, what opening it first downloads on top of the first load: its own chunk, plus every chunk and stylesheet it imports statically that the first load did not already bring (gzip). A chunk shared by several screens counts for each, because each alone would download it. CI's build job writes the largest 30 to its job summary on every run.

Measured 2026-12-07 (AI #5, batch 5), before and after the D-62 split, same `main` (first load 322.2 KB both times, as `check-perf-budgets` reports). The largest after the split (`TaxLiabilityView`, the same screen as `tax-liability`, left out), and month-end close for comparison:

| Route (tab) | Before (gzip KB) | After (gzip KB) | Its own chunk (gzip KB) |
| --- | ---: | ---: | ---: |
| `intelligence` | 665.5 | 491.7 | 16.3 |
| `PNLView` | 471.9 | 473.7 | 11.5 |
| `BalanceSheetReportView` | 461.1 | 463.0 | 12.0 |
| `SalesTaxByPlaceReportView` | 442.6 | 444.4 | 4.5 |
| `tax-liability` | 437.7 | 439.5 | 4.7 |
| `sales` | 611.1 | 433.3 | 32.4 |
| `reports` | 397.0 | 398.9 | 17.2 |
| `purchases` | 572.1 | 394.3 | 25.1 |
| `projects` | 389.5 | 391.0 | 13.4 |
| `month-end-close` | 421.8 | 248.0 | 20.2 |

What changed and why:

- A screen's own code is small (5–50 KB). Most of what it downloads is shared. The old `screenTranslations` chunk (185 KB) was really the Reports strings (every report's English and Hebrew), and one static import chain brought it to nearly every screen: the page frame's "Edit details" button (`RecordDetailsLauncher`) and tax notice, and the table controls and tax-code suggestions that Sales and Purchases use.
- **The split (D-62):** each main screen's strings are now their own small table (`screenTranslations.ts`, 7.8 KB). The Reports strings (`reportTranslations.ts`, 176 KB) come only with the screens that use them. The 79 report strings that widgets outside Reports show (the tax notice, table controls, tax-code suggestions, the chart frame and the forensic auditor) are in `reportTranslationsShared.ts` (2.5 KB), read through `useSharedReportText`. `src/tests/report-strings-split.test.ts` checks that the page frame, the dashboard, Insights, Sales, Purchases and Banking do not pull in the full table, and that every key a shared widget shows is in the shared table in both languages.
- **Result:** the three largest (`intelligence`, `sales`, `purchases`) and 11 more screens download 174–190 KB less each: reconciliation −189.5, sales −177.8, purchases −177.8, banking −177.6, intelligence −173.8, dashboard −173.8, and estimates, inventory, purchase orders, month-end close, audit checks, the tool sandbox and two Settings sections. The 147 report and chart screens that still need the full table download 1.6–1.9 KB more each (the shared strings are a separate file now). Total JS is 6.4 KB larger (3283.8 → 3290.2 of 3300): ~170 chunks each import one more small file.
- `pageLabels` (84.4 KB) still comes with 92 screens and Recharts (`vendor-viz`, 121.3 KB) with the chart screens. The report screens at the top are mostly the Reports strings plus charts; splitting the Reports table per report would be the next step.

# Startup time and first-screen bundle split (F-11)

Measured 2026-12-04 on `npm run build` + `node scripts/check-perf-budgets.mjs` (`src/tests/f11-startup-bundle-split.test.ts`). Every registered screen in `src/config/registry.tsx` (`234` lazy views) and heavy overlays in `src/core/layout/RootLayout.tsx` (`CommandPalette`, `ShortcutOverlay`, `FloatingAssistant`, `DiagnosticConsole`) are split out of the initial startup graph via `React.lazy` / `createRetryableLazy`.

| Bundle metric | Budget (`perf/budgets.json`) | Measured (`dist/`, gzip KB) | Share of total JS |
| --- | ---: | ---: | ---: |
| First-load JS (`dist/index.html` entry graph) | 360.0 KB | 322.0 KB | 9.9% |
| Total JS across all lazy screen & vendor chunks | 3,300.0 KB | 3,260.7 KB | 100.0% |
| Deferred per-screen & heavy-vendor JS (`exceljs`, `recharts`, 234 views) | — | 2,938.7 KB | 90.1% |
| First-load CSS (`index.css`) | 60.0 KB | 35.7 KB | — |
| Largest single lazy chunk (`exceljs.min.js`, loaded on `.xlsx` import/export only) | 300.0 KB | 263.6 KB | — |
| `RootLayout` shell chunk / `Dashboard` first-screen chunk | — | 30.6 KB / 36.5 KB | — |

What it means:

- **90.1% of application and library JavaScript stays off the startup path**: opening the app downloads `322.0 KB` of gzipped JS + `35.7 KB` CSS, and `src/tests/f11-startup-bundle-split.test.ts` guards `src/config/registry.tsx`, `src/main.tsx`, `src/App.tsx`, and `src/core/layout/RootLayout.tsx` against eager static screen or heavy-library (`recharts`, `exceljs`, `pdf-lib`) imports.

# Slow-screen finder across registered views (F-6)

Complementing the D-60 advisory speed report (`e2e/screen-speed.spec.ts`), `e2e/f6-slow-screen-finder.spec.ts` opens each of the 20 core registered views in `perf/budgets.json` (`budgets.screens`) on a warmed browser context, records in-page `performance.now()` first-heading layout time via `MutationObserver`, attaches a sorted JSON speed report (`slow-screen-finder-report.json`), and **fails CI** if any registered screen exceeds the hard regression ceiling (`5×` its `firstRenderMs` budget on shared CI runners / `3×` locally).

# Memory and listener leak checks across 50 navigations and long Dashboard sessions (F-12 & F-31)

Verified in both deterministic unit tests (`src/tests/f12-f31-listener-and-dashboard-leak.test.tsx`) and Chromium CDP browser profiling (`e2e/f12-f31-memory-leak-check.spec.ts`):

- **F-12 (50 screen navigations):** Cycling 50 sequential screen transitions verifies zero leaked `setInterval` timers, bounded `window` / `document` event listeners, and bounded post-GC `JSHeapUsedSize` (`<= 45 MB` delta after chunk warm-up via `HeapProfiler.collectGarbage`).
- **F-31 (long Dashboard session):** Running 40 live ledger/visibility/focus refresh cycles on `Dashboard` verifies bounded DOM node count, zero leaked intervals or listeners during the session, and `getActiveSnapshotListenerCounts()` returning `0` retained `localListeners` and `0` `fullReloadListeners` on unmount (`<= 20 MB` post-GC heap delta in Chromium).

# 200-line PDF and print view stability (F-18)

Measured 2026-12-04 in Node 22 (`npx tsx --test src/tests/f18-print-200-lines-stability.test.tsx`), rendering 200 line items across every server document PDF type (`generateDocumentPdf`) and 200 posted balanced ledger entries across the four primary print/report views (`GeneralLedgerView`, `ProfitAndLossView`, `BalanceSheetView`, `TrialBalanceView`) against a hard `< 3,000 ms` budget.

| View / PDF generator (200 lines / 200 posted entries) | Hard budget | Measured time |
| --- | ---: | ---: |
| `generateDocumentPdf('invoice')` (multi-page `%PDF-`) | 3,000 ms | ~480–580 ms |
| `generateDocumentPdf('estimate')` | 3,000 ms | ~450–510 ms |
| `generateDocumentPdf('creditNote')` | 3,000 ms | ~430–470 ms |
| `generateDocumentPdf('purchaseOrder')` | 3,000 ms | ~440–480 ms |
| `generateDocumentPdf('statement')` | 3,000 ms | ~420–460 ms |
| `generateDocumentPdf('payment')` | 3,000 ms | ~420–470 ms |
| `generateDocumentPdf('bill')` | 3,000 ms | ~450–500 ms |
| `generateDocumentPdf('vendorCredit')` | 3,000 ms | ~430–470 ms |
| `GeneralLedgerView`, `ProfitAndLossView`, `BalanceSheetView`, `TrialBalanceView` (each) | 3,000 ms | ~50–90 ms |


# Owner-approved performance budget policy (10 Dec 2026)

PR #1334 adds bilingual release notes. Main e47d3599 (CI run 48688234662) measured 3307.7 KiB total JS; #1334 (48688261393) measured 3313.9 KiB. Both HTML-referenced startup measurements were 320.6 KiB; largest chunk 229.9 and CSS 36.6. The 3310 KiB total cap blocked 6.2 KiB of legitimate growth without evidence of startup regression. These historical startup figures use the old HTML-only measurement, not the new static closure.

- Strict: 360 KiB compressed startup static import/CSS closure; 300 KiB largest JS chunk; 60 KiB all CSS. CI requires Vite's manifest; local builds without it explicitly report HTML-only figures. Static closure is not a stopwatch or all runtime dynamic requests.
- Advisory: total JS target 4096 KiB (all lazy routes included). Any excess is reported; a rise of at least 200 KiB against a successful exact-base main artifact emits an additional review warning. Review warnings are not automatic merge blocks. Main publishes measurements for reuse, no second base build per PR. If the exact base was not built, predates this policy, or its artifact expired, comparison is unavailable; strict absolute checks still run. Do not fabricate a baseline.
- Internal artifact safety ceilings: standalone source 6,000,000 B (raised by the owner from 5,500,000 B, 24 Dec); minified API 10,000,000 B; filtered deployment context 40 MiB (raised by the owner from 30 MiB, 25 Dec: Spanish adds about 2.6 MB of words, and packing the words into one binary file would make every pull request that changes a word conflict). Report sizes in the existing tests. These are internal ceilings, not provider quotas. All forbidden-module, package, isolation, .vercelignore, offline shell, latency, security and accounting checks remain strict and unchanged.
- Continue per-route size reports and actual latency tests. A warning about unexpected growth calls for dependency and lazy-loading review, not cosmetic removal of useful content. Do not repeatedly raise caps within unrelated feature PRs.

# CR10: initial 2,000-unit report probe (2026-12-17)

This is an initial measurement, **not** the full CR10 capacity study or a production capacity limit. A disposable local PostgreSQL 17.7 database with all test migrations, Node 22.22.3, Linux x86-64, two visible CPUs, and no remote network was used. `perf/cr10-report-benchmark.ts` creates a uniquely named workspace with 2,000 rental-unit projects and 24,000 balanced journal entries (one $100 entry per unit per month, two lines per entry). It calls the actual P&L HTTP route, clears the report cache before each simultaneous burst, checks $2.4m income/net income and cleans up. The route is mounted with a test identity rather than the production auth stack. Run against a **disposable loopback** database prepared with `npm run db:test-setup`; the exact command is in the script.

| Simultaneous cold-cache requests | Total wall time | Individual request times |
| ---: | ---: | --- |
| 1 | 1,901 ms | 1,901 ms |
| 4 | 3,891 ms | 3,804–3,890 ms |
| 8 | 7,689 ms | 7,380–7,687 ms |

One burst per level is insufficient for percentiles or a throughput SLO. Repeated paginated transaction reads exceeded 500 ms under contention. This suggests measuring query shape, caching/coalescing, and bounded concurrency before choosing a queue; it does **not** establish a safe limit or justify silently truncating a report. The fixture has a single dimension axis, two accounts, and no self-balancing, tax, close, write/import or mixed-workspace workload. It has no hosted provider tier, Vercel, remote latency, realtime fan-out, per-process CPU/RAM, DB connections/WAL/egress, cost, query plans, error-rate distribution, 10–500-user staged runs, or equivalent non-rental fixtures. Those and the issue's 100/1,000/10,000-value and 10k/100k/1m-line matrix remain to be measured before a queue/backpressure decision.

### CR10 follow-up: fixed journal volume, varying unit count

On the same disposable PostgreSQL 17.7 / Node 22 / two-visible-CPU setup, the script now accepts bounded positional inputs (`100 10000`, `1000 10000`, `10000 10000`): unit-project count, then journal-entry count. Each book had 10,000 $100 balanced entries (20,000 lines), two accounts, one property axis, and a correct $1m P&L. Entries are distributed round-robin over 12 months and unit IDs. The 100/1,000/10,000 project rows are fixture metadata; the unfiltered P&L primarily reads the same 10,000 journals, **not** a 100/1,000/10,000-column pivot. The earlier 2,000-unit measurement used the then-current fixture with twelve entries per unit in month-sized blocks; this parameterized version distributes months round-robin, so it is not an identical repeated run.

| Unit projects | Entries / lines | Cold-cache 1 request | Cold-cache 4-request wall | Cold-cache 8-request wall |
| ---: | ---: | ---: | ---: | ---: |
| 100 | 10,000 / 20,000 | 374 ms | 713 ms | 1,469 ms |
| 1,000 | 10,000 / 20,000 | 331 ms | 731 ms | 1,343 ms |
| 10,000 | 10,000 / 20,000 | 319 ms | 662 ms | 1,307 ms |

These single bursts are not percentiles and do not measure dimension-pivot complexity. They show neither a production user ceiling nor cost. The script deliberately refuses more than 10,000 unit projects or 50,000 entries on this small local host; the 1m-line and 50/100/500-user stages, equivalent industry-neutral books, remote hosted environment and resource telemetry still require an appropriately isolated larger test environment and explicit stop criteria.


### CR10 follow-up: 100,000 journal lines

On the same local host, `perf/cr10-report-benchmark.ts 2000 50000 4` created 2,000 unit projects and 50,000 balanced entries (100,000 journal lines, $5m income). One cold-cache P&L request took **5,635 ms**; four concurrent cold requests completed in **10,979 ms** wall time (individual 10,834–10,978 ms), with exact result assertions and zero errors in this single burst. Seed insert took 19.4 s and cleanup's transaction deletion 1.8 s. The run intentionally stopped at four concurrent requests on the 4 GB host. These are local single-run timings, not p95/p99 or hosted capacity. They strengthen the case for examining the report's paginated query path and coalescing/bounded concurrency, but do not by themselves select a queue or justify a financial-result truncation.

`CR10_EXPLAIN=1` prints a representative first-page plan before the timed burst. A 2,000-project / 10,000-entry run on this disposable local database used `transactions_ws_idx` to scan 10,000 workspace rows, filtered the JSON date, then used a top-N sort for the first 1,000: 26.9 ms execution, 1,014 shared-buffer hits and no shared reads in that run. The planner estimated one row while 10,000 were scanned; statistics on this freshly seeded disposable database may be unrepresentative. This is **one page**, not the complete P&L query plan, and warming it alters the subsequent timing (343 ms for one request). Capture plans and resource telemetry on representative hosted data before choosing an index or queue.

With `2000 10000 10`, a single 10-request cold-cache burst on this same host took **1,713 ms** wall time (individual requests 1,531–1,712 ms), with all ten correct and no errors. This is ten simultaneous requests by the same test identity, **not** ten realistic active users, a mixed-workspace workload, or a percentile/throughput measurement. Larger concurrency was not attempted on this 4 GB test host.

### CR10 follow-up: repeated small, differently named dimensions

On the same disposable local PostgreSQL 17.7 / Node 22 environment, `CR10_RUNS=20 CR10_AXIS=<axis> ... npx tsx perf/cr10-report-benchmark.ts 100 1000 1` ran 20 sequential, application-report-cache-invalidated P&L requests per freshly seeded workspace. Each fixture had 100 project records and 1,000 identical $100 balanced entries, with only the transaction coordinate key changed; every response was checked for $100,000 income and net income. The 20-observation nearest-rank p50/p95/p99 in milliseconds were: property **15/57/61**, facility **15/46/47**, department **13/42/44**, custom **15/36/57**. All 80 requests returned correct results.

These are tiny, sequential samples, with only 20 observations per group (p99 is simply the maximum); cache invalidation does not flush PostgreSQL or OS caches and the first requests include runtime warm-up. Execution order and synthetic project metadata were not randomized, and the P&L request is not grouped or filtered by that axis. Thus this checks identical unfiltered totals, **not** dimension-pivot performance, industry capacity equivalence, production percentiles, or a concurrency limit. Full staged CR10 measurements and hosted cost/telemetry are still required.

### CR10 follow-up: three local bursts at up to ten requests

With the same local, disposable setup, `CR10_RUNS=3 CR10_AXIS=custom ... npx tsx perf/cr10-report-benchmark.ts 1000 10000 10` used 1,000 project records and 10,000 balanced entries (20,000 lines), with the report cache invalidated between bursts and exact $1m income/net income checked on every response. Sequential bursts at concurrency 1/4/8/10 had wall times of **293/276/277**, **728/732/650**, **1,406/1,178/1,331**, and **1,577/1,616/1,525 ms**, respectively. For 8 and 10 concurrent requests, the 24 and 30 individual observations give nearest-rank p50/p95/p99 of **1,276/1,404/1,405 ms** and **1,502/1,585/1,615 ms**. All 69 requests returned the expected totals.

Only three bursts per concurrency were run, request latencies within a burst are correlated, and p99 is the maximum of a very small sample. This local synthetic P&L is not a production load test, dimension pivot, user-capacity limit or adequate evidence for a queue. Only the app report cache was cleared, not database/OS caches. Staged mixed-workload tests and provider resource/cost telemetry remain outstanding.

### CR10 follow-up: populated profit-by-label columns

The same local harness now also calls the real `/by-label` report (`CR10_REPORT=label`), not just unfiltered P&L. It puts one populated coordinate on each balanced entry, verifies the axis ID, **every unique column's independently calculated income and net income**, their sums, and the $1m overall result. At 10,000 entries / 20,000 lines, custom-axis runs with **100 values** took **354/302/266 ms**, **1,000 values** took **419/363/330 ms**, and **10,000 values** took **643 ms** (one request). For 1,000 populated values, three single-request runs under different synthetic coordinate keys were property **387/344/285 ms**, facility **455/322/291 ms**, department **387/317/290 ms**, custom **419/363/330 ms**. A separate custom 1,000-value run at four concurrent requests took **913/740/734 ms** wall for three bursts; each column and total was checked. These fixtures have one flat axis and no self-balancing, hierarchy, complex splits or mixed workspaces. They do not establish equal industry workloads, hosted percentiles or user capacity. The 10,000-column test was deliberately limited to one request; no truncation was accepted.

A larger **one-request** custom-axis pivot with 1,000 values and 50,000 entries / 100,000 lines returned in **4,884 ms**, with every column and the $5m total checked. This is one local observation, not a percentile. Pivot safety bounds permit this larger fixture only at concurrency one.

The harness also records Node-process CPU and resident-memory **snapshots** around each burst, excluding the PostgreSQL server process. For a subsequent 1,000-value / 10,000-entry custom pivot, three single-request bursts took **388/293/278 ms** wall and **291/168/112 ms user CPU** (14/17/18 ms system CPU); RSS snapshots before→after were **160,272,384→177,639,424**, **177,639,424→185,839,616**, **185,839,616→195,710,976 bytes**. Three four-request bursts took **811/705/643 ms** wall and **642/499/386 ms user CPU** (54/25/29 ms system), with RSS snapshots **195,710,976→223,657,984**, **223,657,984→228,253,696**, **228,253,696→249,675,776 bytes**. These snapshots are not peak RSS, not per-request allocations, and not hosted Vercel/DB CPU or RAM; garbage collection, cache warmth and measurement order affect them. No extrapolation to production tiers or 50–500 users is justified.

### CR10 follow-up: trial-balance read

`CR10_REPORT=trial` exercises the existing trial-balance HTTP route with the same synthetic balanced entries and an as-of date; it is a read, **not** a period-close or tax benchmark. At 1,000 coordinate values and 10,000 entries, three sequential single-request bursts took **176/126/117 ms**; three four-request bursts took **430/400/369 ms** wall. On a separate 50,000-entry / 100,000-line run, one request took **680 ms**, used **534 ms Node user / 101 ms Node system CPU**, and had Node RSS snapshots **126,373,888→261,005,312 bytes**. The latter checked both account-level gross figures, $5m debit and $5m credit, balanced status and no orphans. The fixture may use the existing server snapshot/fast path, so its timing is not directly comparable with the P&L or pivot scan, and does not establish production performance. Node RSS is not peak memory and excludes PostgreSQL.

### CR10 local multi-axis follow-up (17 Dec 2026)

The local-only `perf/cr10-report-benchmark.ts` supports `CR10_AXIS_COUNT=1|2|4`. For four axes, each balanced line has a primary custom value plus auxiliary keys with 10, 20 and 40 values, selected by correlated modular patterns. With 1,000 primary values this creates **1,000 actual coordinate combinations**, not 1,000×10×20×40 records. A 1,000-value/10,000-entry (20,000-line) four-axis run verified the primary pivot and all three auxiliary pivots, each column and aggregate, at one request at a time. Three cold application-cache primary requests took **375/343/314 ms** on disposable local PostgreSQL 17.7 and Node v22; the auxiliary verification reads preceded these timings and may warm database/OS caches. Node RSS snapshots rose from 192,544,768 to 196,259,840 bytes across the three measured requests, not peak RSS. An earlier one-axis run on the same nominal data shape took 397/316/280 ms but was a separate fixture/process with different cache state, so the samples do not establish causal overhead or a workload limit. The harness validates the first entry's two line coordinates and exercises every auxiliary pivot, but does not prove arbitrary hierarchies, self-balancing, mixed workspaces, staged concurrency, real usage or hosted costs. Setup/cleanup were outside timed requests; local cleanup in two earlier runs took roughly 24–28 seconds and is not report latency. No truncation, quota or launch-capacity conclusion follows.

### CR10 local non-AI posting follow-up (17 Dec 2026)

`perf/cr10-posting-benchmark.ts` exercises the actual `/api/v1/transactions/bulk` → `journal.bulk` command and PostgreSQL on a disposable local database; the synthetic HTTP user is injected, so it is **not** an authentication or deployed-service benchmark. One local Node v22/PostgreSQL 17.7 run posted 8 separate balanced batches of 20 entries (160 entries/320 lines per level):

| Concurrency | Request observations, ms | Wall ms | Entries/s |
|---|---|---:|---:|
| 1 | 119, 69, 55, 52, 48, 49, 49, 51 | 493 | 324.5 |
| 4 | 87, 140, 193, 234, 85, 141, 200, 307 | 542 | 295.0 |

Each level checked persisted line count, zero net and $16,000 of equal debits and credits; afterwards a retry was verified not to duplicate entries, and a two-entry batch containing an unbalanced entry was refused with neither entry saved. Outbox tasks were awaited and synthetic workspace rows cleaned. The sequential levels are not independent trials, the four-request bursts are small and eight samples cannot support useful p95/p99. RSS snapshots and Node-only CPU are emitted by the script, not peak/DB resources; synthetic data, local caches, provider tier, network, mixed workspaces, large imports, tax/close and hosted concurrency remain unmeasured. This is not a capacity limit or throughput promise.

### CR10 local import follow-up (17 Dec 2026)

`perf/cr10-import-benchmark.ts` uses the actual workspace customer-record import route, command and database, with an injected synthetic user; it does not measure identity verification or hosted overhead. In one local Node v22/PostgreSQL 17.7 run, 8 batches of 20 distinct customers produced 160 verified new records per level:

| Concurrency | Request observations, ms | Wall ms | Rows/s |
|---|---|---:|---:|
| 1 | 79, 16, 18, 18, 19, 19, 19, 17 | 204 | 783.3 |
| 4 | 42, 91, 147, 224, 38, 78, 125, 154 | 380 | 421.1 |

Counts and unique names were checked after each level, a replay did not duplicate records, and a batch containing a missing name saved neither row. Outbox work was awaited and the fixture removed. These are sequential tiny runs in a single workspace: the second level starts with the first level's 160 customers, and the import checks existing contacts, so the numbers are not an apples-to-apples concurrency comparison. Eight observations are too few for p95/p99. This does not measure transaction imports, large files, mixed books, production authentication, hosted costs or safe service capacity.

### CR10 concurrent synthetic books (17 Dec 2026)

Four independent local benchmark processes were started together against the same disposable PostgreSQL 17.7 instance, each creating its own synthetic workspace with 1,000 values and 10,000 entries (20,000 balanced lines), and performing one `/by-label` report. Their coordinate keys were property, facility, department and custom. Each response checked every column and its $1m aggregate; all four passed, with measured request times **931, 922, 847 and 886 ms**, respectively. Synthetic setup ran concurrently; the workers were not synchronized at a report-only barrier, and fixture cleanup could overlap the other requests. Seed inserts took approximately 8–9 seconds and concurrent fixture deletions approximately 47 seconds each; these are test setup/teardown observations, **not report latency or production deletion benchmarks**. One observation per book cannot support percentiles, fair-scheduling conclusions or comparisons between industries. This is shared-local-database contention, not a realistic staged mixed workload, representative user count, hierarchical or self-balancing workload, hosted resource/cost measurement, or a basis for new limits.

### CR10 locally synchronized mixed workload (17 Dec 2026)

The three CR10 harnesses now optionally use `CR10_BARRIER_DIR` (a **fresh, private, empty local directory** per run) to start their measured work after all synthetic fixtures are ready. One local run on Node v22 / disposable PostgreSQL 17.7 used separate workspaces and processes: a 1,000-value/10,000-entry profit-by-label read, eight 20-entry `journal.bulk` batches, and eight 20-customer import batches. The first report took **651 ms** and verified all columns and its $1m total. The first serial posting level took **1,227 ms** wall for 160 entries; the first serial import level took **352 ms** wall for 160 rows. Subsequent concurrency-four levels took **501 ms** posting and **1,074 ms** importing; because work durations differ, the report did not overlap the whole later levels and import already had 160 extra existing customers. The posting and import fixtures also checked replay deduplication and rejection atomicity. See the scripts for per-request and Node-process CPU/RSS output.

This was one synthetic synchronized start, not synchronized completion or steady-state load. It uses injected HTTP users and local database/OS caches, with no hosted networking, provider tier/cost, DB CPU/memory/WAL, realtime fan-out, tax or close workload. The fixture/report cache is not the production workload mix, Node memory figures are snapshots rather than peaks, and eight correlated observations are not tail percentiles. It does not establish capacity, compare isolated versus concurrent throughput, or justify workload limits. The optional barrier is local-test-only; never reuse its directory, and it is not an application feature.

### CR10 local hard-close command (17 Dec 2026)

`perf/cr10-close-benchmark.ts` seeds a disposable synthetic book and calls the actual `period.close` command over local HTTP, with an injected owner. One **10,000-entry/20,000-line** hard close took **193 ms**; a separate **20,000-entry/40,000-line** hard close took **303 ms**, on local Node v22/PostgreSQL 17.7. Each fixture used only two accounts and identical 2025-dated balanced entries; the script checked the persisted lock, closed-period status, complete snapshot entry count and exact ±$1m/±$2m account balances, and verified that replay did not add or remove entries. Node CPU (user/system) was **184/16 ms** and **245/25 ms**; RSS snapshots before→after were **313,413,632→324,857,856** and **292,556,800→324,128,768** bytes, not peaks or DB resource use. Setup and teardown were excluded; one teardown logged about 19.7 seconds. This is one run per size, with no actual hosted auth, complex accounting, draft conflicts, mixed workload, tax return, user concurrency or provider telemetry. It is neither a percentile nor evidence for a capacity limit.

### CR10 local tax-return preview (17 Dec 2026)

`perf/cr10-tax-benchmark.ts` calls the real workspace tax-return preview route with injected synthetic identity. Separate local Node v22/PostgreSQL 17.7 fixtures with **10,000** and **20,000** directly seeded identical USD invoices yielded three sequential request observations of **113/81/69 ms** and **188/170/126 ms**, respectively. Every response checked the exact document count, output tax, net tax and taxable sales; an out-of-period and a draft invoice were excluded, and no tax return was filed. Node user/system CPU for each three-request sequence was **234/26 ms** and **458/30 ms**; RSS before→after snapshots **168,726,528→181,563,392** and **158,011,392→206,712,832** bytes are not peak or database memory.

Fixtures are directly seeded, **not invoice-posting throughput** or a real filing. They contain a single simple USD tax treatment, no purchases/credits, multiple jurisdictions, dimensional registrations or foreign exchange; the first request may warm process/database caches. Three sequential samples are not tail percentiles, and hosted authentication, database/provider costs, concurrent traffic and production resources are unmeasured. No tax correctness beyond the checked synthetic figures or capacity threshold is implied.

### CR10 local independently populated multi-axis coordinates (17 Dec 2026)

The report harness supports `CR10_AXIS_PATTERN=independent` for mixed-radix assignment of actually populated coordinate combinations (it still creates no theoretical Cartesian-product rows). At four axes, **1,000 primary values / 10,000 entries** produced **10,000 distinct coordinate maps**; three primary pivot requests took **328/344/333 ms**. A second **100 primary values / 30,000 entries** fixture produced **30,000 distinct coordinate maps**, including 10, 20 and 2 populated auxiliary values; one primary pivot took **2,076 ms**. All auxiliary pivots and every primary/auxiliary column and aggregate were independently checked; the measured primary reports were preceded by those verification reads and may have warm database/OS caches. These are small local Node v22/PostgreSQL 17.7 synthetic runs, not 10k/30k users, hierarchical/self-balancing entries, staged loads or hosted-resource measurements. Timings are not tail percentiles and do not justify new limits. A correlated 100-value/1,000-entry four-axis smoke check also passed after the harness change.

### CR10 local 10,000-value and label-name checks (17 Dec 2026)

A single local primary pivot with **10,000 custom-axis values, 10,000 entries, four axis keys and 10,000 distinct populated coordinate maps** took **1,678 ms**; all primary columns and aggregates were checked. Because each primary value occurs only once, the additional independent axes each had only one populated value; this is not a 10,000 × multiple-axes expansion. The harness's RSS snapshots were 188,272,640→252,772,352 bytes and Node user/system CPU 424/1,608 ms; neither represents peak resources or database CPU.

Separate single-axis fixtures with the same 1,000 values and 10,000 entries were run sequentially under the four supported label names. Request observations in milliseconds: property **394/299/284**, facility **385/354/276**, department **382/330/332**, custom **458/316/305**. Each pivot verified all column totals and aggregates. These measure equivalent *synthetic labels*, not distinct real-estate/manufacturing/services business workflows. Processes/fixtures were recreated for each name but database and OS caches were not reset, so ordering and warm-up can affect results. Three observations cannot establish percentiles or equivalence of hosted performance; no production policy follows.

### CR10 local 50k/100k-entry four-axis pivot (17 Dec 2026)

After a 50k-entry safety observation, `CR10_LARGE_LOCAL=1` was added as an explicit local-only opt-in to the synthetic report harness for at most 100k entries, 1,000 primary values and concurrency one; the default limit remains 50k. With 100 primary values and four mixed-radix axes, the directly seeded **50,000 and 100,000 balanced entries** produced exactly **50,000 and 100,000 actual coordinate maps** (two lines per entry, one coordinate map per entry). Single primary pivot request times were **5,682 ms** and **11,993 ms**, respectively. Each primary and auxiliary pivot column and aggregate was checked; the second fixture populated 10, 20 and 5 auxiliary values, respectively. The 100k request's Node CPU was 1,420 ms user / 81 ms system; RSS snapshots were 445,063,168→447,467,520 bytes, not peak or database usage. SQL fixture insertion took 37.9 seconds and cleanup was excluded. Direct insertion does not measure posting throughput or validate the posting path.

Auxiliary correctness checks ran before the timed primary pivot; database/OS caches were not reset. These are one local Node v22/PostgreSQL 17.7 observation per size, not percentiles, hosted load, hierarchical axes, self-balancing-generated postings, Vercel usage or a capacity guarantee. No limit or scheduling decision follows. Fixtures were deleted after the run.

### CR10 local hierarchy-filtered reports (17 Dec 2026)

`perf/cr10-hierarchy-benchmark.ts` exercises the real `/profit-and-loss` label-expression route against disposable local PostgreSQL with a synthetic injected user. The fixture has two roots and a chain of depth 3, 16 or 32; half of the leaves descend from the target root, and balanced entries use alternating leaf values. The harness verifies the exact filtered income/net income, canonical `facility=root*` scope, a 400 for an unknown value, a 403 for an outsider both before and after a cached response, and complete fixture cleanup. It caps the leaf-count × entry-count product at 1,000,000, concurrency at one, and repetitions at three. Direct inserts seed the fixture; no posting throughput is measured.

| Leaf values | Entries / lines | Chain depth | Matching entries | Request observations (ms) |
|---:|---:|---:|---:|---|
| 100 | 500 / 1,000 | 3 | 250 | 68, 61 |
| 100 | 500 / 1,000 | 16 | 250 | 77, 71 |
| 100 | 500 / 1,000 | 32 | 250 | 82, 76 |
| 1,000 | 1,000 / 2,000 | 3 | 500 | 723, 707 |
| 1,000 | 1,000 / 2,000 | 32 | 500 | 856, 740 |

These are two sequential observations per synthetic fixture, local Node v22 and PostgreSQL 17.7 on x86-64; application report cache was invalidated, but OS/database caches could be warm. The process emits Node-only CPU and RSS snapshots, not peak or database resources. Dimensions, data shape, account count and auth do not represent a hosted tenant. Only one workspace/request at a time was measured; no self-balancing-generated posting, higher value/entry count, hosted pricing or concurrency is demonstrated. The code currently resolves catalog values per line; the observations warrant profiling but do **not** establish causation, a percentile, capacity limit or new workload policy.

### CR10 local reports containing generated clearing lines (17 Dec 2026)

`perf/cr10-self-balance-benchmark.ts` calls the existing pure `balanceDimensionLines` helper to create two clearing lines for each synthetic entry, directly seeds those four-line entries into a disposable local database, then reads the real trial-balance and profit-by-label report routes. It checks every entry/value nets to zero, global debit/credit, each of the four account totals, no orphaned lines, and every profit-by-label column and aggregate. The generated rows are seeded directly: **this is not a posting-path, journal.bulk, or production self-balancing workflow benchmark**. The helper is not currently called by an active production path found in this inspection.

| Entries | Dimension value pairs | Generated clearing lines | Helper generation (ms) | Trial balance (ms) | Profit by label (ms) |
|---:|---:|---:|---:|---:|---:|
| 1,000 | 100 | 2,000 | 14 | 59 | 65 |
| 5,000 | 100 | 10,000 | 52 | 146 | 211 |
| 5,000 | 1,000 | 10,000 | 54 | 149 | 229 |

These are single runs, Node v22 and disposable PostgreSQL 17.7 on x86-64, with injected identity, USD only, one workspace and one request at a time. Helper generation excludes database inserts; report times exclude setup and cleanup. Trial balance precedes the pivot and can warm database/OS caches; application cache is invalidated. Node-only CPU and RSS snapshots are emitted, not peak or DB resources. Two 5,000-entry fixture deletes logged 10.5 and 11.4 seconds, outside reported request times and not a production deletion benchmark. The harness checks its fixture was removed. These numbers do not establish real posting behavior, concurrency, hosted capacity, representative costs or percentiles, and they justify no new limit.

## CR10 synthesis: what the saved benchmark evidence supports (collated for #1423)

All CR10 runs above are local, disposable synthetic fixtures (PostgreSQL 17.7, Node 22, 2–4 GiB host, injected identities). They are not hosted percentiles, production user capacities or provider costs, and they do not set a workload limit.

| Area | Best local observations saved | Still missing before a limit or queue decision |
|---|---|---|
| P&L / report reads | 10k entries: 313–374 ms single; 100k lines: 5,635 ms single, 10,979 ms wall at four concurrent requests | Hosted provider tier, 10/50/100/500-user staged runs, p95/p99, mixed workspaces, error rates and DB/Vercel resource telemetry |
| Label pivots | 1,000 values / 10k entries: ~278–455 ms single; 10,000 values: 1,678 ms; 50k/100k entries: 5,682/11,993 ms; 4-axis aligned fixtures checked every column | True industry-equivalent business workloads, hierarchical/self-balancing postings, concurrency beyond one for large pivots, query plans and provider cost |
| Writes and imports | 160 entries: 493 ms serial / 542 ms wall at 4; 160 customers: 204 ms serial / 380 ms wall at 4; replay and rejection checks passed | Large files, transaction imports, long mixed runs, hosted auth/network and safe throughput ceilings |
| Close / tax | Hard close 10k/20k entries: 193/303 ms; tax preview 10k/20k invoices: 69–188 ms | Complex multi-account/multi-jurisdiction fixtures, concurrent close/tax load, real filing validation and hosted cost |
| Self-balancing-generated lines | 5k entries / 1k values: helper 54 ms, trial balance 149 ms, pivot 229 ms (seeded directly) | Actual posting path, hierarchy, mixed axes and concurrency |

What this supports today: keep reports complete and untruncated; measure query plans and consider report caching/coalescing and pagination for large books; define explicit refusal/queue behaviour only after hosted measurements. It does **not** justify a production concurrency cap, report-size limit, fair-scheduling policy or overage price. The full evidence-based pricing worksheet that uses these observations is [`docs/COST_AND_PRICING_MODEL.md`](COST_AND_PRICING_MODEL.md).

## F-6 and R-5 timing gates under shared CI load (20 Dec 2026)

Both timing gates previously failed once on a shared GitHub runner when another parallel job paused the
process for several seconds even though no screen or report regressed (D-60 saw `generalLedger` at 5004 ms
against its 600 ms budget; R-5 saw 3098.13 ms against its 3000 ms CI budget).

- **F-6 (`e2e/f6-slow-screen-finder.spec.ts`)**: each of the 20 registered screens is measured three
times after warm-up, resetting to another already-warmed screen before each measurement. The gate keeps
its hard ceiling (`5×` `firstRenderMs` in CI, `3×` locally) and fails only when the **best** of the
three warm samples exceeds it. A real O(N²) or synchronous regression raises every sample; a transient
host CPU pause raises only one. All three samples and the minimum are attached in
`slow-screen-finder-report.json`.
- **R-5 (`src/tests/r5-every-report-speed.test.tsx`)**: the product budget stays `REPORT_BUDGET_MS`
locally and `3×` on CI; when a mount is over budget it retries up to twice and takes the best of the
up-to-three mounts. A real regression exceeds the budget in every sample.

Neither change raises the budget or weakens the regression signal: the ceiling remains the product
budget multiplied by the documented CI allowance, and the evidence is attached/printed per run.

## CR10 large-report benchmark — 21 Dec 2026 local run

This run repeats the large-report cases with the existing harness on a new disposable local host.
**Environment:** portable PostgreSQL **17.2** (zonky embedded binary extracted under `/tmp`), Node
**v24.22.1**, Linux x86-64, **15,988 MiB RAM** visible, no remote network; test migrations applied
with `npm run db:test-setup`; synthetic fixture and injected test identity; each run creates and
removes its own random workspace. This host has more memory than the 2–4 GiB hosts used in the
earlier notes, so timings are **not** a before/after trend. Exact setup outside the repository:
`initdb -D /tmp/pgport/data -U postgres -A trust --no-locale -E UTF8`, start on
`127.0.0.1:55432`, create database `lf_test`, then
`LF_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/lf_test NODE_ENV=test npx tsx scripts/db-test.ts setup`.

Every response checked exact totals ($10,000 per entry), every pivot column, balanced trial figures
where applicable and no errors. Raw JSON lines were printed by the harness (fields: `report`,
`axis`, `axisCount`, `axisPattern`, `populatedCombinations`, `workspaceUnits`, `entries`,
`concurrency`, `runs`, `wallMs`, `requestMs`, `processResources`, plus p50/p95/p99 only when a
sample has at least 20 observations). Node CPU and RSS are process snapshots around each burst;
they exclude PostgreSQL and are not peak memory.

```bash
export NODE_ENV=test LF_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/lf_test
CR10_RUNS=3 CR10_AXIS=custom npx tsx perf/cr10-report-benchmark.ts 1000 10000 10
CR10_REPORT=label CR10_RUNS=3 CR10_AXIS=custom npx tsx perf/cr10-report-benchmark.ts 1000 10000 4
CR10_REPORT=label CR10_AXIS=custom npx tsx perf/cr10-report-benchmark.ts 10000 10000 1
CR10_REPORT=label CR10_AXIS=custom CR10_AXIS_COUNT=4 CR10_AXIS_PATTERN=independent npx tsx perf/cr10-report-benchmark.ts 1000 10000 1
npx tsx perf/cr10-report-benchmark.ts 2000 50000 4
CR10_REPORT=label CR10_AXIS=custom npx tsx perf/cr10-report-benchmark.ts 1000 50000 1
CR10_REPORT=label CR10_AXIS=custom CR10_AXIS_COUNT=4 CR10_AXIS_PATTERN=independent npx tsx perf/cr10-report-benchmark.ts 1000 50000 1
```

| Case (cold report cache per burst) | Concurrency | Runs | Wall time per burst | Request observations / percentiles |
|---|---:|---:|---|---|
| P&L, 1,000 units / 10,000 entries / 20,000 lines, custom axis | 1 | 3 | 275, 218, 210 ms | 274, 218, 210 ms |
| same | 4 | 3 | 345, 314, 332 ms | 296–344 ms |
| same | 8 | 3 | 589, 590, 637 ms | p50 577 / p95 637 / p99 637 ms (24 obs) |
| same | 10 | 3 | 731, 722, 823 ms | p50 716 / p95 822 / p99 823 ms (30 obs) |
| Profit-by-label, 1,000 populated values / 10,000 entries, custom axis | 1 | 3 | 306, 251, 247 ms | 306, 251, 247 ms |
| same | 4 | 3 | 391, 392, 403 ms | 293–403 ms |
| Profit-by-label, 10,000 populated values / 10,000 entries | 1 | 1 | 495 ms | 495 ms; every unique column and total checked |
| Profit-by-label, 4 independent axes, 1,000 primary values / 10,000 entries / 10,000 distinct coordinate maps | 1 | 1 | 261 ms (primary pivot; all auxiliary pivots verified first) | 261 ms |
| P&L, 2,000 units / 50,000 entries / 100,000 lines | 1 | 1 | 4,010 ms | 4,010 ms |
| same | 4 | 1 | 4,585 ms | 4,413, 4,499, 4,584, 4,558 ms |
| Profit-by-label, 1,000 values / 50,000 entries / 100,000 lines | 1 | 1 | 4,220 ms | 4,220 ms; all 1,000 columns and $5m total checked |
| Profit-by-label, 4 independent axes, 1,000 primary values / 50,000 entries / 50,000 distinct coordinate maps | 1 | 1 | 527 ms (primary pivot; auxiliaries verified first) | 527 ms; all columns and $5m total checked |

Node process resource snapshots: P&L 10k-entry run RSS rose across the measured bursts from
174,039,040 to 592,998,400 bytes; the 50k-entry P&L burst went 173,649,920→300,253,184 bytes at
concurrency 1 and 300,253,184→449,990,656 bytes at concurrency 4 (user CPU 530 ms / 1,451 ms).
The 1,000-value / 50k-entry label pivot went 170,917,888→327,966,720 bytes (user CPU 645 ms);
the 4-axis 50k-entry run started at 695,308,288 and ended at 724,656,128 bytes (user CPU 460 ms).
The 50k-entry seed SQL itself took about 4 s and teardown about 20–27 s per run, outside report
timing. The 10,000-value pivot at 50,000 entries is refused by the harness safety rule (>1,000
values with >10,000 entries); no truncation was accepted.

**What this adds and what it does not prove:** the large cases stayed complete and returned correct
values at every level measured. The 4-axis primary pivot measured here is fast because auxiliary
verification reads precede the timed request and may warm database/OS caches; the 50k-entry runs
are one burst each and cannot support tail percentiles. This still does **not** measure hosted
provider tiers, 10/50/100/500 simultaneous realistic users, mixed workspaces, hierarchical or
self-balancing entries, tax/close/post/import at the same time, DB CPU/RAM/connections/WAL/egress or
cost. No capacity limit, queue or pricing conclusion follows; see `docs/COST_AND_PRICING_MODEL.md`.
