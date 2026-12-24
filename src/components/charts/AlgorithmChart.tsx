import React from 'react';
import { Line, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ComposedChart } from 'recharts';
import type { AlgoResult } from '../../lib/algorithms/types';
import ChartFrame, { ChartTooltip, type ChartRow } from './ChartFrame';
import { chartColor, chartColors, chartTick } from '../../lib/chartPalette';
import { chartsWords } from '../../locales/areas/charts';
import { useArea } from '../../locales/useArea';

export default function AlgorithmChart({ chart }: { chart: AlgoResult['charts'][number] }) {
  const t = useArea(chartsWords);
  const occurrences = new Map<string, number>();
  const originals = new Map<string, AlgoResult['charts'][number]['data'][number]>();
  const rows: ChartRow[] = chart.data.map(original => {
    const content = JSON.stringify(original);
    const occurrence = occurrences.get(content) ?? 0;
    occurrences.set(content, occurrence + 1);
    const id = `${content}:${occurrence}`;
    originals.set(id, original);
    const label = typeof original === 'string' ? original : String(original[chart.config.xKey] ?? '—');
    const values = Object.fromEntries(chart.config.yKeys.map(series => {
      const value = typeof original === 'string' ? undefined : original[series.key];
      return [series.key, typeof value === 'number' || typeof value === 'string' ? value : '—'];
    }));
    return { ...values, id, label };
  });
  const time = rows.length > 1 && rows.every((row,index) => /^\d{4}-(0[1-9]|1[0-2])(?:-(0[1-9]|[12]\d|3[01]))?$/.test(row.label) && (!index || rows[index-1].label <= row.label));
  // D-52: series take the shared palette by position; the algorithm's own hex colour is not used
  const series = chart.config.yKeys.map((item, index) => ({ ...item, color: chartColor(index), unit: 'number' as const }));
  // Algorithm outputs use varied native units. Never reinterpret them as currency cents.
  return <ChartFrame title={t('algorithmChart.operationalTopologyProjection')} rows={rows} series={series} time={time}>
    {({ rows: visible, hidden }) => <ResponsiveContainer width="100%" height="100%">
      <ComposedChart data={visible.map(row => originals.get(row.id))} margin={{ top: 10, right: 10, left: 10, bottom: 10 }}>
        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={chartColors.grid} />
        <XAxis dataKey={chart.config.xKey} tick={chartTick} fontSize={10} tickLine={false} />
        <YAxis tick={chartTick} fontSize={10} tickLine={false} />
        <Tooltip content={<ChartTooltip series={series} />} />
        {series.map(item => item.type === 'bar' ? <Bar key={item.key} dataKey={item.key} fill={item.color} name={item.name} hide={hidden.has(item.key)} /> : <Line key={item.key} type="monotone" dataKey={item.key} stroke={item.color} name={item.name} hide={hidden.has(item.key)} />)}
      </ComposedChart>
    </ResponsiveContainer>}
  </ChartFrame>;
}
