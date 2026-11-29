# Batch 08: `src/lib` (853 files, about 83,000 lines) (done, risk-targeted)

**Method.** This batch is too large to read line by line, so it was worked risk-first:
1. **Leads.** Every `src/lib` hit in `tools/scan-leads.md` (S1–S12) was followed up. The leads carried from batch 07 (1099 tool, tax reserve, cash conversion cycle) were finished.
2. **Algorithms.** All 58 files in `lib/algorithms` were grepped for sign handling (`Math.abs` on revenue, COGS and expense lines), hard-coded rates, thresholds and "$", and `reportingCurrency` use. The 11 that touch revenue were read where they compute.
3. **Root modules.** The 454 root modules were ranked by money-field density (`Cents`, `amountCents`, `rate`), and the top ~60 were read where they compute or write money. Every `csvMoney(` caller in the repository was listed.
4. **Import and export paths.** All statement parsers, the card, Xero, payroll and migration importers, and the OFX, CSV, lender, evidence and bank-file exporters were read where they turn text into minor units or minor units into text.
5. **Small folders.** `lib/db` (7 files), `lib/ai`, `lib/banking`, `lib/migrations`, `lib/rules` and `lib/algorithmInternals` were read.
6. **Not read.** `commandManifests.generated` (59 files) and `commandSchemas.generated` (223 files) are generated and were spot-checked only. `lib/i18n` (17 files) is translation text. `help/illustratedGuides.json` is content. The fixture files (`goldenTaxFixtures`, `goldenYearFixtures`, `receiptFixtures`, `sampleBusinessYear`, `countryDemoWorkspace`) are test and demo data.

## Findings registered

| ID | Severity | File | One line |
|---|---|---|---|
| PR-049 | Medium | `lib/algorithms/compliance-1099.ts` | "1099-NEC Contractor Totals" uses $600 (product table: $2,000 for 2026) and the bill date for the tax year. |
| PR-050 | Medium | `components/finance/TaxReserveWidget.tsx` + `lib/algorithms/tax-set-aside.ts` | The Dashboard tax set-aside ignores its slider (flat 21%) and counts reversals as profit: a $2,000 loss shows $3,780 to set aside. |
| PR-051 | Medium | `lib/corporateCardImport.ts:238` + `ExpenseClaims.tsx` | Card-statement claim lines: ¥5,000 becomes ¥50, KWD 1.250 becomes 12.500. |
| PR-052 | Medium | `lib/ofx-exporter.ts` | OFX writes home-currency hundredths under the account's `CURDEF`; `LEDGERBAL` is today's balance dated at the period end. |
| PR-053 | Low-Med | `cashForecast13Week`, `consignmentStock`, `duplicateBills`, `importAcceptance` (+15 `csvMoney` exports) | CSV exports and the migration acceptance check assume two decimals. |
| PR-054 | Medium | 7 algorithms (`dupont-analysis`, `cash-conversion-cycle`, `profitability-heatmap`, ...) | `Math.abs` per line: credit notes and reversals raise revenue and COGS (ROE 40% vs 10%). |
| PR-055 | Low | `components/purchases/billColumns.tsx:111` | Bills list shows "Overdue" on the due date (US time zones) and for drafts; the bill page disagrees. |
| PR-056 | Medium | `lib/lenderReadyPackage.ts` | The lender package certifies two-decimal and mixed-currency figures (¥1,000,000 → "10000.00 JPY"; EUR AR at face value). |
| PR-057 | **High** | `lib/paymentRun.ts:84` | The payment-run bank file writes KWD 1.250 as `12.50 KWD` (10× the bill) and ¥500,000 as `5000.00 JPY`. |
| PR-058 | Medium | `lib/intercompanyElimination.ts` + `Consolidation.tsx` | Consolidation counts drafts and forecasts and "eliminates" cash transfers from revenue and expense (net $110,000 vs $40,000). |
| PR-059 | Low | 18 files in `lib/algorithms` | Intelligence metrics print `$` + `/100` regardless of `reportingCurrency`. |
| PR-060 | Medium | `lib/xeroDocumentsImport.ts:128-143` | The Xero import in a JPY workspace inflates every amount 100×, as drafts. |

**Extensions to earlier findings:**
- **PR-038:** the public `GET /api/v1/metrics` and `/api/v1/metrics/summary` (`metricsAuditRoutes.ts:41,60,87,111,221`) have the same `type === 'revenue'` test. They return 0 revenue on the default `income` chart, and `cost_of_goods` accounts are never treated as COGS.
- **PR-048:** the 13-week tax-safe runway on the same screen (`ownerAdvisor.ts:150,248`) adds foreign-currency invoices and bills at face value, and uses a fixed 20% tax reserve.

Probes: P-08-1 … P-08-11 (all no-setup `npx tsx` scripts).

## Checked and found correct

- **Bank statement parsers:**
  - `camt053Parser` scales by `currencyDigits` and keeps the reversal sign right (`CdtDbtInd`, not `RvslInd`).
  - `StatementImporter.tsx:149-150` refuses QIF, OFX and CAMT in non-two-decimal workspaces, and the Israeli CSV path does the same.
  - `bai2Parser:101-106` refuses other-currency and non-two-decimal statements.
- **`salesReps.commissionLines`:** pro rata net of tax, converted with `convertMinorUnits` at the payment rate, group rates split by line.
- **`customerCreditLimits`:** only home-currency invoices count toward the limit, and others are listed separately (deliberate).
- **Other root modules:**
  - `exchangeRates` (last-used and history helpers).
  - `paymentVolumeFee` (matches the plan table; fixed caps are USD estimates).
  - `projectProfitability` and `customerLifetimeValue` (`toBaseCents`).
  - `reportGenerators` and `verticalAccounting` (`isPostable` + `lineAmount`).
  - `selfBalancingDimensions`, `statementChange`, `grossMarginByGroup`.
- **`israeliAnnualPartySummary.ts:244`:** `amountCents` is gross and the withholding is part of it (`paymentService.ts:483-490,550`).
- **`lib/db`:**
  - Supabase auth redirects use `window.location.origin`.
  - `localStore` is guest-only (sessionStorage).
  - `firestore.ts` builds PostgREST filters from field paths under RLS. The `.or()` at line 370 can break on a value with a comma, but cannot cross tenants.
- **`server/utils/zip.ts`:** entry names come from `documentRoutes.ts:107`, which reduces the document number to `[\p{L}\p{N}._-]`, so there is no path traversal.
- **`emailTemplates.renderEmail`:** escapes the text before building HTML. The settings preview uses fixed sample values, and real sends use server-built links.
- **`lib/ai/modelPricing`:** the `gpt-6-*` prices start 2026-11-23. `assistantModels.ts:50` refuses a model with no price on the day, so this is deliberate.
- **`lib/banking/ibanCountrySpecs`:** lengths match the SWIFT registry for the countries checked. `lib/migrations/dimensionNodesMigration` writes through a server command.
- **`lib/algorithmInternals`:** numeric helpers only (z-score, MAD, Benford first digit, PageRank, Newton, FFT), with no ledger logic.
- **`lib/rules`:** a tax-rule pack plus display helpers, with fixed regexes only.
- **`xeroDocumentsImport`:** in a KWD workspace the file is refused ("at most two decimals"). Unsupported, but not wrong.

## Minor candidates (not registered)

- **Dead code:**
  - `lib/mt940Parser.ts`: always ×100 and ignores `:60F:` currency; no production caller.
  - `lib/receiptMatcher.ts`: imported as `_scoreReceiptMatches` and unused.
  - `lib/verticalAccounting.ts:273` `computeOwnerStatement`: `type === 'revenue'` makes gross rent 0 on the default chart; no caller.
- **`lib/transferEngine.ts:106-123`:** `detectPotentialTransfers` compares `totalAmountCents` within 5 minor units. That is the absolute total (`TransactionValidator.ts:72,136`), so pairs match. Drafts are excluded by `isPostable`. The suggestions are reviewed in `TransferModal`.
- **`customerCreditLimits.ts:85` `money()`:** `cents / 100` in an Intl currency format, so the refusal text for JPY is 1/100 of the amount. The check itself is correct.
- **`server/routes/labelingRoutes.ts:240`:** the AI labelling fallback looks for `type === "revenue"` and finds nothing on the default chart, so it only weakens suggestions.
- **`cashForecast13Week.ts:111-112`:** recurring-template inflow and outflow use `Math.abs` per line. This affects templates only.
- **`paymentVolumeFee`:** the ACH cap of 500 and the +30 processor estimate are USD figures, applied as minor units of any currency. They are estimates shown before a payment.
- **`receiptIngestion.ts:206,220`, `expensePolicy.ts:143`, `quoteVersions.ts:170,227`:** messages and CSV in two decimals with "$" or no currency (the PR-053 class).
- **TaxReserveWidget `overdraftProbability` (109-119):** a fixed heuristic presented as a probability.

## Leads for batch 09 (hooks)
- The client hooks that feed these screens (`useLedgerStore` consumers, `transactionActions/*`) may pass drafts and forecasts to calculations that assume posted entries (as `Consolidation` does).
