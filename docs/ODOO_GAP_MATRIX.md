# Odoo → LedgerFlow accounting test gap matrix

Independent test-architecture audit of LedgerFlow against the Odoo Community
19.0 accounting test suite (`addons/account/tests`, branch `19.0`, commit
`f93a771dd2002ca7acaad19eba0f7d1cdc21380d`, 2026-11-30).

Odoo was used as a source of **testing concepts and accounting scenarios only**.
No Odoo code was copied. LedgerFlow behavior was confirmed against its own
code and accounting rules before any scenario was declared a gap; where
LedgerFlow intentionally differs from Odoo (e.g. whole-document tax rounding,
per-document overpayment refusal), the difference is recorded as a design
choice and the test pins the LedgerFlow behavior.

LedgerFlow commit examined: `540068b536da5ded2b8e79631d9090aa453f66f6`
(branch `arena/ae7a9c4f-ledgerflow`).

## How to read this matrix

- **Coverage**: Strong = existing assertions prove the behavior end-to-end.
  Partial = related behavior is tested, but the named scenario is not.
  Missing = no equivalent test found. N/A = LedgerFlow does not support the
  feature (recorded so it is not mistaken for a gap).
- Every "Missing" row names the test that now covers it (this PR), or the
  reason it is deferred.

## Priority 1 — Financial integrity and transactions

| Scenario | Odoo evidence | LedgerFlow feature | Existing tests | Coverage | Risk | Missing protection | New test |
|---|---|---|---|---|---|---|---|
| Concurrent payments racing on one invoice cannot overpay it | `test_account_move_reconcile.py` (reconcile atomicity); `test_account_payment_register.py` | `createPaymentAtomic` (serializable tx, remaining-balance check) | `invoice-posting-once.test.ts` covers concurrent *invoice posting*, not payments; `payment-idempotency.test.ts` covers retry, not racing distinct payments | Partial | Critical | Two distinct payments each ≤ balance but Σ > balance could both commit | `odoo-gap-payments-db.test.ts` T1 |
| Cross-workspace payment/credit/write-off cannot touch another workspace's documents | `test_company_branch.py` (multi-company isolation) | `paymentService`, `creditService`, `badDebtService` (workspaceId checks) | Mock-DB checks in `payment-atomicity.test.ts`; no DB test | Partial | Critical | No real-Postgres proof of isolation on the settlement paths | `odoo-gap-payments-db.test.ts` T2 |
| Payment + credit + write-off on one invoice: Σ ledger rows = `amountPaidCents` | `test_account_payment_register.py` (grouped payment with credit note + write-off) | EG-2 allocation ledger (`paymentAllocations`) | `eg2-payment-ledger`, `eg2-credits-writeoffs` test each kind separately | Partial | High | Combined-kind invariant never asserted on one document | `odoo-gap-payments-db.test.ts` T3 |
| Multi-invoice FX payment: journal balanced, Σ row FX = entry FX line | `test_account_move_reconcile.py` (FX on partial/full, debit/credit × expense/income) | `splitAllocations` (largest remainder) + payment entry | `eg2-payment-ledger.test.ts` asserts rows; full journal lines not asserted | Partial | High | Entry could be unbalanced or FX line could disagree with rows | `odoo-gap-payments-db.test.ts` T4 |
| Locked period refuses every settlement path with zero writes | `test_account_lock_exception.py` (hard lock, exceptions) | `assertPostingOpen` in payment/apply/credit/write-off/void | `payment-atomicity` (mock), EG-2 credits lock case; no matrix across all five paths on real Postgres | Partial | High | One path could forget the lock check | `odoo-gap-payments-db.test.ts` T5 |
| Overpayment becomes unapplied, then applied later; deposits account nets to zero | `test_account_payment_register.py` (keep-open, write-off lower/higher) | Unapplied advances (`applyUnappliedPayment`) | `advance-payments.test.ts` (deposit → apply) | Strong | Medium | — | — |
| Payment command commits ledger + outbox event atomically; failure rolls back both | `test_account_payment.py` (payment move sync) | Command executor + transactional outbox | `evt1-int1-postgres.test.ts` proves it for `payment.deposit` only | Partial | High | `payment.receive` path unproven on real Postgres | `odoo-gap-payments-db.test.ts` T6 |
| Idempotent retry writes nothing twice (payment, credit, void) | `test_account_payment_duplicate.py` | `createPaymentIdempotent`, allocation operation keys | `payment-idempotency.test.ts`, EG-2 retry cases | Strong | Medium | — | — |
| Reversal restores balances (void payment, reverse write-off) | `test_account_move_reconcile.py` (`test_reverse_exchange_difference`, `test_reverse_with_multiple_lines`) | `voidPayment`, `reverseWriteOff` | `eg2-payment-void.test.ts`, `eg2-credits-writeoffs.test.ts` | Strong | Medium | — | — |
| Posted entries cannot be edited/un-posted in place | `test_account_inalterable_hash.py` (hash-protected fields) | Ledger edit guards + audit hash chain | `ledger-edit-guards-db.test.ts` | Strong | Medium | — | — |

## Priority 2 — Payment and reconciliation scenarios

| Scenario | Odoo evidence | LedgerFlow feature | Existing tests | Coverage | Risk | Missing protection | New test |
|---|---|---|---|---|---|---|---|
| Partial / full payment with exact residual + status | `test_account_move_reconcile.py` (residual assertions) | `settledStatus`, `calculateAmountDue` | EG-2 worked examples | Strong | Medium | — | — |
| One payment settling several invoices | `test_account_payment_register.py` (multi-batch grouped) | Multi-allocation payment | EG-2 two-document FX case | Strong | Medium | — | — |
| One invoice settled by several payments | `test_account_move_reconcile.py` (partial then full) | Sequential payments | EG-2 worked example (PAY-1 + PAY-2) | Strong | Medium | — | — |
| FX gain/loss on partial payment (receivable + payable) | `test_account_move_reconcile.py` (16 partial-FX combos) | `realizedFxFor` side-normalized | EG-2 (receivable + payable sign checks), `fx-gold.test.ts` | Strong | Medium | — | — |
| Zero-balance / zero-amount reconciliation corner cases | `test_account_move_reconcile.py` (corner cases 1–5) | N/A — LedgerFlow refuses zero/negative allocations (`recordAllocation`) | `allocationLedger` unit checks | N/A | Low | — | — |
| Cash-basis tax on payment | `test_account_move_reconcile.py` (cash-basis workflow) | Cash-basis reports | `cash-basis.test.ts` | Strong | Medium | — | — |
| Early-payment discount | `test_early_payment_discount.py` | N/A — LedgerFlow has no early-payment-discount feature | — | N/A | Low | — | — |
| Installment payment terms with residual on last line | `test_payment_term.py` | Net-N terms only (`paymentTerms.ts`) | `payment-terms-entity.test.ts` | N/A | Low | — | — |

## Priority 3 — Tax calculations

| Scenario | Odoo evidence | LedgerFlow feature | Existing tests | Coverage | Risk | Missing protection | New test |
|---|---|---|---|---|---|---|---|
| Tax-included + compound parts + discount, combined worked example | `test_taxes_computation.py` (`test_taxes_ordering`), `test_taxes_tax_totals_summary.py` | `computeTax` / `documentTotals` (compound, inclusive, discount-first) | `tax-codes.test.ts` tests each dimension separately | Partial | High | Combined arithmetic never pinned with independent figures | `odoo-gap-tax-reports.test.ts` T1 |
| Per-line vs whole-document rounding | `test_taxes_computation.py` (rounding cases) | Whole-document rounding (design choice; per-line tax is AI #1's lane) | `tax-codes.test.ts` (rounding policies) | Partial | Medium | The 1-cent difference between the two models is unpinned | `odoo-gap-tax-reports.test.ts` T2 |
| Credit-note tax reversal (proportional) | `test_account_move_out_refund.py`, `test_account_move_in_refund.py` | `creditTaxFrom` + credit posting | `tax-recompute.test.ts` (unit), `audit-f1-f2-credit-postings.test.ts` (posting) | Strong | Medium | — | — |
| Invoice tax posting agrees with document tax; tax return agrees with GL | `test_taxes_tax_totals_summary.py` (tax totals summary) | Invoice posting + `computeTaxReturn` | `tax-recompute.test.ts`, `tax-return.test.ts` (unit) | Partial | High | No DB test that posted tax line = document tax = return box | `odoo-gap-tax-reports.test.ts` T3 |
| Reverse charge / zero-rated vs exempt reporting | `test_taxes_computation.py` (`test_random_case_10_reverse_charge`) | Tax treatments in `taxCodes.ts` | `tax-codes.test.ts` | Strong | Medium | — | — |
| Multi-currency tax conversion | `test_account_move_in_invoice.py` (`test_in_invoice_create_refund_multi_currency`) | `minorUnitRate` in posting + `taxRecompute` | `tax-recompute.test.ts` (FX case) | Strong | Medium | — | — |

## Priority 4 — Financial reports and year-end

| Scenario | Odoo evidence | LedgerFlow feature | Existing tests | Coverage | Risk | Missing protection | New test |
|---|---|---|---|---|---|---|---|
| TB debits = credits; BS balances; P&L net = equity movement, after FX + credit + write-off | `test_account_report.py` | Report routes over committed entries | `w1-gold`, `year-end-gold`, `fx-gold` (simple scenarios) | Partial | High | Agreement unproven after settlement-kind combinations | `odoo-gap-tax-reports.test.ts` T4 |
| A/R control = open documents due (EG-10 check) | `test_account_move_reconcile.py` (residuals) | Data-health settlement check | EG-2 tests assert control balance per scenario | Strong | Medium | — | — |
| Year-end close/reopen reproduces figures | `test_account_inalterable_hash.py` (`test_hash_multiyear`) | Close-year + reopen | `year-end-gold.test.ts` | Strong | Medium | — | — |

## Priority 5 — Import, export, and recovery

| Scenario | Odoo evidence | LedgerFlow feature | Existing tests | Coverage | Risk | Missing protection | New test |
|---|---|---|---|---|---|---|---|
| Export → purge → restore → TB identical, allocation rows preserved, Σ rows = paid | `test_account_move_import_template.py` (import/export round-trip) | `exportWorkspaceBackup` / `restoreWorkspaceBackup` | `backup-restore.test.ts` (restore over existing books) | Partial | High | Purge-then-restore and allocation-row preservation unproven | `odoo-gap-restore-db.test.ts` T1 |
| Restore retry does not duplicate records | `test_account_move_duplicate.py` | Restore idempotency (same ids) | `backup-restore.test.ts` (retry case) | Strong | Medium | — | — |
| Tampered backup refused, nothing written | `test_audit_trail.py` | Checksum + HMAC lock signature | `workspace-restore.test.ts` (checksum cases) | Strong | Medium | — | — |
| Restore into a *different* workspace id | — | Refused by design ("Backup workspace ID does not match") | `workspace-restore.test.ts` | Strong | Low | — | — |

## Priority 6 — Browser-to-database workflows

| Scenario | Odoo evidence | LedgerFlow feature | Existing tests | Coverage | Risk | Missing protection | New test |
|---|---|---|---|---|---|---|---|
| Full-stack journey: browser → backend → Postgres → persisted-state check | `test_portal_invoice.py` (HttpCase) | Playwright e2e (`e2e/`) | `e2e/accounting-lifecycle.spec.ts` (mocked API), `e2e/first-hour-journey.spec.ts` & `e2e/w13-purchase-sale-journey.spec.ts` (live migrated Postgres) | Strong | Medium | — | `e2e/first-hour-journey.spec.ts` |

## Defects found

None. All probed behaviors (concurrent payments, cross-workspace refusal,
combined settlement, lock matrix, tax arithmetic) behaved correctly; the gap
was missing proof, not wrong behavior. Probes were run against a local
embedded Postgres 19 with all 79 migrations applied.

## Continuation queue (next sessions)

1. ✅ **Done (`e2e/first-hour-journey.spec.ts` & `e2e/w13-purchase-sale-journey.spec.ts`) — Full-stack e2e against a real test database** (Priority 6):
   mounts `stockJourneyServer(workspaceId)` against isolated migrated `LF_TEST_DATABASE_URL` at 390px and 1280px (keyboard-only `customer → invoice → PDF preview → email → receive payment → Profit & Loss`) with persisted-state assertions across `customers`, `invoices`, `mail`, and `/api/v1/reports/profit-and-loss`.
2. ✅ **Done (`src/tests/odoo-gap-tax-allocation-mutation.test.ts` + `stryker.odoo-gap.config.mjs`) — Mutation testing on `computeTax` / `splitAllocations`**:
   wired into `scripts/test-money-mutation.mjs` and verified with Stryker at **93.99%** overall (**266 / 283 killed**, `break: 90`): `taxCodes.ts` (`computeTax` / `componentTaxes` / `effectiveRate` / `roundTaxCents`) **93.38%**, `Allocation.ts` (`allocateCents` largest-remainder ties) **91.46%**, and `allocationLedger.ts` (`splitAllocations` / `realizedFxFor` / `baseFigures` / `assertApplicationDate` / `recordAllocation`) **98.46%**; all 17 remaining mutants verified equivalent.
3. ✅ **Done (`src/tests/odoo-gap-bank-statement-matrix.test.ts`) — Bank-statement currency matrix** (Odoo `test_account_bank_statement.py`):
   statement currency ≠ journal currency (`409` on both `pay` and `split`), zero-amount statement lines (`400`), split statement lines (balanced outflow and inflow, sum-mismatch and self-bank refusals, replay `409`), and multi-invoice partial deposits into Customer Deposits — verified across `USD`, `JPY`, and `KWD` over `reconciliations.banklinepay` / `reconciliations.banklinesplit` and `/api/v1/transactions/bank-lines/:id/{pay,split}`.
4. **Per-line tax rounding decision**: if AI #1 ever moves to per-line tax,
   T2 in `odoo-gap-tax-reports.test.ts` is the pin that must change; until
   then whole-document behavior is locked.
5. ✅ **Done (`src/tests/odoo-gap-tax-report-endpoint.test.ts`) — Tax-report endpoint coverage**: exercises `GET /api/v1/workspaces/:workspaceId/tax-returns/preview`, `POST /api/v1/workspaces/:workspaceId/tax-returns` (`tax.file`), and `GET /api/v1/workspaces/:workspaceId/tax-returns` (unauthenticated `401`, cross-workspace `403`, viewer `200` preview vs `403` file, `[startDate, endDate]` period filtering, duplicate-period `409`, and post-filing snapshot immutability) against committed `postInvoiceLedger` figures across `USD`, `JPY`, and `KWD`.
