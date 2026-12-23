import { minorToMajor } from '../currencyMinorUnits';
import type { ChartAccount } from '../../types';
import { formatCurrency, getCurrencyDivisor } from '../../lib/moneyFormat';
import { AlgorithmDefinition, AlgoResult } from './types';
import { isPostable, lineAmount } from '../txFilters';
import { insightWords } from '../../locales/areas/insight-words';

export const assetAmortizer: AlgorithmDefinition = {
  id: '3',
  get name() { return insightWords.t('assetAmortizer.fixedAssetAmortizerMacrsDdb'); },
  domain: 'finance',
  tags: ['Amortization', 'Depreciation', 'Capital', 'Tax Shield'],
  get description() { return insightWords.t('assetAmortizer.compoundTemporalTrackingCapitalDegradation'); },
  inputs: [
    { key: 'life', get label() { return insightWords.t('assetAmortizer.assetLifespanYears'); }, min: 3, max: 30, step: 1, defaultValue: 5 },
    { key: 'salvageValuePct', get label() { return insightWords.t('assetAmortizer.salvageValue'); }, min: 0, max: 50, step: 5, defaultValue: 10 },
    { key: 'taxRate', get label() { return insightWords.t('assetAmortizer.corporateTaxRate'); }, min: 0, max: 50, step: 5, defaultValue: 25 },
    { 
      kind: 'select', 
      key: 'convention', 
      get label() { return insightWords.t('assetAmortizer.depreciationConvention'); }, 
      options: [
        { value: 'half-year', get label() { return insightWords.t('assetAmortizer.halfYearConventionMacrsStandard'); } },
        { value: 'full-year', get label() { return insightWords.t('assetAmortizer.fullYearConvention'); } }
      ], 
      defaultValue: 'half-year' 
    }
  ],
  compute: (ctx, inputs: { "life": number; "salvageValuePct": number; "taxRate": number; "convention": string; [key: string]: unknown }): AlgoResult => {
    const { transactions: txs, accounts, accounting } = ctx;
    
    // Strict isolation of Fixed / Capital Assets (excluding liquid cash, AR, and inventory)
    const isFixedAssetAccount = (a: ChartAccount) => {
      if (!accounting.isAsset(a.id)) return false;
      const cat = (a.category || '').toLowerCase();
      const sub = (a.subtype || (a as ChartAccount & { subType?: string }).subType || '').toLowerCase();
      const name = (a.name || '').toLowerCase();
      const role = (a.role || '').toLowerCase();
      
      // Explicitly reject liquid/current assets
      if (role === 'cash' || cat.includes('cash') || cat.includes('bank') || cat.includes('receivable') || sub.includes('cash') || sub.includes('bank') || sub.includes('receivable') || cat.includes('inventory')) {
        return false;
      }
      
      return (
        cat === 'fixed assets' ||
        cat.includes('fixed') ||
        cat.includes('property') ||
        cat.includes('equipment') ||
        sub.includes('fixed') ||
        name.includes('equipment') ||
        name.includes('machinery') ||
        name.includes('vehicle') ||
        name.includes('hardware') ||
        name.includes('building') ||
        name.includes('leasehold')
      );
    };

    const caAccts = accounts.filter(isFixedAssetAccount).map(a => a.id);
    let assetBaseCents = 0;
    
    txs.forEach(t => {
      if (!isPostable(t)) return;
      t.lines?.forEach(l => { 
        if (caAccts.includes(l.accountId) && l.amountCents > 0) {
          assetBaseCents += lineAmount(l, t, ctx.reportingCurrency);
        }
      });
    });
    
    // If no dedicated fixed asset debits found, check if fixed assets have balance in accounts
    if (assetBaseCents === 0 && caAccts.length > 0) {
      accounts.forEach(a => {
        if (caAccts.includes(a.id) && (a.balanceCents || 0) > 0) {
          assetBaseCents += a.balanceCents;
        }
      });
    }

    // Explicit classification required - fail safe if no fixed asset base is identified (#95)
    if (assetBaseCents === 0) {
      return {
        metrics: [
          { label: insightWords.t('assetAmortizer.identifiedCapitalBase'), value: formatCurrency(0, ctx.reportingCurrency), color: 'gray' },
          { label: insightWords.t('assetAmortizer.status'), value: 'Insufficient Data', color: 'amber' }
        ],
        charts: [],
        insights: [
          'No fixed or depreciable asset accounts (equipment, machinery, vehicles, buildings, leasehold) identified in the ledger.',
          'Please configure fixed asset accounts in the Chart of Accounts or record asset additions to model depreciation schedules.'
        ]
      };
    }

    const assetBase = minorToMajor(assetBaseCents, ctx.reportingCurrency);
    
    const life = Math.max(1, inputs.life ?? 5);
    const salvageValuePct = (inputs.salvageValuePct ?? 10) / 100;
    const taxRate = (inputs.taxRate ?? 25) / 100;
    const convention = inputs['convention'] || 'half-year';
    
    const salvageValue = assetBase * salvageValuePct;
    const depreciableBase = assetBase - salvageValue;
    
    const straightLineYearly = depreciableBase / life;
    const ddbRate = 2 / life;

    const data= [];
    
    let slRemaining = assetBase;
    let ddbRemaining = assetBase;
    const totalPeriods = convention === 'half-year' ? life + 1 : life;

    for (let i = 1; i <= totalPeriods; i++) {
       const isFirstYear = i === 1;
       const isFinalYear = i === totalPeriods;
       const periodFactor = (convention === 'half-year' && (isFirstYear || isFinalYear)) ? 0.5 : 1.0;

       // Straight Line
       const slExpense = isFinalYear && convention === 'half-year'
         ? Math.min(slRemaining - salvageValue, straightLineYearly * 0.5)
         : Math.min(slRemaining - salvageValue, straightLineYearly * periodFactor);
       
       slRemaining = Math.max(salvageValue, slRemaining - slExpense);
       
       // DDB
       let ddbExpense = ddbRemaining * ddbRate * periodFactor;
       
       if (isFinalYear || (ddbRemaining - ddbExpense) < salvageValue) {
         ddbExpense = Math.max(0, ddbRemaining - salvageValue);
       }
       
       ddbRemaining = Math.max(salvageValue, ddbRemaining - ddbExpense);

       data.push({ 
         year: convention === 'half-year' && (isFirstYear || isFinalYear) ? insightWords.t('assetAmortizer.yrHalf', { i }) : insightWords.t('assetAmortizer.yr', { i }), 
         'SL Book Value': Math.max(0, slRemaining),
         'DDB Book Value': Math.max(0, ddbRemaining),
         'SL Exp': slExpense,
         'DDB Exp': ddbExpense
       });
    }

    const earlyYearAdvantage = data[0]['DDB Exp'] - data[0]['SL Exp'];
    const taxShieldAdvantage = earlyYearAdvantage * taxRate;

    return {
      metrics: [
        { label: insightWords.t('assetAmortizer.identifiedCapitalBase'), value: `${formatCurrency(assetBase * getCurrencyDivisor(ctx.reportingCurrency), ctx.reportingCurrency)}`, color: 'blue' },
        { label: insightWords.t('assetAmortizer.salvageValue2'), value: `${formatCurrency(salvageValue * getCurrencyDivisor(ctx.reportingCurrency), ctx.reportingCurrency)}` },
        { label: insightWords.t('assetAmortizer.yr1TaxShieldAdv'), value: `+${formatCurrency(taxShieldAdvantage * getCurrencyDivisor(ctx.reportingCurrency), ctx.reportingCurrency)}`, color: taxShieldAdvantage > 0 ? 'green' : 'gray' }
      ],
      charts: [
        { 
          config: { 
            xKey: 'year', 
            yKeys: [
              { key: 'SL Book Value', color: '#6366f1', name: insightWords.t('assetAmortizer.straightLineBv'), type: 'line' },
              { key: 'DDB Book Value', color: '#10b981', name: insightWords.t('assetAmortizer.doubleDecliningBv'), type: 'line' }
            ] 
          },
          data 
        },
        { 
          config: { 
            xKey: 'year', 
            yKeys: [
              { key: 'SL Exp', color: '#a5b4fc', name: insightWords.t('assetAmortizer.slExpense'), type: 'bar' },
              { key: 'DDB Exp', color: '#6ee7b7', name: insightWords.t('assetAmortizer.ddbExpense'), type: 'bar' }
            ] 
          },
          data 
        }
      ],
      insights: [
        `Isolated ${formatCurrency(assetBaseCents, ctx.reportingCurrency)} in gross fixed assets from the ledger.`,
        `Employing a Double-Declining Balance (DDB) method front-loads depreciation, creating an additional ${formatCurrency(earlyYearAdvantage * getCurrencyDivisor(ctx.reportingCurrency), ctx.reportingCurrency)} in Year 1 expenses.`,
        `At a ${inputs.taxRate}% corporate tax rate, DDB provides a Year 1 cash flow (tax shield) advantage of ${formatCurrency(taxShieldAdvantage * getCurrencyDivisor(ctx.reportingCurrency), ctx.reportingCurrency)} over Straight-Line.`
      ]
    };
  }
};
