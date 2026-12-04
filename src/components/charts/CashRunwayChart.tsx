import React, { useMemo } from 'react';
import { cashRunwayProjection, RUNWAY_MAX_MONTHS } from '../../lib/cashRunway';
import { chartColor } from '../../lib/chartPalette';
import { formatCurrency } from '../../lib/utils';
import ChartFrame from './ChartFrame';
import FinancialSeriesPlot from './FinancialSeriesPlot';

/**
 * D-55: cash month by month at the average burn, from the bank balances now until it runs out — the same two
 * figures as the Cash Runway card above it, so the line meets zero where the card says.
 */
export default function CashRunwayChart({ totalCashCents, avgBurnCents, startMonth, currency }: { totalCashCents: number; avgBurnCents: number; startMonth: string; currency?: string }) {
  const projection = useMemo(() => cashRunwayProjection(totalCashCents, avgBurnCents, startMonth), [totalCashCents, avgBurnCents, startMonth]);
  const series = [{ key: 'cents', name: 'Projected cash', color: chartColor(0) }];
  return (
    <div className="space-y-2">
      <ChartFrame chartId="financial-cash-runway" defaultKind="area" title="Cash runway" rows={projection.points} time currency={currency} series={series}>
        {controls => <FinancialSeriesPlot {...controls} series={series} currency={currency} />}
      </ChartFrame>
      <p role="status" className="text-sm" data-testid="cash-runway-summary">
        {projection.points.length === 0
          ? 'Needs a cash balance and some spending in the period to project the runway.'
          : projection.runsOutIn
            ? `At ${formatCurrency(avgBurnCents, currency)} a month, the ${formatCurrency(totalCashCents, currency)} in the bank runs out in ${projection.runsOutIn}.`
            : `At ${formatCurrency(avgBurnCents, currency)} a month, the ${formatCurrency(totalCashCents, currency)} in the bank lasts more than ${RUNWAY_MAX_MONTHS} months.`}
        {' '}It assumes spending stays at the average and no money comes in.
      </p>
    </div>
  );
}
