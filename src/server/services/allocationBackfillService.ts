/**
 * Idempotent payment-ledger backfill & rows-vs-cache verification (`EG-2` Step 3).
 *
 * Implements `docs/design/EG-2-payment-ledger.md` ("The backfill" & "Reconciliation"):
 *  - Rebuilds missing `paymentAllocations` rows for pre-ledger `payments.allocations[]`,
 *    write-offs (`writtenOffCents`), document deposits (`depositAppliedCents`), and manual
 *    cash-with-document settlements (`cashPostedWithDocumentCents`) using deterministic IDs.
 *  - Never invents unrecoverable credit targets — unexplained residuals are surfaced in
 *    `unmatchedResiduals`, and voided payments still counted on open documents are surfaced
 *    in `voidStillApplied`.
 *  - Running twice writes zero new rows (`skippedExistingCount`).
 */
import crypto from 'node:crypto';
import {
  reconcileDocumentAllocations,
  type DocumentAllocationReconciliation,
} from '../../lib/allocationReconciliation';
import { minorUnitRate } from '../../lib/currencyMinorUnits';
import { cashPostedWithDocumentCents, depositAppliedCents } from '../../lib/documentMath';
import type { Bill, Invoice, Payment } from '../../types';
import type { Firestore } from '../db/firestore';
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
import { loadWorkspaceCollection } from './registeredReportCore';

export interface BackfillVoidAnomaly {
  paymentId: string;
  documentId: string;
  documentType: 'invoice' | 'bill';
  allocatedCents: number;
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
  unmatchedResiduals: DocumentAllocationReconciliation[];
  allDocumentsReconciled: boolean;
}

interface CandidateBackfillRow {
  id: string;
  workspaceId: string;
  side: AllocationSide;
  partyId: string | null;
  documentType: 'invoice' | 'bill';
  documentId: string;
  kind: AllocationKind;
  sourceType: 'payment' | 'writeOff' | 'document';
  sourceId: string;
  operationId: string;
  date: string;
  amountCents: number;
  currency: string;
  documentRate: number;
  settlementRate: number;
  baseClearedCents: number;
  baseSettledCents: number;
  realizedFxCents: number;
  transactionId: string | null;
  fxLineIndex: number | null;
  reversesAllocationId: null;
  reversedBy: null;
  dateSource: DateSource;
  backfillRunId: string;
  createdBy: string;
  createdAt: string;
}

type SettleableDoc = (Invoice | Bill) & {
  writtenOffCents?: number;
  writtenOffAt?: string;
  writeOffTransactionId?: string;
  paymentTransactionId?: string;
  journalTransactionId?: string;
};

function isIssuedDocument(docType: 'invoice' | 'bill', status?: string): boolean {
  if (!status) return false;
  return docType === 'invoice'
    ? (INVOICE_IS_ISSUED as ReadonlySet<string>).has(status)
    : (BILL_IS_ISSUED as ReadonlySet<string>).has(status);
}

export async function backfillWorkspacePaymentAllocations(
  db: Firestore,
  options: BackfillWorkspaceOptions,
): Promise<BackfillWorkspaceResult> {
  const workspaceId = options.workspaceId.trim();
  const dryRun = Boolean(options.dryRun);
  const backfillRunId = options.backfillRunId?.trim() || `bf_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const nowIso = new Date().toISOString();

  const wsSnap = await db.collection('workspaces').doc(workspaceId).get();
  const rawWsCurrency = wsSnap.data()?.currency;
  const baseCurrency = typeof rawWsCurrency === 'string' ? rawWsCurrency.trim().toUpperCase() : '';
  if (!baseCurrency) {
    throw new Error(`Workspace ${workspaceId} is missing a configured base currency`);
  }

  const [invoices, bills, payments, existingRows] = await Promise.all([
    loadWorkspaceCollection<Invoice & SettleableDoc>(db, 'invoices', workspaceId),
    loadWorkspaceCollection<Bill & SettleableDoc>(db, 'bills', workspaceId),
    loadWorkspaceCollection<Payment & { paymentExchangeRate?: number; transactionId?: string }>(db, 'payments', workspaceId),
    loadWorkspaceCollection<Record<string, unknown> & { id: string }>(db, ALLOCATIONS, workspaceId),
  ]);

  const docMap = new Map<string, { type: 'invoice' | 'bill'; doc: SettleableDoc }>();
  for (const inv of invoices) docMap.set(`invoice:${inv.id}`, { type: 'invoice', doc: inv });
  for (const bill of bills) docMap.set(`bill:${bill.id}`, { type: 'bill', doc: bill });

  const existingById = new Map<string, Record<string, unknown>>();
  const coveredSourcesByDoc = new Map<string, Set<string>>();
  for (const row of existingRows) {
    existingById.set(row.id, row);
    const dKey = `${String(row.documentType || '')}:${String(row.documentId || '')}`;
    let set = coveredSourcesByDoc.get(dKey);
    if (!set) {
      set = new Set<string>();
      coveredSourcesByDoc.set(dKey, set);
    }
    if (row.kind !== 'reversal' && !row.reversedBy) {
      set.add(`${String(row.kind || '')}:${String(row.sourceId || '')}`);
    }
  }

  const candidates: CandidateBackfillRow[] = [];
  const voidStillApplied: BackfillVoidAnomaly[] = [];
  let skippedExistingCount = 0;

  // 1. Backfill non-void payments with explicit `allocations[]`
  for (const p of payments) {
    const allocs = Array.isArray(p.allocations) ? p.allocations : [];
    if (allocs.length === 0) continue;

    if (p.status === 'void') {
      for (const a of allocs) {
        const amt = Math.round(Number(a.amountCents) || 0);
        if (amt <= 0) continue;
        const docType = a.documentType === 'bill' ? 'bill' : 'invoice';
        const target = docMap.get(`${docType}:${a.documentId}`)?.doc;
        if (target && (target.amountPaidCents || 0) > 0) {
          voidStillApplied.push({
            paymentId: p.id,
            documentId: a.documentId,
            documentType: docType,
            allocatedCents: amt,
          });
        }
      }
      continue;
    }

    const validAllocs = allocs
      .map(a => ({
        documentId: a.documentId,
        documentType: (a.documentType === 'bill' ? 'bill' : 'invoice') as 'invoice' | 'bill',
        amountCents: Math.round(Number(a.amountCents) || 0),
      }))
      .filter(a => a.documentId && a.amountCents > 0);
    if (validAllocs.length === 0) continue;

    const firstDoc = docMap.get(`${validAllocs[0].documentType}:${validAllocs[0].documentId}`)?.doc;
    const side: AllocationSide = validAllocs[0].documentType === 'bill' ? 'payable' : 'receivable';
    const currency = String(p.currency || firstDoc?.currency || baseCurrency).toUpperCase();
    const documentRate =
      typeof p.exchangeRate === 'number' && p.exchangeRate > 0
        ? p.exchangeRate
        : typeof firstDoc?.exchangeRate === 'number' && firstDoc.exchangeRate > 0
          ? firstDoc.exchangeRate
          : 1;
    const settlementRate =
      typeof p.paymentExchangeRate === 'number' && p.paymentExchangeRate > 0
        ? p.paymentExchangeRate
        : documentRate;
    const totalAppliedDocCents = validAllocs.reduce((sum, a) => sum + a.amountCents, 0);
    const settledBaseCents = Math.round(
      totalAppliedDocCents * minorUnitRate(settlementRate, currency, baseCurrency),
    );
    const splits = splitAllocations({
      allocations: validAllocs,
      side,
      currency,
      baseCurrency,
      documentRate,
      settlementRate,
      settledBaseCents,
    });

    for (let idx = 0; idx < validAllocs.length; idx++) {
      const alloc = validAllocs[idx];
      const dKey = `${alloc.documentType}:${alloc.documentId}`;
      const id = allocationId('payment', p.id, p.id, alloc.documentId);
      if (
        existingById.has(id) ||
        coveredSourcesByDoc.get(dKey)?.has(`payment:${p.id}`) ||
        coveredSourcesByDoc.get(dKey)?.has(`advance_application:${p.id}`)
      ) {
        skippedExistingCount += 1;
        continue;
      }

      const targetDoc = docMap.get(dKey)?.doc;
      const partyId =
        alloc.documentType === 'invoice'
          ? ((targetDoc as Invoice | undefined)?.customerId ?? p.contactId ?? null)
          : ((targetDoc as Bill | undefined)?.vendorId ?? p.contactId ?? null);

      candidates.push({
        id,
        workspaceId,
        side,
        partyId,
        documentType: alloc.documentType,
        documentId: alloc.documentId,
        kind: 'payment',
        sourceType: 'payment',
        sourceId: p.id,
        operationId: p.id,
        date: String(p.date || targetDoc?.date || nowIso).slice(0, 10),
        amountCents: alloc.amountCents,
        currency,
        documentRate,
        settlementRate,
        baseClearedCents: splits[idx].baseClearedCents,
        baseSettledCents: splits[idx].baseSettledCents,
        realizedFxCents: splits[idx].realizedFxCents,
        transactionId: p.transactionId ?? null,
        fxLineIndex: null,
        reversesAllocationId: null,
        reversedBy: null,
        dateSource: 'payment-date',
        backfillRunId,
        createdBy: options.actorUid,
        createdAt: nowIso,
      });
    }
  }

  // 2. Backfill write-offs, document deposits, and manual cash-with-document rows
  for (const [dKey, { type: docType, doc }] of docMap.entries()) {
    if (!isIssuedDocument(docType, doc.status)) continue;
    const side: AllocationSide = docType === 'invoice' ? 'receivable' : 'payable';
    const partyId =
      docType === 'invoice' ? ((doc as Invoice).customerId ?? null) : ((doc as Bill).vendorId ?? null);
    const currency = String(doc.currency || baseCurrency).toUpperCase();
    const docRate = typeof doc.exchangeRate === 'number' && doc.exchangeRate > 0 ? doc.exchangeRate : 1;
    const docDate = String(doc.date || nowIso).slice(0, 10);
    const pushDocRow = (
      kind: AllocationKind,
      sourceType: 'writeOff' | 'document',
      amountCents: number,
      date: string,
      dateSource: DateSource,
      transactionId: string | null,
    ) => {
      if (amountCents <= 0) return;
      const rowId = allocationId(kind, doc.id, doc.id, doc.id);
      if (existingById.has(rowId) || coveredSourcesByDoc.get(dKey)?.has(`${kind}:${doc.id}`)) {
        skippedExistingCount += 1;
        return;
      }
      const figs = baseFigures(side, amountCents, currency, baseCurrency, docRate, docRate);
      candidates.push({
        id: rowId,
        workspaceId,
        side,
        partyId,
        documentType: docType,
        documentId: doc.id,
        kind,
        sourceType,
        sourceId: doc.id,
        operationId: doc.id,
        date: String(date || docDate).slice(0, 10),
        amountCents,
        currency,
        documentRate: docRate,
        settlementRate: docRate,
        ...figs,
        transactionId,
        fxLineIndex: null,
        reversesAllocationId: null,
        reversedBy: null,
        dateSource,
        backfillRunId,
        createdBy: options.actorUid,
        createdAt: nowIso,
      });
    };

    pushDocRow(
      'write_off',
      'writeOff',
      Math.max(0, Math.round(doc.writtenOffCents || 0)),
      doc.writtenOffAt || docDate,
      doc.writtenOffAt ? 'write-off-date' : 'inferred',
      doc.writeOffTransactionId ?? null,
    );
    pushDocRow('deposit', 'document', depositAppliedCents(doc), docDate, 'inferred', doc.journalTransactionId ?? null);
    pushDocRow(
      'manual',
      'document',
      cashPostedWithDocumentCents(doc),
      docDate,
      'inferred',
      doc.paymentTransactionId ?? doc.journalTransactionId ?? null,
    );
  }

  if (!dryRun && candidates.length > 0) {
    for (const row of candidates) {
      await db.collection(ALLOCATIONS).doc(row.id).set(row);
    }
  }

  // 3. Verify rows-vs-cache across all issued documents after applying candidate rows
  const effectiveRows = [
    ...existingRows,
    ...candidates.map(c => ({ ...c }) as unknown as Record<string, unknown> & { id: string }),
  ];
  const rowsByDoc = new Map<string, Array<Record<string, unknown>>>();
  for (const row of effectiveRows) {
    const key = `${String(row.documentType || '')}:${String(row.documentId || '')}`;
    const list = rowsByDoc.get(key) ?? [];
    list.push(row);
    rowsByDoc.set(key, list);
  }

  const unmatchedResiduals: DocumentAllocationReconciliation[] = [];
  for (const [dKey, { type: docType, doc }] of docMap.entries()) {
    if (!isIssuedDocument(docType, doc.status)) continue;
    const rows = (rowsByDoc.get(dKey) ?? []).map(r => ({
      kind: String(r.kind || 'payment'),
      date: String(r.date || ''),
      amountCents: Number(r.amountCents) || 0,
      baseClearedCents: typeof r.baseClearedCents === 'number' ? r.baseClearedCents : undefined,
      reversedBy: typeof r.reversedBy === 'string' ? r.reversedBy : null,
    }));
    const rec = reconcileDocumentAllocations(doc, rows);
    if (!rec.matchesCache) {
      unmatchedResiduals.push(rec);
    }
  }

  return {
    workspaceId,
    backfillRunId,
    dryRun,
    createdCount: candidates.length,
    skippedExistingCount,
    voidStillApplied,
    unmatchedResiduals,
    allDocumentsReconciled: unmatchedResiduals.length === 0,
  };
}
