import { minorToMajor } from '../currencyMinorUnits';
import { AlgorithmDefinition, AlgoResult } from './types';
import { formatCurrency } from '../../lib/moneyFormat';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { insightWords } from '../../locales/areas/insight-words';

export const CURRENCY_EXPOSURE_ALGO: AlgorithmDefinition = {
  id: 'treasury_1',
  get name() { return insightWords.t('currencyExposure.foreignExchangeFxExposure'); },
  domain: 'treasury',
  tags: ['FX', 'Currency', 'Risk', 'Treasury'],
  get description() { return insightWords.t('currencyExposure.calculatesNetExposureForeignCurrencies'); },
  inputs: [
    { key: 'shockPct', get label() { return insightWords.t('currencyExposure.simulatedFxShock'); }, min: 1, max: 25, step: 1, defaultValue: 10 }
  ],
  compute: (ctx, inputs: { "shockPct": number; [key: string]: unknown }): AlgoResult => {
    const { transactions, accounting } = ctx;
    const shockPct = (inputs.shockPct ?? 10) / 100;
    
    const fxNetBalances: Record<string, number> = {};
    const sourceTransactionIds = new Set<string>();

    transactions.forEach(tx => {
       if (!isPostable(tx)) return;

       const rate = tx.exchangeRate && tx.exchangeRate > 0 && tx.exchangeRate !== 1 ? tx.exchangeRate : 1;
       const currencyCode = tx.currency || (rate !== 1 ? 'FX' : ctx.reportingCurrency);
       
       if (rate !== 1 || (currencyCode !== ctx.reportingCurrency && currencyCode !== 'FX')) {
          sourceTransactionIds.add(tx.id);
          tx.lines.forEach(line => {
             // Focus on monetary balance sheet items (assets & liabilities) or net lines
             const baseAmt = lineAmount(line, tx, ctx.reportingCurrency);
             
             if (!fxNetBalances[currencyCode]) fxNetBalances[currencyCode] = 0;
             // If account type is known: assets increase exposure with debits, liabilities with credits
             if (accounting.isLiability(line.accountId) || accounting.isEquity(line.accountId)) {
               fxNetBalances[currencyCode] -= baseAmt;
             } else {
               fxNetBalances[currencyCode] += baseAmt;
             }
          });
       }
    });

    // Net exposure per foreign currency
    let totalBaseExposure = 0;
    const currencyExposureData: { currency: string; exposure: number; netBaseAmount: number }[] = [];

    Object.entries(fxNetBalances).forEach(([curr, netCents]) => {
      const absExp = Math.abs(netCents);
      totalBaseExposure += absExp;
      currencyExposureData.push({
        currency: curr,
        exposure: minorToMajor(absExp, ctx.reportingCurrency),
        netBaseAmount: minorToMajor(netCents, ctx.reportingCurrency)
      });
    });

    if (totalBaseExposure === 0) {
      return {
        metrics: [{ label: insightWords.t('currencyExposure.fxExposure'), value: formatCurrency(0, ctx.reportingCurrency) }],
        charts: [],
        insights: ['No foreign currency transactions detected. Entity operates purely in base currency with 0% FX risk.']
      };
    }

    const shockImpact = totalBaseExposure * shockPct;

    return {
      metrics: [
        { label: insightWords.t('currencyExposure.totalFxExposure'), value: `${formatCurrency(totalBaseExposure, ctx.reportingCurrency)}`, color: 'orange' },
        { label: insightWords.t('currencyExposure.potentialShockLoss'), value: `-${formatCurrency(shockImpact, ctx.reportingCurrency)}`, color: 'red' }
      ],
      charts: [
        {
          config: {
             xKey: 'currency',
             yKeys: [{ key: 'exposure', name: insightWords.t('currencyExposure.exposureBase'), color: '#f59e0b', type: 'bar' }]
          },
          data: currencyExposureData
        }
      ],
      insights: [
        `Entity has ${formatCurrency(totalBaseExposure, ctx.reportingCurrency)} net exposed to non-base currencies across ${currencyExposureData.length} foreign currencies.`,
        `A ${inputs.shockPct}% adverse move in FX rates would result in a ${formatCurrency(shockImpact, ctx.reportingCurrency)} realized shock loss.`,
        `Consider implementing forward contracts or natural hedging to mitigate currency concentration.`
      ],
      sourceTransactionIds: Array.from(sourceTransactionIds)
    };
  }
};
