import { AlgorithmDefinition, AlgoResult } from './types';
import { formatCurrency } from '../../lib/moneyFormat';
import { convertMinorUnits, minorToMajor } from '../currencyMinorUnits';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { percentOf } from '../percentBar';
import { insightWords } from '../../locales/areas/insight-words';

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
    
    transactions.forEach(tx => {
      if (!isPostable(tx)) return;

      // Classify based on account types/categories
      const isMatchingTx = tx.lines.some(l => {
        const acc = accounts.find(a => a.id === l.accountId);
        if (!acc) return false;
        const catLower = (acc.category || '').toLowerCase();
        const typeLower = (acc.type || '').toLowerCase();
        if (isRevenue) {
          return typeLower === 'income' || typeLower === 'revenue' || catLower === 'revenue' || catLower === 'sales';
        } else {
          return typeLower === 'expense' || typeLower === 'cost_of_goods' || catLower === 'cogs' || catLower === 'expense' || catLower === 'direct costs' || catLower === 'operations';
        }
      });

      if (!isMatchingTx) return;

      const rate = tx.exchangeRate || 1;
      const relevantCents = tx.lines.filter(l => {
        const acc = accounts.find(a => a.id === l.accountId);
        if (!acc) return false;
        const catLower = (acc.category || '').toLowerCase();
        const typeLower = (acc.type || '').toLowerCase();
        if (isRevenue) {
          return typeLower === 'income' || typeLower === 'revenue' || catLower === 'revenue' || catLower === 'sales';
        } else {
          return typeLower === 'expense' || typeLower === 'cost_of_goods' || catLower === 'cogs' || catLower === 'expense' || catLower === 'direct costs';
        }
      }).reduce((sum, l) => sum + Math.abs(lineAmount(l, tx, ctx.reportingCurrency)), 0) || Math.abs(convertMinorUnits(tx.totalAmountCents || 0, tx.exchangeRate || 1, tx.currency, ctx.reportingCurrency));

      const absAmount = Math.round(relevantCents * rate);
      if (absAmount === 0) return;
      
      const name = (tx.payee || tx.description || 'Unknown').trim();
      if (!name || name.toLowerCase() === 'unknown') return;
      
      if (!entityVolume[name]) entityVolume[name] = 0;
      entityVolume[name] += absAmount;
      totalVolume += absAmount;
    });
    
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

