import { useMemo, useState } from 'react';
import { RecordInlineField } from '../../../components/ui/RecordInlineField';
import { RowTable } from '../../../components/ui/RowTable';
import { LoadingState } from '../../../components/ui/LoadingState';
import ReportEmptyState from '../../../components/reporting/ReportEmptyState';
import { useBookCurrency } from '../../../hooks/useBookCurrency';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { useProjectResults } from '../../../hooks/useProjectResults';
import { csvMoneyForBook, downloadCsv } from '../../../lib/csvExport';
import { formatCurrency } from '../../../lib/utils';
import { projectsWords } from '../../../locales/areas/projects';
import { useArea } from '../../../locales/useArea';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useUIStore } from '../../../stores/useUIStore';
import { AGREED_PRICE_FIELD, workInProgress, workInProgressTotals, type WorkInProgressRow } from '../domain/workInProgress';

const head = 'px-2 py-1 text-end font-semibold';
const figure = 'px-2 py-1 text-end font-mono tabular-nums whitespace-nowrap';
const shownPercent = (done: number) => `${(done * 100).toFixed(1)}%`;

/** Work in progress by project, as of a day: the agreed price, how far the work is by its cost, and what was billed ahead of it or not yet. */
export default function WorkInProgressView({ endDate }: { endDate: string }) {
  const t = useArea(projectsWords);
  const currency = useBookCurrency();
  const canWrite = useCurrentRole() !== 'viewer';
  const { loading } = useLedgerCollections('projects', 'transactions', 'accounts');
  const projects = useLedgerStore(s => s.projects);
  const accounts = useLedgerStore(s => s.accounts);
  const goToPage = useUIStore(s => s.goToPage);
  const [archived, setArchived] = useState(false);
  const [open, setOpen] = useState('');
  const { results, costsByAccount, state, retry } = useProjectResults(projects, endDate);
  const rows = useMemo(() => workInProgress(projects, results, archived), [projects, results, archived]);
  const total = useMemo(() => workInProgressTotals(rows), [rows]);
  const costs = useMemo(() => (open ? costsByAccount()[open] || {} : {}), [open, costsByAccount]);
  const money = (cents: number | null) => (cents === null ? '—' : <bdi dir="ltr">{formatCurrency(cents, currency)}</bdi>);
  const ahead = (cents: number | null) => {
    if (cents === null) return '—';
    if (cents === 0) return money(0);
    return <>{money(Math.abs(cents))} <span className="block font-sans text-xs text-[var(--muted)]">{cents > 0 ? t('workInProgress.billedAhead') : t('workInProgress.notBilledYet')}</span></>;
  };
  const accountName = (id: string) => { const a = accounts.find(account => account.id === id); return a ? `${a.code ? `${a.code} ` : ''}${a.name}` : id; };
  const exportCsv = () => {
    const cell = csvMoneyForBook(currency);
    const known = (cents: number | null) => (cents === null ? '' : cell(cents));
    downloadCsv(`work_in_progress_${endDate}.csv`,
      [t('workInProgress.project'), t('workInProgress.agreedPrice'), t('workInProgress.expectedCost'), t('workInProgress.costSoFar'), t('workInProgress.done'), t('workInProgress.earnedSoFar'), t('workInProgress.billedSoFar'), t('workInProgress.billedAhead'), t('workInProgress.notBilledYet'), t('workInProgress.expectedProfit')],
      rows.map(r => [r.project.name, r.priceCents ? cell(r.priceCents) : '', r.expectedCostCents ? cell(r.expectedCostCents) : '', cell(r.costCents), r.done === null ? '' : shownPercent(r.done), known(r.earnedCents), cell(r.billedCents),
        r.aheadCents === null ? '' : cell(Math.max(r.aheadCents, 0)), r.aheadCents === null ? '' : cell(Math.max(0 - r.aheadCents, 0)), known(r.expectedProfitCents)]));
  };
  const detail = (r: WorkInProgressRow) => open === r.project.id && <div className="space-y-1 p-2">
    <p className="text-xs font-semibold">{t('workInProgress.spentOn', { name: r.project.name })}</p>
    {Object.keys(costs).length === 0 ? <p className="text-xs text-[var(--muted)]">{t('workInProgress.noCost')}</p> : <ul className="w-72 text-xs">
      {Object.entries(costs).filter(([, cents]) => cents !== 0).sort((a, b) => b[1] - a[1]).map(([id, cents]) => <li key={id} className="flex justify-between gap-4 py-0.5">
        <bdi>{accountName(id)}</bdi><span className="font-mono tabular-nums">{money(cents)}</span></li>)}
    </ul>}
  </div>;

  return <section aria-labelledby="work-in-progress-title" className="space-y-4 text-[var(--text)]">
    <h2 id="work-in-progress-title" className="text-lg font-bold">{t('workInProgress.title')}</h2>
    <p className="max-w-3xl text-sm text-[var(--muted)]">{t('workInProgress.about')}</p>
    <div className="flex flex-wrap items-center gap-3" data-print-hide>
      <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4" checked={archived} onChange={e => setArchived(e.target.checked)} />{t('workInProgress.showArchived')}</label>
      <button type="button" className="btn-tonal min-h-11 px-4" disabled={rows.length === 0} onClick={exportCsv}>{t('workInProgress.exportCsv')}</button>
    </div>
    {state === 'partial' && <p role="alert" className="text-sm">{t('workInProgress.partial')} <button type="button" className="btn-quiet min-h-11 px-3" onClick={retry}>{t('workInProgress.tryAgain')}</button></p>}
    {loading || state === 'waiting' ? <LoadingState label={t('workInProgress.loading')} rows={3} /> : rows.length === 0
      ? <ReportEmptyState title={t('workInProgress.empty')} description={t('workInProgress.emptyHelp')} actionLabel={t('workInProgress.openProjects')} onAction={() => goToPage({ tab: 'projects' })} />
      : <>
        {total.count < rows.length && <p role="status" className="text-sm">{t('workInProgress.missing')}</p>}
        <div role="region" aria-label={t('workInProgress.title')} tabIndex={0} className="overflow-x-auto rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3">{/* NOSONAR: a wide table scrolls by keyboard */}
          <RowTable caption={t('workInProgress.title')} captionClassName="sr-only" tableClassName="w-full text-sm" headerRowClassName="border-b border-[var(--line)] text-xs text-[var(--muted)]"
            rowClassName="border-b border-[var(--line)]/50 align-top" rows={rows} rowKey={r => r.project.id} renderDetail={detail}
            columns={[
              { header: t('workInProgress.project'), headClassName: 'px-2 py-1 text-start font-semibold', className: 'min-w-28 px-2 py-1 text-start font-normal', cell: r => <bdi>{r.project.name}</bdi> },
              { header: t('workInProgress.agreedPrice'), headClassName: head, className: figure, cell: r => <RecordInlineField collection="projects" record={r.project} field={AGREED_PRICE_FIELD} kind="money" currency={currency} canEdit={canWrite}
                label={t('workInProgress.agreedPriceOf', { name: r.project.name })} display={r.priceCents ? formatCurrency(r.priceCents, currency) : t('workInProgress.addPrice')} /> },
              { header: t('workInProgress.expectedCost'), headClassName: head, className: figure, cell: r => <RecordInlineField collection="projects" record={r.project} field="budgetCents" kind="money" currency={currency} canEdit={canWrite}
                label={t('workInProgress.expectedCostOf', { name: r.project.name })} display={r.expectedCostCents ? formatCurrency(r.expectedCostCents, currency) : t('workInProgress.addCost')} /> },
              { header: t('workInProgress.costSoFar'), headClassName: head, className: figure, cell: r => <button type="button" className="min-h-11 underline decoration-dotted md:min-h-0" aria-expanded={open === r.project.id}
                aria-label={t('workInProgress.costOf', { amount: formatCurrency(r.costCents, currency), name: r.project.name })} onClick={() => setOpen(open === r.project.id ? '' : r.project.id)}>{money(r.costCents)}</button> },
              { header: t('workInProgress.done'), headClassName: head, className: figure, cell: r => <>{r.done === null ? '—' : <bdi dir="ltr">{shownPercent(r.done)}</bdi>}{r.overCost && <span className="block font-sans text-xs text-[var(--neg)]">{t('workInProgress.overCost')}</span>}</> },
              { header: t('workInProgress.earnedSoFar'), headClassName: head, className: figure, cell: r => money(r.earnedCents) },
              { header: t('workInProgress.billedSoFar'), headClassName: head, className: figure, cell: r => money(r.billedCents) },
              { header: t('workInProgress.difference'), headClassName: head, className: figure, cell: r => ahead(r.aheadCents) },
              { header: t('workInProgress.expectedProfit'), headClassName: head, className: figure, cell: r => money(r.expectedProfitCents) },
            ]}
            footer={total.count > 0 && <tr className="border-t border-[var(--line)] font-semibold">
              <th scope="row" className="px-2 py-2 text-start">{t('workInProgress.total', { count: total.count })}</th>
              <td className={figure}>{money(total.priceCents)}</td><td className={figure}>{money(total.expectedCostCents)}</td><td className={figure}>{money(total.costCents)}</td>
              <td className={figure}>—</td><td className={figure}>{money(total.earnedCents)}</td><td className={figure}>{money(total.billedCents)}</td>
              <td className={figure}>{ahead(total.aheadCents)}{total.notBilledCents > 0 && ahead(0 - total.notBilledCents)}</td><td className={figure}>{money(total.expectedProfitCents)}</td>
            </tr>} />
        </div>
        <p className="max-w-3xl text-xs text-[var(--muted)]">{t('workInProgress.notRecorded')}</p>
      </>}
  </section>;
}
