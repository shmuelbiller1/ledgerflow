/**
 * Which entries still have to be agreed with a bank account's statement, and which still wait for that bank's line (#1659).
 * Both are asked per bank account: a transfer is on two statements, and agreeing or matching one side says nothing of the other.
 */
import type { BankStatementLine, Transaction } from '../../../types';
import { isPostable, lineAmount } from '../../../lib/txFilters';

export interface FinishedAgreement { accountId?: string; accountName?: string; status?: string; statementDate?: string; statementBalanceCents?: number; /** what the statement itself said, once its account was merged with another */ balanceBeforeMergeCents?: number; completedAt?: string; reconciledTransactionIds?: string[] }
export interface EntryToAgree { entry: Transaction; /** on this account: positive in, negative out */ amountCents: number; /** the bank showed it by that day */ seen: boolean }
type Marked = Transaction & { reconciled?: boolean; isReconciled?: boolean; clearanceDate?: string };

const dayOf = (value: unknown) => String(value ?? '').slice(0, 10);

type LineOfBank = Pick<BankStatementLine, 'accountId' | 'amountCents'>;
/**
 * Whether a bank line matched to this entry shows its money on this account. A line that names no account is of the side whose
 * money went the same way: a transfer takes out of one account what it puts into the other.
 */
export function showsMoneyOf(line: LineOfBank, entry: Transaction, accountId: string): boolean {
  if (line.accountId) return line.accountId === accountId;
  const moved = (entry.lines ?? []).reduce((sum, l) => (l.accountId === accountId ? sum + l.amountCents : sum), 0);
  return !line.amountCents || !moved || Math.sign(line.amountCents) === Math.sign(moved);
}

const byStatement = (a: FinishedAgreement, b: FinishedAgreement) => dayOf(a.statementDate).localeCompare(dayOf(b.statementDate)) || String(a.completedAt ?? '').localeCompare(String(b.completedAt ?? ''));
/** The statement one of `day` goes on from: the last one on or before it, and of two on one day the one finished last. */
export function statementBefore<A extends FinishedAgreement>(finished: readonly A[], day: string): A | undefined {
  return finished.filter(s => dayOf(s.statementDate) <= day).toSorted(byStatement).at(-1);
}

/** One of two accounts that become one: its finished statements, and what it held before the first of them. */
export interface AgreedAccount { id: string; openingCents: number; finished: ReadonlyArray<FinishedAgreement & { id: string }> }
/**
 * What each finished statement of two merged accounts stands at for the account they become: what both were agreed at by then.
 * The next statement goes on from the last one, so without the other account's part it could never agree. A transfer between the
 * two that is on one account's statement only is nothing at all in the one account, so its other side is taken along.
 */
export function statementsTogether(one: AgreedAccount, other: AgreedAccount, entries: readonly Transaction[], home: string): Map<string, number> {
  const both = [one, other], agreed = both.map(a => a.openingCents), listed = both.map(() => new Set<string>()), together = new Map<string, number>();
  const legsOf = new Map(entries.map(entry => [entry.id, both.map(a => (entry.lines ?? []).filter(l => l.accountId === a.id).reduce((sum, l) => sum + lineAmount(l, entry, home), 0))]));
  const inOrder = both.flatMap((a, side) => a.finished.map(done => ({ done, side }))).toSorted((x, y) => byStatement(x.done, y.done));
  let otherSides = 0;
  for (const { done, side } of inOrder) {
    if (typeof done.statementBalanceCents === 'number') agreed[side] = done.statementBalanceCents;
    for (const id of done.reconciledTransactionIds ?? []) {
      if (listed[side].has(id)) continue;
      listed[side].add(id);
      // the other account's own statement has its side: from now on this one is in its balance
      const legs = legsOf.get(id) ?? [0, 0];
      otherSides += listed[1 - side].has(id) ? -legs[side] : legs[1 - side];
    }
    together.set(done.id, agreed[0] + agreed[1] + otherSides);
  }
  return together;
}

/** The entries on the account up to the statement's day that no finished statement of this account has. */
export function entriesToAgree(entries: readonly Transaction[], account: { id: string; name?: string }, statementDate: string, agreements: readonly FinishedAgreement[], bankLines: readonly BankStatementLine[], home: string): EntryToAgree[] {
  const here = new Set<string>(), anywhere = new Set<string>();
  for (const done of agreements) {
    const its = done.accountId ? done.accountId === account.id : done.accountName === account.name;
    for (const id of done.reconciledTransactionIds ?? []) { anywhere.add(id); if (its) here.add(id); }
  }
  const shown = new Map<string, BankStatementLine[]>();
  for (const l of bankLines) if (l.status === 'matched' && l.matchedTransactionId && dayOf(l.date) <= statementDate) shown.set(l.matchedTransactionId, [...(shown.get(l.matchedTransactionId) ?? []), l]);
  return (entries as readonly Marked[]).flatMap(entry => {
    if (!isPostable(entry) || dayOf(entry.date) > statementDate || here.has(entry.id)) return [];
    // agreed before finished statements were kept: which account it was is not known. A match alone (status) agrees nothing
    if ((entry.reconciled || entry.isReconciled) && !anywhere.has(entry.id)) return [];
    const legs = (entry.lines ?? []).filter(l => l.accountId === account.id || (!l.accountId && l.accountName === account.name));
    if (!legs.length) return [];
    const amountCents = legs.reduce((sum, l) => sum + lineAmount(l, entry, home), 0);
    // in and out of the one account, as a transfer between two that were merged: the bank has nothing to say of it
    if (!amountCents) return [];
    return [{ entry, amountCents, seen: (shown.get(entry.id) ?? []).some(l => showsMoneyOf(l, entry, account.id)) || Boolean(entry.clearanceDate && dayOf(entry.clearanceDate) <= statementDate) }];
  });
}

/** The finished statements each entry is on: which account, and that statement's day. One that names no account says nothing here. */
export function statementsWith(agreements: readonly FinishedAgreement[]): Map<string, Array<{ accountId: string; date: string }>> {
  const on = new Map<string, Array<{ accountId: string; date: string }>>();
  for (const { accountId, statementDate, reconciledTransactionIds } of agreements) {
    if (accountId) for (const id of reconciledTransactionIds ?? []) on.set(id, [...(on.get(id) ?? []), { accountId, date: dayOf(statementDate) }]);
  }
  return on;
}

/**
 * Says of an entry whether one of `accounts` (all bank accounts, or the chosen one) still waits for the bank's line of it.
 * An account whose finished statement has the entry waits no more, unless a line of that very amount is free there: its match
 * was taken back after the statement, and it has to be able to go back.
 */
export function waitsForBankLine(bankLines: readonly BankStatementLine[], accounts: ReadonlySet<string>, agreements: readonly FinishedAgreement[]): (entry: Transaction) => boolean {
  const matched = new Map<string, BankStatementLine[]>(), agreed = statementsWith(agreements), free = new Map<number, BankStatementLine[]>();
  for (const l of bankLines) {
    if (l.status === 'matched' && l.matchedTransactionId) matched.set(l.matchedTransactionId, [...(matched.get(l.matchedTransactionId) ?? []), l]);
    else if (l.status === 'pending') free.set(l.amountCents, [...(free.get(l.amountCents) ?? []), l]);
  }
  return entry => {
    const at = matched.get(entry.id) ?? [], on = agreed.get(entry.id) ?? [];
    const here = (entry.lines ?? []).filter(l => accounts.has(l.accountId)), movedOn = (id: string) => here.reduce((sum, l) => (l.accountId === id ? sum + (l.baseAmountCents ?? l.amountCents) : sum), 0);
    // in and out of one account, as a transfer between two that were merged: no bank shows it
    if (here.length && here.every(l => l.amountCents && !movedOn(l.accountId))) return false;
    if (!at.length && !on.length) return entry.status !== 'reconciled';
    return (entry.lines ?? []).some(({ accountId }) => {
      if (!accounts.has(accountId) || at.some(line => showsMoneyOf(line, entry, accountId))) return false;
      if (!on.some(s => s.accountId === accountId)) return true;
      return (free.get(movedOn(accountId)) ?? []).some(line => showsMoneyOf(line, entry, accountId));
    });
  };
}
