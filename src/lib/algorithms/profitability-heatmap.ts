import { minorToMajor } from '../currencyMinorUnits';
import { AlgorithmDefinition, AlgoResult } from './types';
import { lineAmount } from '../txFilters';
import { insightWords } from '../../locales/areas/insight-words';

export const PROFITABILITY_HEATMAP_ALGO: AlgorithmDefinition = {
  id: 'intelligence_5',
  get name() { return insightWords.t('profitabilityHeatmap.profitabilityMarginHeatmap'); },
  domain: 'operations',
  tags: ['Profitability', 'Margin', 'Projects', 'Cost Centers'],
  get description() { return insightWords.t('profitabilityHeatmap.analyzesOperatingMarginsAcrossProjects'); },
  inputs: [
    { key: 'minMarginThreshold', get label() { return insightWords.t('profitabilityHeatmap.warningMarginThreshold'); }, min: 0, max: 50, step: 1, defaultValue: 15 }
  ],
  compute: (ctx, inputs: { "minMarginThreshold": number; [key: string]: unknown }): AlgoResult => {
    const { transactions, accounts } = ctx;
    const warningThreshold = (inputs.minMarginThreshold ?? 15) / 100;

    const projectData: Record<string, { revenue: number, costs: number }> = {};
    let totalRevenue = 0;
    let totalCosts = 0;

    transactions.forEach(tx => {
       if (tx.status === 'void' || tx.status === 'pending') return;
       const projectId = tx.projectId || 'Unassigned';

       tx.lines.forEach(l => {
          const acc = accounts.find(a => a.id === l.accountId);
          if (acc) {
             const type = (acc.type || '').toLowerCase();
             const cat = (acc.category || '').toLowerCase();
             
             if (!projectData[projectId]) projectData[projectId] = { revenue: 0, costs: 0 };
             
             // PR-054: signed amounts. Revenue/income lines are credits (negative) -> negate; expenses/COGS are debits.
            const amt = lineAmount(l, tx, ctx.reportingCurrency);
             
             if (type === 'income' || type === 'revenue' || cat === 'revenue') {
                projectData[projectId].revenue += -amt;
                totalRevenue += -amt;
             } else if (type === 'expense' || type === 'cost_of_goods' || cat === 'cogs') {
                projectData[projectId].costs += amt;
                totalCosts += amt;
             }
          }
       });
    });

    if (totalRevenue === 0) {
      return {
        metrics: [{ label: insightWords.t('assetAmortizer.status'), value: insightWords.t('profitabilityHeatmap.noRevenueData') }],
        charts: [],
        insights: [insightWords.t('profitabilityHeatmap.profitabilityHeatmapRequiresRecordedRevenue')]
      };
    }

    const chartData: ({ Project: string; MarginPct: number; NetProfit: number })[] = [];
    let lossMakers = 0;
    let starProjects = 0;

    Object.entries(projectData).forEach(([proj, data]) => {
       if (data.revenue > 0 || data.costs > 0) {
          const net = data.revenue - data.costs;
          const margin = data.revenue > 0 ? (net / data.revenue) : -1;
          
          if (margin < warningThreshold) lossMakers++;
          if (margin > 0.4) starProjects++;

          chartData.push({
             Project: proj,
             MarginPct: Number.parseFloat((margin * 100).toFixed(1)),
             NetProfit: minorToMajor(net, ctx.reportingCurrency)
          });
       }
    });

    chartData.sort((a, b) => b.MarginPct - a.MarginPct);

    const overallMargin = totalRevenue > 0 ? (totalRevenue - totalCosts) / totalRevenue : 0;

    return {
      metrics: [
        { label: insightWords.t('profitabilityHeatmap.overallProfitMargin'), value: `${(overallMargin * 100).toFixed(1)}%`, color: overallMargin > warningThreshold ? 'green' : 'orange' },
        { label: insightWords.t('profitabilityHeatmap.highMarginProjects'), value: starProjects.toString(), color: 'green' },
        { label: insightWords.t('profitabilityHeatmap.riskProjects'), value: lossMakers.toString(), color: lossMakers > 0 ? 'red' : 'green' }
      ],
      charts: [
        {
          config: {
            xKey: 'Project',
            yKeys: [{ key: 'MarginPct', name: insightWords.t('profitabilityHeatmap.netMargin'), color: '#ec4899', type: 'bar' }]
          },
          data: chartData
        }
      ],
      insights: [
        insightWords.t('profitabilityHeatmap.overallEntityOperatingMargin', { overallMargin: (overallMargin * 100).toFixed(1) }),
        insightWords.t('profitabilityHeatmap.projectSOperatingBelowWarning', { lossMakers, minMarginThreshold: inputs.minMarginThreshold }),
        chartData.length > 0 ? insightWords.t('profitabilityHeatmap.mostProfitableSegmentMargin', { project: chartData[0].Project, marginPct: chartData[0].MarginPct }) : ''
      ]
    };
  }
};
