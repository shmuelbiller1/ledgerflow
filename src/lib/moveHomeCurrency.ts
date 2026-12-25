/**
 * A business that moves to another home currency (#1319 ANY-8 b): what new books, opened on a chosen day, start with.
 * The old books are never changed, so every year before that day stays exactly as it was. Pure; used by the server command.
 *
 * - Balances cross at the one rate the owner confirmed. Income and expenses do not cross: what they came to is part of what
 *   the owner has, and lands in Opening Balance Equity like every opening difference.
 * - Money that really is in some currency stays in it: a dollar bank account in new euro books is still a dollar account
 *   with the same dollars, and an unpaid invoice is still owed in its own currency.
 * - What was kept per label stays per label, and each label's opening entry balances by itself.
 * - No rate is ever guessed, and nothing that cannot cross exactly is left out quietly: it stops the move and says why.
 */
import { withPlainKeys } from './canonicalLineDimensions';
import type { Bill, ChartAccount, Invoice, Transaction, TransactionLine } from '../types';
import { openingDebitCents, resolveAccountRole } from './accountUtils';
import { outstandingBaseCents } from './aging';
import { byCodeUnit } from './codeUnitOrder';
import { convertMinorUnits } from './currencyMinorUnits';
import { calculateAmountDue } from './documentMath';
import { isOpeningBalanceEquity } from './openingBalances';
import { isOpenBill, isOpenInvoice, isPostable, lineAmount } from './txFilters';

export type MoveBlocker =
  | 'sameCurrency' | 'laterEntries' | 'rate' | 'receivables' | 'payables' | 'bankCurrency' | 'noEquity'
  | 'drafts' | 'stock' | 'assets' | 'loans' | 'splitLabels';

export interface MoveBooks {
  from: string;
  accounts: ChartAccount[];
  transactions: Transaction[];
  invoices: Invoice[];
  bills: Bill[];
  /** how many of these the old books hold: each has its own schedule, which a balance alone cannot carry on */
  openDrafts?: number;
  stockItems?: number;
  fixedAssets?: number;
  loans?: number;
}
export interface MoveChoice {
  to: string;
  /** the first day of the new books */
  date: string;
  /** what one of each currency is worth in the new one; the old home currency must be in it */
  rates: Record<string, number>;
}

export interface MoveLine { accountId: string; amountCents: number; baseAmountCents: number; dimensions?: Record<string, string> }
/** One opening entry: in one currency, at one rate, adding up to zero both in it and in the new books' currency. */
export interface MoveEntry { currency: string; exchangeRate: number; lines: MoveLine[] }
export interface MoveDocument { id: string; side: 'customer' | 'vendor'; currency: string; exchangeRate: number; openCents: number; baseCents: number }

export interface MovePlan {
  blockers: MoveBlocker[];
  /** the currencies the owner still has to give a rate for */
  missingRates: string[];
  /** in the old currency: what the ledger says less what the unpaid documents add up to */
  receivablesGapCents: number;
  payablesGapCents: number;
  entries: MoveEntry[];
  documents: MoveDocument[];
  /** what the business has less what it owes, in the old and the new currency, as the person can check it */
  oldNetCents: number;
  newNetCents: number;
}

const code = (value: unknown) => String(value ?? '').trim().toUpperCase();
const labelsOf = (line: TransactionLine) => Object.entries(withPlainKeys(line).dimensions ?? {}).filter(([, value]) => value).sort(([a], [b]) => byCodeUnit(a, b));
const BALANCE_SHEET = new Set(['cash', 'asset', 'inventory', 'liability', 'equity', 'ar', 'ap']);

interface Held { accountId: string; labels: Array<[string, string]>; base: number; own: number }

export function planCurrencyMove(books: MoveBooks, choice: MoveChoice): MovePlan {
  const from = code(books.from);
  const to = code(choice.to);
  const blockers = new Set<MoveBlocker>();
  const missing = new Set<string>();
  const rateOf = (currency: string): number => {
    if (currency === to) return 1;
    const rate = choice.rates[currency];
    if (typeof rate === 'number' && Number.isFinite(rate) && rate > 0) return rate;
    missing.add(currency);
    return Number.NaN;
  };
  if (from === to) blockers.add('sameCurrency');
  if (books.openDrafts) blockers.add('drafts');
  if (books.stockItems) blockers.add('stock');
  if (books.fixedAssets) blockers.add('assets');
  if (books.loans) blockers.add('loans');

  const accounts = new Map(books.accounts.map(account => [account.id, account]));
  const equity = books.accounts.find(account => isOpeningBalanceEquity(account) && !account.isArchived);
  if (!equity) blockers.add('noEquity');
  // money in a bank is in the bank's currency, whatever the books are kept in; an account that names none is in the old one
  const ownCurrency = (account: ChartAccount) => code(account.currency) || from;
  const staysInOwn = (account: ChartAccount) => resolveAccountRole(account) === 'cash' || ownCurrency(account) !== from;

  const held = new Map<string, Held>();
  const add = (accountId: string, labels: Array<[string, string]>, base: number, own: number) => {
    const key = JSON.stringify([accountId, labels]);
    const row = held.get(key) ?? { accountId, labels, base: 0, own: 0 };
    row.base += base;
    row.own += own;
    held.set(key, row);
  };

  for (const account of books.accounts) {
    const opening = openingDebitCents(account);
    if (!opening) continue;
    // an opening balance typed on the account has no rate: on an account in another currency nobody can say which it was
    if (ownCurrency(account) !== from) blockers.add('bankCurrency');
    add(account.id, [], opening, opening);
  }
  for (const entry of books.transactions) {
    if (!isPostable(entry)) continue;
    if (String(entry.date || '').slice(0, 10) >= choice.date) { blockers.add('laterEntries'); continue; }
    const entryCurrency = code(entry.currency) || from;
    for (const line of entry.lines ?? []) {
      const account = accounts.get(line?.accountId);
      if (!account || !BALANCE_SHEET.has(resolveAccountRole(account))) continue;
      if (line.splitAllocations?.length) blockers.add('splitLabels');
      const base = lineAmount(line, entry, from);
      const own = ownCurrency(account);
      if (staysInOwn(account) && own !== from && own !== entryCurrency && base !== 0) blockers.add('bankCurrency');
      add(account.id, labelsOf(line), base, own === from ? base : line.amountCents || 0);
    }
  }

  const documents: MoveDocument[] = [];
  let receivables = 0;
  let payables = 0;
  const foreign = { customer: 0, vendor: 0 };
  const document = (doc: Invoice | Bill, side: 'customer' | 'vendor') => {
    if (!(side === 'customer' ? isOpenInvoice(doc) : isOpenBill(doc))) return;
    const openCents = calculateAmountDue(doc);
    if (openCents <= 0) return;
    const currency = code(doc.currency) || from;
    const exchangeRate = rateOf(currency);
    const booked = outstandingBaseCents(doc, side, from);
    if (side === 'customer') receivables += booked; else payables += booked;
    if (currency !== from) foreign[side]++;
    documents.push({ id: doc.id, side, currency, exchangeRate, openCents, baseCents: Number.isNaN(exchangeRate) ? 0 : convertMinorUnits(openCents, exchangeRate, currency, to) });
  };
  for (const invoice of books.invoices) document(invoice, 'customer');
  for (const bill of books.bills) document(bill, 'vendor');

  let ledgerReceivables = 0;
  let ledgerPayables = 0;
  let oldNetCents = 0;
  // each currency's entry, and within it each label combination, balances by itself
  const groups = new Map<string, Map<string, { labels: Array<[string, string]>; lines: MoveLine[] }>>();
  for (const row of [...held.values()].sort((a, b) => byCodeUnit(a.accountId, b.accountId))) {
    const account = accounts.get(row.accountId)!;
    const role = resolveAccountRole(account);
    if (!BALANCE_SHEET.has(role)) continue;
    if (role !== 'equity') oldNetCents += row.base;
    // these come from the unpaid documents themselves
    if (role === 'ar') { ledgerReceivables += row.base; continue; }
    if (role === 'ap') { ledgerPayables -= row.base; continue; }
    if (isOpeningBalanceEquity(account)) continue;
    const keeps = staysInOwn(account);
    const amount = keeps ? row.own : row.base;
    if (!amount) continue;
    const source = keeps ? ownCurrency(account) : from;
    const rate = rateOf(source);
    if (Number.isNaN(rate)) continue;
    const baseAmountCents = convertMinorUnits(amount, rate, source, to);
    // everything but money of its own currency is simply an amount of the new books
    const currency = keeps ? source : to;
    const byLabel = groups.get(currency) ?? new Map();
    groups.set(currency, byLabel);
    const key = JSON.stringify(row.labels);
    const group = byLabel.get(key) ?? { labels: row.labels, lines: [] };
    byLabel.set(key, group);
    group.lines.push({
      accountId: account.id, amountCents: keeps ? amount : baseAmountCents, baseAmountCents,
      ...(row.labels.length ? { dimensions: Object.fromEntries(row.labels) } : {}),
    });
  }

  // each foreign document may be a unit off from its own rounding, on its own side only; anything more is a payment or credit that is not on a document
  const receivablesGapCents = ledgerReceivables - receivables;
  const payablesGapCents = ledgerPayables - payables;
  // with entries left out as too late, the two sides cannot agree anyway: only the real reason is said
  if (!blockers.has('laterEntries')) {
    if (Math.abs(receivablesGapCents) > foreign.customer) blockers.add('receivables');
    if (Math.abs(payablesGapCents) > foreign.vendor) blockers.add('payables');
  }

  const entries: MoveEntry[] = [];
  let newNetCents = documents.reduce((sum, doc) => sum + (doc.side === 'customer' ? doc.baseCents : -doc.baseCents), 0);
  if (equity) {
    for (const currency of [...groups.keys()].sort(byCodeUnit)) {
      const lines: MoveLine[] = [];
      for (const { labels, lines: own } of groups.get(currency)!.values()) {
        lines.push(...own);
        const amountCents = -own.reduce((sum, line) => sum + line.amountCents, 0);
        const baseAmountCents = -own.reduce((sum, line) => sum + line.baseAmountCents, 0);
        if (amountCents || baseAmountCents) lines.push({ accountId: equity.id, amountCents, baseAmountCents, ...(labels.length ? { dimensions: Object.fromEntries(labels) } : {}) });
        for (const line of own) if (resolveAccountRole(accounts.get(line.accountId)) !== 'equity') newNetCents += line.baseAmountCents;
      }
      entries.push({ currency, exchangeRate: rateOf(currency), lines });
    }
  }
  if (missing.size) blockers.add('rate');
  return { blockers: [...blockers], missingRates: [...missing].sort(byCodeUnit), receivablesGapCents, payablesGapCents, entries, documents, oldNetCents, newNetCents };
}
