# Accounting Audit Remediation Plan

Source: PR #1002 (`audit/accounting-review-2026-11-22`, branch `audit/accounting-review-2026-11-22`,
base `9b815a58`) — a ~6.3k-line accountant-style review of this repository. The PR is a
DO-NOT-MERGE reference harness: 20 subsystem reviews, FINDINGS-INDEX / COVERAGE / REPRODUCIBILITY
registers, INVENTORY.csv (3,695 rows), and 35 diagnostic tests that intentionally assert the
current defective output. This plan turns that into an ordered remediation on this branch.

Per the PR's own instruction, whenever a finding is fixed here the audit scenario is copied into
`src/tests/` and the assertion **inverted** to assert the correct accounting result (acceptance
tests, not diagnostics). The audit folder itself stays untracked on this branch (belongs to PR
#1002) and is referenced from the local working tree only.

## Ordering rules

1. **P0 first, hardest first**: duplicate/lost postings and wrong money in the ledger outrank
   display and reporting defects.
2. **Root causes before manifestations**: CL-01 is the root cause of CR-01; fixing the root
   fixes both.
3. **Money in / posting / server-authority changes are verified on the isolated PostgreSQL
   harness** (PostgreSQL 18.7 at `127.0.0.1:55439`, database `lf_test`, migrations applied) before
   being called done.
4. Every fix lands with a positive regression test in `src/tests/`.

## Waves

### Wave 1 — Ledger integrity P0 (money, postings, FX)

| ID | Finding | Status |
|---|---|---|
| CL-01 / CR-01 | Missing line FX rates default to `1` (`TransactionLineSchema.exchangeRate`); header-rate-only foreign entries settle 1:1 (¥1M @ 0.0067 → $10,000 instead of $6,700); a full foreign credit refund leaves a control balance (€100 @ 1.20 → $20 stuck in A/R). Root cause: the schema default; every reader already falls back `line.exchangeRate ?? header ?? 1` and the DB trigger already `coalesce`s to the header rate. | **FIXED** — `.default(1)` removed (rate stays optional); regression: `src/tests/audit-cl01-fx-missing-line-rate.test.ts`, `src/tests/audit-cr01-credit-refund-fx.test.ts` |
| CL-02 | Client `LedgerEngine.computeDimensionalBalances` converts `rawAmount × rate` instead of reading the settled `baseAmountCents` / minor-unit-aware `lineAmount`, disagreeing with server statements by 100× on ¥1M @ 0.0067 ($67 vs $6,700). | **FIXED** — engine now reads `lineAmount(line, tx)` (prefers `baseAmountCents`, applies the 10^digits shift); covered by the CL-01 regression test |
| ID-01 | Headerless client retries (no `X-Operation-Id`) on `POST /api/v1/transactions`, `POST /api/v1/payments`, `POST /api/v1/transactions/intercompany/post` create durable duplicate postings (6 rows instead of 3). Known todo `S-5 #942`. | **FIXED** — implicit content-scoped operation id, opted in per money-creating command; S-5 #942 todo activated as the acceptance test |
| PM-01–04 | Payment allocation defects: cross-party allocation identity, mixed invoice/bill payment posts A/R credit with no A/P, cancelled-unposted invoice settles, retainage leaves offsetting control balances. | **FIXED** — `createPaymentInTransaction` now validates in the allocation loop: the payment's party must own every document it settles (customer receipts cannot settle bills, vendor payments cannot settle invoices; payment party must match each document's `customerId`/`vendorId`); one payment may settle only invoices or only bills; `void`/`draft`/`cancelled`/`rejected` documents are refused. PM-04: the offset entry splits what it clears per allocation between the trade control account and the document's retainage account (trade part first, remainder against retainage, resolved by name/type like `invoicePosting.ts`), converted at the payment/document rate so the parts sum exactly to the cleared base; the chart is read only when a document actually withholds retainage. Regression: `src/tests/audit-pm01-04-payment-allocations.test.ts` (400s with documents untouched; retainage paid against both receivables) — full payment suite 57/57 |
| DR-01 / DR-02 | Deferral: spreading a taxed invoice's gross defers output tax as revenue; editing a posted spread invoice down doesn't touch the deferral schedule. | **FIXED** — DR-01: the spread is capped at what the document's own journal put on the income/expense account (net of tax, home currency); DR-02: amount/tax/currency/rate/date/lines edits and unposting are refused while a spread is active. Regression: `audit-dr01-dr02-spread-posting.test.ts` |

### Wave 2 — Documents & assets (posting correctness)

| ID | Finding | Status |
|---|---|---|
| FA-01 / FA-02 | Depreciation: mid-life cost addition books retroactive catch-up; accepts disposed assets; asset-from-bill copies raw split amount ignoring bill FX and recoverable VAT. | **FIXED** |
| INV-01 / INV-02 | Zero/unknown cost skips invoice-driven stock movement; unit-cost rounding leaves 1¢ remainder at zero qty. | **FIXED** |
| DL-01 | `deliverOrder` omits the location dimension on the Inventory credit line, unbalancing the Balance Sheet by Location. | **FIXED** |
| LN-01 | 4-hex loan reference collisions and reference-only matching. | **FIXED** |
| RC-01 | `recurringService.generateInvoice` allocates invoice numbers outside the transaction. | **FIXED** |
| PC-01 | Timestamped month-end draft evades the close guard. | **FIXED** |

### Wave 3 — Reporting & consolidation

| ID | Finding | Status |
|---|---|---|
| RP-01–08 | Reporting: aging as-of current state, CSV ÷100 scaling for JPY/KWD, scheduled P&L omits COGS, cash-flow noncash gross flows, cash-basis void/advance/spread defects, timestamped end-date query drops rows. | **FIXED** |
| GC-01–03 | Consolidation: pre-control sub consolidated, uneliminated intragroup profit, goodwill labeling. | **FIXED** |
| BR-01–05 | Reconciliation: search hides selected entries from the math, completion not validated, first-rec beginning balance, auto-match header total, duplicate lines → one journal. | **FIXED** — BR-01/02/03/05 and the BR-04 screen earlier; BR-04 server side in this pass (a bank line clears only an entry whose leg in that account equals the line amount): `audit-br04-reconcile-server-amount.test.ts` |

### Wave 4 — Statutory & policy-heavy (need accounting-policy review before code)

| ID | Finding | Status |
|---|---|---|
| PY-01–03, CA-01 | Payroll: forecast payroll posted to GL, wrong FICA/401(k)/local assumptions, 2026 IRS brackets, 1099 $600 vs $2,000, NB 2015 HST 5% vs 13%. | **FIXED** — PY-01: YTD-aware OASDI cap / Additional Medicare / FUTA / SUTA, section 125 deductions out of FICA wages, city tax only for a matching `localTaxCode`, and posting gated behind an owner opt-in (`payrollPosting`, `payroll.posting` command, migration `20261123110000`) and a verified year (2025/2026); PY-02: verbatim 2025/2026 Pub 15-T annual tables; PY-03 + CA-01 (dated NB HST history). Regression: `audit-py01-payroll-ytd`, `audit-py02-pub15t-2026`, `audit-ar-1099-mileage-thresholds`, `audit-ca01-hst-history` |
| TX-01, IL-01, IL-02, AR-01–06, UT-01–02 | Tax classifications (UK/CA/EU exports `exempt` vs `zero_rated`, intra-EU 0% unconditional), Form 856 void inclusion, mileage 70¢ vs 72.5¢, 1099 preview, withholding helpers. | **FIXED** — exports zero-rated (Box 8), an intra-EU sale taxed at the seller's VAT with the 0% offered only on its conditions; Form 856 excludes voids and keeps 0% certificates on a gross base; Israeli allocation-number answers required / not required / unknown / review; mileage 72.5¢ for 2026 with no later year guessed; 1099 thresholds dated ($600 → $2,000 for 2026, later years not extrapolated), 1096 counts forms; use tax reads the state rate and product treatment in force on the bill date. Regression: `audit-tx01-export-vat-treatment`, `audit-il01-il02-form856`, `audit-ar02-ar03-il-allocation`, `audit-ar-1099-mileage-thresholds`, `audit-ut01-ut02-dated-use-tax` |
| CR-02 | Refund dated before credit issuance — date-policy decision required. | **FIXED** — `refundCredit` refuses a refund dated before the credit (400, nothing written). Regression: `audit-cr01-credit-refund-fx.test.ts` |
| BK-01 | Backup restore scrambles same-day `stockMoves.dbSeq`, re-dirties `repostQueue`, older backups leave `loans`/`taxReturns` behind. | **FIXED** — the restore transaction now creates a restore-only temporary marker (`pg_temp.lf_restore_stock_moves_active`, dropped at commit; custom GUCs are rejected by this PostgreSQL 18.7 build) and the `lf_stock_move_db_seq` / `lf_repost_mark` insert triggers (migration `20261122060000_restore_preserves_stock_move_order.sql`) honor it: restored moves keep their own `dbSeq` (same-day chronological order survives the ID-sorted export) and the already-reposted backup no longer re-dirties `repostQueue`. The `onlyIfInBackup` rule already keeps tables absent from older backups untouched. Regression: `src/tests/audit-bk01-backup-restore-stock-order.test.ts` (restore suite 26/26, stock suites 44/44) |
| MU-01 / IM-01 | ×100 minor-unit scaling in UI inputs and CAMT.053 imports for JPY/KWD. | **FIXED** — `moneyFormat.parseAmountToCents`/`readAmountCents` now scale by `currencyDigits(opts.currency)` (BM-04 exponent) instead of a fixed 100, keeping the two-decimal convention only when no currency is given; `camt053Parser` extracts the `Ccy=` attribute before parsing and scales the `Amt` by that exponent (half-up when a fraction has more digits than the currency); `OpeningBalancesSetup` and `LoansView` pass the workspace currency when parsing typed amounts. Regression: `src/tests/audit-mu01-im01-minor-units.test.tsx` (parser + both screens, audit scenarios) — money/CAMT/UI suites 127/127. **Second pass (this branch):** the remaining ~30 screens that still scaled by 100 (transactions, splits, expense claims, estimates/deposits/orders, fixed assets, construction, disposal, credits, petty cash, cash movements, transfers, inventory, stock adjust/revalue, bank lines, reconciliation, budgets, projects, alerts, retention, landed cost, shipping, vendor quotes) now parse and pre-fill with the document currency; `formatDecimal(cents, currency?)`. Regression: `audit-mu01-minor-unit-callers.test.tsx` (JPY / USD / KWD round-trips). **Third pass (follow-up PR):** the last inputs that still scaled by 100. Edit in place (`InlineEdit`, `parseInlineValue`, `inlineEditText` take the record's currency), credit notes, intercompany transfers, purchase orders and lines, blanket-order caps, the new-account and party opening balances, the quick entry row, price lists, maintenance costs, hourly rates, Time Machine scenarios, saved-view / query / close-comparison bounds, the search box (`TransactionQueryEngine`), command-palette quick entries, corporate card statements, pasted opening rows and the depreciation CSV. Regression: `mu01-remaining-inputs.test.tsx` (JPY / KWD / USD; the new tests fail on the previous code) |

### Also fixed in this pass (found while re-checking #1002)

| ID | Finding | Status |
|---|---|---|
| LN-02 | The first installment charged one month of interest whatever the length of the first period. | **FIXED** — `audit-ln02-loan-first-period-interest.test.ts` |
| Bank feed | A malformed posted Plaid row was skipped and the cursor advanced past it for good. | **FIXED** — `audit-bank-feed-malformed-row-cursor.test.ts` |
| Mileage screen | Rate column showed 725.0¢ for 72.5¢ (hundredths read as tenths). | **FIXED** — `mileage-rates-view.test.tsx` |

### Previously left open — now done (follow-up PR)

| Item | Status |
|---|---|
| `case.status` in the `IsraelMonthJourneyReportView` allocation table | **DONE** — a Status column: Required / Unknown: a fact is missing / Review with a tax adviser (English and Hebrew). Regression: `israel-month-journey-view.test.tsx` |
| `productIsExempt` read product treatment without a date | **DONE** — `productIsExempt(state, category, date?)` reads the row in force on the date; a date no row covers is not exempt. Regression: `audit-followups-exposure.test.tsx` |
| `payrollPosting` missing from the audit evidence pack / lender package | **DONE** — a "Payroll posting" row in the pack's approval rules and in the lender package's controls schedule. Regression: `audit-evidence-pack.test.ts`, `audit-followups-exposure.test.tsx` |
| Local taxes a pay run leaves out (`localTaxNotCalculated`) were only on the stored line | **DONE** — named employee by employee on the pay run preview (PayrollView) and on a posted run (PayRunHistory) |
| A 1099 year whose payroll was imported from a provider | **DONE** — the 1099 preview says the year has imported payroll (live imports of the year, the server's refusal rule), so contractors the provider paid are not missing silently |

### Historic exposure (records written before the fixes)

The fixes stop new defects but do not repair records already written. `npm run audit:exposure -- --workspace <id> [--before YYYY-MM-DD] [--window 120] [--out exposure.csv]` (`scripts/historic-exposure-scan.ts` → `historicExposureService` → `src/lib/historicExposure.ts`) is **read-only**. It writes nothing, and it lists leads for a person to check against the source documents:

| Check | Finding | What is listed |
|---|---|---|
| `duplicate-posting` | ID-01 | Non-void, unreversed journal entries or payments with identical content (date, currency, amount, lines or allocations, description), created within the window of each other (**likely**). The same with no creation time is listed for **review**. Records keyed by a bank row, an import or a recurring occurrence are left out. |
| `fx-rate-one` | CL-01 | Foreign entries with no rate (**likely**). Foreign lines at rate 1 under a different header rate, without a settled base amount (**likely**). Foreign entries or payments at exactly 1:1 (**review**). |
| `minor-units` | MU-01 / IM-01 | Every record in a currency without two decimals. A yen amount that is a multiple of 100 is **likely** (consistent with ×100); the rest, including three-decimal dinars (10× too small), are listed for **review**. Nothing in the stored number alone proves the scale. |

`--before` should be the day the fixes reached that database. Exit code 3 means there are leads; corrections are posted as ordinary adjusting entries after review, never by editing the old record. Regression: `audit-followups-exposure.test.tsx`; smoke-run on the local PostgreSQL harness.

### AF-010 leftovers — now done

| ID | Finding | Status |
|---|---|---|
| AF-010-F1 | Two `allocateCents` primitives with opposite contracts (coerce vs throw). | **FIXED** — one allocator (`src/lib/Allocation.ts`, throws on weights that cannot share anything out). The posting-template `allocateCents` is now a wrapper over it that states its own policy: a weight that is not a positive finite number counts as 0, and when nothing counts the total goes to the first slot. Both refuse a total that is not a safe integer. Same numbers as before for every valid input (2,000-shape property test). Regression: `audit-af010-money-primitives.test.ts` |
| AF-010-F4 | Arabic-Indic digits read as 0. | **FIXED** — `parseAmountToCents` / `readAmountCents` / `isAmountText` and `TruthEngine.parseAmountToCents` read Arabic-Indic (`٠–٩`) and Persian (`۰–۹`) digits, with `٫` as the decimal point and `٬` as the thousands separator (`'١٬٢٣٤٫٥٠'` → 123450). Regression: `audit-af010-money-primitives.test.ts` |
| AF-010-F7 | The amount calculator lost exactness past 2^53. | **FIXED** — numbers are built on BigInt only, and a result past `Number.MAX_SAFE_INTEGER` cents is refused (`too large to hold exactly`) instead of returned as a rounded float. Regression: `audit-af010c-expr-csv.test.ts` |

### Still open (not code)

- Coverage: `3,499` of `3,694` files are still unreviewed and `195` are partly reviewed (`audit/accounting-review-2026-11-22/COVERAGE.md`).
- Payroll figures need sign-off by a payroll professional before real use; posting stays behind the owner opt-in.
- Run the historic-exposure scan on each live workspace (read-only) and review the leads.
- Retest migrations, reversals and closed-period recovery against hosted Supabase and the live providers.

## Working agreements

- All work happens on branch `arena/a89eafd1-ledgerflow`; no other branch is touched.
- `docs/COORDINATION.md` assigns money/posting/server changes to "AI #1" queues — this task's
  direct user instruction to fix the audit overrides queue assignment; the coordination queues
  themselves are not edited.
- Every fix: code change + inverted acceptance test in `src/tests/` + run of the surrounding
  related suites + `npm run check:layers`.
- Diagnostic tests under `audit/accounting-review-2026-11-22/` remain the source scenarios;
  they assert the *old* behavior and are expected to fail once their findings are fixed — that
  failure is the signal a finding is addressed, replaced by the `src/tests/` acceptance test.

## Test environment

- PostgreSQL 18.7 on `127.0.0.1:55439`, db `lf_test` (outside the repo, `/home/user/pgenv`).
- DB tests: `LF_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55439/lf_test NODE_ENV=test
  SYSTEM_SALT=test-ledgerflow-salt-32b-deterministic npx -y node@24 --import tsx --test
  --test-force-exit <file>` (project requires Node 24).
- Non-DB tests: `NODE_ENV=test SYSTEM_SALT=... npx -y node@24 --import tsx --test <file>`.
