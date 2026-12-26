import { RowTable } from '../ui/RowTable';
/**
 * BD-04 workpapers (AI #3, A-6): on Month-End Close, per account and month — the balance at
 * month end, a note, files and a "reviewed by … on …" mark. Read-only on money: the balances
 * come from the general ledger's own figures (buildWorkpapers in src/lib/workpapers.ts); the
 * note and the review mark are saved on the account document by owners and accountants (the
 * chartAccounts policy limits writes to them); the files go through the attachments service
 * with the month in the label. Nothing is posted.
 */
import React, { useMemo } from 'react';
import { CheckCircle2, ClipboardList } from 'lucide-react';
import { toast } from 'sonner';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { LoadedEntriesOnlyNote } from '../common/LoadedEntriesOnlyNote';
import { useBalanceEntries } from '../../hooks/useBalanceEntries';
import { monthEnd } from '../../lib/periodLock';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { formatCurrency, formatDate } from '../../lib/utils';
import {
  buildWorkpapers,
  clearWorkpaperReview,
  markWorkpaperReviewed,
  setWorkpaperNote,
  workpaperLabel,
  workpaperMonthProblem } from '../../lib/workpapers';
import type { ChartAccount } from '../../types';
import InlineEdit from '../ui/InlineEdit';
import AttachmentsPanel from '../common/AttachmentsPanel';
import { saveChartAccount } from '../../lib/recordWrites';
import { closeWords } from '../../locales/areas/close';
import { useArea } from '../../locales/useArea';
import { monthTitle } from '../../lib/monthTitle';
import { serverWords } from '../../locales/serverAnswer';

/**
 * Save one month's workpaper on the account. Until the database change is applied the guard
 * refuses the new field; that is said with what to do about it (the same pattern as loans).
 */
async function saveWorkpaper(account: ChartAccount, next: ChartAccount): Promise<void> {
  try {
    await saveChartAccount(account.workspaceId, { id: account.id, workpapers: (next.workpapers || {}) as Record<string, Record<string, unknown>> });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/not allowed on chartAccounts/.test(serverWords(message))) {
      throw new Error(closeWords.t('workpapersPanel.workspaceDatabaseHasNotBeen'), { cause: err });
    }
    throw err instanceof Error ? err : new Error(message);
  }
}

export default function WorkpapersPanel({ month, currency }: { month: string; currency?: string }) {
  const t = useArea(closeWords);
  const accounts = useLedgerStore(s => s.accounts);
  const updateAccount = useLedgerStore(s => s.updateAccount);
  const role = useCurrentRole();
  const user = useAuthStore(s => s.user);
  // the chartAccounts policy lets owners and accountants write; everyone else reads
  const canWrite = role === 'owner' || role === 'accountant';
  const problem = workpaperMonthProblem(month);
  // the balances carry the entries that are too old to be loaded, as the general ledger's do
  const { entries: transactions, serverAsOf } = useBalanceEntries(useLedgerStore(s => s.transactions), problem ? undefined : monthEnd(month));
  const result = useMemo(
    () => (problem ? null : buildWorkpapers({ accounts: accounts || [], transactions: transactions || [], month, homeCurrency: currency })),
    [accounts, transactions, month, problem, currency],
  );

  if (problem || !result) {
    return (
      <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-2" aria-labelledby="workpapers">
        <h2 id="workpapers" className="text-lg font-medium text-[var(--text)] flex items-center gap-2">
          <ClipboardList className="w-5 h-5 text-[var(--brass-text)]" aria-hidden="true" /> {t('workpapersPanel.workpapers')}
        </h2>
        <p role="alert" className="text-sm text-[var(--neg)]">{problem}</p>
      </section>
    );
  }

  const { rows, reviewedCount, endDate } = result;
  const label = workpaperLabel(month);
  const byId = new Map((accounts || []).map(a => [a.id, a]));
  const reviewer = (user?.displayName || user?.email || '').trim();

  /** Save on the account and show it at once (the live list would refresh it anyway). */
  const save = async (account: ChartAccount, updated: ChartAccount, success: string) => {
    await saveWorkpaper(account, updated);
    updateAccount(account.id, { workpapers: updated.workpapers || {} });
    toast.success(success);
  };

  const saveNote = (account: ChartAccount) => async (next: string | number) => {
    await save(account, setWorkpaperNote(account, month, String(next)), t('workpapersPanel.noteSaved'));
  };

  const markReviewed = (account: ChartAccount) => async () => {
    if (!reviewer) { toast.error(t('workpapersPanel.signMarkWorkpaperReviewed')); return; }
    try {
      await save(account, markWorkpaperReviewed(account, month, reviewer), t('workpapersPanel.markedReviewed', { reviewer }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('workpapersPanel.reviewMarkWasNotSaved'));
    }
  };

  const unmarkReview = (account: ChartAccount) => async () => {
    try {
      await save(account, clearWorkpaperReview(account, month), t('workpapersPanel.reviewMarkRemoved'));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('workpapersPanel.reviewMarkWasNotRemoved'));
    }
  };

  return (
    <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-4" aria-labelledby="workpapers">
      <div className="flex items-end justify-between gap-4 flex-wrap">
        <div>
          <h2 id="workpapers" className="text-lg font-medium text-[var(--text)] flex items-center gap-2">
            <ClipboardList className="w-5 h-5 text-[var(--brass-text)]" aria-hidden="true" /> {t('workpapersPanel.workpapers')}
          </h2>
          <p className="text-sm text-[var(--muted)] mt-1">
            {t('workpapersPanel.perAccountBalanceEndNote', { monthLabel: monthTitle(month) })}
          </p>
        </div>
        <p className="text-sm text-[var(--muted)]">{t('workpapersPanel.reviewed', { reviewedCount, count: rows.length })}</p>
      </div>

      {!serverAsOf && <LoadedEntriesOnlyNote testId="workpapers-loaded-only" what={t('workpapersPanel.workpapers')} />}
      {rows.length === 0 ? (
        <p className="text-sm text-[var(--muted)]">{t('workpapersPanel.noAccountHasBalanceEnd', { monthLabel: monthTitle(month) })}</p>
      ) : (
        // a table that scrolls sideways can be reached and scrolled with the keyboard
        <div className="overflow-x-auto rounded-xl border border-[var(--line)]" tabIndex={0} role="region" aria-label={t('workpapersPanel.workpapers2', { monthLabel: monthTitle(month) })}>{/* NOSONAR: S6845 — tabIndex on scrollable region is the intentional axe scrollable-region-focusable pattern */}
          <RowTable
caption={<>{t('workpapersPanel.workpapersEachAccountsBalanceIts', { monthLabel: monthTitle(month), endDate: formatDate(endDate) })}</>}
captionClassName={"sr-only"}
tableClassName={"w-full border-collapse text-sm"}
headRowClassName={"bg-[var(--ink)]"}
bodyClassName={''}
rows={rows.flatMap((row) => { const account = byId.get(row.accountId);
                if (!account) return [];
return [{ row, account }]; })}
rowKey={({ row }) => row.accountId}
rowHeaderClassName={''}
rowClassName={"border-t border-[var(--line)] align-top"}
columns={[
{ header: t('closeComparisonPanel.account'), headClassName: "p-3 text-left", className: "p-3 text-left", cell: ({ row }) => (<><span className="block font-medium"><bdi>{row.name}</bdi></span>
                      <span className="block text-xs font-normal text-[var(--muted)]">{row.code}</span></>) },
{ header: <>{t('workpapersPanel.balance', { endDate: formatDate(endDate) })}</>, headClassName: "p-3 text-right whitespace-nowrap", className: "p-3 text-right whitespace-nowrap tabular-nums", cell: ({ row }) => (formatCurrency(row.balanceCents, currency)) },
{ header: t('workpapersPanel.note'), headClassName: "p-3 text-left", className: "p-3 min-w-[16rem]", cell: ({ row, account }) => (<InlineEdit
                        kind="textarea"
                        value={row.note}
                        label={t('workpapersPanel.note2', { name: row.name, month: monthTitle(month) })}
                        placeholder={t('workpapersPanel.addNote')}
                        canEdit={canWrite}
                        onSave={saveNote(account)}
                      />) },
{ header: t('workpapersPanel.files'), headClassName: "p-3 text-left", className: "p-3 min-w-[14rem]", cell: ({ row }) => (<AttachmentsPanel target={{ collection: 'chartAccounts', id: row.accountId, label: `${label}: ${row.name}`, scope: label }} />) },
{ header: t('workpapersPanel.reviewed2'), headClassName: "p-3 text-left", className: "p-3", cell: ({ row, account }) => (row.reviewedBy ? (
                        <div className="space-y-1">
                          <p className="flex items-center gap-1.5 text-[var(--pos)]">
                            <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                            <span>{row.reviewedAt ? t('workpapersPanel.reviewed3', { reviewedBy: row.reviewedBy, reviewedAt: formatDate(row.reviewedAt.slice(0, 10)) }) : t('workpapersPanel.reviewed4', { reviewedBy: row.reviewedBy })}</span>
                          </p>
                          {canWrite && (
                            <button type="button" onClick={() => void unmarkReview(account)()}
                              className="text-xs font-semibold text-[var(--brass-text)] hover:underline">
                              {t('workpapersPanel.removeReview')}
                            </button>
                          )}
                        </div>
                      ) : canWrite ? (
                        <button type="button" onClick={() => void markReviewed(account)()}
                          className="text-xs font-semibold px-2.5 py-1 rounded-lg border border-[var(--line)] text-[var(--text)]">
                          {t('workpapersPanel.markReviewed')}
                        </button>
                      ) : (
                        <span className="text-[var(--faint)]">—</span>
                      )) }
]}
/>
        </div>
      )}

      <p className="text-xs text-[var(--muted)]">
        {t('workpapersPanel.balancesAccountsOwnDirectionAs')}
      </p>
    </section>
  );
}
