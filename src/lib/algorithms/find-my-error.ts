import { Transaction } from '../../types';
import { formatCurrency, getCurrencyDivisor } from '../../lib/moneyFormat';
import { AlgorithmDefinition } from './types';
import { shellWords } from '../../locales/areas/shell-words';

// The checks a bookkeeper does by hand on a difference: half of it, the same amount, a ninth of it
export function findMyError(transactions: readonly Transaction[], discrepancyCents: number, currency?: string) {
    const absDiscrepancy = Math.abs(discrepancyCents);
    const suspects = [];

    const exactAmountMap = new Map<number, Transaction[]>();

    transactions.forEach(t => {
        const amt = Math.abs(t.totalAmountCents);
        if (!exactAmountMap.has(amt)) exactAmountMap.set(amt, []);
        exactAmountMap.get(amt)!.push(t);
    });

    // 1. Transposition Error (Divisible by 9)
    // 540 vs 450 = 90 (divisible by 9)
    if (absDiscrepancy % 9 === 0) {
        // Find transactions where a transposition could equal the discrepancy
        // This is complex to reverse perfectly without checking all digits, 
        // but we flag the pattern immediately.
        suspects.push({
            diagnosis: shellWords.t('findMyError.digitTransposition'),
            description: shellWords.t('findMyError.errorPerfectlyDivisible9Mathematical', { amount: formatCurrency(absDiscrepancy, currency) }),
            matches: [] // Would need digit permuter to populate
        });
    }

    // 2. Posted to the wrong side (Debit vs Credit)
    // Results in an error exactly 2x the transaction amount
    if (absDiscrepancy % 2 === 0) {
        const half = absDiscrepancy / 2;
        const halfMatches = exactAmountMap.get(half) || [];
        if (halfMatches.length > 0) {
            suspects.push({
                diagnosis: shellWords.t('findMyError.signFlipDebitCreditSwapped'),
                description: shellWords.t('findMyError.foundEntrySExactlyHalf', { count: halfMatches.length, amount: formatCurrency(half, currency) }),
                matches: halfMatches
            });
        }
    }

    // 3. Omitted Leg / Missing Entry
    const exactMatches = exactAmountMap.get(absDiscrepancy) || [];
    if (exactMatches.length > 0) {
         suspects.push({
            diagnosis: shellWords.t('findMyError.omittedEntry'),
            description: shellWords.t('findMyError.foundEntrySMatchingExact', { count: exactMatches.length }),
            matches: exactMatches
        });
    }

    // 4. Slipped Decimal (x10 or /10)
    // If you enter $500.00 as $50.00, error is $450.00. 
    // Error = 9 * entered_amount (or Error = 0.9 * intended_amount)
    if (absDiscrepancy % 9 === 0) {
         const slippedCandidateAmt = absDiscrepancy / 9; // e.g. 450 / 9 = 50
         const slippedMatches = exactAmountMap.get(slippedCandidateAmt) || [];
         if (slippedMatches.length > 0) {
              suspects.push({
                  diagnosis: shellWords.t('findMyError.slippedDecimal'),
                  description: shellWords.t('findMyError.foundEntrySIfWas', { count: slippedMatches.length, amount: formatCurrency(slippedCandidateAmt, currency) }),
                  matches: slippedMatches
              });
         }
    }

    return suspects;
}

export const FIND_MY_ERROR_ALGO: AlgorithmDefinition = {
  id: 'find_my_error',
  domain: 'forensics',
  get name() { return shellWords.t('findMyError.trialBalanceForensicsFindMy'); },
  get description() { return shellWords.t('findMyError.encodes200YearOldAccounting'); },
  inputs: [
    { key: 'discrepancyAmount', get label() { return shellWords.t('findMyError.trialBalanceErrorCents'); }, min: 1, max: 1000, step: 1, defaultValue: 54 }
  ],
  compute: (ctx, inputs: { "discrepancyAmount": number; [key: string]: unknown }) => {
    const { transactions } = ctx;
    
    // whole units of the books' currency, held in its minor units (54 yen is 54, 54 dinars is 54,000)
    const errorAmt = (typeof inputs?.discrepancyAmount === 'number' ? inputs.discrepancyAmount : 54) * getCurrencyDivisor(ctx.reportingCurrency);
    
    const suspects = findMyError(transactions, errorAmt, ctx.reportingCurrency);
    const totalSuspects = suspects.reduce((sum, s) => sum + s.matches.length, 0);

    return {
      metrics: [
        { label: shellWords.t('findMyError.discrepancy'), value: `${formatCurrency(errorAmt, ctx.reportingCurrency)}`, color: 'text-red-400' },
        { label: shellWords.t('findMyError.diagnosesFound'), value: suspects.length },
        { label: shellWords.t('findMyError.suspectEntries'), value: totalSuspects }
      ],
      charts: [
         {
             data: suspects.filter(s => s.matches.length > 0).map(s => ({ name: s.diagnosis, count: s.matches.length })),
             config: {
                 xKey: 'name',
                 yKeys: [
                     { key: 'count', color: '#ef4444', name: shellWords.t('findMyError.matchedSuspects'), type: 'bar' }
                 ]
             }
         }
      ],
      insights: [
        shellWords.t('findMyError.lookedAt', { amount: formatCurrency(errorAmt, ctx.reportingCurrency), count: transactions.length }),
        ...suspects.map(s => `${s.diagnosis}: ${s.description}`),
        ...(suspects.length === 0 ? [shellWords.t('findMyError.nothingFits')] : [])
      ]
    };
  }
};
