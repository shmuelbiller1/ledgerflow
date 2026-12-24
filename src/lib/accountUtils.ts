import { ChartAccount } from '../types';

export type AccountRole = 'cash' | 'ar' | 'ap' | 'inventory' | 'revenue' | 'expense' | 'cogs' | 'equity' | 'liability' | 'asset' | 'fx_rounding' | 'unknown';

/**
 * An income account. Both spellings are saved: 'income' (the chart's own form) and 'revenue'
 * (spreadsheet imports, `parseAccountType`); code that looks for income accounts must accept both,
 * or an imported "Sales" account is missed (found by the main-path test, DA-07).
 */
export function isIncomeAccount(account: { type?: string } | undefined | null): boolean {
  const type = String(account?.type || '').toLowerCase();
  return type === 'income' || type === 'revenue';
}

/**
 * A "… payable" that is owed to an authority, to staff or to a lender, not to a supplier. Read as Accounts Payable
 * by its name alone, supplier withholding was added to what suppliers are owed (beta report, 22 Dec).
 */
const NOT_SUPPLIER_DEBT = /\b(?:tax(?:es)?|vat|gst|withh\w*|payroll|wages?|salar(?:y|ies)|social|national insurance|pensions?|benefits?|garnish\w*|deductions?|superannuation|dividends?|interest|loans?|notes?|mortgages?|leases?)\b/;

/**
 * Money between the companies of a group: the account an intercompany transfer opens is filed under Receivables or
 * Payables, but it is not what customers owe or suppliers are owed, so no invoice, bill or payment belongs on it.
 */
export const isBetweenCompanies = (account: { name?: string; role?: string }) => account.role === 'intercompany' || /\bintercompany\b/i.test(account.name || '');

export function resolveAccountRole(account: ChartAccount | undefined | null): AccountRole {
  if (!account) return 'unknown';

  const type = (account.type || '').toLowerCase();
  const category = (account.category || '').toLowerCase();
  const name = (account.name || '').toLowerCase();
  const subtype = (account.subtype || '').toLowerCase();

  // Handle explicit role overrides first
  if (account.role === 'fx_rounding' || account.subtype === 'rounding' || category === 'rounding differences') {
    return 'fx_rounding';
  }

  // Handle COGS first (could be type: cost_of_goods or type: expense with category: cogs / direct costs)
  if (type === 'cost_of_goods' || category === 'cogs' || category === 'direct costs' || name.includes('cost of goods') || name.includes('cogs')) {
    return 'cogs';
  }

  if ((type === 'asset' || type === 'liability') && isBetweenCompanies(account)) return type;

  if (type === 'asset') {
    if (subtype === 'undeposited_funds' || name.includes('undeposited')) return 'asset';
    if (
      category === 'cash' ||
      category.includes('cash') ||
      category.includes('bank') ||
      subtype === 'cash' ||
      subtype === 'bank' ||
      subtype === 'checking' ||
      subtype === 'savings' ||
      name.includes('checking') ||
      name.includes('bank') ||
      name.includes('petty cash') ||
      name.includes('operating cash') ||
      name.includes('cash') ||
      account.role === 'cash'
    ) {
      return 'cash';
    }
    if (category === 'receivables' || category === 'accounts receivable' || category === 'receivable' || subtype.includes('receivable') || name.includes('receivable')) {
      return 'ar';
    }
    if (category === 'inventory' || subtype === 'inventory' || name.includes('inventory')) {
      return 'inventory';
    }
    return 'asset';
  }

  if (type === 'liability') {
    if (category === 'payables' || category === 'accounts payable' || category === 'payable' || subtype.includes('payable')) {
      return 'ap';
    }
    // W8-GOLD: "Sales Tax Payable" (the business templates' 2100, category Tax) is a tax liability, not
    // Accounts Payable; read as A/P, bills and their payments could land on two different accounts.
    // Only the name decides here, so anything statutory or borrowed is left a plain liability.
    if (subtype === 'withholding' || category === 'tax' || category === 'taxes') return 'liability';
    if (name.includes('accounts payable') || (name.includes('payable') && !NOT_SUPPLIER_DEBT.test(name))) return 'ap';
    return 'liability';
  }

  if (type === 'revenue' || type === 'income' || category === 'sales' || category === 'revenue') return 'revenue';
  if (type === 'expense') return 'expense';
  if (type === 'equity' || category === 'equity') return 'equity';

  return 'unknown';
}

/**
 * The holding account for payments received but not yet taken to the bank ("Undeposited Funds"):
 * an asset account with subtype undeposited_funds, or named so. "Make deposit" moves its payments
 * to a bank account in one entry, so the bank statement's single deposit line matches.
 */
export function isUndepositedFundsAccount(account: ChartAccount | undefined | null): boolean {
  if (!account || (account.type || '').toLowerCase() !== 'asset') return false;
  return (account.subtype || '').toLowerCase() === 'undeposited_funds' || /undeposited/i.test(account.name || '');
}

/**
 * N-13: an account's opening balance is kept in its own direction, as the new-account form asks for
 * it (a 10,000 loan is 10,000; an overdrawn bank is negative). The books are debit-positive, so a
 * credit account's opening balance is turned around before it is added to its entries.
 */
export const isDebitNatureType = (type: string | undefined) => ['asset', 'expense', 'cost_of_goods', 'cogs'].includes(String(type || ''));
export function openingDebitCents(account: { type?: string; openingBalanceCents?: number | null }): number {
  const opening = Number(account.openingBalanceCents) || 0;
  return isDebitNatureType(account.type) ? opening : -opening;
}

/** The sales tax payable account postings use when Settings → Defaults names none (also that page's `automatic`). */
export const automaticTaxPayable = (accounts: ChartAccount[]): ChartAccount | undefined =>
  accounts.find(a => a.type === 'liability' && ((a.name || '').toLowerCase().includes('tax') || a.category === 'Taxes'));

/** The sales tax payable account in use: the chosen one if it still exists, else the automatic one. */
export function taxPayableInUse(accounts: ChartAccount[], mappings: Record<string, string | undefined> | undefined): ChartAccount | undefined {
  const usable = accounts.filter(a => !a.isArchived && a.isActive !== false);
  return usable.find(a => a.id === mappings?.['tax payable']) || automaticTaxPayable(usable);
}

/** What the name of an account for retained money says; also the names of its mapping. */
export const RETAINAGE_RECEIVABLE_KEYS = ['retainage', 'retention'];

export const isRetainageReceivableAccount = (a: Pick<ChartAccount, 'type' | 'category' | 'name'>): boolean =>
  a.type === 'asset' && a.category === 'Receivables'
  && ((a.name || '').toLowerCase().includes('retainage') || (a.name || '').toLowerCase().includes('retention'));

/**
 * The accounts with those that hold retained money ("Retainage Withheld Receivable", "Retention Payable") last: for
 * picking the account customers owe (or vendors are owed) on when the workspace chose none. Both kinds are filed under
 * Receivables or Payables, so taking the first one could put every invoice in the retained account.
 */
export function tradeFirst<T extends Pick<ChartAccount, 'name'>>(accounts: readonly T[]): T[] {
  const retained = (a: T) => RETAINAGE_RECEIVABLE_KEYS.some(key => (a.name || '').toLowerCase().includes(key));
  return [...accounts.filter(a => !retained(a)), ...accounts.filter(retained)];
}
