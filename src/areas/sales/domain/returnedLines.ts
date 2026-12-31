import type { BankStatementLine, Payment } from '../../../types';
import returnWords from './returnWords.json';

/**
 * CE-06: waiting bank lines that look like a payment the bank took back: the statement says so in words, for exactly the
 * amount of one payment, going the other way, not long after it reached the bank. Two payments it could be: the person says which.
 */
export interface ReturnedLine { line: BankStatementLine; payments: Payment[] }

/** Banks take a check back within days, a direct debit within weeks. */
const DAYS = 90;
/** What banks write on such a line, by language: a statement does not have to be in the language of the screen. */
const WORDS = new Set(Object.values(returnWords).flat());
const code = (value: unknown) => String(value || '').trim().toUpperCase();
const day = (value: unknown) => String(value || '').slice(0, 10);
const saysSo = (line: BankStatementLine) => {
  const words = (line.description || '').toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
  return words.some((word, i) => WORDS.has(word) || WORDS.has(`${word} ${words[i + 1] ?? ''}`));
};

export function returnedLines(lines: readonly BankStatementLine[], payments: readonly Payment[], home: string): ReturnedLine[] {
  const waiting = lines.filter(line => line.status === 'pending' && line.amountCents && !line.bankChange && saysSo(line));
  if (!waiting.length) return [];
  const key = (cents: number, currency: string) => `${currency}|${cents}`;
  const byAmount = new Map<string, Payment[]>();
  for (const payment of payments) {
    if (payment.status === 'void' || payment.status === 'draft' || !payment.amountCents) continue;
    // the line of a return is the payment turned round: money received goes out again
    const at = key(payment.direction === 'made' ? payment.amountCents : -payment.amountCents, code(payment.currency) || home);
    byAmount.set(at, [...(byAmount.get(at) ?? []), payment]);
  }
  return waiting.flatMap(line => {
    const on = Date.parse(day(line.date));
    const could = (byAmount.get(key(line.amountCents, code(line.currency) || home)) ?? []).filter(payment => {
      const age = (on - Date.parse(day(payment.depositedAt || payment.date))) / 86_400_000;
      // a payment straight into another bank account cannot come back on this one
      const elsewhere = Boolean(line.accountId && !payment.depositTransactionId && payment.depositAccountId && payment.depositAccountId !== line.accountId);
      return age >= 0 && age <= DAYS && !elsewhere;
    });
    return could.length ? [{ line, payments: could }] : [];
  });
}
