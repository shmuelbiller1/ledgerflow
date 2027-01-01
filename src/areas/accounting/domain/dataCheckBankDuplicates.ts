/**
 * TB-7 Data Health findings kept apart to keep dataChecks.ts under the file-size limit:
 * identical duplicate entries, and a bank, savings or cash account below zero.
 */
import { isPostable, lineAmount } from '../../../lib/txFilters';
import { holdsMoney, openingDebitCents } from '../../../lib/accountUtils';
import { isBankAccount } from './accountClassification';
import { formatCurrency } from '../../../lib/moneyFormat';
import { booksShared } from '../../../locales/areas/books-shared';
import type { DataCheck } from '../../../lib/dataChecks';

const liveEntries = (transactions: import('../../../types').Transaction[]) => {
  const reversed = new Set(transactions.map(t => t.metadata?.reversesTxId || t.metadata?.reversedTransactionId).filter(Boolean));
  return transactions.filter(tx => isPostable(tx) && !(tx.reversalEventId || tx.metadata?.isReversal || tx.metadata?.reversesTxId || reversed.has(tx.id)));
};

const stableDimensions = (dimensions: unknown): string => {
  if (!dimensions || typeof dimensions !== 'object') return '';
  return Object.entries(dimensions as Record<string, unknown>)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => `${key}=${String(value)}`)
    .sort((a, b) => a.localeCompare(b))
    .join('&');
};

const entryKey = (tx: import('../../../types').Transaction, baseCurrency: string) => {
  const lines = (tx.lines || []).map(l => {
    const dimensions = stableDimensions(l.dimensions);
    return `${l.accountId}:${l.amountCents || 0}${dimensions ? `[${dimensions}]` : ''}`;
  }).sort((a, b) => a.localeCompare(b)).join(',');
  if (!lines) return null;
  const description = String(tx.description || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const dimensions = stableDimensions(tx.dimensions);
  return `${String(tx.date || '').slice(0, 10)}|${description}|${String(tx.currency || baseCurrency).toUpperCase()}|${dimensions}|${lines}`;
};

export const bankDuplicateChecks: DataCheck[] = [
  {
    id: 'duplicate-entry',
    get label() { return booksShared.t('dataChecks.duplicateEntryLabel'); },
    get remedy() { return booksShared.t('dataChecks.duplicateEntryRemedy'); },
    run: ({ transactions, baseCurrency }) => {
      const groups = new Map<string, import('../../../types').Transaction[]>();
      for (const tx of liveEntries(transactions)) {
        const key = entryKey(tx, baseCurrency);
        if (key) groups.set(key, [...(groups.get(key) || []), tx]);
      }
      return [...groups.values()].filter(group => group.length > 1).map(group => {
        const second = group[1];
        return {
          id: `duplicate-entry-${second.id}`, checkId: 'duplicate-entry', severity: 'medium' as const,
          title: booksShared.t('dataChecks.duplicateEntryFinding', {
            description: second.description || second.id, date: String(second.date || '').slice(0, 10), count: group.length,
          }),
          description: booksShared.t('dataChecks.duplicateEntryRemedy'),
          record: { type: 'transaction' as const, id: second.id },
        };
      });
    },
  },
  {
    id: 'negative-bank-balance',
    get label() { return booksShared.t('dataChecks.negativeBankBalanceLabel'); },
    get remedy() { return booksShared.t('dataChecks.negativeBankBalanceRemedy'); },
    run: ({ accounts, transactions, baseCurrency, truncated }) => {
      if ((truncated || []).some(key => key === 'accounts' || key === 'transactions')) return [];
      // The ledger validator uses the same money predicate: a bank or cash account can be
      // overdrawn, but a fee, loan or other non-money account cannot be mistaken for one.
      // A plain cash drawer ("Cash", "Petty Cash") is not a bank or savings account.
      const bankOrSavings = (a: Parameters<typeof holdsMoney>[0]) =>
        holdsMoney(a) && (isBankAccount(a) || !/\bcash\b/i.test(String(a?.name || '')));
      const balances = new Map(accounts.filter(bankOrSavings).map(a => [a.id, openingDebitCents(a)]));
      if (balances.size === 0) return [];
      for (const tx of transactions) {
        if (!isPostable(tx)) continue;
        for (const l of tx.lines || []) {
          if (balances.has(l.accountId)) balances.set(l.accountId, balances.get(l.accountId)! + lineAmount(l, tx, baseCurrency));
        }
      }
      return accounts.filter(a => balances.has(a.id) && balances.get(a.id)! < 0).map(a => {
        const balance = balances.get(a.id)!;
        return {
          id: `negative-bank-balance-${a.id}`, checkId: 'negative-bank-balance', severity: 'medium' as const,
          title: booksShared.t('dataChecks.negativeBankBalanceFinding', { name: a.name || a.id, amount: formatCurrency(Math.abs(balance), baseCurrency) }),
          description: booksShared.t('dataChecks.negativeBankBalanceRemedy'),
          record: { type: 'account' as const, id: a.id },
        };
      });
    },
  },
];
