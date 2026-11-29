# Batch 10: components (585 files, ≈104,000 lines) (done, risk-targeted)

**Method.**
- Ran a pattern pass over all 585 files (`tools/groups.json`, keys starting with `10`): fixed `× 100` / `÷ 100` on money, `formatCurrency` without a currency, `parseFloat` on amounts, direct database writes, `dangerouslySetInnerHTML`, `window.open`, `href={...}` from data, date-only `new Date(...)` comparisons, and money reductions over store transactions without a posted-entry filter.
- Read every flagged money site where it computes, and rendered the real components or their parsers in probes (P-10-1 … P-10-5).
- Components mostly display server results or call `lib/` functions (batch 08). The risk is where a component does its own money arithmetic or input parsing; that is what was read in full. Pure layout, i18n strings, icons and static help pages were skimmed only.

## Findings

| ID | Sev | Short |
|---|---|---|
| PR-061 | Medium | Quick entry (Magic entry) posts yen 100× too large and dinars 10× too small. P-10-1. |
| PR-062 | Low-Med | Invoice and bill lists show foreign document amounts in the home currency (and scale). P-10-2. |
| PR-063 | Low-Med | Dashboard safe-to-spend subtracts bills at face value, ignores partial payments and currency, and subtracts default reserves nobody entered. P-10-3. |
| PR-064 | Low-Med | 13-week forecast opening cash, landed-cost freight and hiring-salary boxes read typed amounts as hundredths. P-10-4. |
| PR-065 | Low-Med | Register Min/Max amount filters and the AI query filter are on the wrong scale outside two-decimal currencies. P-10-5. |

Extensions:
- **PR-053:** report CSVs that write `(cents / 100).toFixed(2)`, plus (batch 10) the Trial Balance, Balance Sheet and Cash Flow Excel exports (`/ 100` under a `Currency:` header; the P&L export uses `minorToMajor`) and the cycle count CSV.

## Read and found correct
- **Payments:** `ReceivePaymentModal` uses `currencyDigits` / `minorToMajor` for the payment currency and converts with the document's rate; `BulkPaymentDialog`, `LoansView`, `EstimateDepositDialog`, `TransferModal` and `LandedCostPostPanel` parse with the currency.
- **Reconciliation:** `ReconciliationWizard` reads the statement balance with `TruthEngine.parseAmountToCents(..., booksCurrency)` (MU-01) and uses posted entries only.
- **Amount parsers that pass a currency:** `Inventory`, `BudgetManager`, `SpreadDialog`, `FreeInvoiceMaker` (formats with the chosen currency).
- **Payroll components (`hr/`):** no fixed `× 100`; amounts come from server pay runs.
- **Dashboard:** `BooksSafeCard` uses `runDataChecks` (batch 08); the Sales summary cards convert with `owedInBase`.
- **Estimates list:** estimates are saved in the workspace currency (`EstimatesView.tsx:60,141`), so formatting in it is right.
- **Server-backed reports:** expense by category, income by source, customer/vendor/contact balance summaries and transactions by reference read `useServer*` hooks; the party-transactions helper calls a `lib/` function with the currency.
- **Round trips that cancel out:** `CashFlowPredictor` history and forecast columns (`/100` then `×100`), `ProjectProfitMatrix` tooltip (`IntelligenceCenter` `/100`, `ChartFrame` `majorMoney ×100`).
- **HTML and links:** `EmailSettings` preview HTML comes from `renderEmail`, which escapes template text and values (checked with `<img onerror>` and `javascript:` input); attachment and vault links go through `safeDownloadDocumentUrl` (https or non-executable data URLs only); portal pay links are server-built `/i/<token>`; report source links are static data. `window.open` is used with blob URLs or a blank tab only (`OrderDeliveryDialog`, `PdfPreviewModal`, `BrandingSettings`). `CloseReportLink` is an internal link.
- **Direct writes:** the only store writes from components are guest/demo `localAdd` / `localUpdate` (`InboxView`, `BudgetManager`); no component calls the database directly.
- **Client PDF/print views** (`GeneralLedgerView`, `JournalView`, `TrialBalanceView`, `StatementView`, `YearEndPackView`, etc.): no fixed `/ 100`.

## Minor candidates (not registered)
- **`ProjectProfitMatrix` axis ticks:** values are minor / 100, so a JPY axis shows 50 for ¥5,000 (the tooltip is right).
- **`RecurringTransactionsView.tsx:150`:** "due in the next 7 days" count parses `nextOccurrence` as UTC midnight (off by an evening in US time zones). Count only.
- **`TaxReserveWidget.tsx:122,138`:** the daily message prints "$" and divides by 100 (part of PR-063 and the PR-059 class).
- **`ReconciliationWizard`:** reconciles in home-currency amounts; a bank account kept in another currency would be compared with home figures. Design limit; not probed.
- **`AICommandCenter` / `IntentResolver`:** "grand", "k" and "million" multipliers are applied by substring (`'mil'` matches "milk"). Search only.
- **`billColumns.tsx:111`** is PR-055's site (no new row).

**Result:** 5 new findings (PR-061 … PR-065) and one extension (PR-053).
