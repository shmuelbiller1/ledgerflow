import React, { useMemo } from 'react';
import { cashRunwayProjection, RUNWAY_MAX_MONTHS } from '../../lib/cashRunway';
import { chartColor } from '../../lib/chartPalette';
import { formatCurrency } from '../../lib/utils';
import ChartFrame from './ChartFrame';
import { fill, useReportText } from '../reporting/useReportText';
import { useReportDates } from '../reporting/useReportDates';
import FinancialSeriesPlot from './FinancialSeriesPlot';

/**
 * D-55: cash month by month at the average burn, from the bank balances now until it runs out — the same two
 * figures as the Cash Runway card above it, so the line meets zero where the card says.
 */
export default function CashRunwayChart({ totalCashCents, avgBurnCents, startMonth, currency }: { totalCashCents: number; avgBurnCents: number; startMonth: string; currency?: string }) {
  const projection = useMemo(() => cashRunwayProjection(totalCashCents, avgBurnCents, startMonth), [totalCashCents, avgBurnCents, startMonth]);
  const reportText = useReportText();
  const { locale } = useReportDates();
  // the month the cash runs out, named in the reader's language ("April 2027", "אפריל 2027")
  const monthName = (month: string) => new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`));
  const series = [{ key: 'cents', name: reportText('r.cash-runway-series', 'Projected cash'), color: chartColor(0) }];
  const amounts = { burn: formatCurrency(avgBurnCents, currency), cash: formatCurrency(totalCashCents, currency) };
  return (
    <div className="space-y-2">
      <ChartFrame chartId="financial-cash-runway" defaultKind="area" title={reportText('r.cash-runway-title', 'Cash runway')} rows={projection.points} time currency={currency} series={series}>
        {controls => <FinancialSeriesPlot {...controls} series={series} currency={currency} />}
      </ChartFrame>
      <p role="status" className="text-sm" data-testid="cash-runway-summary">
        {projection.points.length === 0
          ? reportText('r.cash-runway-empty', 'Needs a cash balance and some spending in the period to project the runway.')
          : projection.runsOutIn
            ? fill(reportText('r.cash-runway-runs-out', 'At {burn} a month, the {cash} in the bank runs out in {month}.'), { ...amounts, month: monthName(projection.runsOutIn) })
            : fill(reportText('r.cash-runway-lasts', 'At {burn} a month, the {cash} in the bank lasts more than {months} months.'), { ...amounts, months: RUNWAY_MAX_MONTHS })}
        {' '}{reportText('r.cash-runway-assumes', 'It assumes spending stays at the average and no money comes in.')}
      </p>
    </div>
  );
}
