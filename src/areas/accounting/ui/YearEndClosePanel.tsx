/**
 * F-19: the real year-end close on Month-End Close. One closing entry per company (or once for
 * the whole books), dated the last day of the year. Owners can reopen a closed year with a reason;
 * the closing entry is reversed and the audit trail keeps the reason.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Lock, Undo2 } from 'lucide-react';
import { runCommand } from '../../../lib/runCommand';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { serverAnswer } from '../../../locales/serverAnswer';
import { closeWords } from '../../../locales/areas/close';
import { useArea } from '../../../locales/useArea';
import { formatDate } from '../../../lib/utils';

interface ClosingRow {
  id: string;
  company?: string | null;
  companyName?: string;
  status?: string;
  closedAt?: string;
  closedBy?: string;
  reopenedAt?: string;
  reopenedBy?: string;
  reopenReason?: string;
  netIncomeCents?: number;
  reversalEntryId?: string;
  entryId?: string;
  yearEnd?: string;
}

interface CloseResult {
  message?: string;
  entries?: Array<{ id?: string }>;
}

interface ReopenResult {
  message?: string;
  entries?: Array<{ id?: string }>;
}

function appendEntries(entries: Array<{ id?: string }> | undefined) {
  if (!Array.isArray(entries) || !entries.length) return;
  const store = useLedgerStore.getState();
  const byId = new Map((store.transactions || []).map(tx => [tx.id, tx]));
  for (const entry of entries) {
    if (entry && entry.id) byId.set(entry.id, entry as never);
  }
  store.setTransactions([...byId.values()]);
}

function formatDay(value?: string): string {
  if (!value) return '';
  const day = value.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? formatDate(day) : day;
}

export default function YearEndClosePanel({
  workspaceId,
  closingDate,
  company,
  companyName,
  role,
  onChanged,
}: {
  workspaceId: string;
  closingDate: string;
  /** The chosen scope's company value; empty closes the whole books. */
  company?: string;
  companyName?: string;
  role: string;
  onChanged?: () => void;
}) {
  const t = useArea(closeWords);
  const year = closingDate.slice(0, 4);
  const canClose = role === 'owner';
  const canReopen = role === 'owner';
  const [records, setRecords] = useState<ClosingRow[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [loadVersion, setLoadVersion] = useState(0);

  const load = useCallback(async () => {
    if (!workspaceId) return;
    try {
      const res = await runCommand<{ yearEndClosings?: ClosingRow[] } | null>({
        path: `/api/v1/transactions/period-closings?workspaceId=${encodeURIComponent(workspaceId)}`,
      });
      const rows = Array.isArray(res?.yearEndClosings) ? res!.yearEndClosings! : [];
      setRecords(rows.filter(row => row && String(row.yearEnd || closingDate).slice(0, 10) === closingDate));
    } catch {
      setRecords([]);
    }
  }, [workspaceId, closingDate]);

  useEffect(() => { void load(); }, [load, loadVersion]);

  const closeYear = async () => {
    if (busy) return;
    setBusy('close');
    try {
      const res = await runCommand<{ status?: string; data?: CloseResult }>({
        path: '/api/v1/commands/period.yearendclose',
        method: 'POST',
        body: { workspaceId, input: { closingDate, ...(company ? { company } : {}) } },
        headers: { 'Idempotency-Key': globalThis.crypto.randomUUID() },
      });
      const result = res?.data ?? (res as unknown as CloseResult);
      appendEntries(result?.entries);
      toast.success(serverAnswer(result?.message) || t('yearEndClosePanel.yearClosed', { year }));
      setLoadVersion(v => v + 1);
      onChanged?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('yearEndClosePanel.didNotWork'));
    } finally {
      setBusy(null);
    }
  };

  const reopenYear = async (record?: ClosingRow) => {
    if (busy || reason.trim().length < 5) return;
    setBusy(record?.id || 'reopen-all');
    try {
      const res = await runCommand<{ status?: string; data?: ReopenResult }>({
        path: '/api/v1/commands/period.yearendreopen',
        method: 'POST',
        body: {
          workspaceId,
          input: {
            closingDate,
            ...(record?.company ? { company: record.company } : {}),
            reason: reason.trim(),
          },
        },
        headers: { 'Idempotency-Key': globalThis.crypto.randomUUID() },
      });
      const result = res?.data ?? (res as unknown as ReopenResult);
      appendEntries(result?.entries);
      toast.success(serverAnswer(result?.message) || t('yearEndClosePanel.yearReopened', { year }));
      setReason('');
      setLoadVersion(v => v + 1);
      onChanged?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('yearEndClosePanel.didNotWork'));
    } finally {
      setBusy(null);
    }
  };

  const activeRecords = records.filter(row => row.status === 'closed');
  const hasClosed = activeRecords.length > 0;
  const wholeBooks = !company;
  const reopenAll = wholeBooks && activeRecords.length > 1;

  return (
    <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-3" aria-labelledby="year-end-close">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h2 id="year-end-close" className="text-lg font-medium text-[var(--text)] flex items-center gap-2">
            <Lock className="w-5 h-5" aria-hidden="true" /> {t('yearEndClosePanel.title')} {year}
          </h2>
          <p className="text-sm text-[var(--muted)] mt-1">
            {t('yearEndClosePanel.intro', { year, closingDate: formatDay(closingDate) })}
          </p>
          <p className="text-xs text-[var(--muted)] mt-1">
            {company ? t('yearEndClosePanel.forCompany', { company: companyName || company }) : t('yearEndClosePanel.wholeBooks')}
          </p>
        </div>
        {canClose && (
          <button
            type="button"
            onClick={() => void closeYear()}
            disabled={busy !== null}
            aria-busy={busy === 'close'}
            className="px-4 py-2 rounded-lg bg-[var(--brass)] text-[var(--ink)] text-sm font-bold disabled:opacity-50 inline-flex items-center gap-2"
          >
            <Lock className="w-4 h-4" aria-hidden="true" />
            {busy === 'close' ? t('yearEndClosePanel.closing') : t('yearEndClosePanel.closeYear')}
          </button>
        )}
      </div>

      {!canClose && (
        <p className="text-sm text-[var(--muted)]">{t('yearEndClosePanel.onlyOwnerCanClose')}</p>
      )}

      {records.length > 0 && (
        <ul className="divide-y divide-[var(--line)] text-sm">
          {records.map(row => (
            <li key={row.id} className="py-2 flex items-start justify-between gap-3 flex-wrap">
              <div>
                <p className="font-semibold text-[var(--text)]">
                  {row.companyName || row.company || t('yearEndClosePanel.wholeBooks')} · {row.status === 'closed' ? t('yearEndClosePanel.statusClosed') : row.status === 'reopened' ? t('yearEndClosePanel.statusReopened') : row.status || ''}
                </p>
                <p className="text-xs text-[var(--muted)]">
                  {row.closedAt ? t('yearEndClosePanel.closedOnBy', { date: formatDay(row.closedAt), by: row.closedBy || '' }) : ''}
                  {row.status === 'reopened' && row.reopenedAt ? ` · ${t('yearEndClosePanel.reopenedOnBy', { date: formatDay(row.reopenedAt), by: row.reopenedBy || '' })}` : ''}
                  {row.status === 'reopened' && row.reopenReason ? ` · ${row.reopenReason}` : ''}
                </p>
              </div>
              {row.status === 'closed' && canReopen && !reopenAll && (
                <button
                  type="button"
                  onClick={() => void reopenYear(row)}
                  disabled={busy !== null || reason.trim().length < 5}
                  aria-busy={busy === row.id}
                  className="px-3 py-1.5 rounded-lg border border-[var(--line)] text-xs font-semibold text-[var(--text)] disabled:opacity-50 inline-flex items-center gap-1.5"
                >
                  <Undo2 className="w-3.5 h-3.5" aria-hidden="true" />
                  {busy === row.id ? t('yearEndClosePanel.reopening') : t('yearEndClosePanel.reopenYear')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {canReopen && hasClosed && (
        <div className="space-y-2 border-t border-[var(--line)] pt-3">
          <label htmlFor="year-end-reopen-reason" className="block text-xs font-semibold text-[var(--muted)]">
            {t('yearEndClosePanel.reasonReopening')}
          </label>
          <div className="flex gap-2 flex-wrap items-center">
            <input
              id="year-end-reopen-reason"
              value={reason}
              onChange={e => setReason(e.target.value)}
              placeholder={t('yearEndClosePanel.reasonPlaceholder')}
              className="input-field flex-1 min-w-[16rem] px-3 py-2 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-sm text-[var(--text)]"
            />
            {reopenAll && (
              <button
                type="button"
                onClick={() => void reopenYear()}
                disabled={busy !== null || reason.trim().length < 5}
                aria-busy={busy === 'reopen-all'}
                className="px-4 py-2 rounded-lg border border-[var(--line)] text-sm font-semibold text-[var(--text)] disabled:opacity-50 inline-flex items-center gap-2"
              >
                <Undo2 className="w-4 h-4" aria-hidden="true" />
                {busy === 'reopen-all' ? t('yearEndClosePanel.reopening') : t('yearEndClosePanel.reopenYear')}
              </button>
            )}
          </div>
          <p className="text-xs text-[var(--muted)]">{t('yearEndClosePanel.reopenChanges')}</p>
        </div>
      )}
    </section>
  );
}
