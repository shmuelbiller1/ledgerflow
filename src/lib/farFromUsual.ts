import type { ChartAccount, Transaction } from '../types';
import { shellWords } from '../locales/areas/shell-words';
import { AnomalyDetector } from './algorithms';
import { formatMoney } from './moneyFormat';
import { isExpenseAccount, isPostable, lineAmount } from './txFilters';

export interface FarFromUsual { transactionId: string; score: number; reason: string }

/** Cost lines that are far from the usual amount of their own account, in the books' currency. Fewer than ten lines in an account: nothing to compare with. */
export function farFromUsual(transactions: readonly Transaction[], accounts: readonly ChartAccount[], currency: string): FarFromUsual[] {
  const accountOf = new Map(accounts.map(a => [a.id, a]));
  const lines = new Map<string, { cents: number; transactionId: string }[]>();
  for (const tx of transactions) {
    if (!isPostable(tx)) continue;
    for (const line of tx.lines || []) {
      if (!isExpenseAccount(accountOf.get(line.accountId))) continue;
      const cents = lineAmount(line, tx, currency);
      const known = lines.get(line.accountId);
      if (known) known.push({ cents, transactionId: tx.id });
      else lines.set(line.accountId, [{ cents, transactionId: tx.id }]);
    }
  }
  const found: FarFromUsual[] = [];
  for (const [accountId, entries] of lines) {
    if (entries.length < 10) continue;
    const amounts = entries.map(e => e.cents);
    const usual = [...amounts].sort((a, b) => a - b)[Math.floor(amounts.length / 2)];
    for (const { index, score } of AnomalyDetector.detect(amounts, 0.85)) {
      found.push({
        transactionId: entries[index].transactionId,
        score,
        reason: shellWords.t('farFromUsual.reason', {
          account: accountOf.get(accountId)?.name || accountId, amount: formatMoney(amounts[index], currency), usual: formatMoney(usual, currency),
        }),
      });
    }
  }
  return found;
}
