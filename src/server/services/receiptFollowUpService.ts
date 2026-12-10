import type { Bill } from '../../model/documents';
import { receiptBillLinkage, type AllocationRow, type BankLineRow, type PaymentRow, type ReceiptLink } from '../../lib/receiptBillLinkage';
import type { ReceiptFollowUpResult, ReceiptFollowUpRow } from '../../lib/receiptFollowUp';
import type { Firestore } from '../db/firestore';

export const RECEIPT_FOLLOW_UP_DAYS = 14;
export const RECEIPT_FOLLOW_UP_COLLECTION_CAP = 50_000;
export const RECEIPT_FOLLOW_UP_ROW_CAP = 500;
const DAY_MS = 24 * 60 * 60 * 1000;

interface AttachmentMetadataRow {
  id: string;
  linkedId: string | null;
  fileName: string | null;
  createdAt: string | null;
}

function workspaceRows<T extends Record<string, unknown>>(
  db: Firestore,
  collectionName: string,
  workspaceId: string,
): Promise<{ rows: T[]; complete: boolean }> {
  return db.collection(collectionName)
    .where('workspaceId', '==', workspaceId)
    .orderBy('__name__', 'asc')
    .limit(RECEIPT_FOLLOW_UP_COLLECTION_CAP + 1)
    .get()
    .then(snapshot => ({
      rows: snapshot.docs.slice(0, RECEIPT_FOLLOW_UP_COLLECTION_CAP)
        .map(doc => ({ ...doc.data(), id: doc.id }) as unknown as T),
      complete: snapshot.size <= RECEIPT_FOLLOW_UP_COLLECTION_CAP,
    }));
}

async function attachmentRows(db: Firestore, workspaceId: string): Promise<{ rows: AttachmentMetadataRow[]; complete: boolean }> {
  // Keep this projection metadata-only: receipt files are stored as potentially large data URLs, but this
  // workflow needs only their identity, link, name and server-recorded creation date.
  const rows = await db.readRows<AttachmentMetadataRow>(
    `select id, data->>'linkedId' as "linkedId", data->>'name' as "fileName", data->>'createdAt' as "createdAt"
       from ${db.tableSource('documents')}
      where workspace_id = $1
        and data->>'linkedCollection' = 'bills'
        and nullif(data->>'fileUrl', '') is not null
      order by (data->>'createdAt') asc nulls first, id asc
      limit $2`,
    [workspaceId, RECEIPT_FOLLOW_UP_COLLECTION_CAP + 1],
  );
  return { rows: rows.slice(0, RECEIPT_FOLLOW_UP_COLLECTION_CAP), complete: rows.length <= RECEIPT_FOLLOW_UP_COLLECTION_CAP };
}

/**
 * Read-only, workspace-scoped receipt follow-up projection. All absence claims flow through the B-6 model;
 * this service never infers a payment or a bank match from amounts, dates, or file names.
 */
export async function loadReceiptFollowUp(
  db: Firestore,
  workspaceId: string,
  now = new Date(),
): Promise<ReceiptFollowUpResult> {
  const [receiptsRead, billsRead, allocationsRead, paymentsRead, bankLinesRead] = await Promise.all([
    attachmentRows(db, workspaceId),
    workspaceRows<Bill & Record<string, unknown>>(db, 'bills', workspaceId),
    workspaceRows<AllocationRow & Record<string, unknown>>(db, 'paymentAllocations', workspaceId),
    workspaceRows<PaymentRow & Record<string, unknown>>(db, 'payments', workspaceId),
    workspaceRows<BankLineRow & Record<string, unknown>>(db, 'bankLines', workspaceId),
  ]);
  const complete = {
    receipts: receiptsRead.complete,
    bills: billsRead.complete,
    allocations: allocationsRead.complete,
    payments: paymentsRead.complete,
    bankLines: bankLinesRead.complete,
  };
  const nowIso = now.toISOString();
  const cutoffAt = new Date(now.getTime() - RECEIPT_FOLLOW_UP_DAYS * DAY_MS).toISOString();
  const report = receiptBillLinkage({
    bills: billsRead.rows,
    receipts: receiptsRead.rows.flatMap((row): ReceiptLink[] => row.linkedId && row.id ? [{
      id: row.id,
      linkedId: row.linkedId,
      linkedCollection: 'bills',
      ...(row.fileName ? { fileName: row.fileName } : {}),
    }] : []),
    allocations: allocationsRead.rows,
    payments: paymentsRead.rows,
    bankLines: bankLinesRead.rows,
    complete: {
      receipts: complete.receipts,
      allocations: complete.allocations,
      bankLines: complete.bankLines,
    },
    asOf: nowIso.slice(0, 10),
  });
  const chainByBill = new Map(report.chains.map(chain => [chain.billId, chain]));
  const billById = new Map(billsRead.rows.map(bill => [bill.id, bill]));
  const candidates: ReceiptFollowUpRow[] = [];

  for (const file of receiptsRead.rows) {
    if (!file.id || !file.linkedId || !file.createdAt) continue;
    const createdAtMs = Date.parse(file.createdAt);
    if (!Number.isFinite(createdAtMs) || createdAtMs > now.getTime() - RECEIPT_FOLLOW_UP_DAYS * DAY_MS) continue;
    const bill = billById.get(file.linkedId);
    const chain = chainByBill.get(file.linkedId);
    // A matched line is positive evidence even when another source is capped. An absent match is only shown
    // when the chain has a payment to reconcile, or when a capped bill/ledger read prevents that decision.
    if (chain?.bank.status === 'matched') continue;
    if (chain && (chain.money.status === 'not-payable' || (chain.money.paymentIds.length === 0
      && complete.allocations && complete.bills))) continue;
    if (!chain && complete.bills) continue; // the bill was fully read and this receipt does not point to one
    const bankStatus = chain?.bank.status === 'unmatched' && complete.bills && complete.allocations
      && complete.payments && complete.bankLines ? 'unmatched' : 'not-checked';
    candidates.push({
      attachmentId: file.id,
      billId: file.linkedId,
      billNumber: typeof bill?.number === 'string' && bill.number ? bill.number : file.linkedId,
      vendorName: typeof bill?.vendorName === 'string' && bill.vendorName ? bill.vendorName : 'Vendor unavailable',
      receiptName: file.fileName || 'Receipt file',
      receivedAt: file.createdAt,
      ageDays: Math.floor((now.getTime() - createdAtMs) / DAY_MS),
      amountCents: typeof bill?.amountCents === 'number' && Number.isFinite(bill.amountCents) ? bill.amountCents : null,
      currency: typeof bill?.currency === 'string' && bill.currency ? bill.currency : null,
      bankStatus,
    });
  }
  candidates.sort((a, b) => Date.parse(a.receivedAt) - Date.parse(b.receivedAt) || a.attachmentId.localeCompare(b.attachmentId));
  return {
    rows: candidates.slice(0, RECEIPT_FOLLOW_UP_ROW_CAP),
    complete,
    truncated: Object.values(complete).some(value => !value) || candidates.length > RECEIPT_FOLLOW_UP_ROW_CAP,
    rowLimitReached: candidates.length > RECEIPT_FOLLOW_UP_ROW_CAP,
    cutoffAt,
    asOf: nowIso,
  };
}
