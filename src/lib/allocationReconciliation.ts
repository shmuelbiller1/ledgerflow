/**
 * Pure payment-ledger (`EG-2`) as-of balance & rows-vs-cache reconciliation math.
 *
 * Implements the pure equations in `docs/design/EG-2-payment-ledger.md`:
 *  - `openAmountAsOf`: reconstructs a document's open balance in both document currency and
 *    workspace base currency as of any historical date `D` from signed `paymentAllocations` rows.
 *  - `reconcileDocumentAllocations`: compares `Σ paymentAllocations` against a document's
 *    cached `amountPaidCents`, `settledByRecordsCents`, and `depositAppliedCents` (`EG-2` Step 3).
 */
import { convertMinorUnits } from './currencyMinorUnits';
import { cashPostedWithDocumentCents, depositAppliedCents } from './documentMath';

export interface AllocationEventLike {
  kind: 'payment' | 'advance_application' | 'credit' | 'write_off' | 'deposit' | 'manual' | 'reversal' | string;
  date: string;
  amountCents: number;
  baseClearedCents?: number;
  reversed?: boolean;
  reversedBy?: string | null;
}

export interface ReconcilableDocumentLike {
  id?: string;
  date?: string;
  status?: string;
  amountCents?: number;
  amountPaidCents?: number;
  settledByRecordsCents?: number;
  depositCents?: number;
  currency?: string;
  exchangeRate?: number;
}

export interface OpenAmountAsOfResult {
  /** Open amount in the document's own currency minor units as of `asOf`. */
  cents: number;
  /** Open amount in the workspace's base currency minor units as of `asOf`. */
  baseCents: number;
}

/**
 * Reconstructs a document's open amount as of `asOf` (`YYYY-MM-DD`) from signed settlement events.
 *
 * Callers may pass either:
 *  - All signed events (originals + `reversal` rows, as returned by `allocationsOf(..., { asOf })`), or
 *  - Only live unreversed rows when `asOf` is omitted.
 */
export function openAmountAsOf(
  rows: readonly AllocationEventLike[],
  doc: ReconcilableDocumentLike,
  asOf: string,
  baseCurrency: string,
): OpenAmountAsOfResult {
  const cutoff = String(asOf || '').slice(0, 10);
  if (!cutoff || doc.status === 'draft' || doc.status === 'void') {
    return { cents: 0, baseCents: 0 };
  }
  const docDate = String(doc.date || '').slice(0, 10);
  if (docDate && docDate > cutoff) {
    return { cents: 0, baseCents: 0 };
  }

  const totalDocCents = Math.max(0, Math.round(doc.amountCents || 0));
  const docRate = typeof doc.exchangeRate === 'number' && doc.exchangeRate > 0 ? doc.exchangeRate : 1;
  const docCurrency = doc.currency || baseCurrency;
  const totalBaseCents = convertMinorUnits(totalDocCents, docRate, docCurrency, baseCurrency);

  let settledDocCents = 0;
  let clearedBaseCents = 0;
  for (const row of rows) {
    const rowDate = String(row.date || '').slice(0, 10);
    if (rowDate && rowDate > cutoff) continue;
    const amt = Math.round(Number(row.amountCents) || 0);
    settledDocCents += amt;
    if (typeof row.baseClearedCents === 'number' && Number.isFinite(row.baseClearedCents)) {
      clearedBaseCents += Math.round(row.baseClearedCents);
    } else {
      clearedBaseCents += convertMinorUnits(amt, docRate, docCurrency, baseCurrency);
    }
  }

  return {
    cents: Math.max(0, totalDocCents - settledDocCents),
    baseCents: Math.max(0, totalBaseCents - clearedBaseCents),
  };
}

export interface DocumentAllocationReconciliation {
  documentId: string;
  /** Effective paid cache on the document (accounts for status-only `'paid'` legacy documents). */
  effectiveAmountPaidCents: number;
  depositAppliedCents: number;
  cachedSettledByRecordsCents: number;
  /** Σ live rows of all kinds (`payment` + `advance_application` + `credit` + `write_off` + `deposit` + `manual`). */
  ledgerTotalSettledCents: number;
  /** Σ live non-`deposit` rows (what `amountPaidCents` equals after `EG-2` cutover). */
  ledgerNonDepositCents: number;
  /** Σ live rows excluding `deposit` and `manual` (what `settledByRecordsCents` equals after `EG-2` cutover). */
  ledgerRecordsCents: number;
  /** `(effectiveAmountPaidCents + depositAppliedCents) - ledgerTotalSettledCents`. Zero when cache and ledger agree. */
  residualCents: number;
  matchesCache: boolean;
  /** Canonical cache values derived strictly from the live `paymentAllocations` rows. */
  cutoverValues: {
    amountPaidCents: number;
    settledByRecordsCents: number;
  };
}

function isLiveRow(row: AllocationEventLike): boolean {
  return row.kind !== 'reversal' && !row.reversed && !row.reversedBy;
}

/**
 * Compares a document's cached settlement fields against its live `paymentAllocations` rows (`EG-2` Step 3).
 */
export function reconcileDocumentAllocations(
  doc: ReconcilableDocumentLike,
  rows: readonly AllocationEventLike[],
): DocumentAllocationReconciliation {
  const deposit = depositAppliedCents(doc);
  const manualWithDoc = cashPostedWithDocumentCents(doc);
  const recordedPaid = Math.max(0, Math.round(doc.amountPaidCents || 0));
  const effectiveAmountPaidCents =
    recordedPaid > 0
      ? recordedPaid
      : doc.status === 'paid'
        ? Math.max(0, Math.round(doc.amountCents || 0) - deposit)
        : 0;
  const cachedSettledByRecordsCents = Math.max(
    0,
    Math.round(doc.settledByRecordsCents ?? Math.max(0, effectiveAmountPaidCents - manualWithDoc)),
  );

  let ledgerTotalSettledCents = 0;
  let ledgerNonDepositCents = 0;
  let ledgerRecordsCents = 0;

  for (const row of rows) {
    if (!isLiveRow(row)) continue;
    const amt = Math.round(Number(row.amountCents) || 0);
    ledgerTotalSettledCents += amt;
    if (row.kind !== 'deposit') {
      ledgerNonDepositCents += amt;
      if (row.kind !== 'manual') {
        ledgerRecordsCents += amt;
      }
    }
  }

  const expectedTotalSettled = effectiveAmountPaidCents + deposit;
  const residualCents = expectedTotalSettled - ledgerTotalSettledCents;

  return {
    documentId: String(doc.id || ''),
    effectiveAmountPaidCents,
    depositAppliedCents: deposit,
    cachedSettledByRecordsCents,
    ledgerTotalSettledCents,
    ledgerNonDepositCents,
    ledgerRecordsCents,
    residualCents,
    matchesCache: residualCents === 0,
    cutoverValues: {
      amountPaidCents: ledgerNonDepositCents,
      settledByRecordsCents: ledgerRecordsCents,
    },
  };
}
