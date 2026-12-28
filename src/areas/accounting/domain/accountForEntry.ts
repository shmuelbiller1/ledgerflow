/**
 * Which side of an entry gets the account a person (or a rule) chose: the side still waiting for one, else the entry's
 * one category line. The bank, card, customer or supplier side is never replaced, and where it is not clear which line is
 * meant nothing changes: then the entry has to be opened.
 */
import { resolveAccountRole } from '../../../lib/accountUtils';
import type { ChartAccount, TransactionLine } from '../../../types';

const UNSET = new Set(['', 'uncategorized', 'unassigned']);
/** accounts that hold what nobody has sorted yet */
const HOLDING = /suspense|uncategori[sz]ed|ask my accountant/i;
type Entry = { lines?: TransactionLine[] | null };
type Chart = readonly ChartAccount[];

const accountOf = (line: TransactionLine, accounts: Chart) => accounts.find(account => account.id === line.accountId);
export const isWaiting = (line: TransactionLine, accounts: Chart): boolean => {
  if (UNSET.has(line.accountId || '')) return true;
  const account = accountOf(line, accounts);
  return HOLDING.test(account?.name || line.accountName || '') && resolveAccountRole(account) !== 'cash';
};

/** Whether a line of the entry has no account yet, or one that only holds what is unsorted. */
export const waitsForAccount = (entry: Entry, accounts: Chart): boolean => (entry.lines || []).some(line => isWaiting(line, accounts));

/** The lines a chosen account goes on, by their place; empty when that is not clear. */
export function linesForAccount(entry: Entry, accounts: Chart): number[] {
  const lines = entry.lines || [], places = lines.map((_, at) => at);
  const waiting = places.filter(at => isWaiting(lines[at], accounts));
  if (waiting.length) {
    // both sides unknown, or debits and credits among them: one account would cancel itself out
    const oneWay = waiting.every(at => lines[at].amountCents > 0) || waiting.every(at => lines[at].amountCents < 0);
    return waiting.length < lines.length && oneWay ? waiting : [];
  }
  const result = places.filter(at => ['income', 'expense', 'equity'].includes(accountOf(lines[at], accounts)?.type || ''));
  if (result.length) return result.length === 1 ? result : [];
  const notMoney = places.filter(at => resolveAccountRole(accountOf(lines[at], accounts)) !== 'cash');
  return notMoney.length === 1 && lines.length > 1 ? notMoney : [];
}

/** What to ask about an entry: what money received was for, or what a payment was for; "several" when one answer cannot do. */
export function accountQuestion(entry: Entry, accounts: Chart): 'moneyIn' | 'moneyOut' | 'several' {
  const line = entry.lines?.[linesForAccount(entry, accounts)[0]];
  if (!line) return 'several';
  return line.amountCents < 0 ? 'moneyIn' : 'moneyOut';
}

/** The line that says what a plain entry was for, when there is one and it has its account. */
export function categoryLine(entry: Entry, accounts: Chart): TransactionLine | undefined {
  const places = linesForAccount(entry, accounts), line = entry.lines?.[places[0]];
  return places.length === 1 && line && !isWaiting(line, accounts) ? line : undefined;
}

/** The sides that say how an entry was settled, not what it was for. */
const SETTLES = new Set(['cash', 'ar', 'ap']);

export interface EntryPurpose { lines: (entry: Entry) => TransactionLine[]; text: (entry: Entry) => string }
const purposes = new WeakMap<Chart, EntryPurpose>();
/**
 * What entries were for: the lines beside the bank and what customers and suppliers owe; those too when there is nothing else
 * (a customer's payment), and every line of a transfer. The list, its order and its files say the same accounts.
 */
export function whatEntriesAreFor(accounts: Chart): EntryPurpose {
  const known = purposes.get(accounts);
  if (known) return known;
  const chart = new Map(accounts.map(account => [account.id, account]));
  const role = (line: TransactionLine) => resolveAccountRole(chart.get(line.accountId)) || '';
  const lines = (entry: Entry) => {
    const all = entry.lines || [], purpose = all.filter(line => !SETTLES.has(role(line)));
    if (purpose.length) return purpose;
    const owed = all.filter(line => role(line) !== 'cash');
    return owed.length ? owed : [...all];
  };
  const purpose: EntryPurpose = { lines, text: entry => [...new Set(lines(entry).map(line => chart.get(line.accountId)?.name || line.accountName || '').filter(Boolean))].join('; ') };
  purposes.set(accounts, purpose);
  return purpose;
}

/** The entry's lines with the chosen account on the right side; null when it is not clear which side that is. */
export function linesOnAccount(entry: Entry, account: Pick<ChartAccount, 'id' | 'name'>, accounts: Chart): TransactionLine[] | null {
  const lines = entry.lines || [];
  // it is there already, and nothing else is open: the entry is right as it stands
  if (!waitsForAccount(entry, accounts) && lines.some(line => line.accountId === account.id)) return lines.map(line => ({ ...line }));
  const places = new Set(linesForAccount(entry, accounts));
  if (!places.size || lines.some((line, at) => !places.has(at) && line.accountId === account.id)) return null;
  return lines.map((line, at) => (places.has(at) ? { ...line, accountId: account.id, accountName: account.name, category: account.name } : { ...line }));
}

/** The owner's drawings, when the books have exactly one such account. */
export function drawingsAccount(accounts: Chart): ChartAccount | undefined {
  const found = accounts.filter(account => account.type === 'equity' && !account.isArchived && account.isActive !== false && /\b(draws?|drawings?|distributions?)\b/i.test(`${account.name} ${account.category || ''}`));
  return found.length === 1 ? found[0] : undefined;
}
