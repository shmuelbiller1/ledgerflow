/**
 * Input value checks shared by every door that saves a document, a journal entry or a payment.
 *
 * Each rule lives once here as a pure function and returns a stable `InputProblem` with a code and a plain English
 * message. Server helpers add the database reads (party and account existence) and every door throws the same code
 * and message. The older `...Problem` functions stay as thin wrappers for the TB-14 tests and callers that only need
 * the sentence.
 */
import { getIsoCurrency } from '../../../lib/isoCurrencyReference';
import { isIsoDate } from '../../../lib/warehouseRecordUtils';

export type InputCheckCode =
  | 'INVALID_DATE'
  | 'UNKNOWN_CURRENCY'
  | 'DUE_BEFORE_INVOICE_DATE'
  | 'EMPTY_JOURNAL_ENTRY'
  | 'REVENUE_ACCOUNT_INVALID'
  | 'CUSTOMER_REQUIRED'
  | 'PARTY_NOT_FOUND';

export const INPUT_CHECK_CODES = {
  invalidDate: 'INVALID_DATE',
  unknownCurrency: 'UNKNOWN_CURRENCY',
  dueBeforeInvoiceDate: 'DUE_BEFORE_INVOICE_DATE',
  emptyJournalEntry: 'EMPTY_JOURNAL_ENTRY',
  revenueAccountInvalid: 'REVENUE_ACCOUNT_INVALID',
  customerRequired: 'CUSTOMER_REQUIRED',
  partyNotFound: 'PARTY_NOT_FOUND',
} as const satisfies Record<string, InputCheckCode>;

export interface InputProblem {
  code: InputCheckCode;
  message: string;
  status?: number;
  details?: Record<string, unknown>;
}

function problem(code: InputCheckCode, message: string, details?: Record<string, unknown>): InputProblem {
  return { code, message, ...(details ? { details } : {}) };
}

/** A status that means the document is being voided or cancelled, so its old values must not block the void. */
export function isVoidDocumentStatus(status: unknown): boolean {
  return ['void', 'cancelled', 'canceled', 'deleted'].includes(String(status || '').toLowerCase());
}

/** A draft customer placeholder used by the invoice form before the customer is saved. */
export function isDraftPlaceholderId(value: unknown): boolean {
  return typeof value === 'string' && value.startsWith('new-');
}

/** A day that is not a day on the calendar, or no day at all. */
export function impossibleDateCheck(field: string, value: unknown): InputProblem | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !isIsoDate(value)) {
    return problem(INPUT_CHECK_CODES.invalidDate, `${field} "${String(value)}" is not a day on the calendar; give the day as YYYY-MM-DD`, { field });
  }
  return null;
}

/** A day that is not a day on the calendar, or no day at all. */
export function impossibleDateProblem(field: string, value: unknown): string | null {
  return impossibleDateCheck(field, value)?.message ?? null;
}

/** A three-letter code that is not a currency. */
export function unknownCurrencyCheck(value: unknown): InputProblem | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !getIsoCurrency(value.trim().toUpperCase())) {
    return problem(INPUT_CHECK_CODES.unknownCurrency, `"${String(value)}" is not a currency; give a three-letter ISO 4217 code, such as USD or EUR`);
  }
  return null;
}

/** A three-letter code that is not a currency. */
export function unknownCurrencyProblem(value: unknown): string | null {
  return unknownCurrencyCheck(value)?.message ?? null;
}

export interface EntryLineInput {
  accountId?: unknown;
  amountCents?: unknown;
  vendorId?: unknown;
}

/** F-7: a vendor on a journal line belongs only on an expense line, and is named by its id. */
export function journalLineVendorPlacementProblem(
  lines: EntryLineInput[] | undefined,
  isExpenseOf: (accountId: string) => boolean,
): string | null {
  if (!lines || lines.length === 0) return null;
  for (const [index, line] of lines.entries()) {
    const named = typeof line.vendorId === 'string' ? line.vendorId.trim() : '';
    if (!named) continue;
    const accountId = String(line.accountId || '');
    if (!isExpenseOf(accountId)) {
      return `Line ${index + 1} names a vendor, but ${accountId || 'that line'} is not an expense account; name a vendor only on an expense line`;
    }
  }
  return null;
}

/** The distinct vendor ids named on an entry's lines, in the order they appear. */
export function lineVendorIds(lines: EntryLineInput[] | undefined): string[] {
  const ids: string[] = [];
  for (const line of lines || []) {
    const named = typeof line.vendorId === 'string' ? line.vendorId.trim() : '';
    if (named && !ids.includes(named)) ids.push(named);
  }
  return ids;
}

/** Why an ordinary invoice line's quantity is refused: zero, or negative (a return or credit belongs on a credit note). */
export type InvoiceLineQuantityIssue = 'zero' | 'negative';

export function invoiceLineQuantityIssue(quantity: unknown): InvoiceLineQuantityIssue | null {
  if (quantity === undefined || quantity === null || quantity === '') return null;
  const value = Number(quantity);
  if (!Number.isFinite(value)) return null;
  if (value === 0) return 'zero';
  return value < 0 ? 'negative' : null;
}

/** A line someone would notice on the invoice: it names something, carries an amount or price, or links a stock item. */
export function meaningfulInvoiceLines(rows: ReadonlyArray<Record<string, unknown>>): boolean {
  return rows.some(row => {
    const description = typeof row.description === 'string' ? row.description.trim() : '';
    const itemId = typeof row.itemId === 'string' ? row.itemId.trim() : '';
    const money = (key: string) => Number.isFinite(Number(row[key])) && Number(row[key]) !== 0;
    return description !== '' || itemId !== '' || money('amountCents') || money('rateCents') || money('unitPriceCents');
  });
}

/** Statuses other than draft/rejected/void/cancelled post to the ledger. */
export function invoiceStatusPosts(status: unknown): boolean {
  const value = typeof status === 'string' && status ? status : 'pending';
  return !['draft', 'rejected', 'void', 'cancelled'].includes(value);
}

/** An entry whose every line is zero: it moves nothing and cannot be a journal. */
export function emptyEntryCheck(lines: EntryLineInput[] | undefined): InputProblem | null {
  if (!lines || lines.length === 0) return null;
  const anyMoney = lines.some(line => Number(line.amountCents) !== 0);
  return anyMoney ? null : problem(INPUT_CHECK_CODES.emptyJournalEntry, 'Every line of this entry is zero, so it records nothing; give at least one line an amount');
}

/** An entry whose every line is zero: it moves nothing and cannot be a journal. */
export function emptyEntryProblem(lines: EntryLineInput[] | undefined): string | null {
  return emptyEntryCheck(lines)?.message ?? null;
}

export interface EntryParty {
  customerId?: unknown;
  vendorId?: unknown;
}

/** An entry that credits what customers owe with nobody named. */
export function partylessLedgerCheck(
  lines: EntryLineInput[] | undefined,
  roleOf: (accountId: string) => string | undefined,
  party: EntryParty,
): InputProblem | null {
  if (!lines || lines.length === 0) return null;
  const hasCustomer = typeof party.customerId === 'string' && party.customerId.trim() !== '';
  for (const line of lines) {
    const amount = Number(line.amountCents);
    if (!Number.isFinite(amount) || amount === 0) continue;
    if (amount < 0 && roleOf(String(line.accountId || '')) === 'ar' && !hasCustomer) {
      return problem(INPUT_CHECK_CODES.customerRequired, 'This entry takes money off what customers owe, so name the customer it belongs to');
    }
  }
  return null;
}

/** An entry that credits what customers owe with nobody named. */
export function partylessLedgerProblem(
  lines: EntryLineInput[] | undefined,
  roleOf: (accountId: string) => string | undefined,
  party: EntryParty,
): string | null {
  return partylessLedgerCheck(lines, roleOf, party)?.message ?? null;
}

/** A due date before the day the document was issued. */
export function dueBeforeIssueCheck(date: unknown, dueDate: unknown, kind: 'invoice' | 'bill' | 'credit note' = 'invoice'): InputProblem | null {
  if (typeof date !== 'string' || typeof dueDate !== 'string' || !date || !dueDate) return null;
  if (!isIsoDate(date) || !isIsoDate(dueDate)) return null;
  return dueDate < date
    ? problem(INPUT_CHECK_CODES.dueBeforeInvoiceDate, `The due date ${dueDate} is before the ${kind} date ${date}; a due date is on or after the day the ${kind} is issued`, { date, dueDate })
    : null;
}

/** An invoice due before it was issued is one nobody can pay on time. */
export function dueBeforeIssueProblem(date: unknown, dueDate: unknown): string | null {
  return dueBeforeIssueCheck(date, dueDate, 'invoice')?.message ?? null;
}

/** The account an invoice's revenue is posted to has to be a sales account, not a bank or an expense. */
export function revenueAccountCheck(account: { type?: unknown; name?: unknown; role?: unknown } | undefined): InputProblem | null {
  if (!account) return null;
  const type = String(account.type || '').toLowerCase();
  if (type === 'income' || type === 'revenue') return null;
  if (String(account.role || '') === 'revenue') return null;
  const name = typeof account.name === 'string' && account.name ? `"${account.name}"` : 'That account';
  return problem(INPUT_CHECK_CODES.revenueAccountInvalid, `${name} is not a sales account, so invoice revenue cannot go there; use an income account`, { accountName: name });
}

/** The account an invoice's revenue is posted to has to be a sales account, not a bank or an expense. */
export function revenueAccountProblem(account: { type?: unknown; name?: unknown; role?: unknown } | undefined): string | null {
  return revenueAccountCheck(account)?.message ?? null;
}

export type PartyKind = 'customer' | 'supplier' | 'account';

const PARTY_MESSAGE: Record<PartyKind, (id: string) => string> = {
  customer: id => `That customer does not exist in these books (${id}); choose one from the customer list`,
  supplier: id => `That supplier does not exist in these books (${id}); choose one from the supplier list`,
  account: id => `That account does not exist in these books (${id}); choose one from the chart`,
};

/** A customer, supplier or account named on a document or entry has to exist in these books. */
export function missingPartyCheck(kind: PartyKind, id: string, found: boolean, foreign = false): InputProblem | null {
  if (found) return null;
  return {
    ...problem(INPUT_CHECK_CODES.partyNotFound, PARTY_MESSAGE[kind](id), { kind, id }),
    status: foreign ? 403 : 400,
  };
}

/** A customer or supplier named on a document has to exist in these books. */
export function missingPartyProblem(kind: 'customer' | 'supplier', id: string, found: boolean): string | null {
  return missingPartyCheck(kind, id, found)?.message ?? null;
}

export interface EntryInput {
  date?: unknown;
  dueDate?: unknown;
  currency?: unknown;
  status?: unknown;
  lines?: EntryLineInput[];
  metadata?: unknown;
}

/**
 * All pure journal-entry checks in order. A draft that is still being filled in is allowed to have zero lines or an
 * unnamed receivable; impossible dates, unknown currencies and references are still refused on a draft.
 */
export function entryInputCheck(
  entry: EntryInput,
  roleOf: (accountId: string) => string | undefined,
  options: { draft?: boolean } = {},
): InputProblem | null {
  const meta = (entry.metadata || {}) as Record<string, unknown>;
  const party: EntryParty = { customerId: meta.customerId ?? meta.customer, vendorId: meta.vendorId ?? meta.vendor };
  const draft = options.draft ?? String(entry.status || '').toLowerCase() === 'draft';
  return impossibleDateCheck('date', entry.date)
    || impossibleDateCheck('dueDate', entry.dueDate)
    || unknownCurrencyCheck(entry.currency)
    || (draft ? null : emptyEntryCheck(entry.lines))
    || (draft ? null : partylessLedgerCheck(entry.lines, roleOf, party));
}

/** The old TB-14 helper: the first sentence an entry breaks, or null. */
export function entryInputProblem(
  entry: EntryInput,
  roleOf: (accountId: string) => string | undefined,
): string | null {
  return entryInputCheck(entry, roleOf)?.message ?? null;
}

/** Documents whose number no longer stands in the way of reusing it. */
const RETIRED_STATUS = new Set(['void', 'cancelled', 'canceled', 'deleted']);

/**
 * The other live document with this number, if there is one: a warning that goes back with the save, so a repeated
 * number is said out loud while the book keeps the numbers it was imported with.
 */
export function repeatedNumberWarning(
  number: unknown,
  others: Array<{ id: string; number?: unknown; status?: unknown }>,
  ownId?: string,
): { documentId: string; number: string } | null {
  if (typeof number !== 'string' || number.trim() === '') return null;
  const wanted = number.trim().toLowerCase();
  const clash = others.find(other => other.id !== ownId
    && !RETIRED_STATUS.has(String(other.status || '').toLowerCase())
    && typeof other.number === 'string' && other.number.trim().toLowerCase() === wanted);
  return clash ? { documentId: clash.id, number: number.trim() } : null;
}
