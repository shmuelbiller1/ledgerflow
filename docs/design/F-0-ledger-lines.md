# F-0: Finish the ledger-lines table

Status: **Proposed design for AI #1 review** (AI #21, 1 Jan 2027 — design only; no code,
migration or database update here).

## 1. What the user sees today and why it is wrong

`public.transaction_lines` already exists (DB-1, `20261130020000`; label fix `20261224040000`;
currency/rate fixes `20261202120000`, `20261225030000`). A trigger keeps it in step with
`transactions`; existing entries were copied in. Today only the restore check uses it
(`src/server/db/pg/transactionLinesProjection.ts`, `workspaceRestoreService.ts`) and tests.

The General Ledger screen and every report still build lines from the `transactions` JSON
documents (`computeGeneralLedger` in `src/server/reports/computeReports.ts`,
`GeneralLedgerView.tsx`). **No report reads the table.** The user has one flat ledger computed
from loaded JSON, not from the durable line table; when the browser list is capped, the label
filter is unavailable. The table also cannot support F-1 to F-4 as it stands: it has no typed
company, currency or rate, no database check that copied lines balance, and no checked rule for
real dates, known currencies or unique invoice numbers. Without this foundation, each report
would parse JSON per row.

## 2. What the table must show and do

Keep **one** table. Do not build a second lines table or replace the JSON in `transactions`: the
trigger stays the only writer and `lf_rebuild_workspace_transaction_lines` copies existing rows
after each change.

| Column now | What it holds | F-0 adds or checks |
|---|---|---|
| `workspace_id`, `transaction_id`, `line_idx`, generated `id` | Line key, in JSON array order. | No change. |
| `book_date` | `left(date, 10)`. | Real calendar day on new or edited rows; never rewrite old dates. |
| `is_postable` | Matches `isPostable()` (draft, void, failed, deleted, ghost, forecast and year-end close are false). | No change. |
| `account_id` | Line account id. | No change; reports join the chart for type and name. |
| `amount_cents` | Line amount in the entry currency, minor units. | Add typed `currency`. |
| `base_amount_cents` | Home-currency amount, minor units, CUR-1 rounding. | No change. |
| `party_id` | Line party, else the entry party. | No change; F-4 and F-7 use it. |
| `project_id` | Resolved project label. | No change. |
| `dimensions` | Complete resolved label map, including company. | Keep it; add typed `company_id` from the workspace's `isWorld` axis (prefer id `world`, else first `isWorld`); `null` when absent. Index `(workspace_id, is_postable, company_id, book_date)`. Add `exchange_rate` (positive line/entry rate, else `1`). |

The five-shop **Location** example still works: the five values stay in `dimensions`, and
`project_id`/`company_id` are empty unless their labels are set. Reports must still show the same
date, description, reference, debit, credit, running balance and label filter.

**Reports that should read it, in slices after parity is shown:** trial balance, accrual profit
and loss, balance sheet, cash flow, by-label/by-project/by-company reports, budget-vs-actual,
general ledger, and the trial-balance checks in books health and month-end. Keep document reads
for sales by product/customer, aging, open documents, tax summaries and the payment ledger.
Cash-basis profit and loss keeps its settlement logic over payments and entries. Sandbox reads
use `sandbox.transaction_lines` through the same server query; the browser never reads either
table directly.

**Database checks:**

1. **Every postable entry balances.** For each `transaction_id` with `is_postable = true`,
   `sum(amount_cents) = 0` and `sum(base_amount_cents) = 0` at commit. Reject a write that breaks
   this, naming the entry and difference. Drafts, void, forecasts and ghost fixtures stay
   non-blocking. Preflight existing postable rows first; report hits and do not auto-correct.
2. **Balance per company is a warning until F-3.** Group `base_amount_cents` by `company_id`,
   with a separate `(no company)` bucket. A non-zero balance is a structured warning in the
   command/import result, books health and month-end attention — never a blocker, never a silent
   balancing line. The same helper becomes a blocker after F-3 adds due-to/due-from.
3. **New-write rules after checking existing rows.** Preflight live rows, list hits to the owner
   and leave historical data unchanged; keep a rule non-blocking until the owner fixes or maps
   those rows. Rules: a real `YYYY-MM-DD` date (a stored datetime must start with a real day); a
   known ISO 4217 currency when present, refusing placeholders such as `ZZZ`, `XXX` and `XTS`
   (an unnamed old workspace stays USD until the owner sets it); and an invoice number unique per
   workspace, trimmed and case-insensitive, ignoring empty numbers and `void`/`cancelled`
   invoices, with drafts still holding their number. Existing TB-14 checks already refuse bad
   dates/currencies and warn on a repeated number; F-0 adds the database preflight and unique
   rule.

## 3. Files and areas that change

- **Database:** new migration `supabase/migrations/<timestamp>_f0_ledger_lines.sql` (never edit
  an applied migration) changes the extractor and projection, adds typed columns, the balance
  check and preflight helpers; `supabase/tests/rls.test.sql` adds the database proof.
- **Accounting area:** `src/areas/accounting/domain/` and `server/` own the projection contract,
  balance helper and company warning; `src/areas/accounting/server/workspaceDataChecks.ts`
  exposes the warning to health and month-end.
- **Reports area:** `src/areas/reports/domain/` and `server/` own shared line queries; existing
  `src/server/reports/computeReports.ts`, `labelledReports.ts`, `src/server/routes/reportRoutes.ts`,
  `balanceRoutes.ts`, `src/server/services/registeredReportsService.ts` and
  `registeredOperationalReports.ts` move slice by slice. `src/components/ledger/GeneralLedgerView.tsx`
  and `src/hooks/useServerGeneralLedger.ts` keep the same screen contract on the new read.
- **Sales, Purchases and Banking areas:** `src/areas/sales/`, `src/areas/purchases/` and
  `src/areas/banking/` command guards own invoice number, date and currency refusals, using
  `src/lib/isoCurrencyReference.ts`, `src/lib/currencyMinorUnits.ts`, `src/lib/txFilters.ts` and
  `src/lib/dimensionUtils.ts`. New files go to final area homes, not old folders.

## 4. Tests that prove it

**Must stay green:** `src/tests/ext1-db1-ui3-batch4.test.ts`,
`cur4-projection-minor-unit-rate.test.ts`, `one-label-truth-postgres.test.ts`,
`foreign-rounding-postgres.test.ts`, `correct-currency-postgres.test.ts`,
`move-home-currency-postgres.test.ts`, `audit-f6-f7-restore.test.ts`,
`sec11-restore-proof.test.ts`, `h02-restore-isolation-postgres.test.ts`,
`us-purchase-tax-postgres.test.ts`, `sandbox-batch-isolation.test.ts`,
`security-sec13l-outbound-and-sql-surfaces.test.ts`, `src/tests/tb14-refused-inputs.test.ts`,
and `supabase/tests/rls.test.sql`.

**New proof tests with the F-0 build:** `src/tests/f0-ledger-lines-postgres.test.ts` proves the
typed `company_id` (including a renamed `isWorld` axis and `(no company)`), `currency` and
`exchange_rate` in JPY and KWD, the balance check refusing an unbalanced projection while
allowing a draft, the company warning not blocking, the date/currency/duplicate-invoice rules at
the database layer, and a preflight that finds planted bad rows without rewriting them. Report
slices add parity tests proving the `transaction_lines` result equals the JSON path on the
five-shop Location fixture and in JPY and KWD. Restore/rebuild tests prove no drift.

## 5. Out of scope

No second table; no replacement of `transactions`; no new screen or redesign; no F-1 year-end
close, F-2 elimination reports, F-3 due-to/due-from blockers or F-4 customer-currency statements
beyond the columns and checks they need; no automatic rewrite or merge of existing dates,
currencies or invoice numbers; no report calculation changes except the later table-read slices;
no database update in this design branch.

## 6. Question for the owner (safe defaults)

1. **Company key:** use the workspace's `isWorld` axis id (prefer `world`) as typed `company_id`
   and keep the full label map. **Safe default:** first `isWorld` axis; no company stores `null`
   and appears as `(no company)`.
2. **Unique invoice numbers:** one per invoice in a workspace, trimmed, case-insensitive,
   non-empty; exclude `void` and `cancelled`; drafts still hold their number. **Safe default:** if
   preflight finds duplicates, report them and do not add the unique rule until the owner decides.
3. **Company imbalance before F-3:** warning only in the command/import result, health check and
   month-end attention; never a blocker. **Safe default:** keep it a warning until F-3 exists.
4. **Currency and rate columns:** add `currency` and `exchange_rate` in the same migration as
   `company_id`. **Safe default:** add them now so reports never parse JSON for them.
