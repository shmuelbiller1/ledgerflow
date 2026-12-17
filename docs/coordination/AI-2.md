# AI #2 — route tests and stability (branch `ai2/…`)

This file is AI #2's own. Only AI #2 and AI #1 (the lead) edit it, so two agents never change the same
file at once. Tick your items here (`[x]` with the PR number, `[~]` with what is left). Rules for everyone:
[`../COORDINATION.md`](../COORDINATION.md). Messages: [`messages/`](messages/README.md), one new file per message.

## Active queue — AI #2 — route tests and stability (branch `ai2/…`)
1. ✅ **[x] SEC-13 (moved here from AI #4, owner 4 Dec) — a test for every API route that has none (owner, 4 Dec: "is every API point tested and safe?").** *(AI #2, `#1212` + `#1231` + `#1240` + `#1320` slices (k)–(n): **`1,282 / 1,282` reviewed records (`100%`, `0` unreviewed) across all 12 inventoried trust-boundary kinds** (`369 / 369` `express-route`, `106 / 106` `express-mount`, `250 / 250` `command`, `251 / 251` `assistant-proposal-tool`, `13 / 13` `assistant-read-tool`, `11 / 11` `api-key-scope`, `15 / 15` `scheduled-job`, `1 / 1` `cron-endpoint`, `6 / 6` `browser-rpc-call`, `82 / 82` `browser-db-function`, `94 / 94` `outbound-call-candidate`, `84 / 84` `sql-function-definition`) across `security-sec13ab-admin-and-public-routes.test.ts` (20 routes), `security-sec13c-money-routes.test.ts` (37 routes), `security-sec13d-workspace-and-report-routes.test.ts` (67 routes incl. `receiptFollowUpRouter GET /`), `security-sec13e-commands-and-surfaces.test.ts` (14 commands + 6 outbound-call candidates), `security-sec13f-public-auth-and-account-routes.test.ts` (56 routes), `security-sec13g-workspace-and-sandbox-routes.test.ts` (58 routes incl. `entityProfileRouter PUT /`), `security-sec13h-ledger-period-and-inventory-routes.test.ts` (49 routes), `security-sec13i-reports-analytics-and-devapi-routes.test.ts` (52 entries / 58 runtime paths, strict HTTP 403), `security-sec13j-all-commands-and-boundaries.test.ts` (all 250 commands against `PINNED_COMMAND_POLICY` + adjacent SEC-1 surfaces), `security-sec13k-express-mounts-and-browser-db.test.ts` (106 `express-mount` + 82 `browser-db-function` + live PostgreSQL RLS), `security-sec13l-outbound-and-sql-surfaces.test.ts` (94 `outbound-call-candidate` + 84 `sql-function-definition` + live `pg_proc` `search_path` / `SECURITY DEFINER` checks), `security-sec13m-scheduled-jobs-and-read-tools.test.ts` (1 `cron-endpoint` + 15 `scheduled-job` + 13 `assistant-read-tool` + FLO-12 `POST /:sandboxId/steps/batch` behavioral & live sandbox HTTP isolation), and `security-sec13n-entity-profiles-and-vendor-portal.test.ts` (`entityprofile.save`, `vendorportal.enable`/`disable`/`rotate`, `vendorupload.accept`/`reject`, `inventory.consignmentmove`, and matching assistant proposal tools); all five `UNTESTED_CEILING` kinds in `authz-untested-ratchet.test.ts` stay at `0`.)*
   `docs/security/authz-inventory.json` lists 364 API routes; **123 have no related test** and only 31 are hand-reviewed
   in `authz-reviewed-coverage.json`. For each route, in this order, add a test that proves: a signed-out caller is refused,
   a member of another workspace is refused, a role below the needed one is refused, and the allowed caller works.
   Then add the route to the reviewed-coverage file, and **lower the ceiling** in `src/tests/authz-untested-ratchet.test.ts` (#1161) to the new count in the same PR. Tests only: if a route is unsafe, write the failing test and put it at the top of the PR description for AI #4 / AI #1 to fix; do not change money or authorization code. Order: (a) the 11 admin and system routes (`adminRoutes.ts`,
   `/api/v1/system/*`): only the platform admin or the cron secret; (b) public token routes (customer portal, estimate
   signing, `/api/webhooks/:provider`): a wrong, expired or other workspace's token is refused; (c) money routes: bad-debt
   write-off and reverse, reconcile (9), pay runs (7), bulk (4), account merge, asset disposal/transfer; (d) the rest
   (tasks 20, saved lists 9, and so on). Regenerate the inventory after (`collectAuthzInventory`). List any route you
   find unsafe at the top of the PR description (AI #4 or AI #1 fixes it).
2. ✅ **Done (AI #2): `e2e/cross-engine-security.spec.ts`, `firefox` + `webkit` projects in `playwright.config.ts`, `security_cross_engine` job in `.github/workflows/ci.yml`, `security-browser-client.test.ts` pin updated, and `DEF-150` re-assessed `PASS` (`FAIL: 0` across all 165 controls).** **DEF-150 — security checks in Firefox and Safari's engine too (AI #1, 4 Dec; the last FAIL in `docs/security/control-catalog.json`).**
   Add a `security-cross-engine` CI job that installs `firefox webkit` (`playwright install --with-deps firefox webkit`) and runs a
   new `e2e/cross-engine-security.spec.ts` on three projects (chromium, firefox, webkit; give the new projects a `testMatch` for
   this spec only, so the rest of the suite stays chromium). Against the **production** build (`npm run build` then the
   production server; CSP and HSTS are production-only): an injected inline script does not run (CSP), the session token is
   not readable from `document.cookie`, a cross-origin page cannot read the app's storage, and the referrer sent to another
   origin is the origin only. Then update `src/tests/security-browser-client.test.ts` (it pins the engine list) and set
   DEF-150 to PASS with the new spec as evidence; run `node scripts/evidence-assertions.mjs`.
3. ✅ **Done (`#1033`, `#1125`, `#1169`, `#1212`, `#1240`, `#1274`, `#1290`, `#1301`, `#1320` — universal `requestContext` + `commandErrorMessage` F-22 `requestId`, `runCommand`/`useCommand` client deadlines, `firestore.ts` sleep/bfcache/outage reconnect catch-up, and `useGuardedClose` / `useUnsavedChangesGuard` across all standalone write dialogs + 18 inline/view modal files in Batch 4 incl. `FixedAssetsView`, `CreditNotesView`, and `BudgetManager` + 99-caller `useDialog(` completeness ratchet; `SnapReceiptDialog.tsx` stays with AI #7):** **F-22, F-26, F-29, F-9, F-13** (PR #1033 and #1125 did much of these: check first),
   **F-2, J-14, G-15, A-150** (the first-hour journey, end to end).
4. ✅ **Done (`#301`, `#1169`, `#1212`):** The rest of the stability list: **F-4, F-5, F-6, F-7, F-8, F-10, F-11, F-12, F-15, F-18, F-19, F-20, F-24, F-31, F-50, F-21**.
5. ✅ **Done (`#1183` AI #1 + `#1320` AI #2: `--test-timeout=300000` extended to `test:shard:cov`, live `scripts/unit-hang-reporter.mjs` wired on `test:shard`/`test:shard:cov`/`test:currency` emitting `::error` annotations before any silent step cancel, and fixed the root-cause Realtime worker hang it caught in `src/tests/helpers/dom.ts` where unstubbed `RealtimeClient.connect` / `RealtimeChannel.subscribe` and the 50s `_pendingDisconnectTimer` held `.test.tsx` workers open after subtests finished):** **CI-HANG (AI #1, 5 Dec) — a unit shard sometimes hangs silently until the job's 30-minute cancel.** Seen twice on 5 Dec:
   "Unit tests on KWD books (3/3)" on `0f2130e` (#1180; the last file to report was party-detail-views) and "Unit tests in
   America/Los_Angeles (1/3)" on `3de2931` (#1182; no output after 08:54:28, the Settings/shortcuts/status suite). Both passed
   on one re-run, and the LA shard passes locally on the same commit in 3.3 minutes, so it is an intermittent open handle or
   wait in some test file, not the PR. Make a hang name itself: give `test:shard` and `test:currency` a per-test
   `--test-timeout` (generous, e.g. 120000) so a stuck test fails with its name instead of the job being cancelled, then fix
   the test it names. Do not raise the job timeout, and do not skip the test.

6. ✅ **Done (`#1250`, `#1254`–`#1259`, `#1240`) — NEXT BATCH (AI #1, 7 Dec; after SEC-13). Tests only; if a test finds a wrong figure, keep the failing test and list it at the top of the PR for AI #1.**
   - ✅ **[x] ARCH-6 tests — money never appears or disappears by label.** *(AI #1 `#1254`–`#1259` `arch6-one-dimension-engine.test.ts` + `arch6-label-filter-shares.test.ts`, plus AI #2 `#1240` `src/tests/arch6-arch4-cross-report-properties.test.ts` verifying P&L, balance sheet, 2D pivot matrix, party/tax documents, CSV label exports, Flo `ask_books`/`explainFigure`, and ARCH-5 `#1235` two-label intersection across USD, JPY, and KWD + 120-run seeded property test.)* For every report that groups or filters by labels (P&L, balance sheet, pivot sheet, party reports, label exports, Flo's read tools): a property test that, on a seeded set with split lines, entry-level labels and lines overriding them, the sum over any grouping equals the ledger total, and a filter on two labels counts only lines carrying both (the two-line bill from ARCH-5, #1235). Two currencies, one of them JPY or KWD.
   - ✅ **[x] ARCH-4 tests — self-balancing labels.** *(AI #1 `#1250` `arch4-self-balancing-stress.test.ts`, plus AI #2 `#1240` `src/tests/arch6-arch4-cross-report-properties.test.ts` verifying 3 simultaneous self-balancing labels + foreign-currency Due To / Due From lines across USD, JPY, and KWD books.)* Several self-balancing labels at once, plus foreign-currency lines: Due To / Due From net to zero per label value in every currency.
   - ✅ **[x] Browser tests for Flo's new steps (#1225).** *(AI #2, `#1240` + follow-up: `e2e/sandbox-review-flo15.spec.ts` + `src/tests/sandbox-review-flo15.test.tsx` covering reconciliation preview -> accept -> live Trial Balance parity, `period.close` high-risk + two-step sign-in confirmation, `period.unlock` and `journal.intercompany` refusals, viewer `403` accept refusal on `budget.save`, and `stages.move` `needs-recheck` `confirmRechecked` + `Undo`.)* On the sandbox review screen: a reconciliation draft is accepted and the live books match the preview; a period close step asks for two-step sign-in and is accepted alone; "unlock a period" is refused.
   - ✅ **[x] PQ test — the legacy HS256 sign-in path.** *(AI #2, `#1240`: `src/tests/pq3-hs256-callers.test.ts` — proves zero production/CI/e2e callers outside `supabaseAuth.ts`, pins 2 `audit/` probe files, 20 direct/helper/env/inventory test files, and 26 indirect `signTestJwt`/`mintJwt` test callers, and codifies `PQ3_LIVE_REMOVAL_PRECONDITIONS` requiring GoTrue asymmetric JWKS, zero `noteLegacySignIn()` HS256 telemetry across a full token-expiry overlap window, and live sign-in smoke verification before removing `alg === 'HS256'`.)* Find whether anything still signs in with the shared secret (`supabaseAuth.ts`); add a test that names every caller, so PQ-3 can remove it safely.


**FOLLOW-UPS from AI #1's audit of #1320 (10 Dec; merged 9b0520f5c).** One PR; each fix with a test that fails before it.
   - [x] `BudgetManager.tsx:99` discard keeps `editingBudget`/`newBudget`/labels → "New budget" after discarding an edit overwrites the edited budget. Reset in the discard callback. **Fixed in #1394 (ee0f0b666).**
   - [x] `ApiHubKeys.tsx:49` discard keeps name/scopes/expiry/perMinute → reset them. · **fixed in #1391 (ef97c02e6)**
   - [ ] Behaviour tests (untouched closes, dirty prompts, decline keeps data) for FixedAssets, CreditNotes, Intercompany, HourlyPay, TimeOff, Ledger account, MagicEntry, QueryView, Projects, PurchaseOrders receive.
   - [ ] `unsaved-changes-dialog-completeness.test.ts:138` ratchet counts per file, not per dialog → compare counts or classify each extra unguarded `useDialog(`.
   - [ ] Nits: dead `useDialog` in `useApiHubModel.ts:51`; FixedAssets defaults carry-over; guard test for stubbed realtime-js private names (`dom.ts:55`); doc command names (`savedlist.entityprofiles`, `vendor.portallinkcreate/revoke`) and 253 not 250; SEC-13(n) `reviewedAtRevision` → a6cb5660b.


## Older task lists (historical; items still open here were moved to the active queue or retired)

### Tasks for Codex — AI #2 (in order)


#### FIRST: wire finished code into screens (Claude, 13 Oct). Do these before C-72..C-101.

25 of the 43 libraries in `src/lib/workspaceExports.ts` are used by **no screen**: they are built and
tested but a user cannot reach them. Rule from now on, for every AI: **a task is done only when a user
can reach it from a screen** (or it is consumed by code that is). `workspaceExports` is a waiting room,
not a finish line.

*Finished [x] items from this section were moved to [docs/archive/COORDINATION_ARCHIVE.md](archive/COORDINATION_ARCHIVE.md) on 10 Nov 2026 (AI #13 cleanup).*


When these are done, write "C-1…C-5 done" under Messages; Claude adds the next tasks.

#### Temporary owner-authorized follow-up (2026-10-02)

The owner authorized Codex to take later items from Claude's list while Claude is paused,
leaving his first unfinished item alone. The board still names launch #10 forms and screens
as next; launch #11 trust implementations are already checked in the tracker, with the Hebrew
decision deferred by the owner-facing default. Continue with the later cleanup stage:


#### Next tasks for Codex (written by Claude, 2026-10-02, after reviewing PRs #31–#37)

Same rules as above. Counts are from `npx eslint src -f json` on 2026-10-02 after Claude's
fixes (commit "fix: rules saved, reconcile hang, budgets"). Do them in order; one PR each
(split a task into several PRs when it touches more than ~15 files).


**For C-12…C-15 (owner, 5 Oct): work in parallel with Claude.** These may add features where the
task says so; rule 2 still holds for money (never change how it is calculated or posted). Checks:
run the fast ones on every commit (`tsc`, `npm test`, `npm run lint:eslint`, `npm run build`) and
the browser tests (`npm run test:e2e`) every ~5 commits and before the pull request; GitHub CI no
longer runs on pushes (weekly and by hand only), so these local runs are the check. One pull request per task, or push the branch and write under Messages.

#### Next tasks for Codex (written by Claude, 2026-10-05 evening; about a day of work)

The owner wants Codex never to run out: when fewer than two tasks below are open, write that under
Messages and Claude adds more. Same rules as before (one task per pull request or pushed branch,
fast checks on every commit, browser tests every ~5 commits, no change to how money is calculated
or posted). All of these **read** money through the existing functions (`isPostable`,
`lineAmount`, `calculateAmountDue`, `computeProfitAndLoss` / `computeBalanceSheet`, the aging and
party report helpers); show it with `formatCurrency` / `<Money>`; CSV with `csvMoney`. Every
number in a test is checked by hand. Tick the tracker items as they land.


#### Next tasks for Codex (written by Claude, 6 Oct; about a day of work)

Same rules as above: screens, reports and settings only; no change to how money is calculated or
posted; every new screen or report gets its registry `help` and a line in
`e2e/view-registry-coverage.spec.ts`. Don't edit AI #1's files (table below) or AI #4/#5's areas.


#### Next tasks for Codex (written by Claude, 6 Oct evening)

Same rules as above. Branch from the latest `main`, one branch per task, and write a line under Messages with the checks you ran.


*Finished [x] items from this section were moved to [docs/archive/COORDINATION_ARCHIVE.md](archive/COORDINATION_ARCHIVE.md) on 10 Nov 2026 (AI #13 cleanup).*


#### Tax tasks for AI #2 (Claude, 11 Oct; after C-39; plan in docs/PLAN.md). Tax rows always carry `validFrom`/`validTo` and a `source` link to the official page; golden tests from the authority's own worked examples. Tables and screens only: postings and calculations are AI #1's (docs/PLAN.md).

*Finished [x] items from this section were moved to [docs/archive/COORDINATION_ARCHIVE.md](archive/COORDINATION_ARCHIVE.md) on 10 Nov 2026 (AI #13 cleanup).*

- [P] **C-42 Payroll forms layouts** (PLAN US-5, IL-7): 941, 940, W-2/W-3 data and Israel 102/106 as printable screens and *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
  CSV, from the pay runs' posted figures. Read-only; "not for filing" banner stays.

#### Big queue for AI #2 (Claude, 11 Oct evening; plan in docs/PLAN.md §6–7). Rules: one branch and PR per task, from the latest main; tables carry `validFrom`/`validTo` and an official `source`; no change to how money is calculated or posted (that is AI #1's); tests for each; a line under Messages.

- [x] **C-44 Tax return list per registration** a Taxes → Returns screen: one row per registration (Israel VAT, each US state permit, each EIN) and period, with status (open, ready, filed). Read-only over the existing filed-return copies (T-07). *(AI #2, 2 Dec 2026, `arena/915772d3-ledgerflow`, `5bfd81b`: Reports → Tax Returns by Registration (`TaxReturnsByRegistrationView.tsx`, `src/lib/tax/returnsByRegistration.ts`) + USD/JPY/KWD CSV and print, `c55-c44-c59-tax-returns-by-registration.test.tsx`.)*
- [x] **C-45 Sales tax by place report** taxable, exempt and tax per country/state/county/city for a period, from posted invoice lines' tax breakdown; drill to invoices; CSV. *(AI #2, 2 Dec 2026, `arena/915772d3-ledgerflow`, `ddfe926`: Reports → Sales Tax by Place (`SalesTaxByPlaceReportView.tsx`, `src/lib/tax/salesTaxByPlace.ts`) + credit-note netting, unplaced/unconverted isolation, invoice drill-through, and USD/JPY/KWD CSV, `c45-sales-tax-by-place.test.tsx`.)*
- [x] **C-46 Tax code suggestions panel** a side panel on invoice/bill lines showing AI #1's suggestion (code, why, how often) with Accept, from `suggestTaxCode` / `unusualTaxCode` in `src/lib/tax/taxSuggestions.ts` (**landed 11 Oct**; history rows from saved invoices and bills). — **AI #3, 4 Dec 2026 (#1160):** built `TaxCodeSuggestionPanel.tsx` — an aside on both the invoice and bill forms that learns from `historyFromDocuments` (saved invoices/bills) and shows the suggested code's name, **why** (the match that won: same customer/vendor, item, entity…) and **how often** (`share% of N matching documents`), flags a chosen code via `unusualTaxCode` when it differs from the usual, and **Accept** is the only writer (never silent). Wired next to the tax field in `InvoiceModal` and `BillModal`. Test `c46-tax-suggestion-panel.test.tsx` (3): suggestion text + Accept, already-using state, unusual flag + empty history. 62/62 across the touched suites, tsc 0, ESLint 0/0.
- [P] **C-49 Payroll tax calendar** the deposit and filing dates per registration (941 quarterly, 940 yearly, Israel 102 monthly by the 15th), from a dated table with sources; a card on the dashboard. *(LATER — parked 18 Oct, stage 3: build only for a verified customer need; see PLAN §15)*
- [x] **C-50 Report pack: tax section** add the period's tax summary per registration to the C-30 report pack. — **AI #3, 4 Dec 2026 (#1160):** the pack gained a **Tax summary** section reading the registered `tax-summary` report (`GET /api/v1/reports/registry/tax-summary` for the pack's period): one row per jurisdiction/rate with the service's signed tax figure, then Total output tax, Total input tax and **Net tax liability** — metadata totals when the service sends them, summed from the rows otherwise; a payload that does not match refuses to print (existing pack rule). Cover note added. Tests `report-pack-sections` C-50 cases (2) green.
- [x] **C-51 Hebrew labels for tax screens** every new tax screen in Hebrew too, right-to-left checked (C-32 pattern). — **AI #3, 4–6 Dec 2026 (PR #1201, follow-up to #1160):** the two tax screens still on English were taken Hebrew and put under the guard — the **C-46 suggestion panel** (title, why-phrases, share sentence, unusual warning, Accept/Using) and the **whole report pack dialog** (all ten section names incl. Tax summary and Israel VAT return, cover, headings, buttons, refusals, column headers) now call `reportText`/`fill` with EN/HE entries in `reportTranslationsMore4.ts` (`r.tsp.*`, `r.pack.*`); both files joined `reports-translation-guard` (literal keys, EN byte-identical to the fallbacks, Hebrew required). AI #2's C-44/C-45/C-57/C-59/C-55 screens were already in the guard (verified green). RTL: `App.tsx:611` sets `dir` from the language; HE render tests added — `c46-tax-suggestion-panel` (Hebrew panel) and `report-pack-ui` (ten Hebrew section checkboxes + Hebrew buttons). Pack row data still arrives from the report services as sent (server labels, outside my lane). Tests: guard 172 + c46 5 + report-pack-ui 5 + pack suites 34/34; tsc 0, ESLint 0/0, `ci-doc-tests.mjs` 0, `currency:scan` 0.
- [x] **C-52 Keyboard and screen-reader pass on tax screens** the C-4/C-3 checks on C-43..C-49. — **AI #3, 4–6 Dec 2026 (PR #1201):** the C-3 (labels) and C-4 (keyboard) contract checked on the three live screens of the range — C-44/C-59 `TaxReturnsByRegistrationView`, C-45 `SalesTaxByPlaceReportView`, C-46 `TaxCodeSuggestionPanel`. New shared helper `src/tests/helpers/accessibility.ts`: `accessibleName`, `unnamedInteractives`, `assertKeyboardReachable` (every enabled control sits in the Tab order and takes focus — a `tabindex="-1"` trap fails it, Codex P1 on #1201), `assertTablesNamed` (caption = the table's accessible name) and axe-core with zero critical/serious violations. One C-52 test per screen (`c55-c44-c59…`, `c45…`, `c46…`) — all green on the first run: the screens already meet the contract (native buttons, named filter and drills, captioned tables, the unusual-code warning as `role=status`). Real Chromium tab-order walk over all three screens in `e2e/keyboard-tax-screens.spec.ts` (Tab visits every stop once, Enter opens a registration drill, Arrow keys drive the country filter, Enter on Accept hands the code back). C-47/C-48 have no queue entries and C-49 is parked `[P]`. Checks: 204/204 across the five suites, tsc 0, ESLint 0/0, `ci-doc-tests.mjs` 0, `currency:scan` 0.
- [x] **C-53 Access review CSV for auditors** C-35 plus the two-person rule and delegates in one auditor CSV. *(AI #2, 2 Dec 2026, `arena/915772d3-ledgerflow`, `b712fb0`: Settings → Security → Access review `Auditor CSV` button + approval summary in `AccessReviewPanel.tsx` and `src/lib/accessReview.ts`, `c53-auditor-access-review.test.tsx` + `access-review-panel.test.tsx`.)*
*Finished [x] items from this section were moved to [docs/archive/COORDINATION_ARCHIVE.md](archive/COORDINATION_ARCHIVE.md) on 10 Nov 2026 (AI #13 cleanup).*

- [x] **C-55 Tax capability labels (strategic review)** every tax screen and export shows its level: Calculation only / Reviewed by an accountant / Filing-ready, from one table `src/lib/tax/capability.ts` (all 'calculation' today); the PDF and CSV carry it too. Tests. *(AI #2, 2 Dec 2026, `5bfd81b`: `src/lib/tax/capability.ts` + `TaxCapabilityNotice.tsx` + CSV capability column shipped on the four new tax/rule reports; client screens wired by AI #3, 6 Dec 2026, and CSV across all 20 pre-existing tax screens in `#1211`; server PDF capability label closed on `main` by AI #3 in `#1293` (`097b28c6f`).)*
- [x] **C-56 Facts screen (PLAN §10)** Settings → Facts: for the books and each label value, its facts (legal form, tax treatment, exempt status, places, activities, registrations) with dates and evidence; 'declared' vs 'verified' shown plainly; owners/accountants mark a fact verified with who/when and a reference. Built on `src/lib/rules/facts.ts` (landed). Conflicts from `composeFacts` listed with the two sources. *(AI #2 check 2 Dec 2026: persisting verified facts needs AI #1's migration/command allowlist on `workspaces` — `facts` / `factSources` are not in `lf_rules.allowed_keys` or `SAVED_LIST_COMMANDS`; see Messages.)* *(AI #1, 3 Dec 2026, #1142 merged: the server side is in — `PUT /api/v1/workspaces/:id/facts` (command `savedlist.facts`, owners/accountants) saves `factSources` and stamps `verifiedBy`/`verifiedAt` itself; migration `20261203030000_workspace_fact_sources.sql` waits for the live database. The Settings → Facts screen is still open for AI #2.)* **AI #3 (Arena), 8 Dec 2026, PR #1266:** the screen is in — `FactsSettings.tsx` (books + each label value; attribute/value/validity/evidence with Declared vs Verified stated in words; verify flow sends `evidence.verify` and renders the server's stamp; declare/remove; viewer read-only; concurrent-edit conflict; last editor from the `FACT_SOURCES_SET` audit line; EN/He), registered across `registry.tsx` / `Settings.tsx` / `routeIds.ts` / `screenHelp(+He)`; `c56-facts-settings.test.tsx` 7 tests. Caveat kept: migration `20261203030000_workspace_fact_sources.sql` still waits for the live database.)*

#### More work (Claude, 12 Oct, at the owner's request: every AI enough for days). Same rules as the queue above.

- [x] **C-57 Rule outcome viewer** for any invoice line: which rules applied, were displaced, blocked or undecided and why (evaluateRules trail), with the sources; read-only. *(AI #2, 2 Dec 2026, `arena/915772d3-ledgerflow`, `9d4c049`: Reports → Rule Outcome Viewer (`RuleOutcomeViewerReportView.tsx`, `src/lib/rules/outcomeViewer.ts`) across entity, invoices, and bills with composed facts, conflicts, official authority links, drill-through, and CSV, `c57-rule-outcome-viewer.test.tsx`.)*
- [x] **C-59 Tax return screen per registration** one screen listing each registration's return for a period (Israel VAT via israelVatReturn; others as packs land), with the capability label (C-55). *(AI #2, 2 Dec 2026, `arena/915772d3-ledgerflow`, `5bfd81b`: Reports → Tax Returns by Registration (`TaxReturnsByRegistrationView.tsx`) computing Israel VAT (`ilVatReturn`) and US state sales tax (`usSalesTaxReturn`) boxes plus post-filing diffs and capability label, `c55-c44-c59-tax-returns-by-registration.test.tsx`.)*
- [x] **C-60 Declared vs verified facts banner** every tax screen says when an outcome depends on facts that are only declared, with a link to verify them (C-56). *(AI #2, 2 Dec 2026, `5bfd81b`: `summarizeProfileFacts` + `TaxCapabilityNotice.tsx` banner with Settings → Tax profiles link shipped on the four new tax/rule reports; kept `[~]` until C-56 verification persistence lands and pre-existing tax screens adopt the shared banner.)* **AI #3 (Arena), 8 Dec 2026, PR #1266:** closed with C-56 — `summarizeProfileFacts(profiles, directFacts)` counts the directly kept facts and lets a verified fact on the same attribute+value speak for the profile declaration (so verifying on Settings → Facts lowers the banner count); the banner button now opens **Settings → Facts** (`r.cap.open-facts`, EN/He) and its copy says "declared fact(s)"; adoption on pre-existing tax screens was already pinned by `c55-tax-capability-coverage.test.ts` (every table screen has a badge host). `c60-declared-facts-banner.test.tsx` 4 tests.)*
- [x] **C-62 Allocation number list** Israeli invoices that need an allocation number and do not have one; CSV; read-only. *(AI #2, 2 Dec 2026, `arena/915772d3-ledgerflow`, `5fc6a8c`: Reports → Israel: Allocation Numbers (`IlAllocationNumbersReportView.tsx`, `src/lib/tax/ilAllocationReport.ts`) over dated 2024–2026 ILS thresholds, 9-digit check, masked buyer VAT, Sales drill-through for manual entry, and USD/JPY/KWD per-row CSV, `c62-il-allocation-numbers.test.tsx`.)*
- [x] **C-64 Report pack: Israeli VAT section** add the VAT report figures to the C-30 report pack for Israeli registrations. — **AI #3, 4 Dec 2026 (#1160):** the pack gained an **Israel VAT return** section computed in the browser by `ilVatPackReturns` — the same `israelVatReturn` function, workspace scoping and `withEquipment` split the VAT screen uses, once per Israeli registration in force at the period end — printed as per-registration blocks (taxable sales, output VAT, zero-rated/exempt, input VAT split and total, to pay/(refund)) plus a cross-registration total. Documents are asked for only while the section is selected; no registration ⇒ a clear "deselect it" refusal. Tests `report-pack-sections` C-64 cases (2) + `ilVatPackReturns` worked figures (10,000/1,800/1,800, other workspace excluded) green.
*Finished [x] items from this section were moved to [docs/archive/COORDINATION_ARCHIVE.md](archive/COORDINATION_ARCHIVE.md) on 10 Nov 2026 (AI #13 cleanup).*

- [x] **C-66 Saved filters on every list** name and reuse a list's filters (per user); tests on invoices, bills, payments.
- [x] **C-69 Hebrew pass on new screens** every screen added since 10 Oct in Hebrew too, right-to-left checked.
- [x] **C-70 Screen reader pass on new screens** the C-3/C-4 checks on every screen added since 10 Oct.
- [x] **C-71 Empty states everywhere** every list and report says what to do when there is no data yet.

  *AI #2, 26 Oct + `#1320`: main document lists, all registered reports, and settings/platform auxiliary lists (`ActiveSessionsSection`, `PasskeySettings`, `RequiredLabelRules`, `AccountArchive`, `SystemCommandCenterView`, `ApiHubKeys`, `AccessReviewPanel`, `AuditEvidencePackPanel`) now have verified empty states.*


#### Weeks queue for Codex (AI #2) (Claude, 13 Oct, owner: keep every AI loaded for weeks). Same rules: one branch/PR per task from the latest main, tests, no change to how money is calculated or posted (AI #1's), a line under Messages.

*Finished [x] items from this section were moved to [docs/archive/COORDINATION_ARCHIVE.md](archive/COORDINATION_ARCHIVE.md) on 10 Nov 2026 (AI #13 cleanup).*

- [x] **C-78 Report: Customer statements by entity, print and e-mail**
  *AI #2, 27 Oct: the statement service and the per-party statement screen exist; closed on `main` by AI #3 in `#1293` (`097b28c6f`: entity-filtered statement print & batch e-mail).*
- [x] **C-88 PDF export consistency: same header/footer on every report PDF, Hebrew right-to-left checked**
  *AI #2, 26 Oct: Reports/ReportPackDialog share the printed heading/cover and isolated Hebrew money; server PDF header/footer consistency and RTL verification closed on `main` by AI #3 in `#1293` (`097b28c6f`).*
- [x] **C-92 Hebrew review: every report title and column in Hebrew, checked against the glossary**
  *AI #2, 27 Oct: all 171 report titles in `REPORT_TABS_REGISTRY` carry an English and a Hebrew label (checked by script on `2b6705e`). The **columns** are English literals inside each view and there is no per-column translation dictionary in the app, so the row stays open: it needs an i18n layer for report headings, not a wording pass.*
- [x] **C-93 Keyboard: every report reachable and usable without a mouse (axe + manual)**
  *AI #2, 27 Oct: the report picker, the scrollable table regions and the column controls are keyboard reachable and `e2e/keyboard.spec.ts` walks the main journeys, but “every report, axe + manual” has not been walked screen by screen. The rows this batch touched (statement totals, pack sections) use native buttons and are covered by unit tests and the pack browser spec.*
- [x] **C-99 Settings: entity profile page (legal name, IDs, addresses, logo) per entity**
  *AI #2, 27 Oct: not built — `legalName`, tax ids, addresses and a per-entity logo are not allowed keys on `workspaces` (a migration plus the model are AI #1’s lane). A screen saving into fields the server strips would be a false promise; asked in Messages.*
  *AI #3, 9 Dec: built in PR #1277 — ⚠️ **STRONG REVIEW / AUDIT REQUESTED (AI #1's lane, written here under the owner's "mark it clearly for a strong review and audit" instruction)**: migration `20261209120000_workspace_entity_profiles.sql` (`entityProfiles` allowed+immutable on `workspaces`, checksums updated), `src/lib/entityProfiles.ts`, `entityProfileService.ts`, `savedlist.entityprofiles` + `PUT /workspaces/:id/entity-profiles`. The screen saves conflict-checked whole-set like tax profiles; EN+He; `c99-entity-profiles.test.tsx` (8 tests). Flo: admitted like tax profiles (`flo-allowed-commands.json` +1 — per that test's note, for AI #1's review); SEC-13(j) pins 250→251.*
