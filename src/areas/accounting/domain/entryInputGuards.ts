/**
 * TB-14 (#2086): inputs the server accepted that it should have refused.
 *
 * Every one of these was saved without a word on the owner's test books. They are rules about the *input*, so they
 * live here as pure functions: the command that saves the entry asks them in its `prepare`, which every route reaches
 * (screen, API, Flo, a connected app) and which a preview (`tryOut`) asks too.
 *
 * The rules:
 * - a date that is not a day on the calendar ("2026-02-31" is not a day);
 * - a currency that is not a currency;
 * - an entry of nothing (every line zero);
 * - an entry that takes money off what customers owe with no customer named;
 * - an invoice whose due date is before its own date;
 * - an invoice's sales account that is not a sales account;
 * - a customer or supplier that does not exist in these books;
 * - an invoice number already used by a live invoice — a warning, not a refusal: a number can be reused once the
 *   document it belonged to is void or cancelled, and an imported book keeps whatever numbers it has.
 */
import { getIsoCurrency } from '../../../lib/isoCurrencyReference';
import { isIsoDate } from '../../../lib/warehouseRecordUtils';

/** A day that is not a day on the calendar, or no day at all. */
export function impossibleDateProblem(field: string, value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !isIsoDate(value)) {
    return `${field} "${String(value)}" is not a day on the calendar; give the day as YYYY-MM-DD`;
  }
  return null;
}

/** A three-letter code that is not a currency. */
export function unknownCurrencyProblem(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !getIsoCurrency(value.trim().toUpperCase())) {
    return `"${String(value)}" is not a currency; give a three-letter ISO 4217 code, such as USD or EUR`;
  }
  return null;
}

export interface EntryLineInput {
  accountId?: unknown;
  amountCents?: unknown;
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
export function emptyEntryProblem(lines: EntryLineInput[] | undefined): string | null {
  if (!lines || lines.length === 0) return null;
  const anyMoney = lines.some(line => Number(line.amountCents) !== 0);
  return anyMoney ? null : 'Every line of this entry is zero, so it records nothing; give at least one line an amount';
}

/**
 * TB-14 on every door that writes an entry: a day not on the calendar, an unknown currency, an entry of nothing, or an
 * unnamed credit to what customers owe. Asked once, here, so `journal.create`, `journal.bulk` and `journal.edit`
 * answer the same words for the same entry.
 */
export function entryInputProblem(
  entry: { date?: unknown; currency?: unknown; lines?: EntryLineInput[]; metadata?: unknown },
  roleOf: (accountId: string) => string | undefined,
): string | null {
  const meta = (entry.metadata || {}) as Record<string, unknown>;
  const party: EntryParty = { customerId: meta.customerId ?? meta.customer, vendorId: meta.vendorId ?? meta.vendor };
  return impossibleDateProblem('date', entry.date)
    || unknownCurrencyProblem(entry.currency)
    || emptyEntryProblem(entry.lines)
    || partylessLedgerProblem(entry.lines, roleOf, party);
}

export interface EntryParty {
  customerId?: unknown;
  vendorId?: unknown;
}

/**
 * An entry that credits what customers owe with nobody named: it says a customer's debt went down, so the money is
 * either theirs or the entry is wrong, and nothing later can say which invoice it settled. A debit into the same
 * account is left as it was — it is a sale not yet invoiced, which books small and large both write by hand — and so
 * is the supplier side, where accruing an expense into Accounts Payable with no supplier is the ordinary entry.
 */
export function partylessLedgerProblem(
  lines: EntryLineInput[] | undefined,
  roleOf: (accountId: string) => string | undefined,
  party: EntryParty,
): string | null {
  if (!lines || lines.length === 0) return null;
  const hasCustomer = typeof party.customerId === 'string' && party.customerId !== '';
  for (const line of lines) {
    const amount = Number(line.amountCents);
    if (!Number.isFinite(amount) || amount === 0) continue;
    // credit side of what customers owe: a debt taken down with nobody named
    if (amount < 0 && roleOf(String(line.accountId || '')) === 'ar' && !hasCustomer) {
      return 'This entry takes money off what customers owe, so name the customer it belongs to';
    }
  }
  return null;
}

/** An invoice due before it was issued is one nobody can pay on time. */
export function dueBeforeIssueProblem(date: unknown, dueDate: unknown): string | null {
  if (typeof date !== 'string' || typeof dueDate !== 'string' || !date || !dueDate) return null;
  if (!isIsoDate(date) || !isIsoDate(dueDate)) return null;
  return dueDate < date
    ? `The due date ${dueDate} is before the invoice date ${date}; a due date is on or after the day the invoice is issued`
    : null;
}

/** The account an invoice's revenue is posted to has to be a sales account, not a bank or an expense. */
export function revenueAccountProblem(account: { type?: unknown; name?: unknown; role?: unknown } | undefined): string | null {
  if (!account) return null;
  const type = String(account.type || '').toLowerCase();
  if (type === 'income' || type === 'revenue') return null;
  // a book may hold its sales under another type name; the role says what it is for
  if (String(account.role || '') === 'revenue') return null;
  const name = typeof account.name === 'string' && account.name ? `"${account.name}"` : 'That account';
  return `${name} is not a sales account, so invoice revenue cannot go there; use an income account`;
}

/** A customer or supplier named on a document has to exist in these books. */
export function missingPartyProblem(kind: 'customer' | 'supplier', id: string, found: boolean): string | null {
  return found ? null : `That ${kind} does not exist in these books (${id}); choose one from the ${kind} list`;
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
