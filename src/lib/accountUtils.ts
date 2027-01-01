import { ChartAccount } from '../types';
import { chosenKind, chosenRole } from '../areas/accounting/domain/accountKind';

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

/** What an account is called when it is owed to somebody who sent no bill: tax, pay, loans, interest. */
export const isNoSupplierDebt = (account: Pick<ChartAccount, 'type' | 'subtype' | 'name'>): boolean => {
  if (chosenKind(account)) return chosenKind(account) !== 'payable' && chosenKind(account) !== 'receivable';
  const name = (account.name || '').toLowerCase();
  // money kept back until the work is done ("Retainage Withheld") is part of what a document says
  return !name.includes('accounts payable') && !/retainage|retention/.test(name) && NOT_SUPPLIER_DEBT.test(name);
};

/**
 * Money between the companies of a group: the account an intercompany transfer opens is filed under Receivables or
 * Payables, but it is not what customers owe or suppliers are owed, so no invoice, bill or payment belongs on it.
 */
export const isBetweenCompanies = (account: { name?: string; role?: string }) => account.role === 'intercompany' || /\bintercompany\b/i.test(account.name || '');

/** Money the investors of a fund still have to pay in: owed by its owners, not by a customer. */
const isOwnersMoney = (account: { name?: string }) => /\bcapital calls?\b/i.test(account.name || '');

// the usual number of the receivable (1100) or payable (2000) counts only while nothing says the account is something else
const ANOTHER_KIND = /\b(invest\w*|portfolio|debt|loans?|mortgage|cards?|cash|bank|inventory|stock|fixed|equipment|tax\w*)\b/i;
const usualNumber = (a: ChartAccount, code: string) => a.code === code && !ANOTHER_KIND.test(`${a.category || ''} ${a.name || ''}`);

/** Money lent (a note, a loan, a mortgage) is owed by its borrower: no invoice stands behind it. "Accounts and Notes Receivable" stays the customers'. */
const isMoneyLent = (account: { name?: string }) => /\b(loans?|notes?|mortgages?)\b/i.test(account.name || '') && !/\b(accounts?|trade|customers?|clients?|a\/r)\b/i.test(account.name || '');

/** An account an invoice may go on when none was chosen: what customers owe. */
export const isCustomersAccount = (a: ChartAccount): boolean => chosenKind(a) ? chosenKind(a) === 'receivable' : a.type === 'asset' && !isBetweenCompanies(a) && !isOwnersMoney(a) && !isMoneyLent(a)
  && (a.category === 'Receivables' || (a.name || '').toLowerCase().includes('receivable') || usualNumber(a, '1100'));

/** An account a bill may go on when none was chosen: what suppliers are owed. */
export const isSuppliersAccount = (a: ChartAccount): boolean => chosenKind(a) ? chosenKind(a) === 'payable' : a.type === 'liability' && !isBetweenCompanies(a)
  && (a.category === 'Payables' || resolveAccountRole(a) === 'ap' || usualNumber(a, '2000'));

/** The accounts in the order of their numbers, so "the first one" is the same in every set of books with the same chart. */
export function inChartOrder<T extends Pick<ChartAccount, 'code'>>(accounts: readonly T[]): T[] {
  return [...accounts].sort((a, b) => (a.code && b.code ? String(a.code).localeCompare(String(b.code), 'en', { numeric: true }) : Number(!a.code) - Number(!b.code)));
}

/** A bank, checking or savings account: money that came through a bank, not a cash drawer. */
export function isBankAccount(account: Pick<ChartAccount, 'type' | 'subtype' | 'category' | 'name'> | undefined | null): boolean {
  if (!account) return false;
  const kind = chosenKind(account);
  if (kind) return kind === 'bank' || kind === 'savings';
  const type = String(account.type || '').toLowerCase();
  // Only an asset can be a bank account: an expense called "Bank Fees" is not one.
  if (type && type !== 'asset') return false;
  const subtype = String(account.subtype || '').toLowerCase();
  if (subtype === 'bank' || subtype === 'checking' || subtype === 'savings') return true;
  const category = String(account.category || '').toLowerCase();
  const name = String(account.name || '');
  if (category.includes('bank') || /\b(bank|checking|savings)\b/i.test(name)) return true;
  // "Cash" is the ready-made category for money accounts: a template's "Operating Account" is a bank account,
  // while a cash drawer named "Cash" or "Petty Cash" (no bank word, no bank subtype) is not.
  return category === 'cash' && !/\bcash\b/i.test(name);
}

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

  // what the person said the account is comes before every guess from its category or name (CE-01)
  const said = chosenRole(account);
  if (said) return said;

  // Handle COGS first (could be type: cost_of_goods or type: expense with category: cogs / direct costs)
  if (type === 'cost_of_goods' || category === 'cogs' || category === 'direct costs' || name.includes('cost of goods') || name.includes('cogs')) {
    return 'cogs';
  }

  if ((type === 'asset' || type === 'liability') && (isBetweenCompanies(account) || isOwnersMoney(account))) return type;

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
    if (isMoneyLent(account)) return 'asset';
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

/** Bank and cash accounts for the cash flow statement, including money received but not yet deposited. */
export function isCashFlowCashAccount(acc: ChartAccount): boolean {
  // the usual number (10xx) counts only while nobody said what the account is
  return resolveAccountRole(acc) === 'cash' || isUndepositedFundsAccount(acc) || (acc.type === 'asset' && !chosenKind(acc) && Boolean(acc.code?.startsWith('10')));
}

/**
 * The holding account for payments received but not yet taken to the bank ("Undeposited Funds"):
 * an asset account with subtype undeposited_funds, or named so. "Make deposit" moves its payments
 * to a bank account in one entry, so the bank statement's single deposit line matches.
 */
export function isUndepositedFundsAccount(account: ChartAccount | undefined | null): boolean {
  if (!account || (account.type || '').toLowerCase() !== 'asset') return false;
  const kind = chosenKind(account);
  return kind ? kind === 'undeposited_funds' : /undeposited/i.test(account.name || '');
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

/** Whether an account holds money: the one rule for how much cash there is, on the overview and wherever cash is added up. */
export const holdsMoney = (account: ChartAccount | undefined | null): boolean => resolveAccountRole(account) === 'cash';

/** The kinds that do not contradict a name with "tax" (or "deposit") in it. */
const MAY_BE_TAX: ReadonlySet<string> = new Set(['tax', 'prepaid', 'other_asset', 'other_liability', 'operating_expense']);
const MAY_BE_ADVANCE: ReadonlySet<string> = new Set(['customer_deposits', 'prepaid', 'other_asset', 'other_liability']);
const mayBe = (kinds: ReadonlySet<string>, a: ChartAccount) => { const kind = chosenKind(a); return !kind || kinds.has(kind); };
const saysTax = (a: ChartAccount) => (a.name || '').toLowerCase().includes('tax');

/** An account the tax on sales may go on when none was chosen: a "Tax loan" that is said to be a loan is not one. */
export const isSalesTaxAccount = (a: ChartAccount): boolean => a.type === 'liability' && (saysTax(a) || a.category === 'Taxes') && mayBe(MAY_BE_TAX, a);

/** An account the tax on purchases may go on when none was chosen. */
export const isPurchaseTaxAccount = (a: ChartAccount): boolean => (a.type === 'asset' || a.type === 'expense' || a.type === 'liability') && saysTax(a) && mayBe(MAY_BE_TAX, a);

/** An account that holds money customers paid before there was an invoice, when none was chosen. */
export const isCustomerDepositsAccount = (a: ChartAccount): boolean =>
  chosenKind(a) === 'customer_deposits' || (resolveAccountRole(a) === 'liability' && /deposit|advance|unearned|retainer/i.test(a.name || '') && mayBe(MAY_BE_ADVANCE, a));

/** An account that holds what was paid to vendors before there was a bill, when none was chosen. */
export const isVendorPrepaymentsAccount = (a: ChartAccount): boolean =>
  resolveAccountRole(a) === 'asset' && /prepa|advance|deposit/i.test(a.name || '') && !/undeposited/i.test(a.name || '') && mayBe(MAY_BE_ADVANCE, a);

/** The sales tax payable account postings use when Settings → Defaults names none (also that page's `automatic`). */
export const automaticTaxPayable = (accounts: ChartAccount[]): ChartAccount | undefined => accounts.find(isSalesTaxAccount);

/** The sales tax payable account in use: the chosen one if it still exists, else the automatic one. */
export function taxPayableInUse(accounts: ChartAccount[], mappings: Record<string, string | undefined> | undefined): ChartAccount | undefined {
  const usable = accounts.filter(a => !a.isArchived && a.isActive !== false);
  return usable.find(a => a.id === mappings?.['tax payable']) || automaticTaxPayable(usable);
}

/** What the name of an account for retained money says; also the names of its mapping. */
export const RETAINAGE_RECEIVABLE_KEYS = ['retainage', 'retention'];

/** The mapping keys and names that name what customers owe — the one list the postings and the account guards ask. */
export const RECEIVABLE_KEYS: string[] = ['ar', 'accounts receivable', 'receivables', 'receivable'];

export const isRetainageReceivableAccount = (a: Pick<ChartAccount, 'type' | 'category' | 'name'>): boolean =>
  a.type === 'asset' && a.category === 'Receivables'
  && ((a.name || '').toLowerCase().includes('retainage') || (a.name || '').toLowerCase().includes('retention'));

/**
 * The accounts with those that hold retained money ("Retainage Withheld Receivable", "Retention Payable") last: for
 * picking the account customers owe (or vendors are owed) on when the workspace chose none. Both kinds are filed under
 * Receivables or Payables, so taking the first one could put every invoice in the retained account.
 */
export function tradeFirst<T extends Pick<ChartAccount, 'code' | 'name'>>(unordered: readonly T[]): T[] {
  const accounts = inChartOrder(unordered);
  const retained = (a: T) => RETAINAGE_RECEIVABLE_KEYS.some(key => (a.name || '').toLowerCase().includes(key));
  return [...accounts.filter(a => !retained(a)), ...accounts.filter(retained)];
}

/**
 * Resolves account name dynamically from chart of accounts using accountId first,
 * falling back to line.accountName or line.accountId if deleted/archived.
 */
export function resolveAccountName(accounts: { id: string; name?: string }[], accountId?: string, fallbackName?: string): string {
  if (!accountId && !fallbackName) return 'Uncategorized';
  if (accountId && Array.isArray(accounts)) {
    const matched = accounts.find(a => a.id === accountId);
    if (matched?.name) return matched.name;
  }
  return fallbackName || accountId || 'Uncategorized';
}
