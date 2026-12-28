/**
 * Bank clearance summary (CB-24): for one bank account, each entry on it in a period and whether the
 * bank has cleared it (a matched bank line, dated the day it cleared; or the entry marked
 * reconciled; or an entry a finished statement of this account has), and, at the end of the period, what is still outstanding: money in not yet on the
 * statement and money out not yet taken. The book balance less the deposits outstanding plus the
 * payments outstanding is what the bank should show.
 */
import { showsMoneyOf, statementsWith, type FinishedAgreement } from './bankAgreement';
import type { BankStatementLine, Transaction } from '../../../types';
import { isPostable, lineAmount } from '../../../lib/txFilters';

export interface ClearanceRow {
  id: string;
  date: string;
  description: string;
  /** on this account: positive in, negative out */
  amountCents: number;
  /** the bank line's day, or '' when marked reconciled without one; null when not cleared */
  clearedOn: string | null;
}

export interface ClearanceSummary {
  rows: ClearanceRow[];
  bookBalanceCents: number;
  outstandingInCents: number;
  outstandingOutCents: number;
  /** what the bank should show at the end: book − deposits outstanding + payments outstanding */
  bankBalanceCents: number;
}

const dayOf = (t: Transaction) => String(t.date || '').slice(0, 10);
/** The entry this one takes back. */
const takesBack = (t: Transaction) => {
  const said = t.metadata as { reversesTxId?: string; reversedTransactionId?: string } | undefined;
  return said?.reversesTxId || said?.reversedTransactionId;
};
/** The bank took a payment back (CE-06): its statement shows the money come in and go out, so neither is an entry that moved nothing. */
export const isReturnedByBank = (t: Transaction): boolean => (t.metadata as { returnedByBank?: unknown } | undefined)?.returnedByBank === true;

export function bankClearance(accountId: string, transactions: Transaction[], bankLines: BankStatementLine[], from: string, to: string, homeCurrency: string | undefined, agreements: readonly FinishedAgreement[]): ClearanceSummary {
  const clearedBy = new Map<string, string>(), elsewhere = new Set<string>(), entries = new Map(transactions.map(t => [t.id, t]));
  for (const l of bankLines) {
    if (l.status !== 'matched' || !l.matchedTransactionId) continue;
    // a transfer is on two bank accounts, and each bank shows its own side
    const entry = entries.get(l.matchedTransactionId);
    if (entry ? !showsMoneyOf(l, entry, accountId) : l.accountId && l.accountId !== accountId) { elsewhere.add(l.matchedTransactionId); continue; }
    const day = String(l.date || '').slice(0, 10);
    const before = clearedBy.get(l.matchedTransactionId);
    if (!before || day < before) clearedBy.set(l.matchedTransactionId, day);
  }
  // a finished statement has an entry also after its match was taken back; one only on another account's statement was not seen here
  for (const [id, on] of statementsWith(agreements)) {
    const here = on.filter(s => s.accountId === accountId).map(s => s.date).toSorted((a, b) => a.localeCompare(b))[0];
    if (here === undefined) { elsewhere.add(id); continue; }
    const line = clearedBy.get(id);
    if (!line || here < line) clearedBy.set(id, here);
  }
  const clearedDay = (t: Transaction) => clearedBy.get(t.id) ?? (t.status === 'reconciled' && !elsewhere.has(t.id) ? '' : null);
  const posted = new Map(transactions.filter(t => isPostable(t)).map(t => [t.id, t]));
  // An entry taken back by `to`, which the bank showed neither way, moved no money: both stay out. Before that day it still
  // counts, and one the bank did show counts on both days, as in every other report
  // one whose reversal is not among these entries has no known day: it stays out, as does such a reversal
  const gone = new Set([...posted.values()].filter(t => (t.reversalEventId && !posted.has(String(t.reversalEventId))) || (t.metadata?.isReversal && !posted.has(takesBack(t) ?? ''))).map(t => t.id));
  for (const back of posted.values()) {
    const original = posted.get(takesBack(back) ?? '');
    if (original && !isReturnedByBank(back) && dayOf(back) <= to && clearedDay(back) === null && clearedDay(original) === null) { gone.add(back.id); gone.add(original.id); }
  }
  const live = [...posted.values()].filter(t => !gone.has(t.id));
  const onAccount = live.flatMap(t => {
    const cents = (t.lines || []).filter(l => l.accountId === accountId).reduce((s, l) => s + lineAmount(l, t, homeCurrency), 0);
    if (cents === 0) return [];
    return [{ id: t.id, date: dayOf(t), description: String(t.description || ''), amountCents: cents, clearedOn: clearedDay(t) }];
  });
  const upToEnd = onAccount.filter(r => r.date <= to);
  // outstanding at the end: not cleared, or cleared only after it
  const outstanding = upToEnd.filter(r => r.clearedOn === null || (r.clearedOn !== '' && r.clearedOn > to));
  const bookBalanceCents = upToEnd.reduce((s, r) => s + r.amountCents, 0);
  const outstandingInCents = outstanding.filter(r => r.amountCents > 0).reduce((s, r) => s + r.amountCents, 0);
  const outstandingOutCents = -outstanding.filter(r => r.amountCents < 0).reduce((s, r) => s + r.amountCents, 0);
  return {
    rows: upToEnd.filter(r => r.date >= from).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)),
    bookBalanceCents, outstandingInCents, outstandingOutCents,
    bankBalanceCents: bookBalanceCents - outstandingInCents + outstandingOutCents,
  };
}
