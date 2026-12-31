import { AlgorithmDefinition, AlgoResult } from './types';
import { formatCurrency } from '../../lib/moneyFormat';
import { minorToMajor } from '../currencyMinorUnits';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { resultKind } from '../../areas/reports/domain/resultKind';
import { percentOf } from '../percentBar';
import { insightWords } from '../../locales/areas/insight-words';
import { partyOfEntries } from '../../areas/reports/domain/partyOfEntry';

export const PARETO_ANALYSIS_ALGO: AlgorithmDefinition = {
  id: 'intelligence_pareto',
  get name() { return insightWords.t('paretoAnalysis.pareto8020Concentration'); },
  domain: 'finance',
  tags: ['Concentration', 'Risk', 'Vendors', 'Revenue'],
  get description() { return insightWords.t('paretoAnalysis.appliesParetoPrincipleDetermineIf'); },
  inputs: [
    {
      key: 'analyzeRevenue',
      get label() { return insightWords.t('paretoAnalysis.analyzeRevenue1Expenses0'); },
      min: 0,
      max: 1,
      step: 1,
      defaultValue: 0
    }
  ],
  compute: (ctx, inputs: { "analyzeRevenue": number; [key: string]: unknown }): AlgoResult => {
    const { transactions, accounts } = ctx;
    const isRevenue = inputs['analyzeRevenue'] === 1;
    
    // 1. Group by entity (Payee / Description)
    const entityVolume: Record<string, number> = {};
    let totalVolume = 0;
    const byId = new Map(accounts.map(a => [a.id, a]));
    
    const partyOf = partyOfEntries(isRevenue ? 'customer' : 'vendor', ctx.entities, transactions);
    transactions.forEach(tx => {
      if (!isPostable(tx)) return;

      // signed, in the books' currency: a credit note, a refund or a reversal takes away from its customer or supplier
      const volume = tx.lines.reduce((sum, l) => {
        const kind = resultKind(l, byId.get(l.accountId));
        if (kind !== (isRevenue ? 'income' : 'cost')) return sum;
        const amount = lineAmount(l, tx, ctx.reportingCurrency);
        return isRevenue ? sum - amount : sum + amount;
      }, 0);
      if (volume === 0) return;

      const name = partyOf(tx) || 'Unknown';
      if (!name || name.toLowerCase() === 'unknown') return;
      entityVolume[name] = (entityVolume[name] || 0) + volume;
    });
    for (const [name, volume] of Object.entries(entityVolume)) {
      if (volume <= 0) delete entityVolume[name]; else totalVolume += volume;
    }

    // Sort entities by volume (descending)
    const sortedEntities = Object.keys(entityVolume).sort((a, b) => entityVolume[b] - entityVolume[a]);
    
    if (sortedEntities.length === 0 || totalVolume === 0) {
      return {
        metrics: [{ label: insightWords.t('assetAmortizer.status'), value: insightWords.t('cashRunway.noData') }],
        charts: [],
        insights: [insightWords.t('paretoAnalysis.noRelevantTransactionsFoundSelected')]
      };
    }
    
    // Calculate Pareto curve
    let cumulativeVolume = 0;
    const target80 = totalVolume * 0.8;
    let entitiesTo80 = 0;
    
    const chartData = [];
    
    for (let i = 0; i < sortedEntities.length; i++) {
      const entity = sortedEntities[i];
      const volume = entityVolume[entity];
      cumulativeVolume += volume;
      
      const cumulativePct = totalVolume > 0 ? percentOf(cumulativeVolume, totalVolume) : 0;
      
      if (cumulativeVolume <= target80 || entitiesTo80 === 0) { // Catch the one that crosses the line
         if (cumulativeVolume >= target80 && entitiesTo80 === 0) {
             entitiesTo80 = i + 1;
         } else if (cumulativeVolume < target80) {
             entitiesTo80 = i + 1;
         }
      }
      
      // Keep chart clean, top 20 or until 90%
      if (i < 20 || cumulativePct < 90) {
        chartData.push({
          Entity: entity.substring(0, 15),
          Volume: minorToMajor(volume, ctx.reportingCurrency),
          'Cumulative (%)': Number.parseFloat(cumulativePct.toFixed(1))
        });
      }
    }
    
    // Prevent zero if target crossed on first item
    if (entitiesTo80 === 0 && sortedEntities.length > 0) entitiesTo80 = 1;
    
    const concentrationPct = sortedEntities.length > 0 ? (entitiesTo80 / sortedEntities.length) * 100 : 0;
    
    const insights = [];
    insights.push(insightWords.t('paretoAnalysis.analyzedUniqueEntitiesGenerating', { count: sortedEntities.length, amount: formatCurrency(totalVolume, ctx.reportingCurrency) }));
    
    if (concentrationPct <= 20) {
      insights.push(insightWords.t('paretoAnalysis.highConcentrationRisk80Volume', { entitiesTo80, concentrationPct: concentrationPct.toFixed(1) }));
    } else {
      insights.push(insightWords.t('paretoAnalysis.volumeWellDistributedTakesEntities', { entitiesTo80, concentrationPct: concentrationPct.toFixed(1) }));
    }

    return {
      metrics: [
        { label: insightWords.t('paretoAnalysis.totalEntities'), value: sortedEntities.length },
        { label: insightWords.t('paretoAnalysis.entities80'), value: entitiesTo80, color: concentrationPct <= 20 ? 'text-rose-500' : 'text-slate-500' },
        { label: insightWords.t('paretoAnalysis.concentration'), value: `${concentrationPct.toFixed(1)}%`, color: concentrationPct <= 20 ? 'text-rose-500' : 'text-slate-500' }
      ],
      charts: [
        {
          config: {
            xKey: 'Entity',
            yKeys: [
              { key: 'Volume', name: insightWords.t('paretoAnalysis.volume'), color: '#94a3b8', type: 'bar' },
              { key: 'Cumulative (%)', name: insightWords.t('paretoAnalysis.cumulative'), color: '#6366f1', type: 'line' }
            ]
          },
          data: chartData
        }
      ],
      insights
    };
  }
};

