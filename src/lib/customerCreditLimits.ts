/**
 * A-69: customer credit limits. A customer can carry a limit the business will sell up to on credit,
 * and the report shows who is past it before the next invoice goes out.
 *
 * Where the limit lives: the customer's own record, in `metadata.creditLimitCents` — an integer in
 * whole minor units, in the workspace's base currency. It is a field of the customer, so it travels
 * with the record, and it is read here and never invented: a customer with no recorded limit is
 * "not limited", never assumed to be at zero.
 *
 * What the exposure is: the unpaid part of each **issued** invoice (amount less what has been paid or
 * written off). Drafts, void and cancelled invoices are not sales, so they are left out; a credit
 * note or refund is already reflected in what is paid, so nothing is subtracted twice. Invoices are
 * compared only inside one currency: the limit is compared with the customer's own base-currency
 * exposure, and anything in another currency is listed separately and never added in or converted.
 *
 * What it is not: a credit decision, a bureau score or a posting. A limit breach is a reason to look
 * before selling more; a person decides, and nothing here changes an amount.
 *
 * Pure: no storage, no fetching, no clock.
 */
import type { Customer, Invoice } from '../types';
import { documentPaidCents } from './documentMath';
import { formatMoney } from './moneyFormat';
import { tradeShared } from '../locales/areas/trade-shared';

export const CREDIT_LIMIT_METADATA_KEY = 'creditLimitCents';

export interface CreditLimitCustomer extends Pick<Customer, 'id' | 'name'> {
  metadata?: Record<string, unknown> | null;
  currency?: string;
}

export interface CreditLimitInvoice extends Pick<Invoice, 'id' | 'customerId'> {
  number?: string;
  date?: string;
  dueDate?: string;
  amountCents?: number;
  amountPaidCents?: number;
  depositCents?: number;
  writtenOffCents?: number;
  paidExcludesWriteOff?: boolean;
  status?: string;
  currency?: string;
}

export interface CreditLimitRow {
  customerId: string;
  name: string;
  /** the recorded limit, when there is one */
  limitCents?: number;
  /** what the customer owes in the workspace's base currency */
  openCents: number;
  /** the part of the open balance already past its due date on the as-of date */
  overdueCents: number;
  /** limit − open, only when a limit is recorded; negative means over it */
  headroomCents?: number;
  /** open ÷ limit in percent to two decimals; undefined without a limit or with a zero limit */
  utilizationPct?: number;
  /** what the customer owes in each other currency: never added to openCents, never converted */
  otherCurrencies: Array<{ currency: string; openCents: number }>;
  invoices: number;
  openInvoices: number;
  oldestDueDate?: string;
  /** over-limit customers first (worst excess first), then by exposure */
  state: 'over' | 'within' | 'not-limited';
}

export interface CustomerCreditLimitsInput {
  customers: CreditLimitCustomer[];
  invoices: CreditLimitInvoice[];
  /** the workspace's base currency; the limit is stated in it, and it is never assumed */
  homeCurrency: string;
  /** the date overdue is measured on (YYYY-MM-DD); omitted means no overdue is computed */
  asOfDate?: string;
}

/** The issued statuses: an invoice that is a sale. */
const ISSUED = new Set(['pending', 'paid', 'partially_paid', 'overdue', 'unpaid', 'sent', 'approved', 'invoiced']);

/** A whole, non-negative number of minor units, or nothing (a corrupt value is not a limit). */
export function creditLimitOf(customer: CreditLimitCustomer): number | undefined {
  const raw = (customer.metadata || {})[CREDIT_LIMIT_METADATA_KEY];
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 ? raw : undefined;
}

/** What is still owed on one invoice: the issued amount less paid and written off, never below zero.
 * Paid is taken with any write-off folded into it (an older write-off) left out, so the written-off
 * part is never subtracted twice. */
export function openBalanceCents(invoice: CreditLimitInvoice): number {
  if (!ISSUED.has(String(invoice.status))) return 0;
  const owed = (invoice.amountCents || 0) - documentPaidCents(invoice) - (invoice.writtenOffCents || 0);
  return owed > 0 ? owed : 0;
}

/** An issued status: an invoice that is a sale (not a draft, void or cancelled). */
export function isIssuedStatus(status: unknown): boolean {
  return ISSUED.has(String(status));
}

/** Whether an invoice counts against the limit: only invoices in the base currency (no conversion). */
export function inBaseCurrency(invoice: CreditLimitInvoice, homeCurrency: string): boolean {
  return (invoice.currency || homeCurrency) === homeCurrency;
}

/** What an invoice adds to the exposure: its unpaid part when it is issued and in the base currency, otherwise 0. */
export function exposureCents(invoice: CreditLimitInvoice, homeCurrency: string): number {
  return inBaseCurrency(invoice, homeCurrency) ? openBalanceCents(invoice) : 0;
}

export interface CreditLimitCheck {
  limitCents: number;
  /** the customer's other issued invoices, unpaid part, base currency */
  owedCents: number;
  /** this invoice's unpaid part (0 when it is in another currency) */
  thisCents: number;
  totalCents: number;
  /** total above the limit, and this save raises the exposure (an update that lowers or keeps it never is) */
  over: boolean;
  /** this invoice's currency when it is not the base one: not counted, not converted */
  foreignCurrency?: string;
}

/**
 * EG-5: the check made when an invoice is saved as issued, with the very rules of the report above. `others` are the
 * customer's other invoices (this one is left out by id); `before` is this invoice as it was saved, for an update.
 * Nothing (undefined) when the customer has no limit or this save is not an issued invoice.
 */
export function creditLimitCheck(input: {
  customer: CreditLimitCustomer;
  others: CreditLimitInvoice[];
  invoice: CreditLimitInvoice;
  before?: CreditLimitInvoice;
  /** The book's currency: the limit and the exposure are stated in it, and it is never assumed. */
  homeCurrency: string;
}): CreditLimitCheck | undefined {
  const home = input.homeCurrency;
  const limitCents = creditLimitOf(input.customer);
  if (limitCents === undefined || !isIssuedStatus(input.invoice.status)) return undefined;
  const owedCents = input.others
    .filter(i => i.id !== input.invoice.id && i.customerId === input.customer.id)
    .reduce((sum, i) => sum + exposureCents(i, home), 0);
  const thisCents = exposureCents(input.invoice, home);
  const beforeCents = input.before && input.before.customerId === input.customer.id ? exposureCents(input.before, home) : 0;
  const totalCents = owedCents + thisCents;
  return {
    limitCents, owedCents, thisCents, totalCents,
    over: totalCents > limitCents && thisCents > beforeCents,
    ...(!inBaseCurrency(input.invoice, home) ? { foreignCurrency: String(input.invoice.currency) } : {}),
  };
}

// The limit and the exposure are integer minor units of the workspace's currency: a JPY book's
  // 5,000 is ¥5,000, not ¥50.00, and KWD has three digits. The message must not inflate or deflate it.
  const money = (cents: number, currency: string) => formatMoney(cents, currency);

/** "Over Acme's credit limit: limit $5,000.00, owed $4,200.00, this invoice $1,000.00 → $5,200.00" */
export function creditLimitRefusalMessage(name: string, check: CreditLimitCheck, homeCurrency: string): string {
  return tradeShared.t('customerCreditLimits.overSCreditLimitLimit', { name, amount: money(check.limitCents, homeCurrency), amount2: money(check.owedCents, homeCurrency), amount3: money(check.thisCents, homeCurrency), amount4: money(check.totalCents, homeCurrency) });
}

/** The note for an invoice in another currency: not counted against the limit and not converted. */
export function creditLimitForeignNote(name: string, check: CreditLimitCheck, homeCurrency: string): string {
  return tradeShared.t('customerCreditLimits.invoiceNotCountedAgainstS', { foreignCurrency: String(check.foreignCurrency), name, homeCurrency });
}

export function customerCreditLimits(input: CustomerCreditLimitsInput): CreditLimitRow[] {
  const home = input.homeCurrency;
  const byCustomer = new Map<string, CreditLimitRow & { currencies: Map<string, number> }>();
  for (const customer of input.customers) {
    const limitCents = creditLimitOf(customer);
    byCustomer.set(customer.id, {
      customerId: customer.id,
      name: customer.name,
      ...(limitCents !== undefined ? { limitCents } : {}),
      openCents: 0, overdueCents: 0, otherCurrencies: [], invoices: 0, openInvoices: 0,
      state: limitCents !== undefined ? 'within' : 'not-limited',
      currencies: new Map<string, number>(),
    });
  }

  for (const invoice of input.invoices) {
    const row = invoice.customerId ? byCustomer.get(invoice.customerId) : undefined;
    if (!row) continue;
    if (!isIssuedStatus(invoice.status)) continue;
    row.invoices += 1;
    const open = openBalanceCents(invoice);
    if (open <= 0) continue;
    row.openInvoices += 1;
    const currency = invoice.currency || home;
    row.currencies.set(currency, (row.currencies.get(currency) || 0) + open);
    if (inBaseCurrency(invoice, home)) {
      row.openCents += exposureCents(invoice, home);
      const due = (invoice.dueDate || invoice.date || '').slice(0, 10);
      if (input.asOfDate && due && due < input.asOfDate) row.overdueCents += open;
      if (due && (!row.oldestDueDate || due < row.oldestDueDate)) row.oldestDueDate = due;
    }
  }

  return [...byCustomer.values()]
    .map(({ currencies, ...row }) => {
      const otherCurrencies = [...currencies.entries()]
        .filter(([currency]) => currency !== home)
        .map(([currency, openCents]) => ({ currency, openCents }))
        .sort((a, b) => a.currency.localeCompare(b.currency));
      if (row.limitCents === undefined) return { ...row, otherCurrencies, state: 'not-limited' as const };
      const headroomCents = row.limitCents - row.openCents;
      const utilizationPct = row.limitCents > 0 ? Math.round((row.openCents / row.limitCents) * 10000) / 100 : undefined;
      return {
        ...row, otherCurrencies, headroomCents,
        ...(utilizationPct !== undefined ? { utilizationPct } : {}),
        state: row.openCents > row.limitCents ? ('over' as const) : ('within' as const),
      };
    })
    .filter(row => row.limitCents !== undefined || row.openCents > 0 || row.otherCurrencies.length > 0)
    .sort((a, b) =>
      (a.state === 'over' ? 0 : 1) - (b.state === 'over' ? 0 : 1)
      || (a.state === 'over' && b.state === 'over' ? a.headroomCents! - b.headroomCents! : 0)
      || b.openCents - a.openCents
      || a.name.localeCompare(b.name));
}

export const CREDIT_LIMITS_CSV_HEADERS = [
  'Customer', 'State', 'Currency', 'Limit (minor units)', 'Open balance (minor units)', 'Overdue (minor units)',
  'Headroom (minor units)', 'Utilisation (%)', 'Open invoices', 'Invoices', 'Oldest due date',
  'Other currencies', 'Other currency open (minor units)',
];

/** One CSV row per customer and other currency, so a foreign balance is never summed into the limit. */
export function customerCreditLimitsCsvRows(rows: CreditLimitRow[], homeCurrency: string): Array<Array<string | number>> {
  return rows.flatMap(row => {
    const base = [
      row.name, row.state, homeCurrency, row.limitCents ?? '', row.openCents, row.overdueCents,
      row.headroomCents ?? '', row.utilizationPct ?? '', row.openInvoices, row.invoices, row.oldestDueDate || '',
    ];
    if (!row.otherCurrencies.length) return [[...base, '', '']];
    return row.otherCurrencies.map(currency => [...base, currency.currency, currency.openCents]);
  });
}
