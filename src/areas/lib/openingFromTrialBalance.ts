/**
 * Moving books in from another program (P2-6): what is still missing here, read from the old program's own trial
 * balance. Each account is asked for what the old program says less what these books already hold on that day, so
 * stock brought in with the items, or an entry made by hand, is never counted twice. What customers owe and what
 * suppliers are owed is left to the unpaid invoices and bills themselves; until they are entered it waits on
 * Opening Balance Equity, which then ends at the old program's own figure.
 */
import type { ChartAccount } from '../types';
import { sourceLineAccounts, sourceLineKey, type AccountChoices, type LedgerRow, type SourceLine, type SourceTrialBalance } from './importAcceptance';
import { accountsInOpeningEntry, isOpeningBalanceEquity, isResultAccount, normalSign } from './openingBalances';
import { resolveAccountRole } from './accountUtils';

/** The choice "not brought over": the amount stays in Opening Balance Equity. */
export const LEAVE_OUT = 'leave-out';

/** One account to be given an opening balance; amounts are debits (a credit balance is negative). */
export interface OpeningRow { account: ChartAccount; sourceCents: number; hereCents: number; missingCents: number }

export interface OpeningPlan {
  rows: OpeningRow[];
  /** Lines of the file with an amount and no account here: a person picks one, or leaves the line out. */
  unknown: SourceLine[];
  /** What the opening-balance command takes: each amount on its account's normal side. */
  balances: Array<{ accountId: string; amountCents: number }>;
  /** Some of it is this year's income and expenses. */
  hasResult: boolean;
  /** Some of it is stock, which may also come with the items. */
  hasStock: boolean;
}

export function planOpening(source: SourceTrialBalance, accounts: ChartAccount[], ledger: LedgerRow[], choices: AccountChoices): OpeningPlan {
  const accountOf = sourceLineAccounts(accounts, choices);
  const takesOne = new Set(accountsInOpeningEntry(accounts).map(a => a.id));
  const here = new Map(ledger.map(r => [r.id, r.debit - r.credit]));
  const wanted = new Map<string, { account: ChartAccount; cents: number }>();
  const unknown: SourceLine[] = [];
  for (const line of source.lines) {
    const { account } = accountOf(line);
    if (!account) {
      if (line.debitCents !== 0 && choices[sourceLineKey(line)] !== LEAVE_OUT) unknown.push(line);
      continue;
    }
    if (!takesOne.has(account.id)) continue;
    const row = wanted.get(account.id) ?? { account, cents: 0 };
    row.cents += line.debitCents;
    wanted.set(account.id, row);
  }
  const rows = [...wanted.values()]
    .map(({ account, cents }) => ({ account, sourceCents: cents, hereCents: here.get(account.id) ?? 0, missingCents: cents - (here.get(account.id) ?? 0) }))
    .filter(row => row.missingCents !== 0);
  return {
    rows,
    unknown,
    balances: rows.map(row => ({ accountId: row.account.id, amountCents: normalSign(row.account) * row.missingCents })),
    hasResult: rows.some(row => isResultAccount(row.account)),
    hasStock: rows.some(row => resolveAccountRole(row.account) === 'inventory'),
  };
}

/** The accounts a line of the file may be given to: all but archived ones. */
export const accountsToPick = (accounts: ChartAccount[]): ChartAccount[] =>
  accounts.filter(a => !a.isArchived && !isOpeningBalanceEquity(a));
