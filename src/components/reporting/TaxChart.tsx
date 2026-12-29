/**
 * D-38: one tax figure drawn on the shared chart frame (bars, line or table, with the frame's own table view
 * and selection). Used by the tax return (VAT to pay by month), Sales tax by place (by state) and Vendor
 * withholding (by month).
 */
import ChartFrame, { type ChartSeries } from '../charts/ChartFrame';
import FinancialSeriesPlot from '../charts/FinancialSeriesPlot';
import type { TaxChartRow } from '../../areas/tax/domain/taxCharts';
import { chartColors } from '../../lib/chartPalette';

interface TaxChartProps {
  chartId: string;
  title: string;
  rows: TaxChartRow[];
  /** the row field drawn and its name */
  series: Omit<ChartSeries, 'color'>;
  /** money owed or paid out is drawn in the expense colour, money collected in the revenue colour */
  tone: 'owed' | 'collected';
  currency: string;
}

export default function TaxChart({ chartId, title, rows, series, tone, currency }: TaxChartProps) {
  if (!rows.length) return null;
  const list: ChartSeries[] = [{ ...series, color: tone === 'owed' ? chartColors.expense : chartColors.revenue }];
  return (
    <div data-testid={chartId}>
      <ChartFrame chartId={chartId} title={title} rows={rows} series={list} currency={currency}>
        {controls => <FinancialSeriesPlot {...controls} series={list} currency={currency} />}
      </ChartFrame>
    </div>
  );
}
