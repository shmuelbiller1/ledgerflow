/** What the ratio tools (return on equity, solvency, cash cycle, currency exposure) read from the books, each by one rule. */
import type { ChartAccount, Transaction } from '../../../types';
import { addDaysYMD } from '../../../lib/calendarDate';
import { convertMinorUnits } from '../../../lib/currencyMinorUnits';
import { calculateAmountDue } from '../../../lib/documentMath';
import { isOpenBill, isOpenInvoice } from '../../../lib/txFilters';
import { resolveAccountRole } from '../../../lib/accountUtils';

/** The entries of the last `days` days up to a day. A rate "a year" is made from a year's entries, not from all there ever were. */
export function entriesOfLastDays<T extends Pick<Transaction, 'date'>>(entries: readonly T[], asOfDate: string, days: number): T[] {
  const before = addDaysYMD(asOfDate.slice(0, 10), -days);
  return entries.filter(tx => tx.date.slice(0, 10) > before && tx.date.slice(0, 10) <= asOfDate.slice(0, 10));
}

const EARNED: Partial<Record<ChartAccount['type'], number>> = { income: 1, revenue: 1, expense: -1, cost_of_goods: -1 };

/** The profit no closing entry has moved to equity yet. An account's balance is kept in the account's own direction. */
export function profitInAccounts(accounts: readonly ChartAccount[]): number {
  return accounts.reduce((sum, account) => sum + (EARNED[account.type] ?? 0) * (account.balanceCents || 0), 0);
}

type OpenDocument = Parameters<typeof calculateAmountDue>[0] & { status?: string; currency?: string; exchangeRate?: number };
export interface ForeignPosition { currency: string; netBaseCents: number }

/**
 * What the business holds and owes in other currencies, at the value the books carry: open invoices and bills in their own currency,
 * and accounts that are themselves kept in one (the rule the month-end revaluation uses). What we owe takes away.
 */
export function foreignPositions(books: { accounts: readonly ChartAccount[]; invoices?: readonly OpenDocument[]; bills?: readonly OpenDocument[] }, home: string): ForeignPosition[] {
  const net = new Map<string, number>();
  const add = (currency: string | undefined, cents: number) => {
    const code = String(currency ?? '').trim().toUpperCase();
    if (code && code !== home.toUpperCase()) net.set(code, (net.get(code) ?? 0) + cents);
  };
  const owed = (doc: OpenDocument) => convertMinorUnits(calculateAmountDue(doc), doc.exchangeRate ?? 1, doc.currency ?? home, home);
  for (const invoice of books.invoices ?? []) if (isOpenInvoice(invoice)) add(invoice.currency, owed(invoice));
  for (const bill of books.bills ?? []) if (isOpenBill(bill)) add(bill.currency, -owed(bill));
  for (const account of books.accounts) {
    if (['ar', 'ap'].includes(resolveAccountRole(account))) continue; // counted above, document by document
    if (account.type === 'asset') add(account.currency, account.balanceCents || 0);
    if (account.type === 'liability') add(account.currency, -(account.balanceCents || 0));
  }
  return [...net].map(([currency, netBaseCents]) => ({ currency, netBaseCents }));
}
