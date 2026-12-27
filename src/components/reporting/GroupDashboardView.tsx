/**
 * #1319: the 15-entity group dashboard screen. Shows each entity's figures, identity profile,
 * eliminations and intercompany status from the server's read-only dashboard route. It never edits
 * books; every figure comes from the existing group summary.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Layers, RefreshCw, AlertTriangle } from 'lucide-react';
import { runCommand } from '../../lib/runCommand';
import { formatCurrency, formatDate, getLocalDateISO } from '../../lib/utils';
import type { GroupDashboard, GroupDashboardMember } from '../../server/services/groupDashboardService';
import type { WorkspaceGroup } from '../../lib/workspaceGroups';
import { RowTable } from '../ui/RowTable';
import { useReportText } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';

function figuresOf(m: GroupDashboardMember) {
  return m.translated || m.figures;
}

export default function GroupDashboardView() {
  const t = useArea(reportingWords);
  const reportText = useReportText();
  const today = getLocalDateISO();
  const [groups, setGroups] = useState<WorkspaceGroup[] | null>(null);
  const [groupId, setGroupId] = useState('');
  const [startDate, setStartDate] = useState(`${today.slice(0, 4)}-01-01`);
  const [endDate, setEndDate] = useState(today);
  const [reportCurrency, setReportCurrency] = useState('');
  const [dashboard, setDashboard] = useState<GroupDashboard | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const requestSeq = useRef(0);
  const selectedGroup = useMemo(() => groups?.find(g => g.id === groupId), [groups, groupId]);
  const invalidate = () => {
    requestSeq.current += 1;
    setDashboard(null);
    setError('');
    setBusy(false);
  };

  useEffect(() => {
    let live = true;
    runCommand<{ groups?: WorkspaceGroup[] }>({ path: '/api/v1/account/groups' })
      .then(data => { if (!live) return; const list = data.groups || []; setGroups(list); if (list[0]) setGroupId(list[0].id); })
      .catch(err => { if (live) setError(err instanceof Error ? err.message : String(err)); });
    return () => { live = false; };
  }, []);

  const load = async () => {
    if (!groupId || busy) return;
    const seq = ++requestSeq.current;
    setBusy(true);
    setError('');
    try {
      const query = new URLSearchParams({ groupId, startDate, endDate, ...(reportCurrency ? { reportCurrency } : {}) });
      const data = await runCommand<{ dashboard?: GroupDashboard }>({ path: `/api/v1/reports/group-dashboard?${query.toString()}` });
      if (seq !== requestSeq.current) return;
      setDashboard(data.dashboard || null);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setDashboard(null);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === requestSeq.current) setBusy(false);
    }
  };

  return (
    <section aria-labelledby="group-dashboard-title" className="space-y-4 p-4 sm:p-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="group-dashboard-title" className="text-lg font-bold flex items-center gap-2 text-[var(--text)]">
            <Layers aria-hidden="true" size={18} className="text-[var(--brass-text)]" /> {t('groupDashboardView.groupDashboard')}
          </h2>
          <p className="text-sm text-[var(--muted)]">
            {t('groupDashboardView.up50EntitiesSideSide')}
          </p>
        </div>
        <button type="button" onClick={() => void load()} disabled={busy || !groupId} aria-busy={busy} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-[var(--line)] px-4 text-sm font-semibold disabled:opacity-50">
          <RefreshCw aria-hidden="true" size={16} /> {busy ? t('groupDashboardView.loading') : t('groupDashboardView.showDashboard')}
        </button>
      </header>

      <div className="grid gap-3 sm:grid-cols-4">
        <label className="text-sm space-y-1">
          <span className="block font-medium">{t('groupDashboardView.group')}</span>
          <select aria-label={t('groupDashboardView.group')} value={groupId} onChange={e => { setGroupId(e.target.value); invalidate(); }} className="input-field w-full min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2">
            {(groups || []).map(g => <option key={g.id} value={g.id}>{g.name} ({g.workspaceIds.length})</option>)}
          </select>
        </label>
        <label className="text-sm space-y-1">
          <span className="block font-medium">{t('groupDashboardView.from')}</span>
          <input aria-label={t('groupDashboardView.fromDate')} type="date" value={startDate} onChange={e => { setStartDate(e.target.value); invalidate(); }} className="input-field w-full min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2" />
        </label>
        <label className="text-sm space-y-1">
          <span className="block font-medium">{t('groupDashboardView.to')}</span>
          <input aria-label={t('groupDashboardView.date')} type="date" value={endDate} onChange={e => { setEndDate(e.target.value); invalidate(); }} className="input-field w-full min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2" />
        </label>
        <label className="text-sm space-y-1">
          <span className="block font-medium">{t('groupDashboardView.reportingCurrencyOptional')}</span>
          <input aria-label={t('groupDashboardView.reportingCurrency')} value={reportCurrency} maxLength={3} placeholder={t('groupDashboardView.usd')} onChange={e => { setReportCurrency(e.target.value.toUpperCase()); invalidate(); }} className="input-field w-full min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2" />
        </label>
      </div>

      {groups === null && !error && <p role="status" className="text-sm text-[var(--muted)]">{t('groupDashboardView.loading')}</p>}
      {groups && groups.length === 0 && <p className="text-sm text-[var(--muted)]">{t('groupDashboardView.createGroupBooksSettingsGroups')}</p>}
      {selectedGroup && selectedGroup.workspaceIds.length > 50 && (
        <p className="text-sm text-[var(--neg)]">{t('groupDashboardView.groupHasEntitiesDashboardShows', { count: selectedGroup.workspaceIds.length })}</p>
      )}
      {error && <p role="alert" className="text-sm text-[var(--neg)]">{error}</p>}

      {dashboard && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="font-semibold text-[var(--text)]">{t('groupDashboardView.entities', { name: dashboard.group.name, entityCount: dashboard.group.entityCount, limit: dashboard.group.limit })}</h3>
            <span className="text-xs text-[var(--muted)]">{t('groupDashboardView.to2', { date: formatDate(dashboard.startDate), date2: formatDate(dashboard.endDate), value: dashboard.reportingCurrency ? ` · ${dashboard.reportingCurrency}` : '' })}</span>
          </div>

          {dashboard.warnings.length > 0 && (
            <ul className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3 text-sm text-[var(--muted)] space-y-1">
              {dashboard.warnings.map(w => (
                <li key={w} className="flex items-start gap-2"><AlertTriangle aria-hidden="true" size={15} className="mt-0.5 text-[var(--neg)] shrink-0" />{w}</li>
              ))}
            </ul>
          )}

          <div className="overflow-x-auto rounded-xl border border-[var(--line)]" role="region" tabIndex={0} aria-label={t('groupDashboardView.groupEntitiesFigures')}>
            <RowTable
              caption={t('groupDashboardView.groupEntitiesFigures')}
              rows={dashboard.members}
              rowKey={m => m.workspaceId}
              tableClassName="w-full text-sm"
              headRowClassName="bg-[var(--surface)] text-[var(--muted)]"
              rowClassName="border-t border-[var(--line)]"
              columns={[
                { header: reportText('r.group-entity', 'Entity'), headClassName: 'text-start p-2', className: 'p-2', cell: m => (<><span className="font-medium">{m.name}</span><span className="block text-xs text-[var(--muted)]">{m.workspaceId}{m.associate ? ` ${t('groupDashboardView.associate', { value: m.share !== 100 ? ` · ${m.share}%` : '' })}` : m.share !== 100 ? ` · ${m.share}%` : ''}</span></>) },
                { header: reportText('r.group-profile', 'Profile'), headClassName: 'text-start p-2', className: 'p-2 text-xs text-[var(--muted)]', cell: m => m.profile ? (<><span className="block text-[var(--text)]">{m.profile.legalName || t('groupDashboardView.noLegalName')}</span><span className="block">{m.profile.jurisdiction || t('groupDashboardView.noJurisdiction')}{m.profile.taxIds?.length ? ` ${t('groupDashboardView.taxIdS', { count: m.profile.taxIds.length })}` : ''}</span></>) : t('groupDashboardView.noEntityProfile') },
                { header: reportText('r.group-close-status', 'Close status'), headClassName: 'text-start p-2', className: 'p-2 text-xs', cell: m => m.closeStatus ? (<><span className="block font-medium">{m.closeStatus.state === 'hard' ? t('groupDashboardView.closed') : m.closeStatus.state === 'soft' ? t('groupDashboardView.softClosed') : m.closeStatus.state === 'partly-open' ? t('groupDashboardView.closedDatesUnlocked') : m.closeStatus.state === 'worlds-closed' ? t('groupDashboardView.someWorldsClosed') : t('groupDashboardView.open')}</span><span className="block text-[var(--muted)]">{m.closeStatus.month}{m.closeStatus.closedThrough ? ` ${t('groupDashboardView.through', { closedThrough: formatDate(m.closeStatus.closedThrough) })}` : ''}</span></>) : '—' },
                { header: reportText('r.group-income', 'Income'), align: 'right', headClassName: 'text-end p-2', className: 'p-2 font-mono tabular-nums', cell: m => formatCurrency(figuresOf(m).income, m.translated && dashboard.reportingCurrency ? dashboard.reportingCurrency : m.currency) },
                { header: reportText('r.group-expense', 'Expense'), align: 'right', headClassName: 'text-end p-2', className: 'p-2 font-mono tabular-nums', cell: m => formatCurrency(figuresOf(m).expense, m.translated && dashboard.reportingCurrency ? dashboard.reportingCurrency : m.currency) },
                { header: reportText('r.group-net-income', 'Net income'), align: 'right', headClassName: 'text-end p-2', className: 'p-2 font-mono tabular-nums', cell: m => formatCurrency(figuresOf(m).netIncome, m.translated && dashboard.reportingCurrency ? dashboard.reportingCurrency : m.currency) },
                { header: reportText('r.group-assets', 'Assets'), align: 'right', headClassName: 'text-end p-2', className: 'p-2 font-mono tabular-nums', cell: m => formatCurrency(figuresOf(m).totalAssets, m.translated && dashboard.reportingCurrency ? dashboard.reportingCurrency : m.currency) },
                { header: reportText('r.group-equity', 'Equity'), align: 'right', headClassName: 'text-end p-2', className: 'p-2 font-mono tabular-nums', cell: m => formatCurrency(figuresOf(m).totalEquity, m.translated && dashboard.reportingCurrency ? dashboard.reportingCurrency : m.currency) },
              ]}
              footer={dashboard.total && (
                <tr>
                  <td className="p-2" colSpan={2}>{t('groupDashboardView.groupTotal', { currency: dashboard.total.currency })}</td>
                  <td className="p-2 text-end font-mono tabular-nums">{formatCurrency(dashboard.total.income, dashboard.total.currency)}</td>
                  <td className="p-2 text-end font-mono tabular-nums">{formatCurrency(dashboard.total.expense, dashboard.total.currency)}</td>
                  <td className="p-2 text-end font-mono tabular-nums">{formatCurrency(dashboard.total.netIncome, dashboard.total.currency)}</td>
                  <td className="p-2 text-end font-mono tabular-nums">{formatCurrency(dashboard.total.totalAssets, dashboard.total.currency)}</td>
                  <td className="p-2 text-end font-mono tabular-nums">{formatCurrency(dashboard.total.totalEquity, dashboard.total.currency)}</td>
                </tr>
              )}
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-3 text-sm">
            <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3">
              <span className="block text-xs uppercase tracking-wide text-[var(--muted)]">{t('groupDashboardView.intercompany')}</span>
              <span className="block font-medium">{t('groupDashboardView.matchedUnmatched', { matched: dashboard.intercompany.matched, unmatchedCount: dashboard.intercompany.unmatchedCount })}</span>
            </div>
            <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3">
              <span className="block text-xs uppercase tracking-wide text-[var(--muted)]">{t('groupDashboardView.eliminations')}</span>
              {dashboard.total ? (
                <span className="block font-medium">{t('groupDashboardView.assetsLiabilities', { amount: formatCurrency(dashboard.total.eliminated.assets, dashboard.total.currency), amount2: formatCurrency(dashboard.total.eliminated.liabilities, dashboard.total.currency) })}</span>
              ) : <span className="block text-[var(--muted)]">{t('groupDashboardView.noTotalOneCurrency')}</span>}
            </div>
            <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3">
              <span className="block text-xs uppercase tracking-wide text-[var(--muted)]">{t('groupDashboardView.excludedMembers')}</span>
              <span className="block font-medium">{t('groupDashboardView.notOpenYou', { notIncluded: dashboard.notIncluded })}</span>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
