/** What the ratio tools (return on equity, solvency, cash cycle, currency exposure) read from the books, each by one rule. */
import type { ChartAccount, Transaction } from '../../../types';
import { isUndepositedFundsAccount, resolveAccountRole } from '../../../lib/accountUtils';
import { addDaysYMD } from '../../../lib/calendarDate';
import { convertMinorUnits } from '../../../lib/currencyMinorUnits';
import { calculateAmountDue } from '../../../lib/documentMath';
import { isOpenBill, isOpenInvoice } from '../../../lib/txFilters';
import { takenBackEntries } from './partyOfEntry';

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

type OpenDocument = Parameters<typeof calculateAmountDue>[0] & { id?: string; status?: string; date?: string; currency?: string; exchangeRate?: number; arAccountId?: string; apAccountId?: string };
export interface ForeignPosition { currency: string; netBaseCents: number }
export interface ForeignBooks {
  accounts: readonly ChartAccount[];
  entries: readonly Transaction[];
  invoices?: readonly OpenDocument[];
  bills?: readonly OpenDocument[];
}

/**
 * What the business holds and owes in other currencies, at the value the books carry: the accounts that are themselves kept in
 * one, whatever put the money there, and the open invoices and bills dated by `asOfDate` in one that are not in such an account.
 * What we owe takes away.
 */
export function foreignPositions(books: ForeignBooks, home: string, asOfDate: string): ForeignPosition[] {
  const net = new Map<string, number>();
  const foreign = (currency: string | undefined) => {
    const code = String(currency ?? '').trim().toUpperCase();
    return code === home.toUpperCase() ? '' : code;
  };
  const add = (currency: string, cents: number) => net.set(currency, (net.get(currency) ?? 0) + cents);
  // the accounts kept in another currency that can hold what customers owe us, and what we owe: never where the money itself is
  const kept = { asset: new Set<string>(), liability: new Set<string>() };
  for (const account of books.accounts) {
    const currency = foreign(account.currency);
    if (!currency || (account.type !== 'asset' && account.type !== 'liability')) continue;
    if (resolveAccountRole(account) !== 'cash' && !isUndepositedFundsAccount(account)) kept[account.type].add(account.id);
    add(currency, account.type === 'asset' ? account.balanceCents || 0 : -(account.balanceCents || 0));
  }
  const inKeptAccount = new Set<string>();
  // where a document stands now: an entry that was taken back holds nothing any more
  const takenBack = takenBackEntries(books.entries);
  for (const { id: entryId, lines, metadata } of books.entries) {
    if (takenBack.has(entryId)) continue;
    const id = metadata?.invoiceId ?? metadata?.billId;
    const owed = metadata?.invoiceId ? kept.asset : kept.liability;
    if (typeof id === 'string' && lines?.some(line => owed.has(line.accountId))) inKeptAccount.add(id);
  }
  const addOpen = (docs: readonly OpenDocument[] | undefined, isOpen: (doc: OpenDocument) => boolean, sign: 1 | -1) => {
    for (const doc of docs ?? []) {
      const currency = foreign(doc.currency);
      if (!currency || !isOpen(doc) || String(doc.date ?? '').slice(0, 10) > asOfDate) continue;
      if (inKeptAccount.has(String(doc.id)) || (sign === 1 ? kept.asset.has(String(doc.arAccountId)) : kept.liability.has(String(doc.apAccountId)))) continue;
      add(currency, sign * convertMinorUnits(calculateAmountDue(doc), doc.exchangeRate ?? 1, currency, home));
    }
  };
  addOpen(books.invoices, isOpenInvoice, 1);
  addOpen(books.bills, isOpenBill, -1);
  return [...net].map(([currency, netBaseCents]) => ({ currency, netBaseCents }));
}
