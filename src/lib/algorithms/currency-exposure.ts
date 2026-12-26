import { minorToMajor } from '../currencyMinorUnits';
import { AlgorithmDefinition, AlgoResult } from './types';
import { formatCurrency } from '../../lib/moneyFormat';
import { insightWords } from '../../locales/areas/insight-words';
import { foreignPositions } from '../../areas/reports/domain/bookRatios';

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
    const shockPct = (inputs.shockPct ?? 10) / 100;
    const positions = foreignPositions({ accounts: ctx.accounts, entries: ctx.entriesToDate ?? ctx.transactions, invoices: ctx.entities?.invoices, bills: ctx.entities?.bills, mappings: ctx.entities?.accountMappings }, ctx.reportingCurrency, ctx.asOfDate);
    const totalBaseExposure = positions.reduce((sum, p) => sum + Math.abs(p.netBaseCents), 0);
    const currencyExposureData = positions.map(p => ({
      currency: p.currency,
      exposure: minorToMajor(Math.abs(p.netBaseCents), ctx.reportingCurrency),
      netBaseAmount: minorToMajor(p.netBaseCents, ctx.reportingCurrency),
    }));

    if (totalBaseExposure === 0) {
      return {
        metrics: [{ label: insightWords.t('currencyExposure.fxExposure'), value: formatCurrency(0, ctx.reportingCurrency) }],
        charts: [],
        insights: [insightWords.t('currencyExposure.noForeignCurrencyTransactionsDetected')]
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
        insightWords.t('currencyExposure.entityHasNetExposedNon', { amount: formatCurrency(totalBaseExposure, ctx.reportingCurrency), count: currencyExposureData.length }),
        insightWords.t('currencyExposure.adverseMoveFxRatesWould', { shockPct: inputs.shockPct, amount: formatCurrency(shockImpact, ctx.reportingCurrency) }),
        insightWords.t('currencyExposure.considerImplementingForwardContractsNatural')
      ]
    };
  }
};
