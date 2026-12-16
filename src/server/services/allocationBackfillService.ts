/**
 * Idempotent payment-ledger backfill & rows-vs-cache verification (`EG-2` Step 3).
 */
import crypto from 'node:crypto';
import {
  reconcileDocumentAllocations,
  type DocumentAllocationReconciliation,
} from '../../lib/allocationReconciliation';
import { minorUnitRate } from '../../lib/currencyMinorUnits';
import { cashPostedWithDocumentCents, depositAppliedCents } from '../../lib/documentMath';
import type { Bill, Invoice, Payment } from '../../types';
import type { Firestore, Transaction } from '../db/firestore';
import { BILL_IS_ISSUED, INVOICE_IS_ISSUED } from '../reports/partyReports';
import {
  ALLOCATIONS,
  allocationId,
  baseFigures,
  splitAllocations,
  type AllocationKind,
  type AllocationSide,
  type DateSource,
} from './allocationLedger';

export interface BackfillVoidAnomaly {
  paymentId: string;
  documentId: string;
  documentType: 'invoice' | 'bill';
  allocatedCents: number;
}

export interface BackfillInvalidTargetAnomaly {
  paymentId: string;
  documentId: string;
  documentType: 'invoice' | 'bill';
  allocatedCents: number;
  reason: 'missing_document' | 'non_issued_document';
  status?: string;
}

export interface BackfillWorkspaceOptions {
  workspaceId: string;
  actorUid: string;
  dryRun?: boolean;
  backfillRunId?: string;
}

export interface BackfillWorkspaceResult {
  workspaceId: string;
  backfillRunId: string;
  dryRun: boolean;
  createdCount: number;
  skippedExistingCount: number;
  voidStillApplied: BackfillVoidAnomaly[];
  invalidTargets: BackfillInvalidTargetAnomaly[];
  unmatchedResiduals: DocumentAllocationReconciliation[];
  allDocumentsReconciled: boolean;
}

type SettleableDoc = (Invoice | Bill) & {
  writtenOffCents?: number;
  writtenOffAt?: string;
  writeOffTransactionId?: string;
  paymentTransactionId?: string;
  journalTransactionId?: string;
};

function isIssued(docType: 'invoice' | 'bill', status?: string): boolean {
  return Boolean(status && (docType === 'invoice' ? INVOICE_IS_ISSUED : BILL_IS_ISSUED).has(status as never));
}

async function loadInTx<T>(db: Firestore, tx: Transaction, coll: string, wsId: string, exists: boolean): Promise<T[]> {
  if (!exists) return [];
  const snap = await tx.get(db.collection(coll).where('workspaceId', '==', wsId));
  return snap.docs.map(d => ({ id: d.id, ...d.data() }) as unknown as T);
}

export async function backfillWorkspacePaymentAllocationsInTx(
  db: Firestore,
  tx: Transaction,
  options: BackfillWorkspaceOptions,
): Promise<BackfillWorkspaceResult> {
  const workspaceId = options.workspaceId.trim();
  const dryRun = Boolean(options.dryRun);
  const backfillRunId = options.backfillRunId?.trim() || `bf_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const nowIso = new Date().toISOString();

  const txTables = (tx as { tablesExist?: (n: string) => Promise<boolean> }).tablesExist;
  const known = typeof txTables === 'function' ? null : typeof db.tables === 'function' ? await db.tables() : null;
  const checkTable = async (n: string): Promise<boolean> => {
    if (typeof txTables === 'function') return txTables.call(tx, n);
    if (known) return known.size === 0 || known.has(n) || n === 'invoices' || n === 'bills' || n === 'payments';
    return true;
  };

  const [hasInv, hasBills, hasPay, hasAlloc] = await Promise.all([
    checkTable('invoices'),
    checkTable('bills'),
    checkTable('payments'),
    checkTable(ALLOCATIONS),
  ]);

  const wsSnap = await tx.get(db.collection('workspaces').doc(workspaceId));
  const rawCcy = wsSnap.data()?.currency;
  const baseCurrency = typeof rawCcy === 'string' ? rawCcy.trim().toUpperCase() : '';
  if (!baseCurrency) throw new Error(`Workspace ${workspaceId} is missing a configured base currency`);

  const [invoices, bills, payments, existingRows] = await Promise.all([
    loadInTx<Invoice & SettleableDoc>(db, tx, 'invoices', workspaceId, hasInv),
    loadInTx<Bill & SettleableDoc>(db, tx, 'bills', workspaceId, hasBills),
    loadInTx<Payment & { paymentExchangeRate?: number; transactionId?: string }>(db, tx, 'payments', workspaceId, hasPay),
    loadInTx<Record<string, unknown> & { id: string }>(db, tx, ALLOCATIONS, workspaceId, hasAlloc),
  ]);

  const docMap = new Map<string, { type: 'invoice' | 'bill'; doc: SettleableDoc }>();
  for (const inv of invoices) docMap.set(`invoice:${inv.id}`, { type: 'invoice', doc: inv });
  for (const bill of bills) docMap.set(`bill:${bill.id}`, { type: 'bill', doc: bill });

  const existingIds = new Set<string>();
  const coveredByDoc = new Map<string, Set<string>>();
  for (const r of existingRows) {
    existingIds.add(r.id);
    if (r.kind !== 'reversal' && !r.reversedBy) {
      const k = `${String(r.documentType || '')}:${String(r.documentId || '')}`;
      const set = coveredByDoc.get(k) ?? new Set<string>();
      set.add(`${String(r.kind || '')}:${String(r.sourceId || '')}`);
      coveredByDoc.set(k, set);
    }
  }

  const candidates: Array<Record<string, unknown> & { id: string }> = [];
  const voidStillApplied: BackfillVoidAnomaly[] = [];
  const invalidTargets: BackfillInvalidTargetAnomaly[] = [];
  let skippedExistingCount = 0;

  const makeRow = (fields: {
    id: string;
    side: AllocationSide;
    partyId: string | null;
    documentType: 'invoice' | 'bill';
    documentId: string;
    kind: AllocationKind;
    sourceType: 'payment' | 'writeOff' | 'document';
    sourceId: string;
    date: string;
    amountCents: number;
    currency: string;
    documentRate: number;
    settlementRate: number;
    baseClearedCents: number;
    baseSettledCents: number;
    realizedFxCents: number;
    transactionId: string | null;
    dateSource: DateSource;
  }) => ({
    ...fields,
    workspaceId,
    operationId: fields.sourceId,
    fxLineIndex: null,
    reversesAllocationId: null,
    reversedBy: null,
    backfillRunId,
    createdBy: options.actorUid,
    createdAt: nowIso,
  });

  for (const p of payments) {
    const allocs = Array.isArray(p.allocations) ? p.allocations : [];
    if (allocs.length === 0) continue;

    if (p.status === 'void') {
      for (const a of allocs) {
        const amt = Math.round(Number(a.amountCents) || 0);
        if (amt <= 0) continue;
        const docType = a.documentType === 'bill' ? 'bill' : 'invoice';
        if ((docMap.get(`${docType}:${a.documentId}`)?.doc.amountPaidCents || 0) > 0) {
          voidStillApplied.push({ paymentId: p.id, documentId: a.documentId, documentType: docType, allocatedCents: amt });
        }
      }
      continue;
    }

    const validAllocs: Array<{ documentId: string; documentType: 'invoice' | 'bill'; amountCents: number; targetDoc: SettleableDoc }> = [];
    for (const raw of allocs) {
      const amountCents = Math.round(Number(raw.amountCents) || 0);
      if (!raw.documentId || amountCents <= 0) continue;
      const documentType: 'invoice' | 'bill' = raw.documentType === 'bill' ? 'bill' : 'invoice';
      const entry = docMap.get(`${documentType}:${raw.documentId}`);
      if (!entry) {
        invalidTargets.push({ paymentId: p.id, documentId: raw.documentId, documentType, allocatedCents: amountCents, reason: 'missing_document' });
      } else if (!isIssued(documentType, entry.doc.status)) {
        invalidTargets.push({ paymentId: p.id, documentId: raw.documentId, documentType, allocatedCents: amountCents, reason: 'non_issued_document', status: entry.doc.status });
      } else {
        validAllocs.push({ documentId: raw.documentId, documentType, amountCents, targetDoc: entry.doc });
      }
    }
    if (validAllocs.length === 0) continue;

    const firstDoc = validAllocs[0].targetDoc;
    const side: AllocationSide = validAllocs[0].documentType === 'bill' ? 'payable' : 'receivable';
    const ccy = String(p.currency || firstDoc.currency || baseCurrency).toUpperCase();
    const fallbackRate =
      typeof p.exchangeRate === 'number' && p.exchangeRate > 0
        ? p.exchangeRate
        : typeof firstDoc.exchangeRate === 'number' && firstDoc.exchangeRate > 0
          ? firstDoc.exchangeRate
          : 1;
    const settlementRate = typeof p.paymentExchangeRate === 'number' && p.paymentExchangeRate > 0 ? p.paymentExchangeRate : fallbackRate;
    const rates = validAllocs.map(a => (typeof a.targetDoc.exchangeRate === 'number' && a.targetDoc.exchangeRate > 0 ? a.targetDoc.exchangeRate : fallbackRate));
    const ccys = validAllocs.map(a => String(a.targetDoc.currency || ccy).toUpperCase());
    const clearedBase = validAllocs.map((a, i) => Math.round(a.amountCents * minorUnitRate(rates[i], ccys[i], baseCurrency)));
    const settledBaseCents = Math.round(validAllocs.reduce((s, a) => s + a.amountCents, 0) * minorUnitRate(settlementRate, ccy, baseCurrency));
    const splits = splitAllocations({
      allocations: validAllocs,
      side,
      currency: ccy,
      baseCurrency,
      documentRate: fallbackRate,
      settlementRate,
      settledBaseCents,
      clearedBaseCents: clearedBase,
    });

    for (let i = 0; i < validAllocs.length; i++) {
      const a = validAllocs[i];
      const dKey = `${a.documentType}:${a.documentId}`;
      // W3: a payment can settle the same document more than once (two allocations in one payment).
      // The old id — `${kind}-${operationId}-${sourceId}-${documentId}` — collided on both dimensions, so
      // only one row was stored and the document still read "reconciled". Use the allocation index so each
      // allocation gets its own row while a retry of the same backfill still lands on the same ids.
      const id = allocationId('payment', p.id, `${p.id}:${i}`, a.documentId);
      const cov = coveredByDoc.get(dKey);
      if (existingIds.has(id) || cov?.has(`payment:${p.id}`) || cov?.has(`advance_application:${p.id}`)) {
        skippedExistingCount += 1;
        continue;
      }
      const td = a.targetDoc;
      candidates.push(
        makeRow({
          id,
          side,
          partyId: a.documentType === 'invoice' ? ((td as Invoice).customerId ?? p.contactId ?? null) : ((td as Bill).vendorId ?? p.contactId ?? null),
          documentType: a.documentType,
          documentId: a.documentId,
          kind: 'payment',
          sourceType: 'payment',
          sourceId: p.id,
          date: String(p.date || td.date || nowIso).slice(0, 10),
          amountCents: a.amountCents,
          currency: ccys[i],
          documentRate: rates[i],
          settlementRate,
          baseClearedCents: splits[i].baseClearedCents,
          baseSettledCents: splits[i].baseSettledCents,
          realizedFxCents: splits[i].realizedFxCents,
          transactionId: p.transactionId ?? null,
          dateSource: 'payment-date',
        }),
      );
    }
  }

  for (const [dKey, { type: docType, doc }] of docMap.entries()) {
    if (!isIssued(docType, doc.status)) continue;
    const side: AllocationSide = docType === 'invoice' ? 'receivable' : 'payable';
    const partyId = docType === 'invoice' ? ((doc as Invoice).customerId ?? null) : ((doc as Bill).vendorId ?? null);
    const ccy = String(doc.currency || baseCurrency).toUpperCase();
    const docRate = typeof doc.exchangeRate === 'number' && doc.exchangeRate > 0 ? doc.exchangeRate : 1;
    const docDate = String(doc.date || nowIso).slice(0, 10);
    const pushDocRow = (kind: AllocationKind, sourceType: 'writeOff' | 'document', amountCents: number, date: string, dateSource: DateSource, transactionId: string | null) => {
      if (amountCents <= 0) return;
      // Live write-offs (badDebtService.ts) key sourceId/operationId by ledgerTx.id rather than doc.id.
      const sourceId = kind === 'write_off' && transactionId ? transactionId : doc.id;
      const id = allocationId(kind, sourceId, sourceId, doc.id);
      const covered = coveredByDoc.get(dKey);
      if (existingIds.has(id) || covered?.has(`${kind}:${sourceId}`) || covered?.has(`${kind}:${doc.id}`)) {
        skippedExistingCount += 1;
        return;
      }
      candidates.push(
        makeRow({
          id,
          side,
          partyId,
          documentType: docType,
          documentId: doc.id,
          kind,
          sourceType,
          sourceId,
          date: String(date || docDate).slice(0, 10),
          amountCents,
          currency: ccy,
          documentRate: docRate,
          settlementRate: docRate,
          ...baseFigures(side, amountCents, ccy, baseCurrency, docRate, docRate),
          transactionId,
          dateSource,
        }),
      );
    };

    pushDocRow('write_off', 'writeOff', Math.max(0, Math.round(doc.writtenOffCents || 0)), doc.writtenOffAt || docDate, doc.writtenOffAt ? 'write-off-date' : 'inferred', doc.writeOffTransactionId ?? null);
    pushDocRow('deposit', 'document', depositAppliedCents(doc), docDate, 'inferred', doc.journalTransactionId ?? null);
    pushDocRow('manual', 'document', cashPostedWithDocumentCents(doc), docDate, 'inferred', doc.paymentTransactionId ?? doc.journalTransactionId ?? null);
  }

  if (!dryRun) {
    for (const row of candidates) tx.set(db.collection(ALLOCATIONS).doc(row.id), row);
  }

  const rowsByDoc = new Map<string, Array<Record<string, unknown>>>();
  for (const r of [...existingRows, ...candidates]) {
    const k = `${String(r.documentType || '')}:${String(r.documentId || '')}`;
    const list = rowsByDoc.get(k) ?? [];
    list.push(r);
    rowsByDoc.set(k, list);
  }

  const unmatchedResiduals: DocumentAllocationReconciliation[] = [];
  for (const [dKey, { type: docType, doc }] of docMap.entries()) {
    if (!isIssued(docType, doc.status)) continue;
    const rec = reconcileDocumentAllocations(
      doc,
      (rowsByDoc.get(dKey) ?? []).map(r => ({
        kind: String(r.kind || 'payment'),
        date: String(r.date || ''),
        amountCents: Number(r.amountCents) || 0,
        baseClearedCents: typeof r.baseClearedCents === 'number' ? r.baseClearedCents : undefined,
        reversedBy: typeof r.reversedBy === 'string' ? r.reversedBy : null,
      })),
    );
    if (!rec.matchesCache) unmatchedResiduals.push(rec);
  }

  return {
    workspaceId,
    backfillRunId,
    dryRun,
    createdCount: candidates.length,
    skippedExistingCount,
    voidStillApplied,
    invalidTargets,
    unmatchedResiduals,
    allDocumentsReconciled: unmatchedResiduals.length === 0 && invalidTargets.length === 0,
  };
}

export async function backfillWorkspacePaymentAllocations(
  db: Firestore,
  options: BackfillWorkspaceOptions,
): Promise<BackfillWorkspaceResult> {
  return db.runTransaction(tx => backfillWorkspacePaymentAllocationsInTx(db, tx, options));
}
