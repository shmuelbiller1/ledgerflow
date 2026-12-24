import React, { useMemo, useState } from 'react';
import ExpandableSection from '../ui/ExpandableSection';
import { ResponsiveContainer, PieChart, Pie, Cell, Tooltip } from 'recharts';
import type { ChartAccount } from '../../types';
import type { ServerBalanceSheetData } from '../../hooks/useFinancialReporting';
import { balanceSheetComposition, drawableGroups, EQUITY_GROUP, NOT_APPLIED, OTHER_ASSETS, OTHER_LIABILITIES, PROFIT_TO_DATE, type CompositionGroup } from '../../lib/balanceSheetComposition';
import { chartColor } from '../../lib/chartPalette';
import { useReportMoney } from '../../hooks/useReportMoney';
import ChartFrame, { ChartTooltip } from '../charts/ChartFrame';
import { fill, useReportText } from '../reporting/useReportText';
import { useReportDates } from '../reporting/useReportDates';

/** the categories the app's own charts of accounts use, translated; any other category shows as saved */
function categoryLabel(reportText: ReturnType<typeof useReportText>, category: string): string {
  switch (category) {
    case 'Cash': return reportText('r.bs-cat-cash', 'Cash');
    case 'Receivables': return reportText('r.bs-cat-receivables', 'Receivables');
    case 'Inventory': return reportText('r.bs-cat-inventory', 'Inventory');
    case 'Deposits': return reportText('r.bs-cat-deposits', 'Deposits');
    case 'Fixed Assets': return reportText('r.bs-cat-fixed-assets', 'Fixed assets');
    case 'Investments': return reportText('r.bs-cat-investments', 'Investments');
    case 'Payables': return reportText('r.bs-cat-payables', 'Payables');
    case 'Debt': return reportText('r.bs-cat-debt', 'Debt');
    case 'Tax': return reportText('r.bs-cat-tax', 'Tax');
    case OTHER_ASSETS: return reportText('r.bs-cat-other-assets', 'Other assets');
    case OTHER_LIABILITIES: return reportText('r.bs-cat-other-liabilities', 'Other liabilities');
    case EQUITY_GROUP: return reportText('r.bs-cat-equity', 'Equity');
    case PROFIT_TO_DATE: return reportText('r.bs-cat-profit-to-date', 'Profit to date');
    case NOT_APPLIED: return reportText('r.bs-cat-not-applied', 'Paid, not yet applied to an invoice or bill');
    default: return category;
  }
}

interface BalanceSheetCompositionProps {
  data: ServerBalanceSheetData;
  accounts: ChartAccount[];
  asOfDate: string;
  currency?: string;
}

/** D-54: what the business owns, and what it owes plus its equity, by account category — closed until opened. */
export default function BalanceSheetComposition(props: BalanceSheetCompositionProps) {
  const reportText = useReportText();
  const [open, setOpen] = useState(false);
  return (
    <ExpandableSection
      title={reportText('r.bs-composition-summary', 'Composition chart')}
      open={open}
      onOpenChange={setOpen}
      className="bg-[var(--panel)]"
      bodyClassName="p-0"
    >
      {open && <Composition {...props} />}
    </ExpandableSection>
  );
}

function Composition({ data, accounts, asOfDate, currency }: BalanceSheetCompositionProps) {
  const reportText = useReportText();
  const reportDates = useReportDates();
  const composition = useMemo(() => balanceSheetComposition(data, accounts), [data, accounts]);
  const label = (category: string) => categoryLabel(reportText, category);
  const sides = [
    { id: 'bs-composition-assets', title: reportText('r.bs-composition-assets', 'What the business owns'), groups: composition.assets, total: data.totalAssets },
    { id: 'bs-composition-claims', title: reportText('r.bs-composition-claims', 'What it owes, and its equity'), groups: composition.claims, total: data.totalClaims },
  ];
  return (
    <div className="p-4 pt-0 space-y-3">
      <p className="text-sm text-[var(--muted)]">{fill(reportText('r.bs-composition-help', 'Balances on {date} grouped by account category, the same figures as the statement. Open Table for the exact amounts.'), { date: reportDates.dateText(asOfDate) })}</p>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {sides.map(side => <Side key={side.id} {...side} label={label} currency={currency} />)}
      </div>
    </div>
  );
}

function Side({ id, title, groups, total, label, currency }: { id: string; title: string; groups: CompositionGroup[]; total: number; label: (category: string) => string; currency?: string }) {
  const reportText = useReportText();
  const formatCurrency = useReportMoney();
  const rows = groups.map(group => ({ id: group.id, label: label(group.category), cents: group.cents }));
  const { leftOut } = drawableGroups(groups);
  const drawnTotal = groups.reduce((sum, group) => sum + Math.max(0, group.cents), 0);
  return (
    <div className="space-y-2">
      <ChartFrame title={title} rows={rows} categories currency={currency} series={[{ key: 'cents', name: reportText('r.bs-composition-amount', 'Amount') }]}>
        {({ rows: shown }) => {
          const drawn = shown.filter(row => Number(row.cents) > 0);
          return drawn.length === 0
            ? <p role="status">{reportText('r.bs-composition-nothing', 'Nothing above zero to draw. The table has the figures.')}</p>
            : <ResponsiveContainer width="100%" height="100%"><PieChart><Pie data={drawn} dataKey="cents" nameKey="label" innerRadius={50} outerRadius={80} isAnimationActive={false}>
                {drawn.map(row => <Cell key={row.id} aria-label={`${row.label}: ${formatCurrency(Number(row.cents), currency)}`} fill={chartColor(rows.findIndex(original => original.id === row.id))} />)}
              </Pie><Tooltip content={<ChartTooltip currency={currency} series={[{ key: 'cents', name: reportText('r.bs-composition-amount', 'Amount') }]} shareTotal={drawnTotal} />} /></PieChart></ResponsiveContainer>;
        }}
      </ChartFrame>
      <p className="text-sm" data-testid={`${id}-total`}>{fill(reportText('r.bs-composition-total', 'Total {amount}'), { amount: formatCurrency(total, currency) })}</p>
      {leftOut.length > 0 && <p role="note" className="text-sm">{fill(reportText('r.bs-composition-left-out', 'Below zero, in the table and the total but not in the circle: {groups}.'), { groups: leftOut.map(group => `${label(group.category)} ${formatCurrency(group.cents, currency)}`).join('; ') })}</p>}
    </div>
  );
}
