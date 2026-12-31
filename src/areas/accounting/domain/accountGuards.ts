/**
 * TB-13 (#2086): two states an account may not be put into while the books still stand on it.
 *
 * The owner's test books showed both accepted without a word: a bank account holding money was archived (so the
 * money had no account a picker offered), and what customers owe was given another kind while invoices were open
 * (so those invoices named an account the books no longer read as receivables).
 *
 * Both are decisions about one account and one number, so they are here as pure functions: the command reads the
 * balance and the open invoices from the books and asks these. Each answer is the sentence to show, or null.
 */
import { formatCurrency } from '../../../lib/moneyFormat';
import { holdsMoney, resolveAccountRole } from '../../../lib/accountUtils';
import type { AccountKind } from './accountKind';
import type { ChartAccount } from '../../../types';

type GuardAccount = Pick<ChartAccount, 'type' | 'subtype' | 'category' | 'name' | 'role' | 'id'>;

/**
 * Archiving a cash account that still holds money, in the books' currency. Only a cash account: a revenue account
 * with a history is archived quietly, because nothing is left to move out of it.
 */
export function archiveMoneyProblem(account: GuardAccount & { name?: string }, balanceCents: number, currency: string): string | null {
  if (!Number.isFinite(balanceCents) || balanceCents === 0) return null;
  if (!holdsMoney(account as ChartAccount)) return null;
  const name = account.name || account.id;
  return `“${name}” still holds ${formatCurrency(balanceCents, currency)}. Move that money to another account first, or leave this one open so its history stays in one place.`;
}

/**
 * Changing the kind of the account open invoices are on. `openInvoices` is how many of them answer to this account
 * (their own receivable account, the books' mapping, or the chart's receivable account); the kind that is being given
 * is `next`.
 */
export function receivableKindProblem(
  account: GuardAccount & { name?: string },
  next: AccountKind | null,
  openInvoices: number,
  /** the account as this save will leave it (category, name and the rest): the guard reads the role it will have */
  proposed?: GuardAccount & { name?: string },
): string | null {
  if (openInvoices <= 0) return null;
  const now = resolveAccountRole(account as ChartAccount);
  // the same rule the reports read the account by, on the account as it would be: taking the choice back (null)
  // leaves its category and name deciding, which for "Accounts Receivable" is still what customers owe
  const after = resolveAccountRole((proposed ? { ...proposed, subtype: next ?? undefined } : { ...account, subtype: next ?? undefined }) as ChartAccount);
  if (now !== 'ar' || after === 'ar') return null;
  const name = account.name || account.id;
  const invoices = openInvoices === 1 ? '1 open invoice is' : `${openInvoices} open invoices are`;
  return `${invoices} on “${name}”, which is what customers owe you. Give it another kind once they are paid or closed, so the money they owe stays where the reports read it.`;
}
