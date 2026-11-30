/** Opt-in draft assistance only. Never used by posting validation or automatic settlement. */
import type { ChartAccount, Transaction, TransactionLine } from '../types';
import { lineAmount } from './txFilters';
import { isIncomeAccount } from './accountUtils';

export interface ExchangeDifferenceDraft {
  homeCurrency: string;
  lines: TransactionLine[];
  differenceCents: number;
  sourceLines: Array<{ accountId: string; currency: string; amountCents: number; exchangeRate: number }>;
}

export function exchangeDifferenceAccount(account: ChartAccount): boolean {
  return !account.isArchived && !account.archived && account.isActive !== false && (isIncomeAccount(account) || account.type === 'expense');
}

/**
 * Only a foreign-balanced, foreign-native entry with distinct rates qualifies. Existing explicit
 * home amounts are never overwritten. The proposal restates each leg in home minor units and adds
 * the exact opposite residual; the user must choose a gain/loss account and explicitly approve it.
 * Source amounts/rates are returned separately for the entry's audit metadata (line metadata is
 * stripped by the write schema). No original line or entry is mutated.
 */
export function previewExchangeDifference(
  lines: readonly TransactionLine[], currency: string, homeCurrency: string, exchangeRate: number,
): ExchangeDifferenceDraft | null {
  // The write schema caps entries at 100 lines; leave room for the additional leg.
  if (!/^[A-Z]{3}$/.test(currency) || !/^[A-Z]{3}$/.test(homeCurrency) || currency === homeCurrency || lines.length < 2 || lines.length >= 100) return null;
  if (lines.some(line => !Number.isSafeInteger(line.amountCents) || line.baseAmountCents != null)) return null;
  if (lines.reduce((sum, line) => sum + BigInt(line.amountCents), 0n) !== 0n) return null;
  const rates = lines.map(line => line.exchangeRate ?? exchangeRate);
  // In this model rate 1 marks an already-home-native leg, not a foreign leg at parity.
  // Leave mixed native-unit entries to their explicit journal rather than relabeling their source.
  if (rates.some(rate => !Number.isFinite(rate) || rate <= 0 || rate === 1)) return null;
  if (new Set(rates).size < 2) return null;
  const tx = { currency, exchangeRate } as Transaction;
  const home = lines.map(line => lineAmount(line, tx, homeCurrency));
  if (!home.every(Number.isSafeInteger)) return null;
  const residual = Number(home.reduce((sum, amount) => sum + BigInt(amount), 0n));
  if (!Number.isSafeInteger(residual) || residual === 0) return null;
  const totalDebit = home.reduce((sum, amount) => sum + BigInt(Math.max(0, amount)), 0n) + BigInt(Math.max(0, -residual));
  if (totalDebit > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return {
    homeCurrency,
    differenceCents: -residual,
    sourceLines: lines.map((line, index) => ({ accountId: line.accountId, currency, amountCents: line.amountCents, exchangeRate: rates[index] })),
    lines: lines.map((line, index) => {
      const rest = { ...line };
      delete rest.exchangeRate; delete rest.debitCents; delete rest.creditCents;
      return { ...rest, amountCents: home[index], baseAmountCents: home[index] };
    }),
  };
}

export function includeExchangeDifference(preview: ExchangeDifferenceDraft, account: ChartAccount): TransactionLine[] {
  if (!exchangeDifferenceAccount(account) || (account.currency && account.currency !== preview.homeCurrency)) throw new Error('Choose an active income or expense account for the exchange difference.');
  return [...preview.lines, { accountId: account.id, accountName: account.name,
    amountCents: preview.differenceCents, baseAmountCents: preview.differenceCents,
    description: 'Exchange difference at the recorded line rates' }];
}
