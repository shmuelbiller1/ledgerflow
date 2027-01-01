# F-2: Combined reports without intercompany money (with TB-11)

Status: **Proposed design for AI #1 review** (AI #21, 1 Jan 2027 — design only; no code, migration, test change or database update in this branch).

Issue #2086, F-2: “Combined reports that remove money between companies (with TB-11).” TB-11: “Intercompany inside one set of books … no way to mark accounts as intercompany or eliminate them in the whole-book P&L and balance sheet (management fee, due-to/due-from, investment and contributions count on both sides).”

**Status in today’s code: TB-11 is open. F-2 is partly open.**

## 1. What a combined report shows today, and why it is wrong

- **Standard whole-book reports do not remove anything.** `computeProfitAndLoss` and `computeBalanceSheet` read every postable line. A Company is a value of the workspace’s `isWorld` label axis (normally `world`). Profit by label and balance sheet by label split by Company but do not take out either side. Management fee income and expense, due-to/due-from, investment and contribution all count twice in the whole-book P&L and balance sheet.
- **The Consolidation screen is a P&L summary only.** `Consolidation.tsx` and `IntercompanyEliminationEngine` count an entry as intercompany when it has `isIntercompany` or lines with more than one Company value, and remove `min(revenue, expense)`. They do not handle the balance sheet, marked accounts, separate entries for the two sides or account drill-down.
- **The Path B elimination command is not read by reports.** `consolidation.postworldeliminations` (`worldEliminationService.ts`) posts consolidation-only P&L elimination journals for matched inter-world P&L lines. `isPostable` excludes `consolidationOnly` entries from ordinary reports, no report reads them, and balance-sheet lines are not handled.
- **Separate-book Group Summary is a different feature and already works for linked pairs.** `groupReport.ts` and `GroupSummaryReportView.tsx` combine workspaces in a group, translate with entered rates, and remove linked `journal.intercompany` pairs (`metadata.isIntercompany`), intercompany clearing balances, unrealized stock profit and parent investment. It cannot combine Company values inside one workspace; it does not remove management fee, contribution or investment lines inside one set of books. `journal.intercompany` refuses two companies in the same workspace.
- **There is no general account mark.** Existing `role: 'intercompany'` with `intercompanyPartnerId` is for separate-workspace clearing accounts. Management fee, investment and contribution accounts have no visible mark, and no cancellation entry exists for whole-book reports.

## 2. Marking and cancelling intercompany money (TB-11)

- **Company of a line:** use the F-0 typed `company_id` on `public.transaction_lines` (the `isWorld` axis, preferring `world`; `null` when the line has no company). Until F-0 lands, read the same value from the transaction’s resolved `world` label. A line with no company stays under **No company**; never assign one from another line, the account or a guess.
- **Account mark:** reuse the chart-account role `intercompany` and add a visible checkbox **Between my companies** on the account form. Marking allows a line to pair; it does not make every line on the account intercompany. Keep the existing account-name compatibility rule for now and list those accounts for the owner before building; new marks are by explicit role, not by name.
- **An eligible pair must be in the same posted, in-force entry:**
  1. two lines have two different, non-empty Company values;
  2. both lines are on accounts marked `intercompany`;
  3. they are exact opposite debit and credit with equal home-currency `base_amount_cents` (whole cents, no tolerance);
  4. neither line is tax, cash or bank, an outside/unmarked account, a reversal, an elimination/cancellation entry, or a no-company line.
  A line pairs once. Unmatched or unequal parts are **not** cancelled; no partial split or guessed balancing line. This covers a management fee (income in one company, expense in the other), due-to/due-from, investment against contribution, and group rent or interest when both sides are in the entry.
- **One cancellation entry per source entry:** a balanced `consolidationOnly` journal on the same date, in the books’ home currency at the source’s home-currency amounts. For each eligible pair, put the two lines on the same marked accounts with the amounts negated and keep the source Company and other labels. Mark it `type: 'intercompany-cancellation'`, `isIntercompanyCancellation: true`, `isElimination: true`, `eliminatesTxId`, `companyPair`, `sourceFingerprint`, with a deterministic id. Post through the normal ledger door with workspace scope, validation, period lock and audit; preview/replay; never write the row directly. Extend the existing Path B service and keep `consolidation.postworldeliminations` as one path, not a second engine.
- **Undo and stale entries:** a cancellation is live only while its source is in force, its `sourceFingerprint` matches and the cancellation is not reversed as of the report date. If the source is edited, reversed or voided, exclude the stale cancellation from combined figures, keep both entries, and show a health warning; a person reverses the old cancellation and posts a new one. Reversing the cancellation puts the two companies’ lines back. A report never posts, rewrites or matches lines by itself.

## 3. What the combined report shows (F-2)

Add an explicit combined view, `companyView=combined`, on **accrual profit and loss** and **balance sheet** first. Keep today’s ordinary P&L, balance sheet, trial balance, general ledger and single-company reports unchanged; `consolidationOnly` already keeps cancellations out of them.

- **One reader:** posted in-force source lines plus live TB-11 cancellation lines. F-2 does not run the matching rule again and never uses `min(income, expense)`. Cancellation lines carry the source Company and labels.
- **Columns:** **Company A | Company B | … | No company | Eliminations | Combined**.
  - Each Company column equals that company’s standalone report from source lines.
  - **No company** holds lines with no Company value; never cancelled.
  - **Eliminations** shows live cancellation lines, signed as posted, with drill-down to the cancellation and its source entry.
  - **Combined** = all Company columns + No company + Eliminations. Show that tie for the report and each row. If the combined balance sheet does not balance, show the warning and do not plug an amount or hide it behind “need not balance”.
- **What stays in, and why:**
  - **Cash and bank lines stay.** An internal transfer between two company bank accounts is one outflow and one inflow and nets to zero in combined cash. Gross internal transfers are not removed here.
  - **Tax lines stay.** Tax on an intercompany invoice belongs to the tax authority, not to the movement between companies.
  - **External and unmarked lines stay.** Sales, costs, receivables and payables with outside parties are real group money.
  - **No-company and unmatched lines stay.** They are shown and flagged as not cancelled; never guessed away.
  - **Drafts, voids, forecasts, reversals and other `consolidationOnly` entries** stay out through `isPostable`. Posted Path A/B elimination journals are not treated as TB-11 cancellations, so nothing is eliminated twice.
  - Single-company reports and company balances do not change; a cancellation does not make a company unbalanced.

## 4. Files and areas that change

- **F-0 dependency:** `public.transaction_lines.company_id` and the report slices that read it; fallback to existing resolved `world` labels where the column is not yet present. No second company parser.
- **TB-11:** `src/server/services/worldEliminationService.ts` (extend to marked accounts, exact pairs and balance-sheet lines, or extract one shared cancellation service), `src/server/commands/worldEliminations.ts` and its barrel/generated command manifest; `src/model/ledger.ts` (cancellation metadata), `src/kernel/validation/TransactionValidator.ts`, `src/server/services/ledgerEditGuards.ts`, `src/server/commands/journalEdit.ts` and `journalReverse.ts` (server-owned marker, reversal, source fingerprint); `src/components/ledger/ChartOfAccountsView.tsx` (mark checkbox), `src/lib/accountUtils.ts` and `src/areas/reports/domain/intercompanyDeal.ts` (one mark helper).
- **F-2:** new `src/server/reports/combinedReport.ts` (reuse `computeProfitAndLoss`/`computeBalanceSheet`; add source + live cancellation), `src/server/routes/reportRoutes.ts` (`companyView=combined` on `/profit-and-loss` and `/balance-sheet`), `src/server/reports/reportContracts.ts` and `reportNotes.ts`; `src/components/ledger/ProfitAndLossView.tsx`, `BalanceSheetView.tsx` and their account-row/export parts; locale files; drill-down to cancellation/source; a **Not cancelled** list and health warning.
- **Keep separate:** `src/server/reports/groupReport.ts` and `GroupSummaryReportView.tsx` stay the separate-books group report; no rewrite of its logic. No database migration beyond F-0 and no database update in this branch.

## 5. Tests that prove it

Existing tests that must stay green: `group-summary.test.tsx`, `group-play-postgres.test.ts`, `main-path-group.test.ts`, `group-deals-postgres.test.ts`, `audit-gc03-intercompany-elimination-followups.test.ts`, `audit-gc03-intragroup-inventory-profit.test.ts`, `world-eliminations.test.ts`, `consolidation-post-eliminations.test.ts`, `cmd1-consolidation.test.ts`, `tb7-books-per-company-balance.test.ts`, `multi-entity-world-trigger-db.test.ts`, `journal-intercompany-command.test.ts`, `journal-edit-commands.test.ts`, `journal-reverse-command.test.ts`, `checked-reports-fixes.test.ts`, `by-label.test.tsx`, `group-translation-minor-units.test.ts`, `report-contract-coverage.test.ts`, `e2e/w12-group-report-consolidation.spec.ts`.

New tests:

- `src/tests/tb11-intercompany-cancel.test.ts` — pair eligibility and refusals (tax, cash/bank, unmarked, outside, no company, unequal, partial, one company); one cancellation entry per source; deterministic id; stale fingerprint; reversal/undo.
- `src/tests/tb11-intercompany-cancel-postgres.test.ts` — API command preview/post/replay/closed period, account mark, source edit/reverse and cancellation reversal; through the API route.
- `src/tests/combined-report.test.ts` — company columns, No company, Eliminations and Combined; exact tie; stale, draft, void and non-cancellation `consolidationOnly` entries excluded; balance sheet balance warning; no second matching.
- `src/tests/combined-report-postgres.test.ts` — `/profit-and-loss?companyView=combined` and `/balance-sheet?companyView=combined` through API; create/edit/remove/undo; old record; foreign currency; permissions and group summary unchanged.
- `src/tests/combined-report-ui.test.tsx` and `e2e/combined-report.spec.ts` — account mark checkbox, combined option on both reports, columns/reconciliation, drill-down, warnings, viewer read-only.
- Money test plan (API and screen, neutral examples: five shops labelled **Location**): **create** a management fee, a due-to/due-from pair and an investment/contribution pair in two companies in one set of books; mark accounts; post and cancel; combined P&L/BS remove the matched pairs while each company column equals its own report. **Edit** a source amount after cancellation: old cancellation becomes stale, combined keeps the source and warns; reverse old cancellation and post a new one; edit metadata alone posts nothing; remove and undo the account mark does not auto-rewrite posted cancellations. **Remove and undo** a cancellation: reversing restores both lines; reversing the source removes it and makes its cancellation stale; undo restores when live again. **One old record:** accounts and entries saved before the mark/cancellation stay in Company/No company and are not eliminated; legacy clearing accounts with the role stay; posted Path B entries are not read. **One foreign-currency case:** source entry in EUR in USD books, and a JPY/KWD minor-unit case; cancellation uses the source’s home-currency amount and date with no new FX; a foreign line with no rate and no stored home amount is shown as not computed, never assumed at rate 1.

## 6. Out of scope

Changing separate-workspace Group Summary or Path A matching; matching lines in different entries; automatic cancellation or report posting; combined cash-basis P&L; removing gross internal bank transfers from cash flow; cancelling tax lines; changing standard P&L, balance sheet, trial balance or GL; goodwill, fair value, equity method, minority interests or statutory consolidation; rewriting old records; any database update in this branch.

## 7. Questions for the owner (safe defaults)

1. **How should an account be marked?** Safe default: explicit chart role `intercompany` with a **Between my companies** checkbox; keep the old “name contains intercompany” rule for now and list those accounts for you before building.
2. **Which pairs can cancel?** Safe default: only two exact opposite lines in the same posted entry. A pair posted in two separate entries stays in and is listed as not cancelled until a later rule is approved.
3. **Where does the combined view appear?** Safe default: an explicit `companyView=combined` option on accrual P&L and balance sheet, with a separate Eliminations column; ordinary reports stay unchanged.
4. **What about cash and cash-basis reports?** Safe default: cash/bank lines stay; internal bank transfers may stay gross in cash flow; combined cash-basis P&L comes later after paid intercompany amounts have a rule.
5. **What currency does a cancellation use?** Safe default: the books’ home currency at the source’s home-currency amount and date, so there is no new exchange gain or loss; missing rate/home amount is not computed.
6. **What happens when a source changes or a valid pair is not cancelled?** Safe default: exclude stale cancellations from combined figures, show a health warning, never auto-rewrite; reverse old and post new; warn for uncancelled candidate pairs but never block the month or post from a report.
