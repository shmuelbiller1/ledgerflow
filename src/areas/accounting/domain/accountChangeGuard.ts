import { chosenCashFlowSection } from './accountKind';
import { resolveAccountRole } from '../../../lib/accountUtils';

/**
 * F-17: the one rule for changes that can make past entries read differently or hide money.
 *
 * Archiving is refused while the account still holds a balance, has an unreconciled item or is
 * used by an active schedule, a budget line or an asset schedule. A kind change is refused while
 * posted entries sit in a period that is not locked and the new kind would put those entries in
 * a different report group; otherwise the change is allowed with a recorded warning.
 */
export interface AccountForGuard {
  id?: string;
  name?: string;
  type?: string;
  subtype?: string | null;
  currency?: string;
  openingBalanceCents?: number | null;
  isArchived?: boolean;
  archived?: boolean;
}

export interface ArchiveRefusalFacts {
  name: string;
  balance: string;
  openItems: number;
  recurring: number;
  budgets: number;
  assets: number;
}

export interface KindWarningFacts {
  name: string;
  entries: number;
  reports: string;
}

/** The refusal for archiving an account that is still in use, or null when it can be archived. */
export function archiveRefusal(facts: ArchiveRefusalFacts): string | null {
  const { name, balance, openItems, recurring, budgets, assets } = facts;
  if (!openItems && !recurring && !budgets && !assets && !/[1-9]/.test(balance.replace(/[^0-9]/g, ''))) return null;
  return `"${name}" cannot be archived: balance ${balance}, open items ${openItems}, active recurring items ${recurring}, budget lines ${budgets}, asset schedules ${assets}. Reconcile or move the balance and clear the open items first, then archive it.`;
}

/** The refusal for a kind change that would regroup posted entries in an unlocked period. */
export function kindChangeRefusal(facts: KindWarningFacts): string | null {
  const { name, entries, reports } = facts;
  if (!entries) return null;
  return `"${name}" cannot change kind: it has posted entries (${entries}) in a period that is not locked, and the change would regroup past entries in ${reports}. Move those entries or lock the period first.`;
}

/** The recorded warning for a kind change that has posted entries but does not break their reports. */
export function kindChangeWarning(facts: KindWarningFacts): string | null {
  const { name, entries, reports } = facts;
  if (!entries) return null;
  return `"${name}" changed kind; it has posted entries (${entries}), so ${reports} will read it by its new kind. The change was recorded.`;
}

const reportFamily = (type: string | undefined) => {
  const value = String(type || '').toLowerCase();
  return value === 'revenue' || value === 'income' ? 'income' : value;
};

/** Which reports read an account by its kind. */
export function reportsAffectedByKind(account: AccountForGuard, nextType?: string, nextSubtype?: string | null): string[] {
  const type = nextType ?? account.type;
  const beforeFamily = reportFamily(account.type);
  const afterFamily = reportFamily(type);
  if (beforeFamily !== afterFamily) return ['Balance Sheet', 'Profit and Loss', 'Cash Flow'];
  if (afterFamily === 'expense' || afterFamily === 'income') return ['Profit and Loss'];
  if (afterFamily === 'equity') return ['Balance Sheet'];
  if (afterFamily === 'asset' || afterFamily === 'liability') return ['Balance Sheet', 'Cash Flow'];
  return ['Balance Sheet'];
}

/** Whether a new type or kind moves past entries into another report group. */
export function kindChangeBreaksGrouping(account: AccountForGuard, nextType?: string, nextSubtype?: string | null): boolean {
  const before = { ...account, type: account.type, subtype: account.subtype };
  const after = { ...account, type: nextType ?? account.type, subtype: nextSubtype === undefined ? account.subtype : nextSubtype };
  if (reportFamily(before.type) !== reportFamily(after.type)) return true;
  if (resolveAccountRole(before as never) !== resolveAccountRole(after as never)) return true;
  return chosenCashFlowSection(before as never) !== chosenCashFlowSection(after as never);
}

/** True when the payload changes what kind of account this is. */
export function isKindChange(account: AccountForGuard, change: { type?: string; subtype?: string | null }): boolean {
  const normal = (value: unknown) => String(value ?? '').trim().toLowerCase().replace(/ /g, '_');
  if (change.type !== undefined && normal(change.type) !== normal(account.type)) return true;
  if (change.subtype !== undefined && normal(change.subtype) !== normal(account.subtype)) return true;
  return false;
}
