/**
 * Which entries still have to be agreed with a bank account's statement, and which still wait for that bank's line (#1659).
 * Both are asked per bank account: a transfer is on two statements, and agreeing or matching one side says nothing of the other.
 */
import type { BankStatementLine, Transaction } from '../types';
import { isPostable, lineAmount } from './txFilters';

export interface FinishedAgreement { accountId?: string; accountName?: string; status?: string; reconciledTransactionIds?: string[] }
export interface EntryToAgree { entry: Transaction; /** on this account: positive in, negative out */ amountCents: number; /** the bank showed it by that day */ seen: boolean }
type Marked = Transaction & { reconciled?: boolean; isReconciled?: boolean; clearanceDate?: string };

const dayOf = (value: unknown) => String(value ?? '').slice(0, 10);

/** The entries on the account up to the statement's day that no finished statement of this account has. */
export function entriesToAgree(entries: readonly Transaction[], account: { id: string; name?: string }, statementDate: string, agreements: readonly FinishedAgreement[], bankLines: readonly BankStatementLine[], home: string): EntryToAgree[] {
  const here = new Set<string>(), anywhere = new Set<string>();
  for (const done of agreements) {
    const its = done.accountId ? done.accountId === account.id : done.accountName === account.name;
    for (const id of done.reconciledTransactionIds ?? []) { anywhere.add(id); if (its) here.add(id); }
  }
  const seen = new Set(bankLines.filter(l => l.status === 'matched' && l.matchedTransactionId && dayOf(l.date) <= statementDate && (!l.accountId || l.accountId === account.id)).map(l => l.matchedTransactionId));
  return (entries as readonly Marked[]).flatMap(entry => {
    if (!isPostable(entry) || dayOf(entry.date) > statementDate || here.has(entry.id)) return [];
    // agreed before finished statements were kept: which account it was is not known. A match alone (status) agrees nothing
    if ((entry.reconciled || entry.isReconciled) && !anywhere.has(entry.id)) return [];
    const legs = (entry.lines ?? []).filter(l => l.accountId === account.id || (!l.accountId && l.accountName === account.name));
    if (!legs.length) return [];
    return [{ entry, amountCents: legs.reduce((sum, l) => sum + lineAmount(l, entry, home), 0), seen: seen.has(entry.id) || Boolean(entry.clearanceDate && dayOf(entry.clearanceDate) <= statementDate) }];
  });
}

/** Says of an entry whether one of `accounts` (all bank accounts, or the chosen one) still waits for the bank's line of it. */
export function waitsForBankLine(bankLines: readonly BankStatementLine[], accounts: ReadonlySet<string>): (entry: Transaction) => boolean {
  const matched = new Map<string, Set<string>>();
  for (const l of bankLines) if (l.status === 'matched' && l.matchedTransactionId) matched.set(l.matchedTransactionId, (matched.get(l.matchedTransactionId) ?? new Set()).add(l.accountId || ''));
  return entry => {
    const at = matched.get(entry.id);
    if (!at) return entry.status !== 'reconciled';
    // a line that names no account may be of any
    return !at.has('') && (entry.lines ?? []).some(l => accounts.has(l.accountId) && !at.has(l.accountId));
  };
}
