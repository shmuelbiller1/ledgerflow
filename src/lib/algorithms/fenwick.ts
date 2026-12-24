import { minorToMajor } from '../currencyMinorUnits';
import { isCashAccount, lineAmount } from '../txFilters';
import { ChartAccount, Transaction } from '../../types';
import { formatCurrency } from '../../lib/moneyFormat';
import { AlgorithmDefinition } from './types';
import { byCodeUnit } from '../codeUnitOrder';
import { insightWords } from '../../locales/areas/insight-words';
import { shellWords } from '../../locales/areas/shell-words';
import { insightShared } from '../../locales/areas/insight-shared';

// A Fenwick Tree (Binary Indexed Tree) for O(log n) prefix sums
// Allows instant "Balance as of Date" queries even with out-of-order amendments
export class FenwickTree {
    private tree: number[];
    private size: number;

    constructor(size: number) {
        this.size = size;
        this.tree = new Array(size + 1).fill(0);
    }

    // Add value to index i (1-based index)
    add(i: number, delta: number) {
        const intDelta = Math.round(delta);
        while (i <= this.size) {
            this.tree[i] += intDelta;
            i += i & (-i);
        }
    }

    // Get sum from 1 to i
    query(i: number): number {
        let sum = 0;
        while (i > 0) {
            sum += this.tree[i];
            i -= i & (-i);
        }
        return sum;
    }
}

/** How the money in the cash and bank accounts changed, day by day, over the entries given. */
export function buildTimeTravelLedger(transactions: readonly Transaction[], accounts: readonly ChartAccount[], homeCurrency: string) {
    const cash = new Set(accounts.filter(a => a.type === 'asset' && isCashAccount(a)).map(a => a.id));
    // 0. Chronologically sort transactions to prevent out-of-order corruption
    const sortedTxs = [...transactions].sort((a, b) => {
        if (a.date > b.date) return 1;
        if (a.date < b.date) return -1;
        const aTime = a.createdAt || '';
        const bTime = b.createdAt || '';
        if (aTime > bTime) return 1;
        if (aTime < bTime) return -1;
        return 0;
    });

    // 1. Map dates to 1-based indices (compress the timeline)
    const dates = new Set<string>();
    sortedTxs.forEach(t => dates.add(t.date));
    const sortedDates = Array.from(dates).sort(byCodeUnit);
    
    const dateToIndex = new Map<string, number>();
    sortedDates.forEach((d, i) => dateToIndex.set(d, i + 1));

    const tree = new FenwickTree(sortedDates.length);

    // 2. Populate tree
    sortedTxs.forEach(t => {
        const idx = dateToIndex.get(t.date)!;
        // an entry's total has no sign: adding totals up counted every expense as more money
        const delta = (t.lines || []).reduce((sum, l) => (cash.has(l.accountId) ? sum + lineAmount(l, t, homeCurrency) : sum), 0);

        if (delta !== 0) {
            tree.add(idx, delta);
        }
    });

    return { tree, sortedDates, dateToIndex };
}

export const FENWICK_TIME_TRAVEL_ALGO: AlgorithmDefinition = {
  id: 'fenwick_time_travel',
  domain: 'system',
  get name() { return insightWords.t('fenwick.oLogNTimeTravel'); },
  get description() { return insightShared.t('fenwick.usesBinaryIndexedTreeCompute'); },
  inputs: [
    { key: 'targetDayIndex', get label() { return insightWords.t('fenwick.timelineScrubDaysFromStart'); }, min: 1, max: 365, step: 1, defaultValue: 90 }
  ],
  compute: (ctx, inputs: { "targetDayIndex": number; [key: string]: unknown }) => {
    const { transactions, accounts, reportingCurrency } = ctx;
    const start = performance.now();
    
    // Build tree
    const { tree, sortedDates } = buildTimeTravelLedger(transactions, accounts, reportingCurrency);
    
    // Query
    const maxIdx = sortedDates.length;
    const targetDayIndex = typeof inputs?.targetDayIndex === 'number' ? inputs.targetDayIndex : Math.max(1, Math.floor(maxIdx / 2));
    const queryIdx = maxIdx > 0 ? Math.min(Math.max(1, targetDayIndex), maxIdx) : 0;
    
    const balanceAsOf = maxIdx > 0 ? tree.query(queryIdx) : 0;
    
    const ms = performance.now() - start;

    // Generate chart data: sample every 10th day to show prefix sum curve
    const chartData = [];
    for (let i = 1; i <= maxIdx; i += Math.ceil(maxIdx / 20) || 1) {
        chartData.push({
            day: i,
            date: sortedDates[i-1],
            balance: minorToMajor(tree.query(i), reportingCurrency)
        });
    }

    return {
      metrics: [
        { label: shellWords.t('autoSetup.executionTime'), value: `${ms.toFixed(2)} ms` },
        { label: insightWords.t('fenwick.timelineSpan'), value: `${sortedDates.length} days` },
        { label: insightWords.t('fenwick.changeCashDay', { queryIdx }), value: `${formatCurrency(balanceAsOf, ctx.reportingCurrency)}`, color: 'text-indigo-400' }
      ],
      charts: [
         {
             data: chartData,
             config: {
                 xKey: 'date',
                 yKeys: [
                     { key: 'balance', color: '#8b5cf6', name: insightWords.t('fenwick.changeCash'), type: 'line' }
                 ]
             }
         }
      ],
      insights: [
        insightWords.t('fenwick.constructedBinaryIndexedTreeOver', { count: sortedDates.length }),
        insightWords.t('fenwick.queriesTakeOLogN'),
        insightWords.t('fenwick.updatesLikeOutOrderAmendment'),
        insightWords.t('fenwick.providesMathematicalEngineGitBooks')
      ]
    };
  }
};
