import type { ChartAccount } from '../../../types';
import { chosenKind } from './accountKind';
import { NOT_SUPPLIER_DEBT, isSalesTaxAccount, isUndepositedFundsAccount, resolveAccountRole } from '../../../lib/accountUtils';

/** What an account is called when it is owed to somebody who sent no bill: tax, pay, loans, interest. */
export const isNoSupplierDebt = (account: Pick<ChartAccount, 'type' | 'subtype' | 'name'>): boolean => {
  if (chosenKind(account)) return chosenKind(account) !== 'payable' && chosenKind(account) !== 'receivable';
  const name = (account.name || '').toLowerCase();
  // money kept back until the work is done ("Retainage Withheld") is part of what a document says
  return !name.includes('accounts payable') && !/retainage|retention/.test(name) && NOT_SUPPLIER_DEBT.test(name);
};

/** A bank, checking or savings account: money that came through a bank, not a cash drawer. */
export function isBankAccount(account: Pick<ChartAccount, 'type' | 'subtype' | 'category' | 'name'> | undefined | null): boolean {
  if (!account) return false;
  const type = String(account.type || '').toLowerCase();
  // Only an asset can be a bank account: an expense called "Bank Fees" or a liability is not one.
  // Keep the legacy fallback for partial synthetic accounts, but never for a known type.
  if (type && type !== 'asset') return false;
  const kind = chosenKind(account);
  if (kind) return kind === 'bank' || kind === 'savings';
  const subtype = String(account.subtype || '').toLowerCase();
  if (subtype === 'bank' || subtype === 'checking' || subtype === 'savings') return true;
  const category = String(account.category || '').toLowerCase();
  const name = String(account.name || '');
  if (category.includes('bank') || /\b(bank|checking|savings)\b/i.test(name)) return true;
  // "Cash" is the ready-made category for money accounts: a template's "Operating Account" is a bank account,
  // while a cash drawer named "Cash" or "Petty Cash" (no bank word, no bank subtype) is not.
  return category === 'cash' && !/\bcash\b/i.test(name);
}

/** Bank and cash accounts for the cash flow statement, including money received but not yet deposited. */
export function isCashFlowCashAccount(acc: ChartAccount): boolean {
  // the usual number (10xx) counts only while nobody said what the account is
  return resolveAccountRole(acc) === 'cash' || isUndepositedFundsAccount(acc) || (acc.type === 'asset' && !chosenKind(acc) && Boolean(acc.code?.startsWith('10')));
}

/** The sales tax payable account postings use when Settings → Defaults names none (also that page's `automatic`). */
export const automaticTaxPayable = (accounts: ChartAccount[]): ChartAccount | undefined => accounts.find(isSalesTaxAccount);

/** The sales tax payable account in use: the chosen one if it still exists, else the automatic one. */
export function taxPayableInUse(accounts: ChartAccount[], mappings: Record<string, string | undefined> | undefined): ChartAccount | undefined {
  const usable = accounts.filter(a => !a.isArchived && a.isActive !== false);
  return usable.find(a => a.id === mappings?.['tax payable']) || automaticTaxPayable(usable);
}

const MAY_BE_ADVANCE: ReadonlySet<string> = new Set(['customer_deposits', 'prepaid', 'other_asset', 'other_liability']);
const mayBe = (kinds: ReadonlySet<string>, a: ChartAccount) => { const kind = chosenKind(a); return !kind || kinds.has(kind); };

/** An account that holds what was paid to vendors before there was a bill, when none was chosen. */
export const isVendorPrepaymentsAccount = (a: ChartAccount): boolean =>
  resolveAccountRole(a) === 'asset' && /prepa|advance|deposit/i.test(a.name || '') && !/undeposited/i.test(a.name || '') && mayBe(MAY_BE_ADVANCE, a);
