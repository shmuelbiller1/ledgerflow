import type { ChartAccount } from '../../../types';

/**
 * CE-01: what an account is, as the person who keeps the books said it ("a bank account", "a loan"). It is kept in the
 * account's `subtype`. Said so, it decides; only without it is an account judged by its category and the words in its name,
 * which takes "Cash advance to staff" for a bank account and "Reserve Savings" for none.
 *
 * `role` is how the books use the account: money, what customers owe, what suppliers are owed, stock, cost of sales.
 */
const KINDS = {
  asset: {
    bank: 'cash', savings: 'cash', cash: 'cash', undeposited_funds: 'asset', receivable: 'ar', inventory: 'inventory',
    fixed_asset: 'asset', prepaid: 'asset', loan_given: 'asset', other_asset: 'asset',
  },
  liability: { payable: 'ap', credit_card: 'liability', loan: 'liability', tax: 'liability', payroll: 'liability', customer_deposits: 'liability', other_liability: 'liability' },
  expense: { cost_of_goods: 'cogs', operating_expense: 'expense' },
} as const;

type Keys<T> = T extends unknown ? keyof T : never;
type KindsByType = typeof KINDS;
export type AccountKind = Keys<KindsByType[keyof KindsByType]>;
export type AccountKindRole = 'cash' | 'ar' | 'ap' | 'inventory' | 'cogs' | 'asset' | 'liability' | 'expense';

const kindsOf = (type: unknown): Readonly<Partial<Record<AccountKind, AccountKindRole>>> =>
  Object.hasOwn(KINDS, String(type)) ? KINDS[String(type) as keyof typeof KINDS] : {};

export const ACCOUNT_KINDS = [...new Set(Object.values(KINDS).flatMap(kinds => Object.keys(kinds)))] as [AccountKind, ...AccountKind[]];

/** The kinds an account of this type can be, in the order they are offered. */
export const kindsForType = (type: string | undefined): AccountKind[] => Object.keys(kindsOf(type)) as AccountKind[];

type Said = Pick<ChartAccount, 'type' | 'subtype' | 'role'>;

/** What this kind of account is for is fixed: the books' own, and the ones that hold what companies of a group owe each other. */
export const kindIsFixed = (account: { isSystem?: unknown; role?: unknown }): boolean => account.isSystem === true || account.role === 'intercompany';

/** What the person said the account is; undefined when nobody did, or when the word does not fit the account's type. */
export function chosenKind(account: Said | undefined | null): AccountKind | undefined {
  if (account?.role === 'intercompany') return undefined;
  const said = String(account?.subtype || '').trim().toLowerCase().replace(/ /g, '_');
  const kind = said === 'checking' ? 'bank' : said;
  return Object.hasOwn(kindsOf(String(account?.type || '').toLowerCase()), kind) ? kind as AccountKind : undefined;
}

/** The role that follows from the chosen kind; undefined without one. */
export function chosenRole(account: Said | undefined | null): AccountKindRole | undefined {
  const kind = chosenKind(account);
  return kind && kindsOf(String(account?.type || '').toLowerCase())[kind];
}

/** Where the cash flow report puts the account; undefined without a kind, and for "other", which says nothing about it. */
export function chosenCashFlowSection(account: Said): 'operating' | 'investing' | 'financing' | undefined {
  const kind = chosenKind(account);
  if (!kind || kind === 'other_asset' || kind === 'other_liability') return undefined;
  if (kind === 'loan') return 'financing';
  return kind === 'fixed_asset' || kind === 'loan_given' ? 'investing' : 'operating';
}
