/**
 * F-22: the shared input checks that refuse impossible or dangerous input before it is saved.
 *
 * These are pure rules. Every door that writes a journal, a document, a payment or an import asks them, through
 * the same server helper, so the same bad input gets the same plain sentence on the screen, the API, the
 * connector and the file import.
 */
import { dueBeforeIssueProblem, impossibleDateProblem, unknownCurrencyProblem } from './entryInputGuards';

export const INPUT_CHECK_FIRST_DAY = '1900-01-01';
export const INPUT_CHECK_YEARS_AHEAD = 10;

/** Today in UTC as YYYY-MM-DD; tests may pass their own day. */
export function inputCheckToday(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** The last day accepted as a sane future date: ten years after today, same month and day when it exists. */
export function inputCheckLastDay(now: Date = new Date()): string {
  const last = new Date(Date.UTC(now.getUTCFullYear() + INPUT_CHECK_YEARS_AHEAD, now.getUTCMonth(), now.getUTCDate()));
  return last.toISOString().slice(0, 10);
}

/**
 * A date that is not a day on the calendar, before 1900, or more than ten years ahead. Past dates are allowed
 * freely once they are real days on or after 1900.
 */
export function dateInSaneRangeProblem(field: string, value: unknown, now: Date = new Date()): string | null {
  if (value === undefined || value === null || value === '') return null;
  const impossible = impossibleDateProblem(field, value);
  if (impossible) return impossible;
  const day = String(value);
  if (day < INPUT_CHECK_FIRST_DAY) {
    return `${field} ${day} is before 1900; give a date from 1900 onward`;
  }
  const last = inputCheckLastDay(now);
  if (day > last) {
    return `${field} ${day} is more than 10 years in the future; give a date on or before ${last}`;
  }
  return null;
}

/** A currency code that is not a real ISO 4217 code, in the same words the journal and invoice doors use. */
export function realCurrencyProblem(field: string, value: unknown): string | null {
  const problem = unknownCurrencyProblem(value);
  if (!problem) return null;
  return problem.startsWith('"') ? problem : `${field}: ${problem}`;
}

/**
 * A document or entry in one currency inside books kept in another, with no exchange rate to say what it is worth.
 * Such books are single-currency books: the currency has to match the books (and every account it touches).
 */
export function currencyMismatchProblem(
  field: string,
  currency: string,
  expected: string,
  expectedLabel: 'books' | 'account',
  accountName?: string,
): string | null {
  const actual = String(currency || '').trim().toUpperCase();
  const home = String(expected || '').trim().toUpperCase();
  if (!actual || !home || actual === home) return null;
  if (expectedLabel === 'account') {
    const name = accountName ? `"${accountName}"` : 'that account';
    return `${field} currency ${actual} does not match ${name}, which is kept in ${home}; choose an account in ${actual} or change the ${field} currency to ${home}`;
  }
  const start = field.toLowerCase() === 'currency' ? `Currency ${actual}` : `${field} currency ${actual}`;
  return `${start} does not match the books' currency ${home}; choose ${home} or set the exchange rate for ${actual}`;
}

/** A line that is not needed for tax and has no amount. */
export function isTaxLine(line: Record<string, unknown>): boolean {
  if (line.isTaxLine === true || line.taxLine === true) return true;
  if (typeof line.taxCodeId === 'string' && line.taxCodeId.trim() !== '') return true;
  if (typeof line.taxTreatment === 'string' && line.taxTreatment.trim() !== '') return true;
  if (line.taxRate !== undefined && line.taxRate !== null && line.taxRate !== '') return true;
  if (Number(line.taxAmountCents) > 0) return true;
  if (Array.isArray(line.taxBreakdown) && line.taxBreakdown.length > 0) return true;
  return false;
}

/** A line with amount zero when the entry already has real amounts; allowed only when the document needs it for tax. */
export function unnecessaryZeroLineProblem(lines: Array<Record<string, unknown>> | undefined): string | null {
  if (!lines || lines.length === 0) return null;
  const anyMoney = lines.some(line => Number(line.amountCents) !== 0);
  if (!anyMoney) return null;
  for (const [index, line] of lines.entries()) {
    if (Number(line.amountCents) === 0 && !isTaxLine(line)) {
      return `Line ${index + 1} has a zero amount and is not needed for tax; remove it or give it an amount`;
    }
  }
  return null;
}

export interface EntryPartyRefs {
  customerId?: unknown;
  vendorId?: unknown;
}

/** Any named customer or vendor on the entry, from its header metadata or any line's metadata. */
export function entryPartyRefs(entry: { metadata?: unknown; lines?: Array<{ metadata?: unknown }> }): EntryPartyRefs {
  const read = (value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {} as Record<string, unknown>;
    return value as Record<string, unknown>;
  };
  const meta = read(entry.metadata);
  let customerId = meta.customerId ?? meta.customer;
  let vendorId = meta.vendorId ?? meta.vendor;
  for (const line of entry.lines || []) {
    const lineMeta = read(line.metadata);
    if (customerId === undefined) customerId = lineMeta.customerId ?? lineMeta.customer;
    if (vendorId === undefined) vendorId = lineMeta.vendorId ?? lineMeta.vendor;
  }
  return { customerId, vendorId };
}

/** A receivable or payable line has to name its customer or vendor. */
export function ledgerPartyRequiredProblem(
  lines: Array<{ accountId?: unknown; amountCents?: unknown }> | undefined,
  roleOf: (accountId: string) => string | undefined,
  party: EntryPartyRefs,
): string | null {
  if (!lines || lines.length === 0) return null;
  const customer = typeof party.customerId === 'string' && party.customerId.trim() !== '';
  const vendor = typeof party.vendorId === 'string' && party.vendorId.trim() !== '';
  for (const [index, line] of lines.entries()) {
    if (Number(line.amountCents) === 0) continue;
    const role = roleOf(String(line.accountId || ''));
    // TB-14 keeps a debit to what customers owe (a sale not yet invoiced) allowed with no customer; a credit that
    // takes a customer's debt down names that customer. The supplier side always names the vendor.
    if (role === 'ar' && Number(line.amountCents) < 0 && !customer) {
      return `Line ${index + 1} is on Accounts Receivable, so name the customer it belongs to`;
    }
    if (role === 'ap' && !vendor) {
      return `Line ${index + 1} is on Accounts Payable, so name the vendor it belongs to`;
    }
  }
  return null;
}

/** A bank, cash or card account used where revenue belongs. */
export function revenueOnCashAccountProblem(accountName: string): string {
  return `"${accountName}" is a bank, cash or card account, so revenue cannot be posted to it; choose an income account`;
}

/** A bank, cash or card line on a sales document. */
export function cashLineOnSalesDocumentProblem(kind: string, lineNumber: number, accountName: string): string {
  return `Line ${lineNumber} of this ${kind} uses "${accountName}", a bank, cash or card account; a sales document records revenue, not money moved in the bank`;
}

/** A bill due before its issue date. */
export function billDueBeforeDateProblem(date: unknown, dueDate: unknown): string | null {
  if (typeof date !== 'string' || typeof dueDate !== 'string' || !date || !dueDate) return null;
  if (date.length !== 10 || dueDate.length !== 10) return null;
  return dueDate < date
    ? `The due date ${dueDate} is before the bill date ${date}; a due date is on or after the day the bill is dated`
    : null;
}

/** Kept as the invoice wording for callers that still ask for an invoice specifically. */
export function invoiceDueBeforeDateProblem(date: unknown, dueDate: unknown): string | null {
  return dueBeforeIssueProblem(date, dueDate);
}

/** A payment dated before the invoice or bill it pays. */
export function paymentBeforeDocumentDateProblem(paymentDate: string, documentKind: 'invoice' | 'bill', documentDate: string, label?: string): string | null {
  if (!paymentDate || !documentDate) return null;
  const day = String(paymentDate).slice(0, 10);
  const issued = String(documentDate).slice(0, 10);
  if (day >= issued) return null;
  const which = label || `the ${documentKind}`;
  return `The payment date ${day} is before ${which}'s date ${issued}; a payment is on or after the day the ${documentKind} is issued`;
}

/** A currency mismatch on an account or in the books when no exchange rate says the books hold more than one currency. */
export function singleCurrencyBooksProblem(
  workspace: Record<string, unknown> | undefined,
  currency: unknown,
  exchangeRate: unknown,
  options: { field?: string; explicitSingle?: boolean } = {},
): string | null {
  const field = options.field || 'currency';
  const actual = typeof currency === 'string' ? currency.trim().toUpperCase() : '';
  const home = typeof workspace?.currency === 'string' ? workspace.currency.trim().toUpperCase() : '';
  if (!actual || !home || actual === home) return null;
  const forcedSingle = options.explicitSingle === true || workspace?.multiCurrency === false || workspace?.multipleCurrencies === false;
  const rate = Number(exchangeRate);
  const hasRate = Number.isFinite(rate) && rate > 0 && rate !== 1;
  if (!forcedSingle && hasRate) return null;
  return currencyMismatchProblem(field, actual, home, 'books');
}
