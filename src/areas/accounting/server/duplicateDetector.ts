/**
 * Duplicate detection for records that create money.
 *
 * Every door that creates or edits an invoice or bill asks this module:
 * - an invoice number that a live invoice in the same workspace already holds is refused;
 * - a bill with the same vendor, bill number, amount and date as a live bill is refused, and the message
 *   names the existing bill.
 * Retired records (void, cancelled, deleted and, for bills, rejected) do not clash with a new record.
 */
import type { Firestore } from '../../../server/db/firestore';
import { isManualJournal } from '../../../lib/manualJournalMarker';
import { isPostable } from '../../../lib/txFilters';

type Tx = Parameters<Parameters<Firestore['runTransaction']>[0]>[0];
type Reader = Pick<Tx, 'get'>;

export type DuplicateKind = 'invoice' | 'bill' | 'journal';

export interface DuplicateMatch {
  kind: DuplicateKind;
  id: string;
  number?: string;
  date?: string;
  amountCents?: number;
  currency?: string;
}

export interface InvoiceDuplicateCandidate {
  kind: 'invoice';
  id?: string;
  number?: unknown;
}

export interface BillDuplicateCandidate {
  kind: 'bill';
  id?: string;
  vendorId?: unknown;
  vendorName?: unknown;
  number?: unknown;
  amountCents?: unknown;
  date?: unknown;
  currency?: unknown;
  homeCurrency?: unknown;
}

export interface JournalDuplicateLine {
  accountId?: unknown;
  amountCents?: unknown;
}

export interface JournalDuplicateCandidate {
  kind: 'journal';
  id?: string;
  date?: unknown;
  lines?: JournalDuplicateLine[];
  currency?: unknown;
  homeCurrency?: unknown;
}

export type DuplicateCandidate = InvoiceDuplicateCandidate | BillDuplicateCandidate | JournalDuplicateCandidate;

export interface DuplicateRefusal {
  code: 'DUPLICATE_RECORD';
  details: Record<string, unknown> & { duplicateKind: DuplicateKind; duplicateOf: string };
}

const RETIRED_INVOICE = new Set(['void', 'cancelled', 'canceled', 'deleted']);
const RETIRED_BILL = new Set(['void', 'cancelled', 'canceled', 'deleted', 'rejected']);
const DOCUMENT_META_KEYS = [
  'invoiceId', 'billId', 'paymentId', 'creditNoteId', 'vendorCreditId', 'depositId', 'payRunId',
  'estimateId', 'expenseId', 'purchaseOrderId', 'assetId', 'reversalEventId', 'reversesTxId', 'reversedTransactionId',
];
const DOCUMENT_META_TYPES = new Set([
  'invoice-accrual', 'bill-accrual', 'invoice-payment', 'bill-payment', 'credit-note-issuance',
  'vendor-credit-issuance', 'bank-deposit', 'bank-withdrawal', 'delivery-cogs', 'delivery-return',
]);

const clean = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const comparable = (value: unknown): string => clean(value).toLowerCase().replace(/\s+/g, ' ');
const dayOf = (value: unknown): string => clean(value).slice(0, 10);
const moneyOf = (currency: unknown): string => clean(currency).toUpperCase();
const sameMoney = (a: unknown, b: unknown): boolean => {
  const left = moneyOf(a);
  const right = moneyOf(b);
  return !left || !right || left === right;
};

async function rowsOf(
  db: Firestore,
  reader: Reader | null,
  collection: string,
  workspaceId: string,
  filters: Array<[string, unknown]> = [],
): Promise<Array<Record<string, unknown> & { id: string }>> {
  let query = db.collection(collection).where('workspaceId', '==', workspaceId);
  for (const [field, value] of filters) {
    if (value === undefined || value === null || value === '') continue;
    query = query.where(field, '==', value) as typeof query;
  }
  const snap = reader ? await reader.get(query) : await query.get();
  return snap.docs.map(doc => ({ ...(doc.data() as Record<string, unknown>), id: doc.id }));
}

function journalLineKey(lines: JournalDuplicateLine[] | undefined): string {
  if (!Array.isArray(lines) || lines.length === 0) return '';
  return JSON.stringify(lines
    .map(line => [String(line?.accountId ?? ''), Math.round(Number(line?.amountCents) || 0)] as const)
    .sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1]));
}

function isAutomatedEntry(tx: Record<string, unknown>): boolean {
  const metadata = tx.metadata && typeof tx.metadata === 'object' ? tx.metadata as Record<string, unknown> : undefined;
  if (!metadata) return false;
  if (metadata.isReversal === true) return true;
  if (DOCUMENT_META_KEYS.some(key => typeof metadata[key] === 'string' && metadata[key] !== '')) return true;
  if (isManualJournal(tx)) return false;
  return DOCUMENT_META_TYPES.has(String(metadata.type || ''));
}

export function journalDuplicateCandidate(
  transaction: { id?: unknown; date?: unknown; lines?: JournalDuplicateLine[]; currency?: unknown },
  homeCurrency?: unknown,
): JournalDuplicateCandidate {
  return {
    kind: 'journal',
    ...(typeof transaction.id === 'string' ? { id: transaction.id } : {}),
    date: transaction.date,
    lines: Array.isArray(transaction.lines) ? transaction.lines : [],
    currency: transaction.currency,
    homeCurrency,
  };
}

async function findInvoiceDuplicate(
  db: Firestore,
  reader: Reader | null,
  workspaceId: string,
  candidate: InvoiceDuplicateCandidate,
): Promise<DuplicateMatch | null> {
  const number = clean(candidate.number);
  if (!number) return null;
  const wanted = comparable(number);
  const rows = await rowsOf(db, reader, 'invoices', workspaceId);
  const match = rows.find(row => row.id !== candidate.id
    && !RETIRED_INVOICE.has(String(row.status || '').toLowerCase())
    && comparable(row.number) === wanted);
  return match ? {
    kind: 'invoice',
    id: match.id,
    number: clean(match.number),
    ...(clean(match.date) ? { date: dayOf(match.date) } : {}),
    ...(Number.isFinite(Number(match.amountCents)) ? { amountCents: Math.round(Number(match.amountCents)) } : {}),
  } : null;
}

async function findBillDuplicate(
  db: Firestore,
  reader: Reader | null,
  workspaceId: string,
  candidate: BillDuplicateCandidate,
): Promise<DuplicateMatch | null> {
  const vendorId = clean(candidate.vendorId);
  const vendorName = comparable(candidate.vendorName);
  const number = clean(candidate.number);
  const date = dayOf(candidate.date);
  const amount = Math.round(Number(candidate.amountCents));
  if ((!vendorId && !vendorName) || !number || !date || !Number.isFinite(amount)) return null;
  const wanted = comparable(number);
  const rows = await rowsOf(db, reader, 'bills', workspaceId);
  const match = rows.find(row => row.id !== candidate.id
    && !RETIRED_BILL.has(String(row.status || '').toLowerCase())
    && (vendorId ? clean(row.vendorId) === vendorId : comparable(row.vendorName) === vendorName)
    && comparable(row.number) === wanted
    && dayOf(row.date) === date
    && Math.round(Number(row.amountCents)) === amount
    && sameMoney(row.currency, moneyOf(candidate.currency) || moneyOf(candidate.homeCurrency)));
  return match ? {
    kind: 'bill',
    id: match.id,
    number: clean(match.number),
    date: dayOf(match.date),
    amountCents: Math.round(Number(match.amountCents)),
    ...(clean(match.currency) ? { currency: clean(match.currency) } : {}),
  } : null;
}


async function findJournalDuplicate(
  db: Firestore,
  reader: Reader | null,
  workspaceId: string,
  candidate: JournalDuplicateCandidate,
): Promise<DuplicateMatch | null> {
  const date = dayOf(candidate.date);
  const wantedLines = journalLineKey(candidate.lines);
  if (!date || !wantedLines) return null;
  const rows = await rowsOf(db, reader, 'transactions', workspaceId, [['date', date]]);
  const match = rows.find(row => row.id !== candidate.id
    && isPostable(row as never)
    && !isAutomatedEntry(row)
    && dayOf(row.date) === date
    && journalLineKey(Array.isArray(row.lines) ? row.lines as JournalDuplicateLine[] : []) === wantedLines
    && sameMoney(row.currency, moneyOf(candidate.currency) || moneyOf(candidate.homeCurrency)));
  return match ? {
    kind: 'journal',
    id: match.id,
    number: clean(match.reference) || match.id,
    date: dayOf(match.date),
    ...(Number.isFinite(Number(match.totalAmountCents)) ? { amountCents: Math.round(Number(match.totalAmountCents)) } : {}),
    ...(clean(match.currency) ? { currency: clean(match.currency) } : {}),
  } : null;
}

/** The one detector every creating door asks. Returns the first existing record that makes this candidate a duplicate. */
export async function findDuplicate(
  db: Firestore,
  workspaceId: string,
  candidate: DuplicateCandidate,
  reader: Reader | null = null,
): Promise<DuplicateMatch | null> {
  if (candidate.kind === 'invoice') return findInvoiceDuplicate(db, reader, workspaceId, candidate);
  if (candidate.kind === 'bill') return findBillDuplicate(db, reader, workspaceId, candidate);
  return findJournalDuplicate(db, reader, workspaceId, candidate);
}

/** The plain sentence that tells the person what the new record matches. */
export function duplicateMessage(match: DuplicateMatch): string {
  if (match.kind === 'invoice') {
    return `Invoice number "${match.number || ''}" is already used by invoice ${match.id} in this workspace; two live invoices cannot have the same number`;
  }
  if (match.kind === 'journal') {
    return `This journal entry matches existing entry ${match.number || match.id} on ${match.date || ''} with the same date, lines and amounts.`;
  }
  return `This bill matches existing bill ${match.id}${match.number ? ` (number "${match.number}")` : ''} with the same vendor, amount and date ${match.date || ''}. Change the number or date, or edit that bill instead`;
}

/** Refusal code and details: neither a repeated invoice number nor a repeated bill has an override here. */
export function duplicateRefusal(match: DuplicateMatch): DuplicateRefusal {
  return {
    code: 'DUPLICATE_RECORD',
    details: { duplicateKind: match.kind, duplicateOf: match.id, allowOverride: false },
  };
}
