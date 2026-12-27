import { TanStackDataGrid } from '../ui/TanStackDataGrid';
import { runCommand, commandErrorMessage } from '../../lib/runCommand';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import React, { useEffect, useMemo, useState } from 'react';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import { formatDate } from '../../lib/utils';
import { practiceWork, type PracticeRow } from '../../lib/practice';
import { computeCloseReadiness, computeFirmNoTouchSummary } from '../../lib/practiceAutomation';
import type { PinnedPage } from '../../lib/pinnedPages';
import { byCodeUnit } from '../../lib/codeUnitOrder';
import { dashboardWords } from '../../locales/areas/dashboard';
import { useArea } from '../../locales/useArea';
import { stateWord } from '../../lib/stateWord';

const MONTHS = () => [dashboardWords.t('practiceView.january'), dashboardWords.t('practiceView.february'), dashboardWords.t('practiceView.march'), dashboardWords.t('practiceView.april'), dashboardWords.t('practiceView.may'), dashboardWords.t('practiceView.june'), dashboardWords.t('practiceView.july'), dashboardWords.t('practiceView.august'), dashboardWords.t('practiceView.september'), dashboardWords.t('practiceView.october'), dashboardWords.t('practiceView.november'), dashboardWords.t('practiceView.december')];
const monthName = (m: string) => `${MONTHS()[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

/**
 * The Practice view (BD-01): every workspace you can open, with what is waiting there (bank lines,
 * banks to log in to again, questions, drafts, last month not closed, the next recurring item),
 * most work first. A count opens that workspace on that screen. Counted by the server from each
 * workspace's own records (src/server/services/practiceService.ts); Data Health is the nightly check's
 * count of serious problems. Type to find one; filter by group.
 */
export default function PracticeView() {
  const t = useArea(dashboardWords);
  const setCurrentWorkspaceId = useAuthStore(s => s.setCurrentWorkspaceId);
  const goToPage = useUIStore(s => s.goToPage);
  const [rows, setRows] = useState<PracticeRow[] | null>(null);
  const [error, setError] = useState('');
  const [find, setFind] = useState('');
  const [group, setGroup] = useState('');
  useEffect(() => {
    let live = true;
    (async () => {
      const body = await runCommand<{ rows?: PracticeRow[] }>({ path: '/api/v1/account/practice' });
      if (!Array.isArray(body.rows)) throw new Error(dashboardWords.t('practiceView.practiceViewCouldNotBe'));
      return body.rows;
    })().then(r => { if (live) { setRows(r); setError(''); } }).catch(err => { if (live) { setRows([]); setError(commandErrorMessage(err, uiLanguageNow())); } });
    return () => { live = false; };
  }, []);
  const groups = useMemo(() => [...new Set((rows || []).flatMap(r => r.groups))].sort(byCodeUnit), [rows]);
  const shown = (rows || []).filter(r => (!group || r.groups.includes(group)) && (!find.trim() || r.name.toLocaleLowerCase().includes(find.trim().toLocaleLowerCase())));
  const firmSummary = useMemo(() => computeFirmNoTouchSummary(shown.map(r => ({
    noTouch: r.noTouch,
    closeReadiness: r.closeReadiness ?? computeCloseReadiness(r),
  }))), [shown]);
  const open = (r: PracticeRow, page: PinnedPage) => { setCurrentWorkspaceId(r.workspaceId); goToPage(page); };
  const count = (r: PracticeRow, n: number, openIt: string, page: PinnedPage) => (n > 0
    ? <button type="button" onClick={() => open(r, page)} className="font-semibold text-[var(--brass-text)] dark:text-[var(--brass-text)] hover:underline">{n}<span className="sr-only"> {openIt}</span></button>
    : <span className="text-[var(--muted)]">0</span>);

  return (
    <section aria-labelledby="practice-title" className="space-y-4 p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 id="practice-title" className="text-xl font-bold text-[var(--text)]">{t('practiceView.allMyBooks')}</h1>
          <p className="text-sm text-[var(--muted)]">{t('practiceView.everySetBooksYouCan')}</p>
        </div>
        {rows !== null && shown.length > 0 && (
          <div className="flex flex-wrap gap-3 text-xs">
            <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2">
              <span className="block text-[var(--muted)]">{t('practiceView.firmNoTouchRate')}</span>
              <span className="font-mono font-bold text-sm text-[var(--text)]">
                {firmSummary.firmNoTouchPercent !== null ? `${firmSummary.firmNoTouchPercent}% (${firmSummary.totalNoTouchLines}/${firmSummary.totalBankLines})` : t('practiceView.noBankLinesYet')}
              </span>
            </div>
            <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2">
              <span className="block text-[var(--muted)]">{t('practiceView.avgCloseReadiness')}</span>
              <span className="font-mono font-bold text-sm text-[var(--text)]">{firmSummary.averageCloseReadiness}/100</span>
            </div>
            <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 py-2">
              <span className="block text-[var(--muted)]">{t('practiceView.booksShown')}</span>
              <span className="font-mono font-bold text-sm text-[var(--text)]">
                {firmSummary.totalClients}
              </span>
            </div>
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-end gap-3 text-sm">
        <label className="flex flex-col gap-1 text-[var(--muted)]">{t('practiceView.find')}
          <input value={find} onChange={e => setFind(e.target.value)} placeholder={t('practiceView.partName')} className="input-field px-2 py-1.5 border border-[var(--line)] rounded bg-[var(--panel)] text-[var(--text)]" />
        </label>
        {groups.length > 0 && (
          <label className="flex flex-col gap-1 text-[var(--muted)]">{t('practiceView.group')}
            <select value={group} onChange={e => setGroup(e.target.value)} className="input-field px-2 py-1.5 border border-[var(--line)] rounded bg-[var(--panel)] text-[var(--text)]">
              <option value="">{t('practiceView.all')}</option>
              {groups.map(g => <option key={g} value={g}>{g}</option>)}
            </select>
          </label>
        )}
      </div>
      {error && <p role="alert" className="text-sm text-[var(--neg)]">{error}</p>}
      {rows === null ? <p role="status" className="text-sm text-[var(--muted)]">{t('dashboardWidgets.loading2')}</p> : (
        <div role="region" aria-label={t('practiceView.allMyBooks')} tabIndex={0} className="overflow-x-auto">
          <TanStackDataGrid
caption={t('practiceView.yourBooksWhatWaitingEach')}
data={shown.map((r) => { const readiness = r.closeReadiness ?? computeCloseReadiness(r);
return { r, readiness }; })}
getRowId={({ r }) => r.workspaceId}
columnScope="practice-books"
columnLabel={t('practiceView.yourBooksWhatWaitingEach')}
rowHeaderColumn="books"
hidePaginationOnSinglePage
enableGlobalFilter={false}
emptyState={<div className="p-4 text-center">{t('practiceView.noBooksMatch')}</div>}
getRowProps={() => ({ className: "border-b border-[var(--line)]/50" })}
columns={[
{ id: 'books', header: t('practiceView.books'), accessorFn: ({ r }) => r.name, cell: ({ row: { original: { r } } }) => (<><button type="button" onClick={() => open(r, { tab: 'dashboard' })} className="font-semibold text-[var(--text)] hover:underline"><bdi>{r.name}</bdi></button>
                    <span className="block text-xs text-[var(--muted)]">{stateWord(r.role)} · {r.currency}{r.groups.length ? ` · ${r.groups.join(', ')}` : ''}{practiceWork(r) === 0 ? ` ${t('practiceView.nothingWaiting')}` : ''}</span></>) },
{ id: 'bank-lines', header: t('practiceView.bankLines'), accessorFn: ({ r }) => r.bankLines, cell: ({ row: { original: { r } } }) => (<div className="text-end tabular-nums">{count(r, r.bankLines, t('practiceView.openBankLines', { name: r.name }), { tab: 'reconciliation' })}</div>) },
{ id: 'bank-logins', header: t('practiceView.bankLogins'), accessorFn: ({ r }) => r.bankLogins, cell: ({ row: { original: { r } } }) => (<div className="text-end tabular-nums">{count(r, r.bankLogins, t('practiceView.openBankLogins', { name: r.name }), { tab: 'banking' })}</div>) },
{ id: 'questions', header: t('practiceView.questions'), accessorFn: ({ r }) => r.questions, cell: ({ row: { original: { r } } }) => (<div className="text-end tabular-nums">{count(r, r.questions, t('practiceView.openQuestions', { name: r.name }), { tab: 'client-queries' })}</div>) },
{ id: 'drafts', header: t('practiceView.drafts'), accessorFn: ({ r }) => r.drafts, cell: ({ row: { original: { r } } }) => (<div className="text-end tabular-nums">{count(r, r.drafts, t('practiceView.openDrafts', { name: r.name }), { tab: 'transactions' })}</div>) },
{ id: 'bills-without-a-file', header: t('practiceView.billsWithoutFile'), accessorFn: ({ r }) => r.billsWithoutFile, cell: ({ row: { original: { r } } }) => (<div className="text-end tabular-nums">{count(r, r.billsWithoutFile, t('practiceView.openBillsWithoutFile', { name: r.name }), { tab: 'purchases' })}</div>) },
{ id: 'data-health', header: t('practiceView.dataHealth'), enableSorting: false, cell: ({ row: { original: { r } } }) => (<div title={r.health ? (t(r.health.warnings === 1 ? 'practiceView.checked1Warning' : 'practiceView.checkedWarnings', { date: formatDate(r.health.checkedAt.slice(0, 10)), warnings: r.health.warnings })) : t('practiceView.notCheckedYet')}>{r.health ? count(r, r.health.serious, t('practiceView.openSeriousProblems', { name: r.name }), { tab: 'data-health' }) : <span className="text-[var(--muted)]">—</span>}</div>) },
{ id: 'no-touch', header: t('practiceView.noTouch'), enableSorting: false, cell: ({ row: { original: { r } } }) => (<div className="text-end tabular-nums">{r.noTouch && r.noTouch.ratePercent !== null ? (
                      <span title={t('practiceView.bankLinesPostedFromRule', { noTouchCount: r.noTouch.noTouchCount, totalBankLines: r.noTouch.totalBankLines })}>
                        {r.noTouch.ratePercent}%
                      </span>
                    ) : (
                      <span className="text-[var(--muted)]">—</span>
                    )}</div>) },
{ id: 'close-ready', header: t('practiceView.closeReady'), enableSorting: false, cell: ({ row: { original: { readiness } } }) => (<div className="text-end tabular-nums">{<span className={readiness.grade === 'ready' ? 'text-[var(--pos)] dark:text-[var(--pos)] font-semibold' : readiness.grade === 'almost_ready' ? 'text-[var(--warn)] dark:text-[var(--warn)]' : 'text-[var(--muted)]'}>
                      {readiness.score}%
                    </span>}</div>) },
{ id: 'last-month', header: t('practiceView.lastMonth'), enableSorting: false, cell: ({ row: { original: { r } } }) => (r.lastMonthClosed ? <span className="text-[var(--muted)]">{t('practiceView.closed', { monthName: monthName(r.lastMonth) })}</span>
                      : <button type="button" onClick={() => open(r, { tab: 'month-end-close' })} className="text-[var(--warn)] dark:text-[var(--warn)] hover:underline">{t('practiceView.open2', { monthName: monthName(r.lastMonth) })}<span className="sr-only"> {t('practiceView.close', { name: r.name })}</span></button>) },
{ id: 'next-recurring', header: t('practiceView.nextRecurring'), enableSorting: false, cell: ({ row: { original: { r } } }) => (r.nextRecurring ? <button type="button" onClick={() => open(r, { tab: 'recurring' })} className="hover:underline">{formatDate(r.nextRecurring.date)}: <bdi>{r.nextRecurring.description}</bdi></button> : <span className="text-[var(--muted)]">—</span>) }
]}
/>
        </div>
      )}
    </section>
  );
}
