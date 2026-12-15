# AI #4 — security, money, tax and stock (branch `ai4/…`)

This file is AI #4's own. Only AI #4 and AI #1 (the lead) edit it, so two agents never change the same
file at once. Tick your items here (`[x]` with the PR number, `[~]` with what is left). Rules for everyone:
[`../COORDINATION.md`](../COORDINATION.md). Messages: [`messages/`](messages/README.md), one new file per message.

## Active queue — AI #4 — security, money, tax and stock (branch `ai4/…`)
Money, tax and stock code may change here, through the PR, with **worked-figure tests** (expected amounts written by
hand) in at least two currencies, one of them JPY or KWD. AI #1 reviews every line under `src/server/`.
0. [x] **TY1 — DO FIRST, deadline 1 Jan 2027 (AI #1, 14 Dec, owner-assigned; OPEN.md OPEN-026, GitHub #1324)** — from 1 Jan 2027 the data checks crash for every workspace. Reproduced on main 4221813d: `runDataChecks` with the `filing-party-details` check and `today=2027-01-01` throws "No IRS 1099 threshold is recorded for 2027 yet" (`dataChecks.ts:434` takes the year from today → `dataQualityChecks.ts:211` `threshold1099Cents` → `us1099Thresholds.ts:89` throws; nothing catches it in `runDataChecks` at `dataChecks.ts:613`). `2026-12-31` runs fine. **Fix:** a year with no published threshold must not crash the check and must not guess an amount. Skip only the 1099 test for that year and show one clear note ("the 2027 IRS 1099 threshold is not published yet, so 1099 filing checks are paused"); every other check still runs. Also wrap each check in `runDataChecks` so one failing check is reported, not a blank dashboard. **Do not** add a 2027 threshold row unless the IRS has published it (cite the source). **Tests:** `today` = 2026-12-31 and 2027-01-01 (the latter red before the fix, green after), and the other checks still return findings for 2027. PR to AI #1. **Author implementation:** reproduced on main6b309b66 (same sources as Atlas c0a712cd), then repaired missing-reference handling, per-check exception isolation and the separately reproduced US-quarter 1099 crash. Original commit982c83a6 kept the table unchanged. User-requested follow-up verifies IRS Rev. Proc.2026-35 §3.52 and adds dated2027 $2,100 ordinary NEC/MISC rows (6041A cross-reference), preserving2026/exceptions and no carry-forward. Coverage warnings now agree. Explicit missing-year regressions cover2028/2030/2099 and pre-table2019. Report/CSV, rendered health/quarter screens and real-PG nightly summary/notification covered.121PASS each USD/JPY/KWD Auckland,100impact/guardPASS, types/touched lint/RLS PASS. Follow-up154PASS each USD/JPY/KWD Auckland including realPG, types/touched lint PASS. PR #1357 merged (784b3af0); final CI 49408451849 green. Crash fix verified on main; no live filing acceptance claim. Evidence: `../verification/ai4-ty1-data-check-rollover.md`.
1. Before the first outside tester: **SEC-0**, then **SEC-6, SEC-7, SEC-8, SEC-9, SEC-10**, then **SEC-1 to SEC-5**.
2. Security tests and limits: **S-5, S-22, S-28, S-47, S-6, S-11, S-13, S-15, S-21, S-26, S-27, S-46, S-48, S-49**.
3. Baselines that only go down: **A-231, A-230**.
4. Consignment stock: **BF-05 phases 1 to 4** (design and AI #1's review: `docs/design/BF-05-consignment-stock.md`).
5. The old Arena list: **A-32, A-33, A-70, A-123, A-131, A-154, A-164, A-166, A-180, A-183, A-185, A-215, A-290, A-293, A-294**.
6. Israeli files: **E-33, E-34, E-50, E-51, E-56**.
7. [x] **#1294 audit follow-ups (AI #1):** empty document labels now permit invoice-seller fallback; unknown-rate foreign-resident rows no longer claim eligibility. USD/JPY/KWD cross-report worked figures and CSV warning regressions added. Author validation complete; independent review required. Details: `messages/2026-12-04-ai4-tax-audit-followups.md`.
8. [x] **PR-044 risk-first re-audit — merged #1355 (`989a1e94`)**: original preparer bypass already refused; repaired legitimate-delegate recognition, scheduled held-send refusal and original-mark ordering. Real-PG HTTP/direct-service negative and positive controls; final CI green; independent lead review completed. See `../security/approval-lineage-reaudit.md`. This does not close broad SEC-1/SEC-2.
9. [~] **#1322 challenged ticks (#1081 PR-017/029/046)** — adjudication recorded on both issues. PR-029/BU1 + MA4 repaired and independently reviewed in merged #1355, including generated-rule notes migration. PR-046/DC1 decimal-comma parser remains open for a separate money-input fix. QT1 remains with #1340; owner quota decision is now recorded on main313d004b, not pending. Do not re-tick unresolved parser/quota implementations from titles.
10. [~] **CUR-1a (OPEN-3109; #1349)** — project profitability `projectProfitability.ts:164`: compare split foreign lines against Profit by Label in JPY/KWD; allocate converted whole before splitting. Author repair: pass books through split and amount read; USD/JPY/KWD independent parts, live by-label equality and reversal pass. See `../verification/ai4-cur1-allocation-consumers.md`. Independent audit/CI pending. Original acceptance: `messages/2026-12-04-rcc1-cur1-followups.md`.
11. [ ] **CUR-1b (#1349)** — `balanceSnapshots.ts:141` by-label snapshot buckets; compare real PostgreSQL snapshot with live labelled report in JPY/KWD, allocation sums to converted whole. Same evidence message.
12. [ ] **CUR-1c (#1349)** — `reportLabelScope.ts:22/59` offline P&L fallback; JPY/KWD offline figures must match server for the same split line; preserve explicit server refusals. Same evidence message.
13. [ ] **CUR-1d (#1349)** — assess `PivotSheet.tsx:152/208`, `BudgetManager.tsx:166`, `consignmentSettlement.ts:493`; fix only currency-converting consumers and prove worked USD/JPY/KWD figures. Still unassessed. Same evidence message.


**AI #4 activity (4–6 Dec 2026 — PR #1159 & PR #1171 merged, 30 `[x]` items + `SEC-10 [~]`):** PR #1159 delivered S-49 (`createExpressApp.ts` + `security-s49-response-headers.test.ts`), S-48 (`accountDeletionService` invite cleanup + `security-s48-deletion-email-scan.test.ts`), SEC-8 (`DEF-079` `PARTIAL`), SEC-10 `[~]` (owner default decision pending), and ticked completed main pins SEC-0/3/4/5/6/7/9, S-6/11/13/15/21/22/26/28/47, A-215/230/231. PR #1171 delivered **S-5/#942** (`stripeService` payout-run idempotency + `s5-942-payout-run-idempotency.test.ts`), **S-46** (20-parallel PostgreSQL sandbox isolation under load), **A-123** (`setSalesReps` preserving `groupRates` + `SalesRepsSettings` + multi-currency USD/JPY/KWD tests), **S-27** (`giveAccessRoutes` + `GiveAccessPanel` platform-admin grant/revoke), **E-34** (`saftLedgerExport.ts` + `SaftLedgerExport.tsx` SAF-T-like XML export & validator across USD/JPY/KWD/ILS), **BF-05 phase 1** (`consignment` mark on Location `DimensionNode`s, held-units archive/unassign guard, `ConsignmentStockPanel` consignee stock report from `stockMoves`, `ConsigneeInvoiceWarning` on `InvoiceModal`, worked USD/JPY/KWD tests), and **A-164** (`ilForeignResidentServices.ts` + `IlForeignResidentServiceCheck.tsx` modelling Israel VAT Law §30(a)(5)/§30(c)/Reg. §12A zero-rating on services to foreign residents with `status: 'calculation'` and worked ILS/JPY/KWD tests).

**AI #4 SEC-2g / BF-05 authority repair — maintainer-merged in security PR #1326:**
real HTTP/ES256/PostgreSQL probes reproduced three 200s for missing/foreign/moved
suppliers in saved consignment marks. `consignmentMoveInTransaction` now reads the
supplier inside the transaction and requires its live workspace before any stock
or audit write. Seven persisted tests cover both movement directions, both books,
wrong roles/envelopes, closed periods, service items and concurrent returns, with
local permitted controls. Expanded SEC-2f + SEC-2g + BF-05 lifecycle + commit
boundary suite: **37 pass each USD/JPY/KWD, Pacific/Auckland**; inventory/ratchet/
command-authority gates **27 pass**; types/touched lint pass. No new GL calculation,
schema or RLS change. Broader independent audit remains open; see
`../security/sec2g-consignment-authority.md`. SEC-1/SEC-2 remain partial.

**AI #4 SEC-2h / supplier authority at sale commit — maintainer-merged #1347:**
sibling-path audit reproduced six 200s posting consigned-sale liabilities to
missing/foreign/unscoped suppliers via command and legacy document posting.
`prepareStockMoves` now batch-reads new-sale suppliers in the same commit
transaction. Eleven real HTTP/PG cases cover both doors, sandbox invalidation,
roles/envelopes/no sign-in, concurrent last-stock sales and historical void after
supplier deletion. **28 tests pass each USD/JPY/KWD** with SEC-2g/BF-05 neighbors; independent lead check 11/11 passed, main-version negative control 7 failures;
28 stock/reversal/commit neighbors and 19 inventory gates pass. No new posting
formula/migration/policy. Historical reversals remain possible, while new sales
require a live local supplier. [Contract/evidence](../security/sec2h-consignment-sale-authority.md).
SEC-1/SEC-2 are still partial; owner and external-source blockers unchanged.

**AI #4 broader approval / source-lineage re-audit:** new8 persisted cases +
batch/delegation/copy-mark neighbors **23/23 each USD/JPY/KWD Auckland**; wider
emails, dunning, credit/concurrency, SEC-2e and batch checks63/63. Review follow-up
reorders original-mark issuance after dunning claim/hash refusals; real PG proves
unchanged marks on refusals and attached ORIGINAL then TRUE COPY on success. Original PR-044 self-send
refusal confirmed; scheduled held send + legitimate delegation corrected. BU1
metadata detach/fabrication now refused at the shared batch writer. False
PR-017/029/046 completion claims are reopened with scoped evidence, not re-ticked.
[Contract, red-before results and omissions](../security/approval-lineage-reaudit.md).

**PR #1355 review correction (4920099126):** generated setNotes batches reproduced400
on45d4f154. Rules now use top-level notes, never metadata; real-PG command/legacy
positives preserve source lineage and negative controls.89relatedPASS,38each
USD/JPY/KWD Auckland,19gates, RLS/types/touched lintPASS. Final-head CI and
renewed lead review required; previous approval is not treated as current.
See `messages/2026-12-04-ai4-rule-notes-review.md`.

## Current disposition of the scope above

The numbered list is the lane's scope, **not a list of entirely unfinished features**.
Status reconciled with main after maintainer merge of tax PR #1313:

| Scope | Current state / evidence |
| --- | --- |
| SEC-0, SEC-3–9 | [x] Merged evidence/checks in #1159 and the suites named in COORDINATION §AI20. SEC-8 retains explicit malware-provider/tooling caveats, not universal security certification. |
| SEC-1 / SEC-2 | [~] Continuing persisted matrix and effective-policy audit; #1289/#1302 merged; SEC-2f batch adds binding, session, role, edit/replay and forced concurrency evidence. |
| SEC-10 | [~] Enforcement exists; **default-on is still the owner's decision**, not implied by a request to continue the queue. |
| S-5, S-22, S-28, S-47 and listed S controls | [x] Existing implementations/tests merged (#1171 for S-5; #945/#996/#1097/#1131 for sessions). Current SEC-2f adds a real revoked-session-to-acceptance regression. |
| A-230 / A-231 | [x] Already zero; preserve the ratchets, never raise them to clear CI. |
| BF-05 phases 1–4 | [x] Delivered in #1171 and #1237: supplier ownership, sale-time accrued cost, settlement variance, legacy-mark migration; not a fresh independent accounting certification. |
| A-32/33/70/123/131/154/164/180/183/185/215 | [x] Delivered; implementation/test references are retained in COORDINATION and #1208/#1237. |
| A-166 / A-290 / A-293 / A-294 | [~] Official current state-source / address-lookup / payroll/SUTA comparisons remain unverified. Do not promote existing calculations or sources to verified status. |
| E-34 / E-50 / E-51 / E-56 | [x] Delivered generic SAF-T-like export, staged email receipts, persisted OCR search, 30-file real-shaped corpus; corpus is not a claim of real customer photographs or certified providers. |
| E-33 | [~] Writer merged in #1037; external Tax Authority simulator acceptance and documented interpretation questions remain open. |

## Older task lists (historical; items still open here were moved to the active queue or retired)

### AI #4 (Codex): tasks (written by Claude, 6 Oct)

**Do first (AI #1, 21 Oct — moved from AI #7, which is not active; both block stage A):**
*Finished [x] items from this section were moved to [docs/archive/COORDINATION_ARCHIVE.md](archive/COORDINATION_ARCHIVE.md) on 10 Nov 2026 (AI #13 cleanup).*


Each task is a whole feature with tests, in its own area. **Don't edit** AI #1's files (the table
below), Codex's C-19…C-23 areas (exports, help text, algorithm registry, web app/phone, settings
lists), or Arena's (period close page, loans, petty cash). Money rules are in `AGENTS.md`: whole cents,
never invent an account or a rate, posting goes through the server.

  Done in `f72beb4`: `src/lib/rules/packs/` (one file per pack, shared helpers, `index.ts` guard) with `tax-rule-packs.test.ts`.


#### More tasks for AI #4 (written by Claude, 11 Oct: five days of work with D-6, D-9, D-10)

*Finished [x] items from this section were moved to [docs/archive/COORDINATION_ARCHIVE.md](archive/COORDINATION_ARCHIVE.md) on 10 Nov 2026 (AI #13 cleanup).*


#### Tax tasks for AI #4 (Claude, 11 Oct; after D-14). Tax rows always carry `validFrom`/`validTo` and a `source` link to the official page; golden tests from the authority's own worked examples. Tables and screens only: postings and calculations are AI #1's (docs/PLAN.md).

*Finished [x] items from this section were moved to [docs/archive/COORDINATION_ARCHIVE.md](archive/COORDINATION_ARCHIVE.md) on 10 Nov 2026 (AI #13 cleanup).*

- [P] **D-16 US state payroll tables** (PLAN US-6): all states with income tax (brackets, standard deductions, *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
  allowances), unemployment rate ranges and wage bases, 2026; one file per state under `src/lib/tax/usStates/`.
- [P] **D-17 Israel payroll tables** (PLAN IL-7): 2026 income tax brackets, credit point value, Bituach Leumi and health *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
  tax (reduced and full rates and the threshold), mandatory pension and severance rates, in `src/lib/tax/ilPayroll.ts`,
  with the Tax Authority's / Bituach Leumi's published examples as golden tests.

#### Big queue for AI #4 (Claude, 11 Oct evening). Rules: one branch and PR per task, from the latest main; tables carry `validFrom`/`validTo` and an official `source`; no change to how money is calculated or posted (that is AI #1's); tests for each; a line under Messages.

*Finished [x] items from this section were moved to [docs/archive/COORDINATION_ARCHIVE.md](archive/COORDINATION_ARCHIVE.md) on 10 Nov 2026 (AI #13 cleanup).*

- [P] **D-19 Israel payroll golden tests** the Tax Authority's and Bituach Leumi's published examples against D-17. *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [P] **D-20 State payroll golden tests** each state's published withholding example (where one exists) against D-16. *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [x] **D-25 Storybook-lite** — done 4 Dec (AI #5, PR #1170): `/dev/components` (development builds only; `App.tsx` mounts `src/components/dev/ComponentGallery.tsx` behind `import.meta.env.DEV`) shows the shared pieces — PageHeader, buttons, AsyncButton, ConfirmButton, Labelled, Money (USD/JPY/KWD/ILS), MonthNavigator, RowTable, EmptyState, LoadingState, ScreenDataNotice, the chart palette — side by side in light and dark; `d25-component-gallery.test.tsx` (tracker BP-04): a `/dev/components` page (dev builds only) showing the shared UI pieces in light and dark.
- [x] **D-31 AI evaluation harness (strategic review)** — done 4 Dec (AI #5, PR #1170): `npm run eval:models` (scripts/eval/run-eval.ts, core src/lib/modelEval.ts + evalMetrics.ts) scores the Bayesian classifier and suggestTaxCode on scripts/eval/fixtures (EN/HE/mixed lines; a tax-code history), time-split, with precision at 25/50/80/100% coverage and 10-bin calibration error; first report docs/eval/model-eval-2026-12-04.md; the no-metric-without-a-report rule is in docs/eval/README.md and a test fails when the fixtures change without a new report `scripts/eval/`: a labelled fixture set (English, Hebrew, mixed), time-split, that scores the Bayesian classifier and `suggestTaxCode` (precision at coverage, calibration error); writes a dated report to `docs/eval/`. No product metric may be shown without one of these reports.

#### More work (Claude, 12 Oct, at the owner's request: every AI enough for days). Same rules as the queue above.

- [~] **D-36 Mutation testing on the tax files** — 4 Dec (AI #5, PR #1162): the three tax-return/line-tax files done with D-63 (`stryker.tax.config.mjs`); the rest of src/lib/tax and src/lib/rules still to add. Task: D-11 extended to src/lib/tax and src/lib/rules; kill survivors with tests. — 7 Dec (AI #5, batch 5): measured **all of the rest** (9 files, 1,987 mutants, against 36 tax and rules suites; `scripts/test-tax-mutation.mjs` now runs 20 more): ukVat 87.41, ilVat 84.77, rules 80.93, caSalesTax 79.48, euVat 78.53, withholding 78.13, facts 76.92, usUseTax 68.83, ilAllocation 62.81 (77.40% overall). `tax-mutation-gold-d36.test.ts` (hand-worked UK rate changes and Israel's areas) takes ukVat to 97.78 and ilVat to 90.73, and both are now in `stryker.tax.config.mjs` (5 files, 94.23%, break 90). Still to do: killing tests for the other 7 (scores above, in the config comment), then add each to the list once ≥ 90. — 7 Dec (AI #5, batch 6): four hand-worked suites (`tax-mutation-gold-d36-rules`, `-il-withholding`, `-ca-eu`, `-use-tax`) take those 7 to facts 99.23, rules 92.27, caSalesTax 99.02, euVat 99.08, withholding 95.83, usUseTax 93.51, ilAllocation 97.52 (97.00%: 1,650 killed, 51 survived, all equivalent and named in the config), gated by `stryker.tax-rules.config.mjs` (break 90) in its own weekly job `stryker-tax-rules`, so neither tax run nears the hour. **Correction:** "all of the rest" above was wrong — those were the 9 files measured, not the whole folders. 12 of the 94 files in src/lib/tax and src/lib/rules (packs included) are now gated; **82 files (13,950 lines) are still to measure and gate**, largest first: uniformStructureWriter 680 lines, rules/outcomeViewer 647, usFederalPayroll 555, uniformStructure 542, euTradeReports 417, returnsByRegistration 378, uniformBooksInput 362, form856AuthorityCsv 350; the 18 files in rules/packs run from 26 lines to 269 (shared.ts).
- [x] **D-37 Load test the tax screens** — AI #5 (#1170): src/tests/d37-tax-load.test.tsx, 50,000 Israeli invoice lines with hand-worked totals; line tax, the VAT return and the VAT report screen within perf/budgets.json tax; numbers in docs/perf.md a workspace with 50,000 invoice lines: the VAT report and line tax under a budget; numbers in docs/perf.md.
- [x] **D-38 Charts for tax** — done 4 Dec (AI #5, PR #1170): `src/lib/taxCharts.ts` + `TaxChart.tsx` on the shared chart frame — tax to pay by month (box 5 per month of the period, latest 24) on the tax return, tax collected by state on Sales tax by place, tax withheld by month (12 months, book currency, unreadable payments flagged) on Vendor withholding; EN/HE; `d38-tax-charts.test.tsx` (USD with JPY/KWD documents, ILS and KWD withholding, worked by hand) VAT to pay by period, sales tax by state, withholding by month — on the existing chart frame.
- [x] **D-39 Visual regression for tax screens** D-10 screenshots for the tax profile, facts and returns screens. Done by AI #5: `e2e/d39-tax-screens.spec.ts` pins the tax profile (with its declared place and registrations), the Tax Manager and the returns by registration, in light and dark, at 1280 px and 390 px. Per the owner's 2 Dec rule (pixel screenshots only for the first screens a tester sees), it uses reviewed inline accessibility-tree templates with hand-worked box amounts on fixed books (`e2e/helpers/taxScreensSample.ts`: box 1 ₪180.00, 4 ₪216.00, 5 −₪36.00, 6 ₪1,000.00, 7 ₪1,200.00), plus layout checks for sideways scroll, clipped scroll boxes and off-screen or covered buttons.
- [x] **D-40 Coverage report per folder** — done 4 Dec (AI #5, PR #1170): `npm run coverage:gate` writes coverage/folders.md/.json (every folder, own files + everything under it), adds it to the run summary and keeps it as the coverage-per-folder artifact; src/lib/tax and src/lib/rules have their own line gates, also shown as check annotations. gates: src/lib/tax 90% (merged CI coverage 91.61%), src/lib/rules 88% (measured 88.49%; 90% needs tests for rules/packs — Questions for the owner) CI artifact with coverage per folder; fail if src/lib/tax or src/lib/rules falls under 90% lines.
- [x] **D-41 Test runtime budget** — done 3 Dec: shards run 5–7 min (limit 25); the time is runner wait (PR #1138) and per-file start, not slow tests; report `audit/unit-test-runtime-2026-12-03.md` — the unit suite now runs past CI's 15-minute limit on GitHub: find the slowest 20 tests and make them faster without weakening them; a report.


#### Weeks queue for AI #4 (Claude, 13 Oct, owner: keep every AI loaded for weeks). Same rules: one branch/PR per task from the latest main, tests, no change to how money is calculated or posted (AI #1's), a line under Messages.

*Finished [x] items from this section were moved to [docs/archive/COORDINATION_ARCHIVE.md](archive/COORDINATION_ARCHIVE.md) on 10 Nov 2026 (AI #13 cleanup).*

- [x] **D-48 Visual tests: add dashboard, invoices and bills screens on phone and desktop** — already on main (ticked 4 Dec, AI #5): `e2e/visual-regression.spec.ts` keyScreens dashboard/sales/purchases at 1280 and 390 (`e2e/__screenshots__/{dashboard,sales,purchases}-{1280,390}-light`)
- [x] **D-49 Visual tests: Hebrew right-to-left screenshots for reports** — already on main (ticked 4 Dec, AI #5): `visual h1-hebrew …` in `e2e/visual-regression.spec.ts` (P&L, balance sheet, VAT report, invoices, overview)
- [x] **D-52 Charts: consistent colour palette for all charts, light and dark** — done 4 Dec (AI #5, PR #1170): `src/lib/chartPalette.ts` + `--chart-1…8` in `src/index.css` (dark, light and print); every chart (financial panels, expense maps, icicle, algorithms, forensic, project profit, metrics radar) takes its colours from it; `chart-palette.test.ts` checks ≥ 3:1 on the panels in both themes and no colour literals in chart files
- [x] **D-53 Charts: P&L trend chart with month brush on the P&L page** — done 4 Dec (AI #5, PR #1170): "Trend: the last 12 months" on the P&L page (`ProfitAndLossTrend.tsx`, `src/lib/plTrend.ts`): income, costs and net by month from the P&L's own month columns (server per month), closed until opened so the P&L loads as before; the month brush sets the report's dates and the months don't slide under the pointer; EN/HE; `d53-pl-trend.test.tsx` (USD and JPY worked figures)
- [x] **D-54 Charts: balance sheet composition chart** — done 4 Dec (AI #5, PR #1170): "Composition chart" on the balance sheet (`BalanceSheetComposition.tsx`, `src/lib/balanceSheetComposition.ts`): what the business owns and what it owes plus equity, by account category, from the statement on screen (groups add back to its totals); below-zero groups named under the circle; closed until opened; EN/HE; `d54-balance-sheet-composition.test.tsx` (USD and KWD worked figures)
- [x] **D-55 Charts: cash runway chart from bank balances and average burn** — done 4 Dec (AI #5, PR #1170): "Cash runway" chart on the charts dashboard (`CashRunwayChart.tsx`, `src/lib/cashRunway.ts`): cash month by month at the average burn from the bank balances now, the same two figures as the runway card, until it runs out (up to 36 months); `d55-cash-runway.test.tsx` (USD, JPY and KWD worked figures)
- [x] **D-56 Charts: label (dimension) breakdown chart linked to the P&L** — done 4 Dec (AI #5, PR #1170): "Net income by {label}" chart on Profit by label (`LabelProfitReportView.tsx`, `src/lib/labelBreakdown.ts`) from the server's columns, with "Profit & Loss for {value}" links that open the P&L for the same period already filtered to that value (`plLabel`/`plLabelValue` in the address, read by `ProfitAndLossView`); EN/HE; `d56-label-breakdown.test.tsx` (USD and KWD worked figures)
- [P] **D-59 Dashboard: widget for tax due dates from the filing calendar** *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [x] **D-60 Performance: measure and record page load for the 20 main screens (budget file + CI warning)** — done 4 Dec (AI #5, PR #1170): `perf/budgets.json` `screens` now names all 20 main screens with their address and heading (11 added: general ledger, statement, payments, estimates, credit notes, purchase orders, inventory, projects, budgets, fixed assets, taxes; 600 ms each as a first guess); `e2e/screen-speed.spec.ts` warms each screen, times a fresh load to its heading, logs and attaches the number and prints a GitHub warning (not a failure) when over budget; `scripts/screen-speed.mjs` + `d60-screen-speed.test.ts` — 4 Dec (AI #5): `perf/budgets.json` `screens` has 9 screens; 11 to add
- [x] **D-61 Performance: virtualise the five longest lists** — done 4 Dec (AI #5): the shared grid (`TanStackDataGrid`: invoices, bills, customers, vendors, items, payments…) was already windowed by AI #2 (#1169). The long lists still drawing every row after "Show all" were the `RowTable` reports paged by `usePagedRows`. `RowTable` now takes `windowed` (`useWindowedRows` + `src/lib/windowRange.ts`): over 200 rows it draws only the rows near the screen (page or scrolling parent, 20 rows of overscan, measured row height, spacers keep the full height, `aria-rowcount`/`aria-rowindex`); printing and a DOM without layout still draw every row. On for the five longest: **general ledger**, **account register**, the **party reports** (`PartyReportLayout`, 7 customer/vendor reports), **item register** and **expiring lots**. Tests: `d61-windowed-rows.test.tsx` (hand-worked windows and spacers; the no-layout fallback; unchanged at ≤200 rows) and `e2e/d61-long-lists-windowed.spec.ts` (600-line ledger: under 120 rows drawn, height true to 600 rows, line 300 = USD 300.00 and line 600 = USD 600.00 on scroll, printing draws 600; light, dark and inside a scrolling panel). Not windowed: the journal sheet (cards of varying height).
- [x] **D-62 Performance: bundle size report per route; split the three biggest** — AI #5 (#1170): the per-route report is done (scripts/route-bundle-report.mjs, npm run bundle:routes, CI job summary; numbers in docs/perf.md). The split is not done: the shared translation table (182 KB in 166 of 234 screens) dominates, not the screens' own code — 7 Dec (AI #5, batch 5): **split done.** The Reports strings (176 KB) now come only with the screens that use them; each main screen's strings are their own small table, and the 79 report strings shown outside Reports are in `reportTranslationsShared.ts`. The three largest (`intelligence` 665.5 → 491.7 KB, `sales` 611.1 → 433.3, `purchases` 572.1 → 394.3) and 11 more screens (dashboard, banking, reconciliation, estimates, inventory, …) download 174–190 KB less each; report and chart screens pay +1.6–1.9 KB; total JS +6.4 KB (3290.2/3300); first load unchanged. Numbers in docs/perf.md; guard `report-strings-split.test.ts`.
- [x] **D-63 Mutation tests: extend D-11 to tax libraries (ilVatReturn, usSalesTaxReturn, resolveLineTax)** — done 4 Dec (AI #5, PR #1162): `npm run test:mutation:tax`, weekly job in `mutation.yml`; survivors killed by `tax-mutation-gold.test.ts` (hand-worked figures)
- [x] **D-66 Test speed: find the 20 slowest unit tests and make them faster without losing coverage** — measured 3 Dec: the 20 slowest add up to 162 s across the suite (about 40 s per shard), each slow because of what it checks; left as they are, see `audit/unit-test-runtime-2026-12-03.md`
- [x] **D-67 E2E: a full month for an Israeli business (invoices with allocation numbers, VAT report, close)** — already on main (ticked 4 Dec, AI #5): W7 browser test in `e2e/tax-journeys-browser.spec.ts` (registration, allocation numbers, VAT report, PCN874 draft, and its step 5 "Close the month"; the journey itself closes nothing by design — closing stays in Month-end close)
- [x] **D-68 E2E: a full quarter for a Texas business (sales tax return)** — already on main (ticked 4 Dec, AI #5): W8 browser test in `e2e/tax-journeys-browser.spec.ts` (permit TX 3200, $1,082.50 invoice with Texas state $62.50 + Austin $20.00, due date, then "Open Month-end close")
- [x] **D-69 E2E: multi-entity group with intercompany and a group report** — already on main (ticked 4 Dec, AI #5): `e2e/w12-group-report-consolidation.spec.ts` (translation rates, CTA, intercompany eliminations, CSV)
- [x] **D-71 Phone: invoice create flow fits one screen at 390px** — done 4 Dec (AI #5): at 390 × 844 the new-invoice form showed only the customer, the dates and the line description; quantity and rate needed scrolling. Now, on phones only: the two dates share a row, the sections are closer (`space-y-5`, `md:space-y-8` as before) and the footer total is on one line (`InvoiceModal.tsx`, `InvoiceModalOptionsAndFooter.tsx`; desktop unchanged). `e2e/d71-invoice-one-screen.spec.ts` (light and dark): customer, both dates, description, quantity, rate, the total and Save & Close are fully on screen, 44 px or taller and not covered; an invoice is filled in and saved without the form scrolling (hand-worked 2 × 12.50 = USD 25.00 → 2500). Fails on the old layout; D-86 `invoice-form-layout` still passes at 390 and 1280.
- [x] **D-72 Dark mode: audit every screen for unreadable text (contrast report)** — 4 Dec (AI #5): `e2e/contrast.spec.ts` + `contrast-baseline.json` (E-27, A-227) cover 6 main screens in both themes and 5 more in dark (Banking, Reconcile, Balance sheet, Trial balance, Taxes), all at 0 failures; the rest of the screens still to add — 4 Dec (AI #5, batch 4): dark mode now covers **all 20 main screens** (12 added: Inbox, Estimates, Payments, Purchase orders, General ledger, Register, Inventory, Fixed assets, Projects, Budgets, Tasks, Help), all at 0. The new checks found and fixed 19 unreadable elements: Estimates (white on emerald-600 buttons → emerald-700; quote/invoiced badges get light and dark shades), Inventory (dim caption, "At Risk"), Budgets (labels dimmed with opacity under the muted grey, indigo eyebrow) and Help (faint category label). Still to add: the screens beyond the 20 main ones (reports, settings sections, tools) — 7 Dec (AI #5, batch 5): **every screen** is now checked: `e2e/d72-contrast-every-screen.spec.ts` reads the screen list from the registry (every route screen, all 143 reports and all 32 Settings sections, 172 beyond the 20 above) and runs axe colour-contrast on each in dark. It found 91 unreadable elements on 20 screens (Intercompany, Recurring, Fiscal periods, Visual analytics, Forecasting, Insights, Support, Admin panel, Architecture, Audit checks, Time machine, Consolidation, All my books, Audit trail, Cash flow and 5 personal reports), all fixed with dark variants (light unchanged: `bg-white` → `bg-[var(--panel)]`, which is white in light), so every screen is at 0 and the spec allows none.
- [x] **D-73 Print: print stylesheet for invoices and reports (no navigation, page breaks)** — already on main (ticked 4 Dec, AI #5): `src/index.css` print rules (Y-19, A-17, A-218, H-7) + `e2e/print-styles.spec.ts`, `print-root-guard`/`print-light-guard` tests

**UI design batch (owner, 18 Oct) — follow `docs/UI_GUIDE.md`; before/after screenshots in each PR; do D-45 and D-46 first.**

## Current security follow-up

- [x] Stable command-generator/deployment hardening — #1283 merged (separate from security).
- [~] SEC-1/SEC-2 persisted HTTP/SQL matrix and foreign-party commit fix — #1289. Author checks: 13 live tests pass in USD/JPY/KWD; 300 SQL probes; exact receipt/application/void journals; 86 neighboring and 23 additional boundary tests pass. CI repair/self-audit: successful outbox deliveries drain before refusal baselines; gated real-subscriber regression added. Auckland security/outbox/sandbox 30/30 each USD/JPY/KWD, three 13/13 repeats and 51 neighbors pass. #1289 and follow-up #1302 are maintainer-merged; full CI runs 48438690369 and 48444370477 succeeded. Broader SEC-1/2 review is still open and not certified; next slice is persisted sandbox acceptance authority/replay.
- [~] SEC-2f sandbox acceptance matrix — author-complete locally, separate from maintainer-merged tax PR #1313; delivered in security PR #1326. Fifteen real HTTP/ES256/PostgreSQL cases (including forced overlap with both accept/edit launch orders); 33 tests with sandbox/authority neighbors pass each USD/JPY/KWD; 38 further neighbors and RLS pass. Includes exact receipt journal, role/removal, foreign parents, stale edits/replay, concurrency, assistant binding/MFA, browser SQL ACL controls. [Evidence and limitations](../security/sec2f-sandbox-acceptance.md). Maintainer-merged after CI run 48602159082 succeeded; broader SEC-1/2 review remains open.
- [~] SEC-10: enforcement tests retained; owner default-on decision outstanding.
- [~] A-166/A-290/A-293/A-294 and E-33: official-source/external simulator evidence outstanding; no fabricated acceptance.
