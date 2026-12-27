import { monthTitle } from '../../lib/monthTitle';
import React, { useEffect, useMemo, useState } from 'react';
import { Building2 } from 'lucide-react';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { runCommand } from '../../lib/runCommand';
import { monthEnd, type MonthCloseState } from '../../lib/periodLock';
import { groupCloseRows, worldCloseRows, type GroupCloseRow, type WorldCloseRow } from '../../lib/groupClose';
import type { ColumnDef } from '@tanstack/react-table';
import { TanStackDataGrid } from '../ui/TanStackDataGrid';
import type { WorkspaceGroup } from '../../lib/workspaceGroups';
import { closeWords } from '../../locales/areas/close';
import { useArea } from '../../locales/useArea';
import { formatDate } from '../../lib/utils';

/**
 * #1319 Trust (line 90): the close, company by company, in a multi-entity setup.
 *
 * - Path A (one set of books per company, joined in Settings → Groups of books): each member's lock for the month
 *   being closed, read from the same workspace record and `monthCloseState` the close itself uses. A member this
 *   person cannot open is named as such, never guessed.
 * - Path B (several entities as values of the world label inside one set of books): each world value has its own
 *   close state. A whole-book lock still covers every value; one world can be closed, reopened or unlocked alone
 *   from Month-End Close. A value this person cannot see entries for is not listed.
 */

const STATE_TEXT: Record<MonthCloseState, { text: string; tone: string }> = {
  open: { get text() { return closeWords.t('groupCloseStatus.open'); }, tone: 'text-[var(--muted)]' },
  soft: { get text() { return closeWords.t('groupCloseStatus.softClosed'); }, tone: 'text-[var(--warn)]' },
  hard: { get text() { return closeWords.t('groupCloseStatus.closed'); }, tone: 'text-[var(--pos)]' },
  'partly-open': { get text() { return closeWords.t('groupCloseStatus.closedDatesUnlocked'); }, tone: 'text-[var(--warn)]' },
};

export default function GroupCloseStatus({ workspaceId, month }: { workspaceId: string; month: string }) {
  const t = useArea(closeWords);
  const workspaces = useAuthStore(s => s.workspaces) || [];
  const workspace = workspaces.find(w => w.id === workspaceId);
  const transactions = useLedgerStore(s => s.transactions);
  const [groups, setGroups] = useState<WorkspaceGroup[] | null>(null);
  const [error, setError] = useState('');

  const isGuest = useAuthStore(s => s.isGuest && !s.user);

  useEffect(() => {
    let live = true;
    // the demo has no account to hold groups of books
    if (isGuest || !workspaceId) return undefined;
    runCommand<{ groups?: WorkspaceGroup[] }>({ path: '/api/v1/account/groups' })
      .then(data => { if (live) { setGroups(Array.isArray(data?.groups) ? data.groups : []); setError(''); } })
      .catch(err => { if (live) { setGroups([]); setError(err instanceof Error ? err.message : String(err)); } });
    return () => { live = false; };
  }, [workspaceId, isGuest]);

  const mine = useMemo(() => (groups || []).filter(g => g.workspaceIds.includes(workspaceId) && g.workspaceIds.length > 1), [groups, workspaceId]);
  const world = workspace?.dimensions?.find(d => d.isWorld);
  const worldRows = useMemo<WorldCloseRow[]>(() => (world && workspace ? worldCloseRows(workspace, month, world.id, transactions || []) : []), [transactions, world, workspace, month]);
  const worldCount = worldRows.length;
  const worldColumns = useMemo<ColumnDef<WorldCloseRow, unknown>[]>(() => [
    { id: 'world', header: world?.name || t('groupCloseStatus.worldEntity'), accessorFn: row => row.worldId, cell: info => <bdi>{String(info.getValue())}</bdi> },
    {
      id: 'state', header: month,
      accessorFn: row => STATE_TEXT[row.state].text,
      cell: info => <span className={STATE_TEXT[info.row.original.state].tone}>{String(info.getValue())}</span>,
    },
    { id: 'closedThrough', header: t('groupCloseStatus.closedThrough'), accessorFn: row => row.closedThrough || t('groupCloseStatus.nothingClosed'), cell: info => <span className="font-mono text-[var(--muted)]">{formatDate(info.row.original.closedThrough) || String(info.getValue())}</span> },
  ], [month, world, t]);
  const end = monthEnd(month);
  const columns = useMemo<ColumnDef<GroupCloseRow, unknown>[]>(() => [
    {
      id: 'company', header: t('groupCloseStatus.company'),
      accessorFn: row => `${row.state === null ? t('groupCloseStatus.companyYouCannotOpen') : row.name}${row.workspaceId === workspaceId ? ` ${t('groupCloseStatus.theseBooks')}` : ''}`,
      cell: info => <bdi>{String(info.getValue())}</bdi>,
    },
    {
      id: 'state', header: month,
      accessorFn: row => (row.state ? STATE_TEXT[row.state].text : t('groupCloseStatus.notKnown')),
      cell: info => <span className={info.row.original.state ? STATE_TEXT[info.row.original.state].tone : 'text-[var(--muted)]'}>{String(info.getValue())}</span>,
    },
    {
      id: 'closedThrough', header: t('groupCloseStatus.closedThrough'),
      accessorFn: row => (row.state === null ? '—' : row.closedThrough || t('groupCloseStatus.nothingClosed')),
      cell: info => <span className="font-mono text-[var(--muted)]">{formatDate(info.row.original.closedThrough) || String(info.getValue())}</span>,
    },
  ], [month, workspaceId, t]);

  if (!mine.length && worldCount < 2 && !error) return null;

  return (
    <section aria-labelledby="group-close-title" className="ledger-card p-6 bg-[var(--surface)] border border-[var(--line)] rounded-2xl space-y-4">
      <h3 id="group-close-title" className="text-sm font-black text-[var(--text)] flex items-center gap-2">
        <Building2 aria-hidden="true" size={16} className="text-[var(--brass-text)]" /> {t('groupCloseStatus.closeAcrossCompanies')}
      </h3>
      {worldCount >= 2 && (
        <div className="space-y-2">
          <p className="text-xs text-[var(--muted)]">
            {t('groupCloseStatus.theseBooksHoldValuesEach', { worldCount, name: world?.name || t('groupCloseStatus.worldEntity') })}
          </p>
          <p role="status" className="text-xs text-[var(--text)] font-semibold">
            {t('groupCloseStatus.worldsClosedThrough', { count: worldRows.filter(r => r.state === 'hard').length, worldCount, end: formatDate(end) })}
          </p>
          <TanStackDataGrid
            caption={t('groupCloseStatus.closeStateEachWorld', { month: monthTitle(month) })}
            data={worldRows}
            columns={worldColumns}
            rowHeaderColumn="world"
            pageSize={25}
            enableGlobalFilter={worldCount > 10}
            searchLabel={t('groupCloseStatus.searchWorlds')}
            getRowId={row => row.worldId}
          />
        </div>
      )}
      {error && <p role="alert" className="text-xs text-[var(--neg)]">{t('groupCloseStatus.yourGroupsBooksCouldNot', { error })}</p>}
      {mine.map(group => {
        const rows = groupCloseRows(group, month, workspaces);
        const closed = rows.filter(r => r.state === 'hard').length;
        const unknown = rows.filter(r => r.state === null).length;
        return (
          <div key={group.id} className="space-y-2">
            <p role="status" className="text-xs text-[var(--text)] font-semibold">
              {unknown ? t('groupCloseStatus.companiesClosedThroughYouCannot', { name: group.name, closed, count: rows.length, end: formatDate(end), unknown }) : t('groupCloseStatus.companiesClosedThrough', { name: group.name, closed, count: rows.length, end: formatDate(end) })}
            </p>
            <TanStackDataGrid
              caption={t('groupCloseStatus.closeStateEachCompany', { name: group.name, month: monthTitle(month) })}
              data={rows}
              columns={columns}
              rowHeaderColumn="company"
              pageSize={25}
              enableGlobalFilter={rows.length > 10}
              searchLabel={t('groupCloseStatus.searchCompanies')}
              getRowId={row => row.workspaceId}
            />
          </div>
        );
      })}
    </section>
  );
}
