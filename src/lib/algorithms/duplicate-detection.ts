import { AlgorithmDefinition, AlgoResult } from './types';
import { formatCurrency, getCurrencyDivisor } from '../../lib/moneyFormat';
import { Transaction } from '../../types';
import { parseLocalDate } from '../calendarDate';
import { takenBackEntries } from '../../areas/reports/domain/partyOfEntry';
import { baseAbsoluteTotal } from '../txFilters';
import { shellWords } from '../../locales/areas/shell-words';

/** Whether two entries move an account the same way. An invoice and its payment have one amount and much the same words, and are no duplicates. */
function postsAlike(a: Transaction, b: Transaction): boolean {
  const moves = (tx: Transaction) => (tx.lines || []).map(l => `${l.accountId}|${Math.sign(l.amountCents)}`);
  const first = new Set(moves(a)), second = moves(b);
  return !first.size || !second.length || second.some(move => first.has(move));
}

export const DUPLICATE_DETECTION_ALGO: AlgorithmDefinition = {
  id: 'forensics_duplicates',
  get name() { return shellWords.t('duplicateDetection.duplicatePaymentDetector'); },
  domain: 'forensics',
  tags: ['Audit', 'Reconciliation', 'AP', 'Risk'],
  get description() { return shellWords.t('duplicateDetection.scansLedgerExactNearExact'); },
  inputs: [
    {
      key: 'timeWindowDays',
      get label() { return shellWords.t('duplicateDetection.proximityWindowDays'); },
      min: 0,
      max: 30,
      step: 1,
      defaultValue: 3
    }
  ],
  compute: (ctx, inputs: { "timeWindowDays": number; [key: string]: unknown }): AlgoResult => {
    const { transactions } = ctx;
    const timeWindowDays = inputs['timeWindowDays'] ?? 3;
    const windowMs = timeWindowDays * 24 * 60 * 60 * 1000;
    
    // each entry's size in the books' currency, worked out once
    const totals = new Map<Transaction, number>(transactions.map(t => [t, baseAbsoluteTotal(t, ctx.reportingCurrency)]));
    const totalOf = (t: Transaction) => totals.get(t) ?? 0;

    // 1. Group by exact amount to limit search space
    const amountGroups: Record<number, Transaction[]> = {};
    
    const takenBack = takenBackEntries(transactions), unit = getCurrencyDivisor(ctx.reportingCurrency);
    transactions.forEach(tx => {
      // under five units of the books' currency two alike mean nothing (small fees); one taken back is no longer there twice
      if (totalOf(tx) < 5 * unit || takenBack.has(tx.id)) return;
      
      const amt = totalOf(tx);
      if (!amountGroups[amt]) amountGroups[amt] = [];
      amountGroups[amt].push(tx);
    });
    
    // 2. Scan within groups for proximity and description similarity
    const exactDuplicates: Array<[Transaction, Transaction]> = [];
    const suspectedDuplicates: Array<[Transaction, Transaction]> = [];
    let totalRiskAmount = 0;
    
    Object.values(amountGroups).forEach(group => {
      if (group.length < 2) return;
      
      // Sort by date to make temporal proximity check easier
      // (each date parsed once: parsing in the comparator and the pair loop made a year of entries take seconds)
      const times = new Map(group.map(t => [t, parseLocalDate(t.date).getTime()]));
      const timeOf = (t: Transaction) => times.get(t) ?? 0;
      group.sort((a, b) => timeOf(a) - timeOf(b));
      
      for (let i = 0; i < group.length - 1; i++) {
        for (let j = i + 1; j < group.length; j++) {
          const t1 = group[i];
          const t2 = group[j];
          
          const t1Date = timeOf(t1);
          const t2Date = timeOf(t2);
          
          // Since it's sorted, if time difference is > window, break inner loop
          if (t2Date - t1Date > windowMs) break;
          
          if (!postsAlike(t1, t2)) continue;

          const desc1 = (t1.description || '').toLowerCase();
          const desc2 = (t2.description || '').toLowerCase();
          
          if (desc1 === desc2) {
            exactDuplicates.push([t1, t2]);
            totalRiskAmount += totalOf(t1);
          } else {
            // Very basic fuzzy check: One contains the other, or high word overlap
            const words1 = new Set(desc1.split(/[\s-]+/));
            const words2 = new Set(desc2.split(/[\s-]+/));
            
            const intersection = new Set([...words1].filter(x => words2.has(x)));
            if (intersection.size >= Math.min(words1.size, words2.size) * 0.5) {
              suspectedDuplicates.push([t1, t2]);
              totalRiskAmount += totalOf(t1);
            }
          }
        }
      }
    });
    
    const insights = [];
    if (exactDuplicates.length === 0 && suspectedDuplicates.length === 0) {
      insights.push('No suspicious duplicate transactions detected within the specified parameters.');
    } else {
      if (exactDuplicates.length > 0) {
        insights.push(`Found ${exactDuplicates.length} EXACT duplicates (same amount, identical description, within ${timeWindowDays} days).`);
      }
      if (suspectedDuplicates.length > 0) {
        insights.push(`Found ${suspectedDuplicates.length} SUSPECTED duplicates (same amount, similar description, within ${timeWindowDays} days).`);
      }
      
      insights.push(`Total potential capital at risk from double-payments: ${formatCurrency(totalRiskAmount, ctx.reportingCurrency)}`);
    }

    // Prepare chart data (Distribution of duplicate sizes)
    // the steps are whole units of the books' own currency, and said in it
    const steps = [50, 500, 5_000].map(step => step * unit), said = steps.map(step => formatCurrency(step, ctx.reportingCurrency));
    const counts = [0, 0, 0, 0];
    for (const [t1] of [...exactDuplicates, ...suspectedDuplicates]) counts[steps.filter(step => totalOf(t1) >= step).length] += 1;
    const chartData = [`< ${said[0]}`, `${said[0]} – ${said[1]}`, `${said[1]} – ${said[2]}`, `≥ ${said[2]}`].map((Range, i) => ({ Range, Count: counts[i] }));

    const rows = [
      ...exactDuplicates.map(([t1, t2]) => ({
        id: `${t1.id}_${t2.id}`,
        type: 'Exact',
        date1: t1.date,
        date2: t2.date,
        amount: `${formatCurrency(totalOf(t1), ctx.reportingCurrency)}`,
        description1: t1.description,
        description2: t2.description,
        sourceIds: [t1.id, t2.id]
      })),
      ...suspectedDuplicates.map(([t1, t2]) => ({
        id: `${t1.id}_${t2.id}`,
        type: 'Suspected',
        date1: t1.date,
        date2: t2.date,
        amount: `${formatCurrency(totalOf(t1), ctx.reportingCurrency)}`,
        description1: t1.description,
        description2: t2.description,
        sourceIds: [t1.id, t2.id]
      }))
    ];

    const sourceTransactionIds = Array.from(
      new Set([...exactDuplicates, ...suspectedDuplicates].flatMap(([t1, t2]) => [t1.id, t2.id]))
    );

    return {
      metrics: [
        { label: shellWords.t('duplicateDetection.exactDuplicates'), value: exactDuplicates.length, color: exactDuplicates.length > 0 ? 'text-rose-500' : 'text-slate-500' },
        { label: shellWords.t('duplicateDetection.suspected'), value: suspectedDuplicates.length, color: suspectedDuplicates.length > 0 ? 'text-amber-500' : 'text-slate-500' },
        { label: shellWords.t('duplicateDetection.capitalRisk'), value: `${formatCurrency(totalRiskAmount, ctx.reportingCurrency)}`, color: totalRiskAmount > 0 ? 'text-rose-500' : 'text-slate-500' }
      ],
      charts: [
        {
          config: {
            xKey: 'Range',
            yKeys: [
              { key: 'Count', name: shellWords.t('duplicateDetection.duplicateCount'), color: '#f43f5e', type: 'bar' }
            ]
          },
          data: chartData
        }
      ],
      insights,
      rows,
      sourceTransactionIds
    };
  }
};
