/**
 * Settings → Defaults (BB-03): which account each kind of posting uses. The key is the one the
 * posting code reads from the workspace's `defaultAccountMappings` (src/services/ledgerPost/*, the
 * server services); when it is not set, the posting picks an account by itself, and `automatic`
 * says which one (the same rule), so the page shows what will really happen.
 */
import { automaticTaxPayable, inChartOrder, isCustomersAccount, isSuppliersAccount, isUndepositedFundsAccount, resolveAccountRole, tradeFirst } from './accountUtils';
import { isStockMovesAccount } from './stockMoves';
import { advanceAccount } from './advancePayments';
import { deferredRevenueAccount, prepaidAccount } from './prepaidSchedule';
import type { ChartAccount } from '../types';
import { appHelpWords } from '../locales/areas/app-help';

export interface DefaultAccountSlot {
  key: string;
  label: string;
  hint: string;
  /** Accounts that may be chosen for it. */
  fits: (a: ChartAccount) => boolean;
  /** The account postings use when nothing is chosen (undefined: none, the posting stops and says so). */
  automatic: (accounts: ChartAccount[], mappings?: Record<string, string | undefined>) => ChartAccount | undefined;
  /** A posting that is made only when an account is chosen for it: what happens when none is. */
  whenNone?: string;
}

/** #1319 ANY-17: the slot of the account that holds what branches (or other labels) owe each other. */
export const BETWEEN_LABELS_KEY = 'between labels';

const name = (a: ChartAccount) => (a.name || '').toLowerCase();
const role = resolveAccountRole;

/**
 * CA-28 (mode of payment): the account a payment received or made by each method uses by default, e.g. cash into the
 * till or Undeposited Funds, cards into the card clearing bank. Not chosen: the Bank account above. The payment
 * screen preselects it; the person can still pick another account for that payment.
 */
export type PaymentMethod = 'cash' | 'check' | 'bank_transfer' | 'card' | 'other';
export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  get cash() { return appHelpWords.t('accountDefaults.cash'); }, get check() { return appHelpWords.t('accountDefaults.check'); }, get bank_transfer() { return appHelpWords.t('accountDefaults.bankTransfer'); }, get card() { return appHelpWords.t('accountDefaults.card'); }, get other() { return appHelpWords.t('accountDefaults.other'); },
};
export const paymentModeKey = (method: PaymentMethod) => `payment ${method}`;
const isPaymentModeSlot = (slot: { key: string }) => slot.key.startsWith('payment ');
/** Accounts a payment can be received into or paid from: bank/cash by role, or Undeposited Funds (Settings and Record payment). */
export const fitsPaymentAccount = (a: ChartAccount) => role(a) === 'cash' || isUndepositedFundsAccount(a);

function paymentModeSlots(): DefaultAccountSlot[] {
  return (Object.keys(PAYMENT_METHOD_LABELS) as PaymentMethod[]).map(method => ({
    key: paymentModeKey(method),
    label: appHelpWords.t('accountDefaults.payments', { paymentMethodLabels: PAYMENT_METHOD_LABELS[method].toLowerCase() }),
    hint: appHelpWords.t('accountDefaults.accountPaymentReceivedMadeWay'),
    fits: fitsPaymentAccount,
    // not chosen: the Bank default as chosen above, else the automatic bank (what Record payment preselects)
    automatic: (accounts, mappings) => accounts.find(a => a.id === mappings?.cash && fitsPaymentAccount(a)) || accounts.find(a => role(a) === 'cash') || accounts.find(fitsPaymentAccount),
  }));
}

export const DEFAULT_ACCOUNT_SLOTS: DefaultAccountSlot[] = [
  {
    key: 'ar', get label() { return appHelpWords.t('accountDefaults.accountsReceivable'); }, get hint() { return appHelpWords.t('accountDefaults.whatCustomersOweInvoicesPayments'); },
    fits: a => role(a) === 'ar' || a.type === 'asset',
    automatic: accounts => tradeFirst(accounts).find(isCustomersAccount),
  },
  {
    key: 'ap', get label() { return appHelpWords.t('accountDefaults.accountsPayable'); }, get hint() { return appHelpWords.t('accountDefaults.whatYouOweVendorsBills'); },
    fits: a => role(a) === 'ap' || a.type === 'liability',
    automatic: accounts => tradeFirst(accounts).find(isSuppliersAccount),
  },
  {
    key: 'revenue', get label() { return appHelpWords.t('accountDefaults.sales'); }, get hint() { return appHelpWords.t('accountDefaults.invoiceLinesWithoutAccountTheir'); },
    fits: a => role(a) === 'revenue',
    automatic: accounts => accounts.find(a => a.type === 'income' || a.category === 'Revenue' || a.category === 'Sales'),
  },
  {
    key: 'expense', get label() { return appHelpWords.t('accountDefaults.expenses'); }, get hint() { return appHelpWords.t('accountDefaults.billLinesWithoutAccountTheir'); },
    fits: a => role(a) === 'expense' || role(a) === 'cogs',
    automatic: accounts => accounts.find(a => a.type === 'expense' || a.category === 'Expense'),
  },
  {
    key: 'cash', get label() { return appHelpWords.t('accountDefaults.bank'); }, get hint() { return appHelpWords.t('accountDefaults.whereDocumentsMarkedPaidSpot'); },
    fits: a => role(a) === 'cash',
    automatic: accounts => accounts.find(a => role(a) === 'cash'),
  },
  {
    key: 'tax payable', get label() { return appHelpWords.t('accountDefaults.salesTaxPayable'); }, get hint() { return appHelpWords.t('accountDefaults.taxChargedInvoicesOwedTax'); },
    fits: a => a.type === 'liability',
    automatic: automaticTaxPayable,
  },
  {
    key: 'tax paid', get label() { return appHelpWords.t('accountDefaults.taxPaidPurchases'); }, get hint() { return appHelpWords.t('accountDefaults.taxBillsYouCanClaim'); },
    fits: a => a.type === 'asset' || a.type === 'expense' || a.type === 'liability',
    automatic: accounts => accounts.find(a => (a.type === 'asset' || a.type === 'expense' || a.type === 'liability') && name(a).includes('tax')),
  },
  {
    key: 'customer deposits', get label() { return appHelpWords.t('accountDefaults.customerDeposits'); }, get hint() { return appHelpWords.t('accountDefaults.moneyReceivedBeforeInvoiceApplied'); },
    fits: a => role(a) === 'liability' || a.type === 'liability',
    automatic: accounts => advanceAccount(accounts, 'received'),
  },
  {
    key: 'vendor prepayments', get label() { return appHelpWords.t('accountDefaults.vendorPrepayments'); }, get hint() { return appHelpWords.t('accountDefaults.moneyPaidBeforeBillApplied'); },
    fits: a => a.type === 'asset' && role(a) !== 'cash' && role(a) !== 'ar',
    automatic: accounts => advanceAccount(accounts, 'made'),
  },
  {
    key: 'prepaid expenses', get label() { return appHelpWords.t('accountDefaults.prepaidExpenses'); }, get hint() { return appHelpWords.t('accountDefaults.billsSpreadOverMonthsThey'); },
    fits: a => a.type === 'asset' && role(a) !== 'cash' && role(a) !== 'ar',
    automatic: accounts => prepaidAccount(accounts),
  },
  {
    key: 'deferred revenue', get label() { return appHelpWords.t('accountDefaults.deferredRevenue'); }, get hint() { return appHelpWords.t('accountDefaults.invoicesSpreadOverMonthsThey'); },
    fits: a => a.type === 'liability' && role(a) !== 'ap',
    automatic: accounts => deferredRevenueAccount(accounts),
  },
  {
    key: BETWEEN_LABELS_KEY, get label() { return appHelpWords.t('accountDefaults.whatBranchesOwe'); },
    get hint() { return appHelpWords.t('accountDefaults.whatBranchesOweHint'); },
    fits: isStockMovesAccount,
    automatic: () => undefined,
    get whenNone() { return appHelpWords.t('accountDefaults.nothingPostedBetweenThem'); },
  },
  ...paymentModeSlots(),
];

/**
 * The account a payment by `method` goes into by default: the one chosen for the method, else the Bank default
 * (chosen or automatic), else the first of `candidates`. Only an account in `candidates` is returned.
 */
export function paymentModeAccountId(method: PaymentMethod, candidates: ChartAccount[], mappings: Record<string, string | undefined> | undefined): string {
  const usable = candidates.filter(a => !a.isArchived && a.isActive !== false);
  const ids = new Set(usable.filter(fitsPaymentAccount).map(a => a.id));
  for (const key of [paymentModeKey(method), 'cash']) {
    const id = mappings?.[key];
    if (id && ids.has(id)) return id;
  }
  // nothing chosen: the first bank (what the Defaults page shows as automatic), then any candidate
  const eligible = usable.filter(fitsPaymentAccount);
  return (eligible.find(a => role(a) === 'cash') || eligible[0] || usable[0])?.id || '';
}

/** The account a slot uses now: the chosen one if it still exists, else the automatic one. */
export function accountInUse(slot: DefaultAccountSlot, accounts: ChartAccount[], mappings: Record<string, string | undefined> | undefined): { account?: ChartAccount; chosen: boolean } {
  const usable = inChartOrder(accounts.filter(a => !a.isArchived && a.isActive !== false));
  // a payment-method choice that no longer fits (reclassified) is not used by Record payment, so it is not shown as chosen
  const chosen = usable.find(a => a.id === mappings?.[slot.key] && (!(isPaymentModeSlot(slot) || slot.whenNone) || slot.fits(a)));
  return chosen ? { account: chosen, chosen: true } : { account: slot.automatic(usable, mappings), chosen: false };
}

/** The mappings with one slot set (or cleared, back to automatic); other keys are kept. */
export function withDefault(mappings: Record<string, string> | undefined, key: string, accountId: string): Record<string, string> {
  const next = { ...(mappings || {}) };
  if (accountId) next[key] = accountId;
  else delete next[key];
  return next;
}
