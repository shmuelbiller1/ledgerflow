/**
 * #1319: the 15-entity group dashboard screen. Shows each entity's figures, identity profile,
 * eliminations and intercompany status from the server's read-only dashboard route. It never edits
 * books; every figure comes from the existing group summary.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Layers, RefreshCw, AlertTriangle } from 'lucide-react';
import { runCommand } from '../../lib/runCommand';
import { formatCurrency, formatDate, getLocalDateISO } from '../../lib/utils';
import type { GroupDashboard, GroupDashboardMember } from '../../server/services/groupDashboardService';
import type { WorkspaceGroup } from '../../lib/workspaceGroups';
import { RowTable } from '../ui/RowTable';
import { useReportText } from './useReportText';

function figuresOf(m: GroupDashboardMember) {
  return m.translated || m.figures;
}

export default function GroupDashboardView() {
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
  const selectedGroup = useMemo(() => groups?.find(g => g.id === groupId), [groups, groupId]);

  useEffect(() => {
    let live = true;
    runCommand<{ groups?: WorkspaceGroup[] }>({ path: '/api/v1/account/groups' })
      .then(data => { if (!live) return; const list = data.groups || []; setGroups(list); if (list[0]) setGroupId(list[0].id); })
      .catch(err => { if (live) setError(err instanceof Error ? err.message : String(err)); });
    return () => { live = false; };
  }, []);

  const load = async () => {
    if (!groupId) return;
    setBusy(true);
    setError('');
    try {
      const query = new URLSearchParams({ groupId, startDate, endDate, ...(reportCurrency ? { reportCurrency } : {}) });
      const data = await runCommand<{ dashboard?: GroupDashboard }>({ path: `/api/v1/reports/group-dashboard?${query.toString()}` });
      setDashboard(data.dashboard || null);
    } catch (err) {
      setDashboard(null);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="group-dashboard-title" className="space-y-4 p-4 sm:p-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="group-dashboard-title" className="text-lg font-bold flex items-center gap-2 text-[var(--text)]">
            <Layers aria-hidden="true" size={18} className="text-[var(--brass-text)]" /> Group dashboard
          </h2>
          <p className="text-sm text-[var(--muted)]">
            Up to 50 entities side by side (including 15+ groups): figures, close status, entity profile, eliminations and intercompany status. The overview is read-only; bulk close actions run only on workspaces where you have the close role.
          </p>
        </div>
        <button type="button" onClick={() => void load()} disabled={busy || !groupId} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-[var(--line)] px-4 text-sm font-semibold disabled:opacity-50">
          <RefreshCw aria-hidden="true" size={16} /> {busy ? 'Loading…' : 'Show dashboard'}
        </button>
      </header>

      <div className="grid gap-3 sm:grid-cols-4">
        <label className="text-sm space-y-1">
          <span className="block font-medium">Group</span>
          <select aria-label="Group" value={groupId} onChange={e => setGroupId(e.target.value)} className="input-field w-full min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2">
            {(groups || []).map(g => <option key={g.id} value={g.id}>{g.name} ({g.workspaceIds.length})</option>)}
          </select>
        </label>
        <label className="text-sm space-y-1">
          <span className="block font-medium">From</span>
          <input aria-label="From date" type="date" value={startDate} onChange={e => setStartDate(e.target.value)} className="input-field w-full min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2" />
        </label>
        <label className="text-sm space-y-1">
          <span className="block font-medium">To</span>
          <input aria-label="To date" type="date" value={endDate} onChange={e => setEndDate(e.target.value)} className="input-field w-full min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2" />
        </label>
        <label className="text-sm space-y-1">
          <span className="block font-medium">Reporting currency (optional)</span>
          <input aria-label="Reporting currency" value={reportCurrency} maxLength={3} placeholder="USD" onChange={e => setReportCurrency(e.target.value.toUpperCase())} className="input-field w-full min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2" />
        </label>
      </div>

      {groups && groups.length === 0 && <p className="text-sm text-[var(--muted)]">Create a group of books in Settings → Groups of books to use the dashboard.</p>}
      {selectedGroup && selectedGroup.workspaceIds.length > 50 && (
        <p className="text-sm text-[var(--neg)]">This group has {selectedGroup.workspaceIds.length} entities; the dashboard shows up to 50. Remove members or use Group Summary.</p>
      )}
      {error && <p role="alert" className="text-sm text-[var(--neg)]">{error}</p>}

      {dashboard && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="font-semibold text-[var(--text)]">{dashboard.group.name} — {dashboard.group.entityCount} of {dashboard.group.limit} entities</h3>
            <span className="text-xs text-[var(--muted)]">{formatDate(dashboard.startDate)} to {formatDate(dashboard.endDate)}{dashboard.reportingCurrency ? ` · ${dashboard.reportingCurrency}` : ''}</span>
          </div>

          {dashboard.warnings.length > 0 && (
            <ul className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3 text-sm text-[var(--muted)] space-y-1">
              {dashboard.warnings.map(w => (
                <li key={w} className="flex items-start gap-2"><AlertTriangle aria-hidden="true" size={15} className="mt-0.5 text-[var(--neg)] shrink-0" />{w}</li>
              ))}
            </ul>
          )}

          <div className="overflow-x-auto rounded-xl border border-[var(--line)]">
            <RowTable
              caption="Group entities and figures"
              rows={dashboard.members}
              rowKey={m => m.workspaceId}
              tableClassName="w-full text-sm"
              headRowClassName="bg-[var(--surface)] text-[var(--muted)]"
              rowClassName="border-t border-[var(--line)]"
              columns={[
                { header: reportText('r.group-entity', 'Entity'), headClassName: 'text-start p-2', className: 'p-2', cell: m => (<><span className="font-medium">{m.name}</span><span className="block text-xs text-[var(--muted)]">{m.workspaceId}{m.associate ? ' · associate' : ''}{m.share !== 100 ? ` · ${m.share}%` : ''}</span></>) },
                { header: reportText('r.group-profile', 'Profile'), headClassName: 'text-start p-2', className: 'p-2 text-xs text-[var(--muted)]', cell: m => m.profile ? (<><span className="block text-[var(--text)]">{m.profile.legalName || 'No legal name'}</span><span className="block">{m.profile.jurisdiction || 'No jurisdiction'}{m.profile.taxIds?.length ? ` · ${m.profile.taxIds.length} tax id(s)` : ''}</span></>) : 'No entity profile' },
                { header: reportText('r.group-close-status', 'Close status'), headClassName: 'text-start p-2', className: 'p-2 text-xs', cell: m => m.closeStatus ? (<><span className="block font-medium">{m.closeStatus.state === 'hard' ? 'Closed' : m.closeStatus.state === 'soft' ? 'Soft-closed' : m.closeStatus.state === 'partly-open' ? 'Closed, with dates unlocked' : m.closeStatus.state === 'worlds-closed' ? 'Some worlds closed' : 'Open'}</span><span className="block text-[var(--muted)]">{m.closeStatus.month}{m.closeStatus.closedThrough ? ` · through ${m.closeStatus.closedThrough}` : ''}</span></>) : '—' },
                { header: reportText('r.group-income', 'Income'), align: 'right', headClassName: 'text-end p-2', className: 'p-2 font-mono tabular-nums', cell: m => formatCurrency(figuresOf(m).income, m.translated && dashboard.reportingCurrency ? dashboard.reportingCurrency : m.currency) },
                { header: reportText('r.group-expense', 'Expense'), align: 'right', headClassName: 'text-end p-2', className: 'p-2 font-mono tabular-nums', cell: m => formatCurrency(figuresOf(m).expense, m.translated && dashboard.reportingCurrency ? dashboard.reportingCurrency : m.currency) },
                { header: reportText('r.group-net-income', 'Net income'), align: 'right', headClassName: 'text-end p-2', className: 'p-2 font-mono tabular-nums', cell: m => formatCurrency(figuresOf(m).netIncome, m.translated && dashboard.reportingCurrency ? dashboard.reportingCurrency : m.currency) },
                { header: reportText('r.group-assets', 'Assets'), align: 'right', headClassName: 'text-end p-2', className: 'p-2 font-mono tabular-nums', cell: m => formatCurrency(figuresOf(m).totalAssets, m.translated && dashboard.reportingCurrency ? dashboard.reportingCurrency : m.currency) },
                { header: reportText('r.group-equity', 'Equity'), align: 'right', headClassName: 'text-end p-2', className: 'p-2 font-mono tabular-nums', cell: m => formatCurrency(figuresOf(m).totalEquity, m.translated && dashboard.reportingCurrency ? dashboard.reportingCurrency : m.currency) },
              ]}
              footer={dashboard.total && (
                <tr>
                  <td className="p-2" colSpan={2}>Group total ({dashboard.total.currency})</td>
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
              <span className="block text-xs uppercase tracking-wide text-[var(--muted)]">Intercompany</span>
              <span className="block font-medium">{dashboard.intercompany.matched} matched · {dashboard.intercompany.unmatchedCount} unmatched</span>
            </div>
            <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3">
              <span className="block text-xs uppercase tracking-wide text-[var(--muted)]">Eliminations</span>
              {dashboard.total ? (
                <span className="block font-medium">Assets −{formatCurrency(dashboard.total.eliminated.assets, dashboard.total.currency)} · Liabilities −{formatCurrency(dashboard.total.eliminated.liabilities, dashboard.total.currency)}</span>
              ) : <span className="block text-[var(--muted)]">No total in one currency</span>}
            </div>
            <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3">
              <span className="block text-xs uppercase tracking-wide text-[var(--muted)]">Excluded members</span>
              <span className="block font-medium">{dashboard.notIncluded} not open to you</span>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
