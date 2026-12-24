import React, { useMemo, useState } from 'react';
import { hierarchy, partition } from 'd3-hierarchy';
import { accountIcicleTree, type BalanceMember, type AccountBlock } from '../../lib/chartDrillShapes';
import { formatCurrency } from '../../lib/utils';
import { ChartTooltip } from './ChartFrame';
import { RowTable } from '../ui/RowTable';
import ExpandableSection from '../ui/ExpandableSection';
import { chartColor, chartColors } from '../../lib/chartPalette';
import { chartsWords } from '../../locales/areas/charts';
import { useArea } from '../../locales/useArea';
import { percentOf } from '../../lib/percentBar';

export default function AccountIcicle({ members, currency }: { members: BalanceMember[]; currency?: string }) {
  const t = useArea(chartsWords);
  const tree = useMemo(() => accountIcicleTree(members), [members]);
  const [zoom, setZoom] = useState('root'), [inspect, setInspect] = useState<string>();
  const full = hierarchy(tree);
  const chosen = full.descendants().find(node => node.data.id === zoom) || full;
  const root = hierarchy(chosen.data).sum(node => node.children.length || !node.weight ? 0 : 44 + node.weight / chosen.data.weight * 500);
  const levels = root.height + 1;
  const width = root.value || 500;
  const nodes = partition<AccountBlock>().size([width, levels * 48])(root).descendants();
  const active = nodes.find(node => node.data.id === inspect);
  const breadcrumbs = chosen.ancestors().reverse();
  return <section aria-label={t('accountIcicle.accountBalancesIcicle')} className="p-4 border border-[var(--line)] bg-[var(--panel)] text-[var(--text)] rounded-xl space-y-3 min-w-0">
    <h2 className="font-semibold">{t('accountIcicle.accountBalancesIcicle')}</h2>
    <p className="text-sm">{t('accountIcicle.closingBalancesFromTrialBalance')}</p>
    <nav aria-label={t('accountIcicle.accountChartZoom')} className="flex flex-wrap gap-2">{breadcrumbs.map(node => <button key={node.data.id} type="button" className="min-h-11 px-3 border rounded" onClick={() => { setZoom(node.data.id); setInspect(undefined); }}><bdi>{node.data.label}</bdi></button>)}</nav>
    {root.value ? <div role="region" aria-label={t('accountIcicle.accountIcicleBlocks')} tabIndex={0} className="overflow-x-auto">{/* NOSONAR: S6845 — tabIndex on scrollable region is the intentional axe scrollable-region-focusable pattern */}<div className="relative" style={{ width, height: levels * 48 }}>{nodes.filter(node => (node.value || 0) > 0).map((node, index) => <button type="button" key={node.data.id} aria-label={`${node.data.label}: ${formatCurrency(node.data.cents, currency)}${node.children?.length ? ', zoom in' : ''}`} onClick={() => { if (node.children?.length) { setZoom(node.data.id); setInspect(undefined); } }} onFocus={() => setInspect(node.data.id)} onBlur={() => setInspect(undefined)} onPointerEnter={() => setInspect(node.data.id)} onPointerLeave={() => setInspect(undefined)} className="absolute min-h-11 border border-[var(--panel)] overflow-hidden text-left px-1 text-xs focus-visible:z-10 focus-visible:outline-2" style={{ left: node.x0, width: node.x1 - node.x0, minWidth: 44, top: node.y0, height: 48, background: chartColor(index), color: chartColors.onFill }}><bdi>{node.data.label}</bdi></button>)}</div></div> : <p role="status">{t('accountIcicle.noNonZeroAccountBalances')}</p>}
    {active && <ChartTooltip active currency={currency} series={[{ key: 'cents', name: t('accountIcicle.balance') }, { key: 'share', name: t('accountIcicle.shareParent'), unit: 'percent' }]} payload={[{ dataKey: 'cents', value: active.data.cents, payload: { id: active.data.id, label: active.data.label } }, ...(active.parent && active.parent.data.cents !== 0 ? [{ dataKey: 'share', value: Number((percentOf(active.data.cents, active.parent.data.cents)).toFixed(1)) }] : [])]} />}
    <ExpandableSection title={t('accountIcicle.accountBalancesTable')} className="rounded-lg"><div role="region" aria-label={t('accountIcicle.accountBalancesTableScroll')} tabIndex={0} className="overflow-x-auto">{/* NOSONAR: S6845 — tabIndex on scrollable region is the intentional axe scrollable-region-focusable pattern */}<RowTable
      caption={(<>{t('accountIcicle.signedAccountBalancesParentShares')}</>)}
      rows={full.descendants()}
      rowKey={node => node.data.id}
      captionClassName=""
      tableClassName="w-full text-sm"
      headRowClassName=""
      bodyClassName=""
      columns={[
        { header: t('accountIcicle.accountGroup'), className: "text-left font-normal", headClassName: "", cell: (node) => <bdi>{node.ancestors().reverse().map(parent => parent.data.label).join(' / ')}</bdi> },
        { header: t('accountIcicle.balance'), className: "text-right tabular-nums", headClassName: "", cell: (node) => formatCurrency(node.data.cents, currency) },
        { header: t('accountIcicle.shareParent'), className: "text-right", headClassName: "", cell: (node) => node.parent && node.parent.data.cents !== 0 ? `${(percentOf(node.data.cents, node.parent.data.cents)).toFixed(1)}%` : '—' },
      ]}
    /></div></ExpandableSection>
  </section>;
}
