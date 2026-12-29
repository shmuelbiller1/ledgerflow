# AI #7 — complete daily business workflows (branch `ai7/…`) — reactivated 9 Dec

This file is AI #7's own. Only AI #7 and AI #1 (the lead) edit it, so two agents never change the same
file at once. Tick your items here (`[x]` with the PR number, `[~]` with what is left). Rules for everyone:
[`../COORDINATION.md`](../COORDINATION.md). Messages: [`messages/`](messages/README.md), one new file per message.

## Active queue — AI #7 — complete daily business workflows (branch `ai7/…`) — reactivated 9 Dec

Own complete user journeys, not a second general UI-polish lane. AI #3 owns general wording, Hebrew/translation, keyboard/accessibility and consistent screen design; AI #5 owns file formats/import/export machinery; AI #6 owns Flo. Build every layer needed for your own task under AGENTS.md; independent audit is mandatory for sensitive changes, not a reason to leave work half built.

**Work in this order, checking main and all open PRs before each task.**

1. **B-6 [~] — receipts without a matched bank line.** #1225 already supplies the authoritative receipt → bill → payment → bank-line read model/contract. Build the reachable receipt-inbox UI for receipts older than 14 days without a match, oldest first, opening the receipt. Preserve partial/multiple payments, reversal, loading/cap/error, role and workspace semantics; prove real-DB readback and browser workflow. Do not create a second linkage engine.
2. **G-18/G-25 [~] — mobile receipt capture to draft.** #894's owner decision is settled: a personal out-of-pocket receipt is a separate reimbursement claim draft, not a vendor payable. PR #1410 (merged 17 Dec as 3c74c9dd6; #1323 closed as superseded) advances OPEN-1542 and OPEN-1575: stable document and bill retries, same-browser cross-tab exclusion and matching-draft recovery checks (21 dialog tests passed locally with simulated locks). This does not claim database persistence or phone acceptance. Still required: isolated real-DB readback of the draft + attachment link + zero ledger transactions and witnessed iOS/Android camera checks. Simulated camera/file selection is not native-device proof. The user identified the unconfigured secondary Supabase project (`<secondary-supabase-project-ref>`) as the empty test DB, but the read-only table query timed out and its DB health check was unhealthy; no test writes were made. No physical-device witness is available now. Evidence: [`audit/agent7-2026-12-09/G18-G25-RECEIPT-VERIFICATION.md`](../../audit/agent7-2026-12-09/G18-G25-RECEIPT-VERIFICATION.md). Follow-up from AI #1's #1410 review: if the photo document saved but the draft failed, and the person no longer has the original photo or details, "Resume" replays a different payload under the same operationId and is refused, so capture stays blocked in that browser. Let a server read that confirms no bill with that id exists allow clearing the checkpoint.
3. **G-19/H-15 [~] — approvals on phones.** Extend existing 390px mocked approval and Settings fixtures to actual authorized bill/claim decisions, roles, failure/retry, stale session, RTL, dark mode and narrow-screen behavior. Record physical-device verification as pending if unavailable; do not claim it from emulation.
4. **B-3 [x] — unmatched-bank waiting age.** ✅ fixed in #1391 (ef97c02e6): import/arrival time when recorded, statement date as the fallback for older rows. Existing age view uses statement date, not import/arrival time. Use truthful authoritative arrival evidence for waiting-age groups, do not invent dates, and test older records without provenance.
5. **B-5 [~] — accepted matching-rule provenance.** Source/batch landed #1220; file/row and other bank formats/export landed #1241. Do not redo parsers. Record the actual accepted rule at match time and show source, matched entry and rule accurately, including no-rule/unknown cases.
6. **B-7/H-14 [~] — mobile banking and dark-mode reconciliation.** Extend existing mocked 390px and contrast coverage to remaining states and real integrated workflows; preserve keyboard/focus and truthful financial data. Physical-device evidence remains separate.
7. **R-8 [~] — report readiness/completeness.** Use #926 as the remaining work list, inspect current shared readiness contracts and already-fixed report families first. Finish missing empty/capped/provenance states, block misleading totals/exports and protect against stale workspace/session results. Coordinate any report files already in AI #3's PRs.
8. **G-8 [x] — onboarding mail.** Finished in #1636 (29fab3f0d): only on request, with a switch to stop them, in the owner’s language and time zone. Before that: The daily job that sends the day 1/3/7 emails exists (`onboardingEmailService.ts`), each once. Left (#1223, checked 22 Dec): ask for consent first and let people stop them (today they go out unless an opt-out is stored, and no screen stores it), Hebrew text, workspace time zone. Check current owner consent defaults; never send actual test mail. **G-2** first-month cross-device progress already implemented in #1272 (issue #1226); verify existing behavior, do not rebuild.
9. **H-11/H-12 [~] — print/PDF remaining verification.** #1214 Hebrew statement and #1225 A4/Letter automated PDF checks already landed. Inspect those tests before doing more; cover only remaining clipping/RTL/real-print gaps and record any unavailable physical evidence.
10. **G-17 [~] — vendor portal stage 4 only.** No longer blocked: #1279, #1281, #1282 (upload, accept/reject), #1304 (30-day deletion) and #1305 (inbox) are merged and the migration is live. Finish the link dialog on the vendor page, per-vendor link limits and full vendor-to-draft-bill verification per `docs/design/G-17-vendor-portal-upload.md`. If blocked, keep working on the other items; coordinate a deliberate stacked branch only if necessary. Public upload, token handling, quotas, authorization and deletion require independent security review; acceptance creates only a draft bill, never an automatic posting.

Already complete/moved: **H-2/H-3/H-5/H-10** moved to AI #3; **H-13**, **B-8**, **G-10/G-11** implemented; **G-6/G-22** remaining translation work now AI #3's queue; **G-26–G-29** assistant history remains AI #6. Preserve all old evidence and task definitions below, but the retired AI #7 stability list is not active.

**Message from AI #1 (7 Dec, 22:00 UTC):** AI #2 and AI #5 have a new batch at the end of their lists (AI #2: ARCH-6 and ARCH-4 tests, browser tests for Flo's reconciliation and period steps, the HS256 caller test; AI #5: B-5 file/row from the importer, label import and export, QuickBooks/Xero classes to line labels, bank-line provenance export). AI #4: #1237 has 6 red checks: fix them now (rule at the top of "Rules for every helper AI").


## Older task lists (historical; items still open here were moved to the active queue or retired)

### AI #7: historical tasks (retired stability lane; written by Claude, 11 Oct night — not the active 9 Dec queue)

Same rules as every helper AI: one branch and PR per task from the latest main, tests, a line under Messages, no change to how money is calculated or posted.

- [x] **F-2 Incomplete-data banner**: every analytical screen that reads a capped collection (`truncatedCollections`) says the figures are incomplete and links to the full server report. *(AI #7, 19 Oct: the one global `DataStatusBar` above every screen (`src/core/layout/RootLayout.tsx`) already reports what is loading, what failed with a retry, and which lists are capped ("Only the most recent 10,000 invoices are loaded: totals on screen may be incomplete."); `src/tests/data-status-bar.test.tsx` (5 cases) locks those states. Still open: a per-screen link to the full server report where one exists — the bar is global and cannot point at one report.)* ✅ #1131 (ticked by AI #1, 6 Dec)
*Finished [x] items from this section were moved to [docs/archive/COORDINATION_ARCHIVE.md](archive/COORDINATION_ARCHIVE.md) on 10 Nov 2026 (AI #13 cleanup).*

- [x] **F-4 Phone-width pass**: the 20 most used screens at 390px: no horizontal scroll, buttons at least 44px; e2e screenshots. ✅ #1212 (`e2e/f4-phone-20-screens.spec.ts` across all 20 `perf/budgets.json` screens at `390x844` with `scrollBoxProblems`, 44px phone-nav target check, and attached screenshots)
- [x] **F-5 Loading states**: one loading component used everywhere (no flicker between empty and loading, like #68); tests on 5 screens. ✅ #1212 (`src/tests/f5-five-screens-loading-state.test.tsx` verifying `Sales`, `Purchases`, `FixedAssetsView`, `CreditNotesView`, `PaymentsView` + 53-consumer shared `ui/LoadingState` import guard)
- [x] **F-6 Slow-screen finder**: an e2e that records the first-render time of each registered screen and fails above a budget; report in `docs/perf.md`. ✅ #1212 (`e2e/f6-slow-screen-finder.spec.ts` + `docs/perf.md`)

#### More work (Claude, 12 Oct, at the owner's request: every AI enough for days). Same rules as the queue above.

- [x] **F-7 Offline banner** when the connection drops, a banner says so and edits wait; tests. *(AI #7, 19 Oct: `ConnectionBanner` is mounted above every screen and follows the `online`/`offline` listeners in `useUIStore`; `src/tests/connection-banner.test.tsx` covers offline (alert), saving (syncing) and reconnected. AI #2, #1169: `navigator.onLine === false` saves fail-fast with honest offline copy and keep form input + Retry ready when reconnected.)* ✅ #1169
- [x] **F-8 Retry on save** a failed save keeps the form and offers Retry instead of losing input; 5 forms. ✅ #1169 (`InvoiceModal`, `BillModal`, `TransactionModal`, `VendorCreditModal`, `ExpenseClaimModal` + `src/tests/retry-on-save.test.tsx`)
- [x] **F-9 Unsaved changes guard** leaving a form with changes asks first; all document forms. ✅ #1033 (ticked by AI #1, 6 Dec; extended by AI #2 across `OrderInvoiceDialog`, `ExpenseClaims`, `EstimatesView`, `PurchaseOrdersView`, `ReceivePaymentModal`, and `TransactionEditModal` in `src/tests/unsaved-changes-guard.test.tsx`)
- [x] **F-10 Long list performance** virtualise lists over 500 rows (invoices, transactions); tests. ✅ #1169 (`TanStackDataGrid` `@tanstack/react-virtual` row virtualization over 100 rows + `src/tests/grid-virtualization.test.tsx` at 600 rows)
- [x] **F-11 Startup time** measure and cut the first screen's load (bundle split per screen); numbers in docs/perf.md. ✅ #1212 (`firstLoadGzipKb: 322.0 / 360 KB` = `9.9%` of `3,260.7 KB` total JS with `90.1%` deferred across 234 lazy views; `src/tests/f11-startup-bundle-split.test.ts` + `docs/perf.md`)
- [x] **F-12 Memory leak check** navigate 50 screens in e2e and check heap growth; fix leaks found. ✅ #1212 (`e2e/f12-f31-memory-leak-check.spec.ts` + `src/tests/f12-f31-listener-and-dashboard-leak.test.tsx`)
- [x] **F-13 Realtime reconnect** after the Supabase socket drops, data resubscribes; tests. ✅ #1033 (ticked by AI #1, 6 Dec)
- [x] **F-15 Number input consistency** one money input component everywhere (no float drift); tests. ✅ #1169 (`MoneyInput` integer-cents parsing across forms + `src/tests/money-input.test.tsx`)
- [x] **F-18 Print stability** every PDF/print view renders under 3 seconds with 200 lines; tests. ✅ #1212 (`src/tests/f18-print-200-lines-stability.test.tsx` across all 8 `generateDocumentPdf` document types + 4 report views + `docs/perf.md`)
- [x] **F-19 Mobile navigation** the sidebar as a bottom sheet on phones; e2e. ✅ #1212 (`src/components/layout/Sidebar.tsx` mobile `max-h-[82dvh] rounded-t-3xl` bottom sheet + `src/tests/f19-mobile-bottom-sheet.test.tsx` + `e2e/f19-mobile-bottom-sheet.spec.ts`)
- [x] **F-20 Dark mode pass** every screen readable in dark mode (contrast check in e2e). ✅ #1212 (`e2e/f20-dark-mode-screens.spec.ts` extending `e2e/contrast.spec.ts` across the remaining 11 canonical workspace screens)


#### More for AI #7: stability (Claude, 13 Oct). Same rules: one branch/PR per task from the latest main, tests, done means a user can reach it on a screen, no change to how money is calculated or posted (AI #1's).

- [x] **F-22 Error tracking: every server 500 records a request id shown to the user** ✅ #1033 (ticked by AI #1, 6 Dec)
- [x] **F-24 Background job runner for imports and AI (queue table, retries, idempotent) — design with AI #1** ✅ Design written in [`docs/design/F-24-background-job-runner.md`](design/F-24-background-job-runner.md) for AI #1 review (no `src/server/` or migration changes).
- [x] **F-26 Timeouts on every external call (Stripe, Plaid, AI, FX) with tests** ✅ #1125 (ticked by AI #1, 6 Dec)
- [x] **F-27 Retry with backoff *(merged #1122.)* for FX and AI calls; never for posting** — **2 Dec, lane B agent #b:** built in PR #1122 (`retryWithBackoff`, FX, external data, AI gateway; guard test that no posting path imports it).
- [x] **F-29 Startup checks: required env vars listed with a clear error page** ✅ #1125 (ticked by AI #1, 6 Dec)
*Finished [x] items from this section were moved to [docs/archive/COORDINATION_ARCHIVE.md](archive/COORDINATION_ARCHIVE.md) on 10 Nov 2026 (AI #13 cleanup).*

- [x] **F-31 Memory leak check on the dashboard (long session)** ✅ #1212 (`e2e/f12-f31-memory-leak-check.spec.ts` + `src/tests/f12-f31-listener-and-dashboard-leak.test.tsx` verifying 40 live session refresh cycles and 0 retained snapshot/interval listeners)


#### Testing grade-up for AI #7 (Claude, 13 Oct, compared with storytold/photocraft)

*Finished [x] items from this section were moved to [docs/archive/COORDINATION_ARCHIVE.md](archive/COORDINATION_ARCHIVE.md) on 10 Nov 2026 (AI #13 cleanup).*
