/**
 * Which entries belong to a saved view by its own settings. The list a view opens and the figure on its card both ask
 * here, so what is counted is what is shown. Its words, labels, amounts and dates are read by the two of them.
 */
import { resolveAccountRole } from '../../../lib/accountUtils';
import { isExpenseTransaction, isIncomeTransaction } from '../../../lib/txFilters';
import type { ChartAccount, DimensionNode, Transaction } from '../../../types';
import { entryLabel, picksAccounts } from './entryLabels';

export interface ViewSettings {
  accountIds?: string[]; accountTypes?: string[]; cashOnly?: boolean; status?: string; type?: string; projectId?: string; isTaxDeductibleOnly?: boolean;
}

export function viewPicks(view: ViewSettings, accounts: readonly ChartAccount[], nodes: readonly DimensionNode[]): (tx: Transaction) => boolean {
  const byId = new Map(accounts.map(account => [account.id, account])), asked: Array<(tx: Transaction) => boolean> = [];
  const onAccount = (is: (account: ChartAccount) => boolean) => {
    const ids = new Set(accounts.filter(is).map(account => account.id));
    return (tx: Transaction) => Boolean(tx.lines?.some(line => ids.has(line.accountId)));
  };
  const { accountIds, accountTypes, status, type } = view;
  if (accountTypes?.length) asked.push(onAccount(account => accountTypes.includes(account.type)));
  if (view.cashOnly) asked.push(onAccount(account => resolveAccountRole(account) === 'cash'));
  if (accountIds?.length) asked.push(picksAccounts(accountIds, accounts));
  if (type === 'income') asked.push(tx => isIncomeTransaction(tx, byId));
  else if (type === 'expense') asked.push(tx => isExpenseTransaction(tx, byId));
  else if (type && type !== 'all') asked.push(tx => tx.type === type);
  // "posted" is what the view's own list of choices calls an entry that is in the books
  if (status && status !== 'all') asked.push(tx => tx.status === status || (status === 'posted' && tx.status === 'completed'));
  if (view.projectId) { const { projectId } = view, picks = entryLabel('project', nodes).picks([projectId]); asked.push(tx => tx.projectId === projectId || picks(tx)); }
  if (view.isTaxDeductibleOnly) asked.push(tx => Boolean(tx.lines?.some(line => line.tags?.some(tag => tag.toLowerCase().includes('tax'))))
    || (tx.description || '').toLowerCase().includes('tax') || tx.status === 'reconciled' || Boolean(tx.isCleared));
  return tx => asked.every(meets => meets(tx));
}
