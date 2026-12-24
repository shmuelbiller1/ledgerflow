import React, { useMemo, useState } from 'react';
import { Users, Download, Printer, RefreshCw, CalendarClock, CheckCircle2 } from 'lucide-react';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { useAccessReview } from '../../../hooks/useAccessReview';
import {
  ACCESS_REVIEW_HEADERS, ACCESS_ROLE_LABELS, AUDITOR_ACCESS_REVIEW_HEADERS, TWO_STEP_LABELS,
  accessReviewCalendarIcs, accessReviewCsvRows, accessReviewReminderState, auditorAccessReviewCsvRows,
  auditorApprovalSummary, readLastAccessReviewAt, recordAccessReviewCompleted, twoStepLimitNote,
  type AccessReviewRow,
} from '../../../lib/accessReview';
import { TanStackDataGrid } from '../../ui/TanStackDataGrid';
import type { ColumnDef } from '@tanstack/react-table';
import { downloadCsv } from '../../../lib/csvExport';
import { getLocalDateISO } from '../../../lib/utils';
import { EmptyState } from '../../ui/EmptyState';
import { LoadingState } from '../../ui/LoadingState';
import { printElementById } from '../../../lib/printRoot';
import { settingsAccessWords } from '../../../locales/areas/settings-access';
import { useArea } from '../../../locales/useArea';
import { screenLocale } from '../../../lib/monthTitle';

/**
 * Settings → Security → Access review (BJ-03 / C-35). Read-only: who is in the workspace, their
 * role, when they last entered, whether two-step login covers them, and when their role last
 * changed — with CSV and print for an auditor. Owners and accountants only.
 *
 * Every value comes from something the browser already holds: the workspace's people and roles
 * (the same server routes Settings → Team uses) and the audit trail screens already read, so the
 * screen and its CSV say the same thing. See src/lib/accessReview.ts for what the two-step column
 * can and cannot prove.
 */

export default function AccessReviewPanel() {
  const t = useArea(settingsAccessWords);
  const role = useCurrentRole();
  const isGuest = useAuthStore(s => s.isGuest);
  const allowed = !isGuest && (role === 'owner' || role === 'accountant');
  const workspaceId = useAuthStore(s => s.currentWorkspaceId) || '';
  if (isGuest) return <section aria-labelledby="access-review-title" className="p-6 bg-[var(--surface)] border border-[var(--line)] rounded-2xl space-y-2">
    <h2 id="access-review-title" className="text-base font-black text-[var(--text)]">{t('accessReviewPanel.accessReview')}</h2>
    <p className="text-sm text-[var(--muted)]">{t('accessReviewPanel.demoWorkspaceHasNoPeople')}</p>
  </section>;
  return allowed
    ? <ScopedAccessReview key={workspaceId} workspaceId={workspaceId} />
    : <section aria-labelledby="access-review-title" className="p-6 bg-[var(--surface)] border border-[var(--line)] rounded-2xl space-y-2">
      <h2 id="access-review-title" className="text-base font-black text-[var(--text)]">{t('accessReviewPanel.accessReview')}</h2>
      <p className="text-sm text-[var(--muted)]">{t('accessReviewPanel.onlyOwnersAccountantsCanSee')}</p>
    </section>;
}

function ScopedAccessReview({ workspaceId }: { workspaceId: string }) {
  const t = useArea(settingsAccessWords);
  const review = useAccessReview(workspaceId);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const workspaceName = workspace?.name || t('accessReviewPanel.workspace');
  const [lastReviewedAt, setLastReviewedAt] = useState<string | null>(() => readLastAccessReviewAt(workspaceId));
  const reminder = useMemo(() => accessReviewReminderState(lastReviewedAt), [lastReviewedAt]);
  const today = getLocalDateISO();
  const auditorOptions = useMemo(() => ({
    twoPersonRule: workspace?.twoPersonRule === true,
    approvalDelegates: workspace?.approvalDelegates,
    asOfDate: today,
  }), [workspace?.twoPersonRule, workspace?.approvalDelegates, today]);
  const approvalSummary = useMemo(
    () => auditorApprovalSummary(review.status === 'ready' ? review.rows : [], auditorOptions),
    [review.status, review.rows, auditorOptions],
  );
  const exportCsv = () => downloadCsv(`access-review-${today}.csv`, [...ACCESS_REVIEW_HEADERS], accessReviewCsvRows(review.rows));
  const exportAuditorCsv = () => downloadCsv(
    `auditor-access-review-${today}.csv`,
    [...AUDITOR_ACCESS_REVIEW_HEADERS],
    auditorAccessReviewCsvRows(review.rows, auditorOptions),
  );
  const markReviewed = () => setLastReviewedAt(recordAccessReviewCompleted(workspaceId));
  const downloadReminderIcs = () => {
    const ics = accessReviewCalendarIcs(workspaceName, reminder.nextDueDate);
    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `access-review-monthly-${reminder.nextDueDate}.ics`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  /**
   * One row per person: who they are, their role, when they last signed in, whether two-step login is
   * on, and when the role last changed. The person names the row. Every cell prints exactly what the
   * old table printed, and the CSV rows come from the shared `accessReviewCsvRows`, so the export did
   * not gain a second definition.
   */
  const columns: ColumnDef<AccessReviewRow, unknown>[] = [
    { id: 'person', accessorFn: row => `${row.email || row.uid} ${row.uid}`, header: t('accessReviewPanel.person'), cell: info => {
      const row = info.row.original as AccessReviewRow;
      return (
        <div className="min-w-40">
          <div className="font-bold break-all">{row.email || row.uid}</div>
          {row.email && <div className="text-xs text-[var(--muted)] break-all">{row.uid}</div>}
          {row.isSelf && <span className="text-xs font-bold text-[var(--brass-text)]">{t('accessReviewPanel.you')}</span>}
          {row.roleOnly && <div className="text-xs text-[var(--warn)]">{t('accessReviewPanel.roleRecordNotWorkspaceMember')}</div>}
        </div>
      );
    } },
    { id: 'role', accessorFn: row => ACCESS_ROLE_LABELS[row.role], header: t('accessReviewPanel.role') },
    { id: 'signIn', accessorFn: row => (row.lastSignInAt ? row.lastSignInAt.toISOString() : ''), header: t('accessReviewPanel.lastSign'), cell: info => {
      const row = info.row.original as AccessReviewRow;
      return row.lastSignInAt
        ? <time dateTime={row.lastSignInAt.toISOString()}>{row.lastSignInAt.toLocaleString(screenLocale())}</time>
        : <span className="text-[var(--muted)]">{t('accessReviewPanel.notRecentAuditEntries')}</span>;
    } },
    { id: 'twoStep', accessorFn: row => TWO_STEP_LABELS[row.twoStep], header: t('accessReviewPanel.twoStepLogin') },
    { id: 'roleChanged', accessorFn: row => (row.roleChangedAt ? row.roleChangedAt.toISOString() : ''), header: t('accessReviewPanel.roleLastChanged'), cell: info => {
      const row = info.row.original as AccessReviewRow;
      if (!row.roleChangedAt) return <span className="text-[var(--muted)]">{t('accessReviewPanel.noRoleChangeRecorded')}</span>;
      return (
        <>
          <time dateTime={row.roleChangedAt.toISOString()}>{row.roleChangedAt.toLocaleString(screenLocale())}</time>
          {row.roleChangedFrom && row.roleChangedTo && (
            <div className="text-xs text-[var(--muted)]">{ACCESS_ROLE_LABELS[row.roleChangedFrom]} → {ACCESS_ROLE_LABELS[row.roleChangedTo]}{row.roleChangedBy ? ` ${t('accessReviewPanel.by', { roleChangedBy: row.roleChangedBy })}` : ''}</div>
          )}
        </>
      );
    } },
  ];

  return (
    // H-7/AI #10: this panel is the printed sheet (it had no print root, so Print produced the whole
    // application shell). The heading and the table print; the buttons and notices do not.
    <section id="access-review-sheet" data-print-root aria-labelledby="access-review-title" className="p-6 md:p-8 bg-[var(--surface)] border border-[var(--line)] rounded-2xl space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <h2 id="access-review-title" className="text-base font-black text-[var(--text)] flex items-center gap-2">
            <Users aria-hidden="true" size={18} className="text-[var(--brass-text)]" /> {t('accessReviewPanel.accessReview')}
          </h2>
          <p className="text-xs text-[var(--muted)] max-w-2xl">
            {t('accessReviewPanel.whoCanOpenWorkspaceWhat')}
          </p>
        </div>
        <div className="flex flex-wrap gap-2" data-print-hide>
          <button type="button" onClick={exportCsv} disabled={review.status !== 'ready' || review.rows.length === 0}
            className="min-h-11 px-4 border border-[var(--line)] rounded-xl text-xs font-bold flex items-center gap-2 disabled:opacity-50">
            <Download aria-hidden="true" size={14} /> {t('accessReviewPanel.exportCsv')}
          </button>
          <button type="button" onClick={exportAuditorCsv} disabled={review.status !== 'ready' || review.rows.length === 0}
            className="min-h-11 px-4 border border-[var(--line)] rounded-xl text-xs font-bold flex items-center gap-2 disabled:opacity-50">
            <Download aria-hidden="true" size={14} /> {t('accessReviewPanel.auditorCsv')}
          </button>
          <button type="button" onClick={() => printElementById('access-review-sheet')} disabled={review.status !== 'ready'}
            className="min-h-11 px-4 border border-[var(--line)] rounded-xl text-xs font-bold flex items-center gap-2 disabled:opacity-50">
            <Printer aria-hidden="true" size={14} /> {t('accessReviewPanel.print')}
          </button>
          <button type="button" onClick={() => review.reload()} disabled={review.status === 'loading'}
            className="min-h-11 px-4 border border-[var(--line)] rounded-xl text-xs font-bold flex items-center gap-2 disabled:opacity-50">
            <RefreshCw aria-hidden="true" size={14} className={review.status === 'loading' ? 'animate-spin' : ''} /> {t('accessReviewPanel.refresh')}
          </button>
        </div>
      </div>

      {review.status === 'ready' && (
        <div
          data-print-hide
          className={`p-4 rounded-xl border flex flex-wrap items-center justify-between gap-3 ${
            reminder.status === 'ok'
              ? 'border-[var(--pos)]/30/25 bg-[var(--pos)]/5'
              : 'border-[var(--warn-line)]/35 bg-[var(--warn)]/10'
          }`}
        >
          <div className="flex items-start gap-2.5 min-w-0">
            {reminder.status === 'ok'
              ? <CheckCircle2 aria-hidden="true" size={16} className="text-[var(--pos)] mt-0.5 shrink-0" />
              : <CalendarClock aria-hidden="true" size={16} className="text-[var(--warn)] mt-0.5 shrink-0" />}
            <div className="space-y-0.5 text-xs">
              <div className="font-bold text-[var(--text)]">{t('accessReviewPanel.monthlyAccessReviewCadence')}</div>
              <p className="text-[var(--muted)]">{reminder.summary}</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={markReviewed} className="min-h-11 px-3 border border-[var(--line)] bg-[var(--surface)] rounded-xl text-xs font-bold flex items-center gap-1.5">
              <CheckCircle2 aria-hidden="true" size={14} /> {t('accessReviewPanel.markMonthlyReviewDone')}
            </button>
            <button type="button" onClick={downloadReminderIcs} className="min-h-11 px-3 border border-[var(--line)] bg-[var(--surface)] rounded-xl text-xs font-bold flex items-center gap-1.5">
              <CalendarClock aria-hidden="true" size={14} /> {t('accessReviewPanel.monthlyReminderIcs')}
            </button>
          </div>
        </div>
      )}

      {review.status === 'loading' && <LoadingState what={t('accessReviewPanel.workspacePeople')} />}

      {review.status === 'error' && (
        <div role="alert" className="p-4 border border-[var(--neg)]/30/30 bg-[var(--neg)]/5 rounded-xl space-y-2">
          <p className="text-sm text-[var(--text)]">{t('accessReviewPanel.accessReviewCouldNotBe', { error: review.error })}</p>
          <button type="button" onClick={() => review.reload()} className="min-h-11 px-4 border border-[var(--line)] rounded-xl text-xs font-bold">{t('accessReviewPanel.tryAgain')}</button>
        </div>
      )}

      {review.status === 'ready' && review.rows.length === 0 && (
        <EmptyState title={t('accessReviewPanel.noPeopleReviewYet')}
          description={t('accessReviewPanel.workspaceHasNoOwnerMembers')} />
      )}

      {review.status === 'ready' && review.rows.length > 0 && (
        <div className="overflow-x-auto">
          <TanStackDataGrid
            caption={t('accessReviewPanel.accessReviewEveryPersonWorkspace')}
            data={review.rows}
            columns={columns}
            rowHeaderColumn="person"
            pageSize={25}
            searchPlaceholder={t('accessReviewPanel.searchPeopleRolesSignIns')}
            searchLabel={t('accessReviewPanel.searchAccessReview')}
            columnScope="access-review"
            columnLabel={t('accessReviewPanel.accessReviewColumns')}
            columnNames={[t('accessReviewPanel.person'), t('accessReviewPanel.role'), t('accessReviewPanel.lastSign'), t('accessReviewPanel.twoStepLogin'), t('accessReviewPanel.roleLastChanged')]}
            filteredEmptyState={<EmptyState title={t('accessReviewPanel.noPersonMatchesYourSearch')} description={t('accessReviewPanel.tryAnotherNameEmailRole')} />}
          />
        </div>
      )}

      <div className="space-y-2 text-xs text-[var(--muted)]">
        {review.status === 'ready' && <p>{approvalSummary.summary}</p>}
        <p>
          {review.auditTruncated ? t('accessReviewPanel.signRecordedWhenSomeoneEnters') : t('accessReviewPanel.signRecordedWhenSomeoneEnters2')}
        </p>
        <p>{twoStepLimitNote(review.requireTwoStep)}</p>
        <p>{t('accessReviewPanel.csvHoldsTheseRowsIso')}</p>
      </div>
    </section>
  );
}
