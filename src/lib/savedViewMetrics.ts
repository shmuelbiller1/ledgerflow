/**
 * What a saved view adds up to. Kept out of the store, which loads with the app's first page: only the screens that
 * show these figures need the label code this reads.
 */
import { Transaction, ChartAccount } from '../types';
import { isIncomeAccount, resolveAccountRole } from './accountUtils';
import type { LabelCatalog } from './labelExpression';
import { createLabelSearch, entryMeetsLabels, labelledCash, labelledParts, labelTextMatches, readLabelAsks, resolveSavedLabels } from './labelSearch';
import { normalizeSearchText } from './textNormalization';
import { isPostable, isIncomeTransaction, isExpenseTransaction, lineAmount, getAbsoluteTotal, baseAbsoluteTotal, isTransactionInDateRange } from './txFilters';
import type { SavedView } from '../stores/useSavedViewsStore';

export interface ViewMetrics {
  totalMoneyCents: number;
  moneyInCents: number;
  moneyOutCents: number;
  netBalanceCents: number;
  matchingCount: number;
  averageAmountCents: number;
  /** why the view's labels can no longer be read (a label was deleted), so nothing is counted */
  problem?: string;
}

const EMPTY_LABEL_CATALOG: LabelCatalog = { dimensions: [], nodes: [] };

/**
 * Computes exact monetary aggregate metrics for any saved view dynamically against ledger state
 */
export function computeSavedViewMetrics(
  view: SavedView,
  transactions: Transaction[] = [],
  accounts: ChartAccount[] = [],
  _invoices: unknown[] = [],
  _bills: unknown[] = [],
  homeCurrency?: string,
  labels: LabelCatalog = EMPTY_LABEL_CATALOG,
): ViewMetrics {
  const filter = view.filter || {};
  const labelled = resolveSavedLabels(filter.labels, { ...labels, ...(homeCurrency ? { homeCurrency } : {}) });
  if (labelled.problem) return { totalMoneyCents: 0, moneyInCents: 0, moneyOutCents: 0, netBalanceCents: 0, matchingCount: 0, averageAmountCents: 0, problem: labelled.problem };
  // the words as the list reads them for a view: one of them is enough, and it may be a label
  const typed = readLabelAsks(filter.searchTerm || '', labels.dimensions);
  const words = normalizeSearchText(typed.rest).split(/\s+/).filter(Boolean);
  const labelSearch = createLabelSearch(labels.nodes);

  const accountMap = new Map<string, ChartAccount>();
  accounts.forEach((a) => accountMap.set(a.id, a));

  let moneyInCents = 0;
  let moneyOutCents = 0;
  let totalSumCents = 0;
  let matchingCount = 0;

  transactions.forEach((whole) => {
    let tx = whole;
    if (!tx || !isPostable(tx)) return;

    const absAmt = baseAbsoluteTotal(tx, homeCurrency); // review on #1070: the bounds are in the books' currency
    if (filter.minAmountCents !== undefined && absAmt < filter.minAmountCents) return;
    if (filter.maxAmountCents !== undefined && absAmt > filter.maxAmountCents) return;

    if (!isTransactionInDateRange(tx, filter.startDate, filter.endDate)) return;

    const isInc = isIncomeTransaction(tx, accountMap);
    const isExp = isExpenseTransaction(tx, accountMap);

    if (filter.type && filter.type !== 'all') {
      if (filter.type === 'income' && !isInc) return;
      if (filter.type === 'expense' && !isExp) return;
      if (filter.type === 'journal' && tx.type !== 'journal') return;
      if (filter.type === 'bank_import' && tx.type !== 'bank_import') return;
    }

    if (filter.status && filter.status !== 'all') {
      if (tx.status !== filter.status) return;
    }

    if (filter.accountTypes && filter.accountTypes.length > 0) {
      const touchesAccountType = tx.lines?.some((l) => {
        const acc = l.accountId ? accountMap.get(l.accountId) : null;
        return acc && filter.accountTypes!.includes(acc.type);
      });
      if (!touchesAccountType) return;
    }

    const ownCashLines = filter.cashOnly ? (tx.lines || []).filter(l => resolveAccountRole(accountMap.get(l.accountId || '')) === 'cash') : null;
    if (ownCashLines && !ownCashLines.length) return;
    if (labelled.expr && !entryMeetsLabels(tx, labelled.expr)) return;

    if (filter.isTaxDeductibleOnly) {
      const isTaxTag = tx.lines?.some((l) => l.tags?.some((t) => t.toLowerCase().includes('tax')));
      const isTaxDesc = (tx.description || '').toLowerCase().includes('tax');
      const isClearedOrReconciled = tx.status === 'reconciled' || Boolean(tx.isCleared);
      if (!isTaxTag && !isTaxDesc && !isClearedOrReconciled) return;
    }

    if (filter.projectId && tx.projectId !== filter.projectId && tx.project !== filter.projectId) return;

    if (typed.asks.length && !labelSearch.meets(tx, typed.asks)) return;
    if (words.length) {
      const text = normalizeSearchText([tx.description, tx.payee, tx.id, ...(tx.lines || []).flatMap(l => [l.description, l.accountName, accountMap.get(l.accountId || '')?.name])].filter(Boolean).join('\n'));
      const names = [tx.project, ...(tx.tags || []), ...(tx.lines || []).flatMap(l => l.tags || [])];
      if (!words.some(word => text.includes(word) || names.some(name => name && labelTextMatches(name, word)) || labelSearch.finds(tx, word))) return;
    }

    matchingCount++;

    // a view of house-1 counts house-1's lines, and its share of a split one, as its reports do
    if (labelled.expr) tx = { ...whole, lines: filter.cashOnly ? labelledCash(whole, labelled.expr) : (whole.lines || []).flatMap(l => labelledParts(l, whole, labelled.expr!)) };
    const cashLines = ownCashLines && (tx.lines || []).filter(l => ownCashLines.some(own => own.accountId === l.accountId));

    if (cashLines) {
      const moved = cashLines.reduce((sum, l) => sum + lineAmount(l, tx, homeCurrency), 0);
      if (moved > 0) moneyInCents += moved; else moneyOutCents -= moved;
      totalSumCents += moved;
      return;
    }

    // Calculate line-level income and expense impacts (F13)
    let txIncomeCents = 0;
    let txExpenseCents = 0;

    tx.lines?.forEach((l) => {
      const acc = l.accountId ? accountMap.get(l.accountId) : null;
      const amt = lineAmount(l, tx, homeCurrency);
      if (isIncomeAccount(acc)) {
        txIncomeCents += (-amt); // Revenue is credit normal
      } else if (acc?.type === 'expense' || acc?.type === 'cost_of_goods') {
        txExpenseCents += amt; // Expense is debit normal
      }
    });

    if (txIncomeCents !== 0 || txExpenseCents !== 0) {
      moneyInCents += txIncomeCents;
      moneyOutCents += txExpenseCents;
      totalSumCents += (txIncomeCents - txExpenseCents);
    } else {
      const txMagnitude = getAbsoluteTotal(tx, homeCurrency);
      if (isInc || tx.type === 'income') {
        moneyInCents += txMagnitude;
        totalSumCents += txMagnitude;
      } else if (isExp || tx.type === 'expense') {
        moneyOutCents += txMagnitude;
        totalSumCents -= txMagnitude;
      } else {
        totalSumCents += txMagnitude;
      }
    }
  });

  const netBalanceCents = moneyInCents - moneyOutCents;
  const averageAmountCents = matchingCount > 0 ? Math.round(Math.abs(totalSumCents) / matchingCount) : 0;

  return {
    // an overdrawn bank balance must not read as money in the bank
    totalMoneyCents: filter.cashOnly ? totalSumCents : Math.abs(totalSumCents),
    moneyInCents,
    moneyOutCents,
    netBalanceCents,
    matchingCount,
    averageAmountCents,
  };
}
