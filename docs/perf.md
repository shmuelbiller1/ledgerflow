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
- Internal artifact safety ceilings: standalone source 5,000,000 B; minified API 10,000,000 B; filtered deployment context 30 MiB. Report sizes in the existing tests. These are internal ceilings, not provider quotas. All forbidden-module, package, isolation, .vercelignore, offline shell, latency, security and accounting checks remain strict and unchanged.
- Continue per-route size reports and actual latency tests. A warning about unexpected growth calls for dependency and lazy-loading review, not cosmetic removal of useful content. Do not repeatedly raise caps within unrelated feature PRs.
