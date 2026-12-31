import React from 'react';
import { ResponsiveContainer, Tooltip, PieChart, Pie, Cell } from 'recharts';
import type { ChartsData } from '../../lib/chartsData';
import { formatCurrency } from '../../lib/utils';
import ChartFrame, { ChartTooltip } from './ChartFrame';
import FinancialSeriesPlot from './FinancialSeriesPlot';
import { chartColor, chartColors } from '../../lib/chartPalette';
import { chartsWords } from '../../locales/areas/charts';
import { useArea } from '../../locales/useArea';
export default function FinancialChartPanels({ data, currency, selectionRange, onRangeChange, onRangeReset, emptyPeriod }: { data: ChartsData; currency?: string; selectionRange?: [number, number]; onRangeChange?: (range: [number, number]) => void; onRangeReset?: () => void; emptyPeriod?: boolean }) {
  const t = useArea(chartsWords);
  const months = (emptyPeriod ? [] : data.months).map(row => ({ id: row.month, label: row.month, revenue: row.revenueCents, expense: row.expenseCents }));
  const mix = [{ key: 'revenue', name: t('financialChartPanels.revenue'), color: chartColors.revenue }, { key: 'expense', name: t('financialChartPanels.expense'), color: chartColors.expense }];
  const burn = [{ key: 'expense', name: t('financialChartPanels.monthlyBurn'), color: chartColors.expense }];
  return <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
    <ChartFrame chartId="financial-monthly-mix" title={t('financialChartPanels.monthlyProfitabilityMix')} rows={months} time selectionRange={selectionRange ?? (onRangeChange ? null : undefined)} onRangeChange={onRangeChange} onRangeReset={onRangeReset} currency={currency} series={mix}>{controls => <FinancialSeriesPlot {...controls} series={mix} currency={currency} />}</ChartFrame>
    <ChartFrame chartId="financial-expense-burn" defaultKind="area" title={t('financialChartPanels.operatingExpenseBurnRate')} rows={months} time selectionRange={selectionRange ?? (onRangeChange ? null : undefined)} onRangeChange={onRangeChange} onRangeReset={onRangeReset} currency={currency} series={burn}>{controls => <FinancialSeriesPlot {...controls} series={burn} currency={currency} />}</ChartFrame>
    {[{ title: t('financialChartPanels.cashBalanceAllocation'), rows: data.cash.map(row => ({ id: row.id, label: row.name, cents: row.cents })) }, { title: t('financialChartPanels.expenseCategoryMix'), rows: data.expenses.map(row => ({ id: row.name, label: row.name, cents: row.cents })) }].map(chart => <ChartFrame key={chart.title} title={chart.title} rows={chart.rows} categories currency={currency} series={[{ key: 'cents', name: t('financialChartPanels.amount') }]}>{({ rows }) => <ResponsiveContainer width="100%" height="100%"><PieChart><Pie data={rows} dataKey="cents" nameKey="label" innerRadius={50} outerRadius={80}>{rows.map(row => <Cell key={row.id} aria-label={`${row.label}: ${formatCurrency(Number(row.cents), currency)}`} fill={chartColor(chart.rows.findIndex(original => original.id === row.id))} />)}</Pie><Tooltip content={<ChartTooltip currency={currency} series={[{ key: 'cents', name: t('financialChartPanels.amount') }]} shareTotal={chart.rows.reduce((sum, row) => sum + row.cents, 0)} />} /></PieChart></ResponsiveContainer>}</ChartFrame>)}
  </div>;
}
