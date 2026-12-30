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
  writtenOffCents?: number;
  settledByRecordsCents?: number;
  depositCents?: number;
  currency?: string;
  exchangeRate?: number;
}

export interface OpenAmountAsOfResult {
  cents: number;
  baseCents: number;
}

export function openAmountAsOf(
  rows: readonly AllocationEventLike[],
  doc: ReconcilableDocumentLike,
  asOf: string,
  baseCurrency: string,
): OpenAmountAsOfResult {
  const cutoff = String(asOf || '').slice(0, 10);
  const docDate = String(doc.date || '').slice(0, 10);
  if (!cutoff || doc.status === 'draft' || doc.status === 'void' || (docDate && docDate > cutoff)) {
    return { cents: 0, baseCents: 0 };
  }

  const totalDoc = Math.max(0, Math.round(doc.amountCents || 0));
  const rate = typeof doc.exchangeRate === 'number' && doc.exchangeRate > 0 ? doc.exchangeRate : 1;
  const ccy = doc.currency || baseCurrency;
  const totalBase = convertMinorUnits(totalDoc, rate, ccy, baseCurrency);

  let settled = 0;
  let cleared = 0;
  for (const r of rows) {
    const d = String(r.date || '').slice(0, 10);
    if (d && d > cutoff) continue;
    const amt = Math.round(Number(r.amountCents) || 0);
    settled += amt;
    cleared +=
      typeof r.baseClearedCents === 'number' && Number.isFinite(r.baseClearedCents)
        ? Math.round(r.baseClearedCents)
        : convertMinorUnits(amt, rate, ccy, baseCurrency);
  }

  return { cents: Math.max(0, totalDoc - settled), baseCents: Math.max(0, totalBase - cleared) };
}

export interface DocumentAllocationReconciliation {
  documentId: string;
  effectiveAmountPaidCents: number;
  depositAppliedCents: number;
  cachedSettledByRecordsCents: number;
  ledgerTotalSettledCents: number;
  ledgerNonDepositCents: number;
  ledgerRecordsCents: number;
  residualCents: number;
  matchesCache: boolean;
  cutoverValues: { amountPaidCents: number; settledByRecordsCents: number };
}

export function reconcileDocumentAllocations(
  doc: ReconcilableDocumentLike,
  rows: readonly AllocationEventLike[],
): DocumentAllocationReconciliation {
  const dep = depositAppliedCents(doc);
  const manual = cashPostedWithDocumentCents(doc);
  const paid = Math.max(0, Math.round(doc.amountPaidCents || 0));
  // F-12: a written-off row's write_off row settles the rest beside the paid part
  const writtenOff = doc.status === 'written_off' ? Math.max(0, Math.round(doc.writtenOffCents || 0)) : 0;
  const effectiveAmountPaidCents = paid > 0 ? paid + writtenOff : doc.status === 'paid' ? Math.max(0, Math.round(doc.amountCents || 0) - dep) : 0;
  const cachedSettledByRecordsCents = Math.max(0, Math.round(doc.settledByRecordsCents ?? Math.max(0, effectiveAmountPaidCents - manual)));

  let ledgerTotalSettledCents = 0;
  let ledgerDep = 0;
  let ledgerNonDepositCents = 0;
  let ledgerRecordsCents = 0;

  for (const r of rows) {
    if (r.kind === 'reversal' || r.reversed || r.reversedBy) continue;
    const amt = Math.round(Number(r.amountCents) || 0);
    ledgerTotalSettledCents += amt;
    if (r.kind === 'deposit') ledgerDep += amt;
    else {
      ledgerNonDepositCents += amt;
      // F-12 write-off rows hold the written-off part apart from settledByRecordsCents; older rows counted it there
      if (r.kind !== 'manual' && !(r.kind === 'write_off' && doc.status === 'written_off')) ledgerRecordsCents += amt;
    }
  }

  const residualCents = effectiveAmountPaidCents + dep - ledgerTotalSettledCents;
  return {
    documentId: String(doc.id || ''),
    effectiveAmountPaidCents,
    depositAppliedCents: dep,
    cachedSettledByRecordsCents,
    ledgerTotalSettledCents,
    ledgerNonDepositCents,
    ledgerRecordsCents,
    residualCents,
    matchesCache:
      residualCents === 0 &&
      ledgerDep === dep &&
      ledgerNonDepositCents === effectiveAmountPaidCents &&
      ledgerRecordsCents === cachedSettledByRecordsCents,
    cutoverValues: { amountPaidCents: ledgerNonDepositCents, settledByRecordsCents: ledgerRecordsCents },
  };
}
