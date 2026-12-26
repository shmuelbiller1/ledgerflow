import { useBookCurrency } from '../../hooks/useBookCurrency';
import { baseAbsoluteTotal } from '../../lib/txFilters';
import type { Transaction } from '../../types';
import { ResponsiveContainer, ComposedChart, Bar, Line, XAxis, YAxis, CartesianGrid, Tooltip } from 'recharts';
import { useAuthStore } from '../../stores/useAuthStore';
import { formatCurrency, formatDate } from '../../lib/utils';
import ChartFrame, { ChartTooltip } from '../charts/ChartFrame';
import { chartColor, chartColors, chartTick } from '../../lib/chartPalette';
import { intelligenceWords } from '../../locales/areas/intelligence';
import { useArea } from '../../locales/useArea';

// Preserve the original sample and amounts: last 20 loaded records, in their existing order.
// This is document volume, not a posted cash-flow statement.
export const D3LedgerVisualizer = ({ data }: { data: (Transaction & { category?: string })[] }) => {
  const t = useArea(intelligenceWords);
  const currency = useBookCurrency();
  const uid = useAuthStore(state => state.user?.uid);
  const workspace = useAuthStore(state => state.currentWorkspaceId);
  const sample = data.slice(-20);
  const rows = sample.map((record, index) => ({
    id: record.id,
    label: `${formatDate(record.date) || t('d3LedgerVisualizer.dateUnavailable')} — ${record.description || t('d3LedgerVisualizer.systemLedger')}`,
    operation: `T-${sample.length - index}`,
    cents: baseAbsoluteTotal(record, currency),
  }));
  return <div className="min-w-0 space-y-2">
    <p className="text-sm text-[var(--muted)]">{t('d3LedgerVisualizer.last20LoadedTransactionRecords')}</p>
    <p className="text-sm text-[var(--muted)]">{t('d3LedgerVisualizer.hoverSeriesPeaksScopeLedger')}</p>
    <ChartFrame key={`${uid}:${workspace}`} title={t('d3LedgerVisualizer.recentTransactionVolume')} rows={rows} currency={currency} series={[{key:'cents',name:t('d3LedgerVisualizer.transactionAmount')}]}>
      {({rows:visible,hidden}) => <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={visible}>
          <CartesianGrid strokeDasharray="3 3" stroke={chartColors.grid} /><XAxis dataKey="operation" tick={chartTick} />
          <YAxis width={85} tick={chartTick} tickFormatter={value => formatCurrency(Number(value),currency)} />
          <Tooltip content={<ChartTooltip currency={currency} />} />
          <Bar dataKey="cents" name="Transaction amount" fill={chartColor(0)} hide={hidden.has('cents')} />
          <Line type="monotone" dataKey="cents" name="Transaction trend" stroke={chartColor(1)} hide={hidden.has('cents')} tooltipType="none" />
        </ComposedChart>
      </ResponsiveContainer>}
    </ChartFrame>
  </div>;
};
