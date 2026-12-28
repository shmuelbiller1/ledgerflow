import { takenBackEntries } from '../../areas/reports/domain/partyOfEntry';
import { normalizeSearchText } from '../textNormalization';
import { baseAbsoluteTotal } from '../txFilters';
import { minorToMajor } from '../currencyMinorUnits';
import { Transaction } from '../../types';
import { formatCurrency } from '../../lib/moneyFormat';
import { AlgorithmDefinition } from './types';
import { parseLocalDate } from '../calendarDate';
import { isPostable } from '../../lib/txFilters';
import { shellWords } from '../../locales/areas/shell-words';

export function detectRecurrences(transactions: readonly Transaction[], homeCurrency: string | undefined, minOccurrences = 2) {
    // 1. Group by entity/vendor (using description or simple hash)
    const groups: Record<string, Transaction[]> = Object.create(null);
    const takenBack = takenBackEntries(transactions);
    transactions.forEach(t => {
        if (!isPostable(t) || takenBack.has(t.id)) return;
        // Simple normalization
        // the letters of any alphabet; an entry without a word in its description is like no other
        const vendor = normalizeSearchText(t.description).replace(/[^\p{L}\p{M}]/gu, '').substring(0, 15);
        if (!vendor) return;
        if (!groups[vendor]) groups[vendor] = [];
        groups[vendor].push(t);
    });

    const recurrences = [];

    // 2. Analyze each group
    for (const [vendor, txs] of Object.entries(groups)) {
        if (txs.length < minOccurrences) continue; // Respect minOccurrences parameter
        
        // Sort by date (each date parsed once: parsing in the comparator made a year of entries take seconds)
        const times = new Map(txs.map(t => [t, parseLocalDate(t.date).getTime()]));
        const timeOf = (t: Transaction) => times.get(t) ?? 0;
        txs.sort((a, b) => timeOf(a) - timeOf(b));
        
        // Calculate intervals in days
        const intervals = [];
        const amounts = [];
        for (let i = 1; i < txs.length; i++) {
            const diffTime = Math.abs(timeOf(txs[i]) - timeOf(txs[i-1]));
            const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
            intervals.push(diffDays);
            amounts.push(baseAbsoluteTotal(txs[i], homeCurrency));
        }
        amounts.push(baseAbsoluteTotal(txs[0], homeCurrency)); // Include first amount too

        // Calculate Median
        intervals.sort((a, b) => a - b);
        const medianInterval = intervals[Math.floor(intervals.length / 2)];
        
        amounts.sort((a, b) => a - b);
        const medianAmount = amounts[Math.floor(amounts.length / 2)];

        // Calculate MAD (Median Absolute Deviation) for interval
        const intervalDeviations = intervals.map(i => Math.abs(i - medianInterval));
        intervalDeviations.sort((a, b) => a - b);
        const madInterval = intervalDeviations[Math.floor(intervalDeviations.length / 2)];

        // Calculate MAD for amounts
        const amountDeviations = amounts.map(a => Math.abs(a - medianAmount));
        amountDeviations.sort((a, b) => a - b);
        const madAmount = amountDeviations[Math.floor(amountDeviations.length / 2)];

        // Is it recurring?
        // Robust to 1 late payment: if MAD is very small, it's a tight pattern
        const isRecurringTime = madInterval <= 3; // allow 3 days variance for weekends etc
        const isRecurringAmount = madAmount <= medianAmount * 0.1; // allow 10% variance

        if (isRecurringTime && medianInterval > 0) {
            recurrences.push({
                vendor,
                /** As written on the latest payment. */
                name: txs[txs.length - 1].payee || txs[txs.length - 1].description || '',
                medianInterval,
                medianAmount,
                confidence: isRecurringAmount ? 'High' : 'Medium',
                lastDate: txs[txs.length - 1].date,
                txCount: txs.length
            });
        }
    }

    return recurrences.sort((a,b) => b.medianAmount - a.medianAmount);
}

export const RECURRENCE_DETECTION: AlgorithmDefinition = {
  id: 'recurrence_detection',
  domain: 'planning',
  get name() { return shellWords.t('recurrence.discreteEventRecurrenceEngine'); },
  get description() { return shellWords.t('recurrence.usesMedianAbsoluteDeviationMad'); },
  inputs: [
    { key: 'minOccurrences', get label() { return shellWords.t('recurrence.minOccurrences'); }, min: 2, max: 10, step: 1, defaultValue: 3 }
  ],
  compute: (ctx, inputs: { "minOccurrences": number; [key: string]: unknown }) => {
    const { transactions } = ctx;
    // We will use the live transactions
    const start = performance.now();
    const minOcc = inputs['minOccurrences'] ?? 3;
    const recurrences = detectRecurrences(transactions, ctx.reportingCurrency, minOcc);
    const filtered = recurrences.filter(r => r.txCount >= minOcc);
    const ms = performance.now() - start;
    
    // Calculate total monthly impact
    let monthlyImpact = 0;
    filtered.forEach(r => {
        if (r.medianInterval >= 25 && r.medianInterval <= 35) { // roughly monthly
            monthlyImpact += r.medianAmount;
        } else if (r.medianInterval >= 10 && r.medianInterval <= 16) { // biweekly
            monthlyImpact += r.medianAmount * 2;
        } else if (r.medianInterval >= 6 && r.medianInterval <= 8) { // weekly
            monthlyImpact += r.medianAmount * 4.3;
        } else if (r.medianInterval > 350 && r.medianInterval < 380) { // yearly
             monthlyImpact += r.medianAmount / 12;
        }
    });

    return {
      metrics: [
        { label: shellWords.t('nicheTools.activeSubscriptions'), value: filtered.length },
        { label: shellWords.t('recurrence.estimatedMoRunRate'), value: `${formatCurrency(monthlyImpact, ctx.reportingCurrency)}` },
        { label: shellWords.t('autoSetup.executionTime'), value: `${ms.toFixed(2)} ms` }
      ],
      charts: [
         {
             data: filtered.slice(0, 10).map(r => ({
                 name: r.vendor, 
                 amount: minorToMajor(r.medianAmount, ctx.reportingCurrency), 
                 interval: r.medianInterval
             })),
             config: {
                 xKey: 'name',
                 yKeys: [
                     { key: 'amount', color: '#6366f1', name: shellWords.t('recurrence.medianAmount'), type: 'bar' },
                     { key: 'interval', color: '#10b981', name: shellWords.t('recurrence.intervalDays'), type: 'line' }
                 ]
             }
         }
      ],
      insights: [
        `Detected ${filtered.length} distinct recurring patterns using MAD robust statistics.`,
        'Median Absolute Deviation is immune to single outliers (like a late rent payment) unlike mean/variance.',
        'This discrete detection feeds upcoming bill alerts, cash forecasts, and missed-event alarms.'
      ]
    };
  }
};
