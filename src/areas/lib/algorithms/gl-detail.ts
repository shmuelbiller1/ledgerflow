import type { AlgoResultRow } from './types';
import { AlgorithmDefinition, AlgoResult } from './types';
import { parseLocalDate, formatCurrency } from '../../lib/utils';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { isWithinInterval } from 'date-fns';
import { insightWords } from '../../locales/areas/insight-words';

export const GL_DETAIL_ALGO: AlgorithmDefinition = {
  id: 'gl-detail',
  get name() { return insightWords.t('glDetail.generalLedgerDetail'); },
  domain: 'operations',
  tags: ['Audit', 'Reconciliation', 'Reporting', 'Month-End'],
  get description() { return insightWords.t('glDetail.lineLineDetailAllTransactions'); },
  requires: ['transactions', 'accounts'],
  inputs: [
    {
      kind: 'dateRange',
      key: 'period',
      get label() { return insightWords.t('glDetail.reportingPeriod'); },
      defaultValue: { start: '', end: '' }
    },
    {
      kind: 'account',
      key: 'accountId',
      get label() { return insightWords.t('glDetail.filterAccountLeaveBlankAll'); },
      defaultValue: ''
    }
  ],
  compute: (ctx, inputs: { "period": { start: string; end: string }; "accountId": string; [key: string]: unknown }): AlgoResult => {
    const { transactions, accounts, accounting } = ctx;
    const period = inputs['period'];
    const accountId = inputs['accountId'];

    let startDate: Date | null = null;
    let endDate: Date | null = null;
    
    if (period && period.start && period.end) {
      startDate = parseLocalDate(period.start);
      endDate = parseLocalDate(period.end);
      endDate.setHours(23, 59, 59, 999);
    }

    // 1. Filter by date and account
    let relevantTxs = transactions.filter(t => isPostable(t));

    if (startDate && endDate) {
      relevantTxs = relevantTxs.filter(t => {
        const txDate = parseLocalDate(t.date);
        return isWithinInterval(txDate, { start: startDate as Date, end: endDate as Date });
      });
    }

    if (accountId) {
      relevantTxs = relevantTxs.filter(t => t.lines.some(e => e.accountId === accountId));
    }

    // 2. Sort by date ascending
    relevantTxs.sort((a, b) => parseLocalDate(a.date).getTime() - parseLocalDate(b.date).getTime());

    // 3. Flatten into rows (one row per matching entry)
    let runningBalance = 0;
    
    // If filtered to a specific account and period has a start date, calculate starting balance
    if (accountId && startDate) {
      transactions.forEach(t => {
        if (!isPostable(t)) return;
        const txDate = parseLocalDate(t.date);
        if (txDate < (startDate as Date)) {
          t.lines.forEach(e => {
            if (e.accountId === accountId) {
              const account = accounts.find(a => a.id === e.accountId);
              const isDebitNormal = account ? (accounting.isAsset(account.id) || accounting.isExpense(account.id) || accounting.isCOGS(account.id)) : true;
              const amt = lineAmount(e, t, ctx.reportingCurrency);
              const debit = amt > 0 ? amt : 0;
              const credit = amt < 0 ? Math.abs(amt) : 0;
              const impact = isDebitNormal ? (debit - credit) : (credit - debit);
              runningBalance += impact;
            }
          });
        }
      });
    }

    const rows: AlgoResultRow[] = [];
    const sourceTransactionIds = new Set<string>();
    let totalDebits = 0;
    let totalCredits = 0;

    relevantTxs.forEach(t => {
      t.lines.forEach((e, idx) => {
        if (accountId && e.accountId !== accountId) return; // Skip entries not for this account if filtered
        
        const account = accounts.find(a => a.id === e.accountId);
        const isDebitNormal = account ? (accounting.isAsset(account.id) || accounting.isExpense(account.id) || accounting.isCOGS(account.id)) : true;
        
        const amt = lineAmount(e, t, ctx.reportingCurrency);
        const debit = amt > 0 ? amt : 0;
        const credit = amt < 0 ? Math.abs(amt) : 0;
        
        totalDebits += debit;
        totalCredits += credit;
        
        const impact = isDebitNormal ? (debit - credit) : (credit - debit);
        runningBalance += impact;

        rows.push({
          id: `${t.id}_${(e as typeof e & { id?: string }).id || idx}`,
          date: t.date,
          account: account ? `${account.code ? `${account.code} - ` : ''}${account.name}` : e.accountId,
          description: e.description || t.description || insightWords.t('glDetail.noDescription'),
          debit: debit > 0 ? formatCurrency(debit, ctx.reportingCurrency) : '',
          credit: credit > 0 ? formatCurrency(credit, ctx.reportingCurrency) : '',
          balance: accountId ? formatCurrency(runningBalance, ctx.reportingCurrency) : '-',
          sourceIds: [t.id]
        });
        sourceTransactionIds.add(t.id);
      });
    });

    return {
      metrics: [
        { label: insightWords.t('glDetail.transactions'), value: sourceTransactionIds.size, color: 'text-indigo-400' },
        { label: insightWords.t('glDetail.totalDebits'), value: formatCurrency(totalDebits, ctx.reportingCurrency), color: 'text-emerald-400' },
        { label: insightWords.t('glDetail.totalCredits'), value: formatCurrency(totalCredits, ctx.reportingCurrency), color: 'text-emerald-400' },
        { label: insightWords.t('glDetail.netChange'), value: formatCurrency(totalDebits - totalCredits, ctx.reportingCurrency), color: 'text-[var(--text)]' }
      ],
      charts: [],
      insights: [
        insightWords.t('glDetail.generatedLedgerDetailSpanningEntries', { count: rows.length }),
        accountId ? insightWords.t('glDetail.filteredSpecificallyAccount', { name: accounts.find(a => a.id === accountId)?.name || accountId }) : insightWords.t('glDetail.showingAllAccounts')
      ],
      rows,
      sourceTransactionIds: Array.from(sourceTransactionIds)
    };
  }
};
