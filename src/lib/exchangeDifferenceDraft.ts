/** Opt-in draft assistance only. Never used by posting validation or automatic settlement. */
import type { ChartAccount, Transaction, TransactionLine } from '../types';
import { lineAmount } from './txFilters';
import { isIncomeAccount } from './accountUtils';
import { appHelpWords } from '../locales/areas/app-help';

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

/** The label fields an exchange-difference line can carry (CUR-3). */
export type ExchangeDifferenceLabels = Pick<TransactionLine, 'project' | 'department' | 'location' | 'class' | 'dimensions'>;

/**
 * CUR-3: the labels every source line agrees on. A label that differs between lines, or is missing on one, is left
 * off; the person sets it in the review panel. A required-label rule on the gain/loss account then sees a labelled
 * line instead of refusing the whole entry.
 */
export function sharedExchangeLabels(lines: readonly TransactionLine[]): ExchangeDifferenceLabels {
  const labels: ExchangeDifferenceLabels = {};
  if (!lines.length) return labels;
  for (const field of ['project', 'department', 'location', 'class'] as const) {
    const first = lines[0][field];
    if (first && lines.every(line => line[field] === first)) labels[field] = first;
  }
  const keys = Object.keys(lines[0].dimensions ?? {});
  const dimensions: Record<string, string> = {};
  for (const key of keys) {
    const value = lines[0].dimensions?.[key];
    if (value && lines.every(line => line.dimensions?.[key] === value)) dimensions[key] = value;
  }
  if (Object.keys(dimensions).length) labels.dimensions = dimensions;
  return labels;
}

/** Only label values: anything else in `labels` (an amount, an account) is never copied onto the generated line. */
function labelFields(labels: ExchangeDifferenceLabels): ExchangeDifferenceLabels {
  const out: ExchangeDifferenceLabels = {};
  for (const field of ['project', 'department', 'location', 'class'] as const) if (labels[field]) out[field] = labels[field];
  const dimensions = Object.fromEntries(Object.entries(labels.dimensions ?? {}).filter(([, value]) => typeof value === 'string' && value !== ''));
  if (Object.keys(dimensions).length) out.dimensions = dimensions;
  return out;
}

export function includeExchangeDifference(
  preview: ExchangeDifferenceDraft, account: ChartAccount, labels: ExchangeDifferenceLabels = sharedExchangeLabels(preview.lines),
): TransactionLine[] {
  if (!exchangeDifferenceAccount(account) || (account.currency && account.currency !== preview.homeCurrency)) throw new Error(appHelpWords.t('exchangeDifferenceDraft.chooseActiveIncomeExpenseAccount'));
  return [...preview.lines, { ...labelFields(labels), accountId: account.id, accountName: account.name,
    amountCents: preview.differenceCents, baseAmountCents: preview.differenceCents,
    description: 'Exchange difference at the recorded line rates' }];
}
