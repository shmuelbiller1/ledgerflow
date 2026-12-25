/**
 * Repost check (CA-03): invoices, bills, credit notes and vendor credits (#643) whose ledger entry doesn't match the document.
 * Each issued document should have exactly one active entry (not reversed) whose receivable/payable side
 * equals the document total in the base currency (amount × rate): an invoice's debits and a bill's credits;
 * a credit note credits Accounts Receivable and a vendor credit debits Accounts Payable by their amount
 * (src/services/ledgerPost/creditPosting.ts), so those are its credits and its debits.
 * Anything else is listed with the reason; "Repost" reverses what is there and posts it again
 * from the document (LedgerPostService), which fixes all four cases:
 * - missing: an issued document with no entry (e.g. posting failed);
 * - duplicate: more than one active entry;
 * - orphan: an entry left on a draft/void document;
 * - amount: the entry's amount differs (e.g. foreign-currency entries converted twice, L-105).
 */
import type { Bill, CreditNote, Invoice, Transaction, VendorCredit } from '../types';
import { isPostable, lineAmount } from './txFilters';
import { convertMinorUnits } from './currencyMinorUnits';
import { booksShared } from '../locales/areas/books-shared';

export type PostingIssue = 'missing' | 'duplicate' | 'orphan' | 'amount';

export interface PostingMismatch {
  kind: DocKind;
  id: string;
  number: string;
  party: string;
  issue: PostingIssue;
  expectedCents: number;
  postedCents: number;
  detail: string;
}

export type DocKind = 'invoice' | 'bill' | 'credit-note' | 'vendor-credit';

const NOT_POSTED = new Set(['draft', 'void', 'cancelled', 'rejected']);

type Meta = { invoiceId?: string; billId?: string; creditNoteId?: string; vendorCreditId?: string; type?: string; reversesTxId?: string; reversedTransactionId?: string; isReversal?: boolean };
const meta = (t: Transaction) => (t.metadata || {}) as Meta;

/** Ids of the entries that a reversal cancels (or that are marked reversed). */
export function reversedTransactionIds(transactions: Transaction[]): Set<string> {
  const reversed = new Set<string>();
  for (const t of transactions) {
    const m = meta(t);
    if (m.isReversal || m.reversesTxId) reversed.add(String(m.reversesTxId || m.reversedTransactionId || ''));
    if (t.reversalEventId) reversed.add(t.id);
  }
  return reversed;
}

/** Accrual entries per document that are still in effect (not reversed). */
export function activeAccruals(transactions: Transaction[], key: 'invoiceId' | 'billId' | 'creditNoteId' | 'vendorCreditId', type: string): Map<string, Transaction[]> {
  const reversed = reversedTransactionIds(transactions);
  const byDoc = new Map<string, Transaction[]>();
  for (const t of transactions) {
    const m = meta(t);
    if (m.type !== type || !m[key] || !isPostable(t) || reversed.has(t.id)) continue;
    const list = byDoc.get(String(m[key])) || [];
    list.push(t);
    byDoc.set(String(m[key]), list);
  }
  return byDoc;
}

/** Whether the document's receivable/payable side is the entry's debits (invoice, vendor credit) or its credits (bill, credit note). */
const DEBIT_SIDE = new Set<DocKind>(['invoice', 'vendor-credit']);

/** The receivable/payable side of an entry, in base currency. */
function postedTotal(t: Transaction, kind: DocKind, baseCurrency: string): number {
  return (t.lines || []).reduce((sum, l) => {
    const amount = lineAmount(l, t, baseCurrency);
    return sum + (DEBIT_SIDE.has(kind) ? Math.max(0, amount) : Math.max(0, -amount));
  }, 0);
}

interface CheckedDocument {
  id: string; number?: string; status?: string; amountCents?: number; exchangeRate?: number; discountCents?: number; retainageCents?: number; currency?: string; party?: string;
  items?: unknown; splits?: unknown;
}

/**
 * A document with a line below zero (a discount on its own account) has that line on the same side as the receivable or
 * payable, and a label that only has the discount turns its part of the receivable round. So its receivable or payable is
 * read as one account's net. Its entry is right when that is the document's total and the line below zero reached its own
 * account: until 24 Dec 2026 such a line was posted to the accounts of the other lines. Undefined: no such line.
 */
function postedWithLineBelowZero(entry: Transaction, kind: DocKind, doc: CheckedDocument, baseCurrency: string): number | undefined {
  const lines = (kind === 'invoice' ? doc.items : kind === 'bill' ? doc.splits : undefined) as Array<{ amountCents?: number; accountId?: string }> | undefined;
  if (!Array.isArray(lines) || !lines.some(l => Number(l.amountCents) < 0)) return undefined;
  const net = new Map<string, number>();
  for (const line of entry.lines || []) net.set(line.accountId, (net.get(line.accountId) || 0) + (kind === 'invoice' ? 1 : -1) * lineAmount(line, entry, baseCurrency));
  const total = expectedTotal(kind, { ...doc, discountCents: 0 }, baseCurrency);
  const owed = total - expectedTotal(kind, { ...doc, discountCents: 0, amountCents: doc.retainageCents }, baseCurrency);
  if (![...net.values()].some(cents => cents === owed || cents === total)) return postedTotal(entry, kind, baseCurrency);
  return lines.every(l => !(Number(l.amountCents) < 0) || !l.accountId || net.has(l.accountId)) ? expectedTotal(kind, doc, baseCurrency) : 0;
}

/** What the receivable/payable side of the accrual should be, in base currency. An invoice's
 *  discount is booked on the same side (DR Sales Discounts), so it adds to the invoice's debits. */
function expectedTotal(kind: DocKind, doc: { amountCents?: number; exchangeRate?: number; discountCents?: number; currency?: string }, baseCurrency: string): number {
  const rate = doc.exchangeRate && doc.exchangeRate > 0 ? doc.exchangeRate : 1;
  const total = convertMinorUnits(doc.amountCents || 0, rate, doc.currency, baseCurrency);
  const discount = convertMinorUnits(doc.discountCents || 0, rate, doc.currency, baseCurrency);
  return kind === 'invoice' ? total + discount : total;

}

function check(
  kind: DocKind,
  docs: CheckedDocument[],
  accruals: Map<string, Transaction[]>,
  baseCurrency: string,
): PostingMismatch[] {
  const out: PostingMismatch[] = [];
  for (const doc of docs) {
    const entries = accruals.get(doc.id) || [];
    const posted = entries.reduce((s, t) => s + (postedWithLineBelowZero(t, kind, doc, baseCurrency) ?? postedTotal(t, kind, baseCurrency)), 0);
    const expected = NOT_POSTED.has(String(doc.status)) || (doc.amountCents || 0) <= 0 ? 0 : expectedTotal(kind, doc, baseCurrency);
    const base = { kind, id: doc.id, number: doc.number || doc.id, party: doc.party || '', expectedCents: expected, postedCents: posted };
    if (expected > 0 && entries.length === 0) out.push({ ...base, issue: 'missing', detail: booksShared.t('postingCheck.notLedger') });
    else if (expected === 0 && entries.length > 0) out.push({ ...base, issue: 'orphan', detail: booksShared.t('postingCheck.stillLedgerAlthough', { status: String(doc.status) }) });
    else if (entries.length > 1) out.push({ ...base, issue: 'duplicate', detail: booksShared.t('postingCheck.ledgerTimes', { count: entries.length }) });
    else if (expected > 0 && posted !== expected) out.push({ ...base, issue: 'amount', detail: booksShared.t('postingCheck.ledgerAmountDiffersFromDocument') });
  }
  return out;
}

export function findPostingMismatches(input: { invoices: Invoice[]; bills: Bill[]; creditNotes?: CreditNote[]; vendorCredits?: VendorCredit[]; transactions: Transaction[]; baseCurrency: string }): PostingMismatch[] {
  const baseCurrency = input.baseCurrency;
  const invoices = check('invoice', input.invoices.map(i => ({ ...i, party: i.customerName })), activeAccruals(input.transactions, 'invoiceId', 'invoice-accrual'), baseCurrency);
  const bills = check('bill', input.bills.map(b => ({ ...b, party: b.vendorName })), activeAccruals(input.transactions, 'billId', 'bill-accrual'), baseCurrency);
  // #643: an issued credit note or vendor credit is checked the same way (a draft or void one posts nothing)
  const creditNotes = check('credit-note', (input.creditNotes || []).map(c => ({ ...c, party: c.customerName })), activeAccruals(input.transactions, 'creditNoteId', 'credit-note-issuance'), baseCurrency);
  const vendorCredits = check('vendor-credit', (input.vendorCredits || []).map(v => ({ ...v, party: v.vendorName })), activeAccruals(input.transactions, 'vendorCreditId', 'vendor-credit-issuance'), baseCurrency);
  return [...invoices, ...bills, ...creditNotes, ...vendorCredits];
}
