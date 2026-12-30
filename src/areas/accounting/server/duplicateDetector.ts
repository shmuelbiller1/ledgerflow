/**
 * F-8 / item 16: one duplicate detector for the records that create money.
 *
 * Every door that creates an invoice, a bill, a manual journal entry or imports a bank line asks this module,
 * so no route carries its own copy of the comparison:
 * - an invoice number that a live invoice already holds is always refused (no override):
 *   two documents with one number are wrong money;
 * - a bill with the same vendor, bill number, amount and date is refused until the person confirms it is new;
 * - a manual journal entry with the same date, accounts and amounts is refused until the person confirms it is new;
 * - an imported bank line that the books already hold is skipped, not refused, and counted.
 * Confirmed overrides carry `confirmDuplicate: true` and are recorded by the command audit trail.
 */
import type { Firestore } from '../../../server/db/firestore';
import { isManualJournal } from '../../../lib/manualJournalMarker';
import { isPostable } from '../../../lib/txFilters';
import { linesHadAlready, type StatementLine } from '../../../lib/statementLines';

type Tx = Parameters<Parameters<Firestore['runTransaction']>[0]>[0];
type Reader = Pick<Tx, 'get'>;

export type DuplicateKind = 'invoice' | 'bill' | 'journal' | 'bankLine';

export interface DuplicateMatch {
  kind: DuplicateKind;
  id: string;
  number?: string;
  date?: string;
  amountCents?: number;
  currency?: string;
  description?: string;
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

export interface BankLineDuplicateCandidate {
  kind: 'bankLine';
  id?: string;
  date?: unknown;
  amountCents?: unknown;
  description?: unknown;
  accountId?: unknown | null;
  importIdentity?: unknown;
}

export type DuplicateCandidate =
  | InvoiceDuplicateCandidate
  | BillDuplicateCandidate
  | JournalDuplicateCandidate
  | BankLineDuplicateCandidate;

export interface DuplicateRefusal {
  code: 'DUPLICATE_RECORD' | 'CONFIRM_REQUIRED';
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
  'vendor-credit-issuance', 'bank-deposit', 'bank-withdrawal', 'bank-withdrawal', 'delivery-cogs', 'delivery-return',
]);

const clean = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const comparable = (value: unknown): string => clean(value).toLowerCase().replace(/\s+/g, ' ');
const dayOf = (value: unknown): string => clean(value).slice(0, 10);
const moneyOf = (currency: unknown, homeCurrency: unknown): string =>
  String(clean(currency) || clean(homeCurrency)).toUpperCase();
const sameMoney = (a: unknown, b: unknown): boolean => {
  const left = moneyOf(a, '');
  const right = moneyOf(b, '');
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
  const number = clean(candidate.number);
  const date = dayOf(candidate.date);
  const amount = Math.round(Number(candidate.amountCents));
  if (!vendorId || !number || !date || !Number.isFinite(amount)) return null;
  const wanted = comparable(number);
  const rows = await rowsOf(db, reader, 'bills', workspaceId);
  const match = rows.find(row => row.id !== candidate.id
    && !RETIRED_BILL.has(String(row.status || '').toLowerCase())
    && clean(row.vendorId) === vendorId
    && comparable(row.number) === wanted
    && dayOf(row.date) === date
    && Math.round(Number(row.amountCents)) === amount
    && sameMoney(row.currency, moneyOf(candidate.currency, candidate.homeCurrency)));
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
    && sameMoney(row.currency, moneyOf(candidate.currency, candidate.homeCurrency)));
  return match ? {
    kind: 'journal',
    id: match.id,
    date: dayOf(match.date),
    ...(Number.isFinite(Number(match.totalAmountCents)) ? { amountCents: Math.round(Number(match.totalAmountCents)) } : {}),
    ...(clean(match.currency) ? { currency: clean(match.currency) } : {}),
    ...(clean(match.description) ? { description: clean(match.description) } : {}),
  } : null;
}

/**
 * Which statement lines (by position) the books already hold, by the same rule as `src/lib/statementLines.ts`:
 * the server matches rows by what they say (account, day, amount and text) even without a browser fingerprint,
 * and two real identical lines in one file are both new while the books hold only one of them.
 */
export async function findDuplicateBankLines(
  db: Firestore,
  reader: Reader | null,
  workspaceId: string,
  lines: StatementLine[],
): Promise<Set<number>> {
  const stored = new Map<string, StatementLine>();
  const look = async (field: 'date' | 'importIdentity', values: string[]) => {
    const wanted = [...new Set(values)].filter(Boolean);
    for (let i = 0; i < wanted.length; i += 500) {
      const q = db.collection('bankLines').where('workspaceId', '==', workspaceId).where(field, 'in', wanted.slice(i, i + 500));
      const snap = reader ? await reader.get(q) : await q.get();
      snap.docs.forEach(d => stored.set(d.id, { ...(d.data() as StatementLine), id: d.id }));
    }
  };
  await look('date', lines.map(line => String(line.date)));
  await look('importIdentity', lines.map(line => line.importIdentity).filter((value): value is string => typeof value === 'string' && !!value));
  return linesHadAlready(lines, [...stored.values()], true);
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
  if (candidate.kind === 'journal') return findJournalDuplicate(db, reader, workspaceId, candidate);
  const had = await findDuplicateBankLines(db, reader, workspaceId, [{
    ...(typeof candidate.id === 'string' ? { id: candidate.id } : {}),
    date: clean(candidate.date),
    amountCents: Number(candidate.amountCents),
    description: clean(candidate.description),
    accountId: clean(candidate.accountId) || undefined,
    importIdentity: clean(candidate.importIdentity) || undefined,
  }]);
  if (!had.has(0)) return null;
  return { kind: 'bankLine', id: '', date: clean(candidate.date), amountCents: Number(candidate.amountCents) || 0 };
}

/** The plain sentence that tells the person what the new record matches. */
export function duplicateMessage(match: DuplicateMatch): string {
  if (match.kind === 'invoice') {
    return `Invoice number "${match.number || ''}" is already used by invoice ${match.id}; two live invoices cannot have the same number`;
  }
  if (match.kind === 'bill') {
    return `This bill matches bill ${match.id} with the same vendor, bill number "${match.number || ''}" and date ${match.date || ''}. If this is really a new bill, confirm to save it anyway`;
  }
  if (match.kind === 'journal') {
    return `This journal entry matches entry ${match.id} on ${match.date || ''} with the same accounts and amounts. If this is really a new entry, confirm to save it anyway`;
  }
  return `This bank line matches a line already imported on ${match.date || ''} and was skipped`;
}

/** Refusal code and override details: an invoice number never has an override. */
export function duplicateRefusal(match: DuplicateMatch): DuplicateRefusal {
  if (match.kind === 'invoice') {
    return {
      code: 'DUPLICATE_RECORD',
      details: { duplicateKind: 'invoice', duplicateOf: match.id, allowOverride: false },
    };
  }
  return {
    code: 'CONFIRM_REQUIRED',
    details: { confirmDuplicate: true, duplicateKind: match.kind, duplicateOf: match.id },
  };
}

/** The audit detail recorded when a person confirmed that a repeated bill or journal entry is really new. */
export function duplicateOverrideAudit(match: DuplicateMatch): Record<string, unknown> {
  return {
    duplicateOverride: true,
    confirmDuplicate: true,
    duplicateKind: match.kind,
    duplicateOf: match.id,
  };
}
