import React, { useMemo, useState } from 'react';
import ExpandableSection from '../ui/ExpandableSection';
import type { ChartAccount, Transaction } from '../../types';
import { useStatementColumns } from '../../hooks/useStatementColumns';
import { plTrendAnchor, plTrendPeriods, plTrendRows, plTrendSelection } from '../../lib/plTrend';
import { chartColors } from '../../lib/chartPalette';
import ChartFrame, { type ChartSeries } from '../charts/ChartFrame';
import FinancialSeriesPlot from '../charts/FinancialSeriesPlot';
import { fill, useReportText } from '../reporting/useReportText';
import { formatDate } from '../../lib/utils';

interface ProfitAndLossTrendProps {
  accounts: ChartAccount[];
  transactions: Transaction[];
  endDate: string;
  currency?: string;
  /** the brush sets the report's dates (the first brushed month's start to the last one's end) */
  onPeriodChange: (range: { start: string; end: string }) => void;
}

/**
 * D-53: income, costs and net profit for the twelve months ending with the report's end date, with a month
 * brush that sets the report's dates. Closed until opened: only then are the twelve month columns asked for,
 * so the P&L itself loads as fast as before.
 */
export default function ProfitAndLossTrend(props: ProfitAndLossTrendProps) {
  const reportText = useReportText();
  const [open, setOpen] = useState(false);
  // the twelve months stay put while the brush moves the report's dates inside them (plTrendAnchor). Kept here,
  // which stays mounted, so closing and reopening the trend keeps the same months (CodeRabbit on #1170)
  const [anchor, setAnchor] = useState(props.endDate);
  const nextAnchor = plTrendAnchor(anchor, props.endDate);
  if (nextAnchor !== anchor) setAnchor(nextAnchor);
  return (
    <ExpandableSection
      title={reportText('r.pl-trend-summary', 'Trend: the last 12 months')}
      open={open}
      onOpenChange={setOpen}
      className="bg-[var(--panel)]"
      bodyClassName="p-0"
    >
      {open && <TrendChart {...props} anchor={nextAnchor} />}
    </ExpandableSection>
  );
}

function TrendChart({ accounts, transactions, currency, onPeriodChange, anchor: nextAnchor }: ProfitAndLossTrendProps & { anchor: string }) {
  const reportText = useReportText();
  const periods = useMemo(() => plTrendPeriods(nextAnchor), [nextAnchor]);
  const noPrevious = useMemo(() => [], []);
  const report = useStatementColumns('pl', accounts, transactions, periods, noPrevious, true, currency);
  const rows = useMemo(() => plTrendRows(report.columns), [report.columns]);
  const series: ChartSeries[] = useMemo(() => [
    { key: 'income', name: reportText('r.section-income', 'Income'), color: chartColors.revenue },
    { key: 'costs', name: reportText('r.pl-trend-costs', 'Costs and expenses'), color: chartColors.expense },
    { key: 'net', name: reportText('r.net-income', 'Net income'), color: chartColors.profit },
  ], [reportText]);
  const first = periods[0]?.startDate;
  return (
    <div className="p-4 pt-0 space-y-2">
      <p className="text-sm text-[var(--muted)]">
        {fill(reportText('r.pl-trend-help', 'Each month from {start} to {end}, the same figures as the month columns. Drag across months, or move the range, to show those months in the report.'), { start: formatDate(first || nextAnchor), end: formatDate(periods[periods.length - 1]?.endDate || nextAnchor) })}
      </p>
      {report.loading
        ? <p role="status">{reportText('r.pl-trend-loading', 'Loading the monthly figures…')}</p>
        : !report.authoritative && <p role="status" className="text-sm">{reportText('r.pl-trend-loaded-only', 'The server did not answer for every month: these months are added up from the entries loaded in this browser and may be incomplete.')}</p>}
      <ChartFrame
        chartId="pl-trend"
        title={reportText('r.pl-trend-title', 'Profit and loss by month')}
        rows={rows}
        series={series}
        currency={currency}
        time
        onRangeChange={next => { const chosen = plTrendSelection(rows, next); if (chosen) onPeriodChange(chosen); }}
        onRangeReset={() => { const all = plTrendSelection(rows, [0, rows.length - 1]); if (all) onPeriodChange(all); }}
      >
        {controls => <FinancialSeriesPlot {...controls} series={series} currency={currency} />}
      </ChartFrame>
    </div>
  );
}
