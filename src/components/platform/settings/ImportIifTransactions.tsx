/**
 * E-54 (#1477 Q7): the IIF transactions review/preview path.
 *
 * A QuickBooks Desktop IIF file carries TRNS / SPL / ENDTRNS blocks for journals, invoices, bills and
 * payments. This section is the only path that posts them: every group is read, its accounts are
 * checked, and every refused group is named with its line numbers before anything is posted. A
 * balanced, accounted-for group is posted through the existing bulk-posting route
 * (`/api/v1/transactions/bulk`) — the same route and idempotency pattern as the QBO migration wizard,
 * so a retry of the same file replays instead of posting twice. Duplicate re-import is detected by
 * source id: a group whose stable id (workspace + source id) is already in the books is skipped and
 * reported, and the server refuses any that appear anyway. Nothing is ever guessed or silently
 * skipped, and nothing is posted until the review is approved here.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { useBookCurrency } from '../../../hooks/useBookCurrency';
import { runCommand } from '../../../lib/runCommand';
import { formatCurrency, formatDate } from '../../../lib/utils';
import {
  planIifTransactions, iifTransactionIds, iifPostingTransactions,
  type IifTransactionPlan, type ReadyGroup, type RefusedGroup,
} from '../../../lib/iifTransactionPlan';
import { migrationChunks, contentKey } from '../../../lib/migrationImport';
import { ok, failed, type ActionResult } from '../../../lib/serverAction';
import type { IifReadResult } from '../../../lib/iifImport';
import type { IifTransactionGroup } from '../../../lib/iifTransactions';
import { RowTable } from '../../ui/RowTable';
import { isPostable } from '../../../lib/txFilters';
import { settingsImportWords } from '../../../locales/areas/settings-import';
import { useArea } from '../../../locales/useArea';
import { fillNodes } from '../../../locales/fillNodes';

const BATCH_SIZE = 50;
const PREVIEW_LIMIT = 20;
const EMPTY_ACCOUNTS: Array<{ id: string; name?: string }> = [];

interface ImportIifTransactionsProps {
  workspaceId: string;
  userId?: string;
  iif: IifReadResult;
}

interface ImportResult {
  posted: number;
  skipped: number;
}

interface PreviewRow {
  group: IifTransactionGroup;
  ready: ReadyGroup | null;
  refused: RefusedGroup | null;
}

export default function ImportIifTransactions({ workspaceId, userId, iif }: ImportIifTransactionsProps) {
  const words = useArea(settingsImportWords);
  const bookCurrency = useBookCurrency();
  const accounts = useLedgerStore(s => s.accounts) || EMPTY_ACCOUNTS;
  const { loading } = useLedgerCollections('accounts');
  const [idsState, setIdsState] = useState<{ plan: IifTransactionPlan | null; ids: string[] } | null>(null);
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const runRef = useRef<AbortController | null>(null);
  const uid = useAuthStore(s => s.user?.uid);

  useEffect(() => () => runRef.current?.abort(), []);

  const groups = iif.transactions;
  const plan = useMemo(() => planIifTransactions(groups, accounts), [groups, accounts]);

  // ids for the ready groups, in file order — shown in the preview to detect re-imports up front.
  // The state carries the plan it belongs to, so a fresh plan (e.g. accounts just loaded) reads as
  // "not computed yet" until the async computation lands, instead of showing a stale nothing.
  useEffect(() => {
    let current = true;
    const ready = plan.ready;
    void (async () => {
      let next: string[] = [];
      if (ready.length > 0) {
        try { next = await iifTransactionIds(workspaceId, ready); } catch { next = []; }
      }
      if (current) setIdsState({ plan, ids: next });
    })();
    return () => { current = false; };
  }, [workspaceId, plan]);
  const ids = idsState?.plan === plan ? idsState.ids : null;
  const idsLoading = plan.ready.length > 0 && ids === null;

  // Live read from the store: a group already in the books is detected by its id, not by a snapshot
  // taken when this section mounted. Only postable records count — a draft or void entry is not
  // "in the books" and must not swallow a real re-import of that id.
  const transactions = useLedgerStore(s => s.transactions);
  const savedIds = useMemo(() => new Set(transactions.filter(isPostable).map(t => t.id)), [transactions]);

  const previewRows = useMemo<PreviewRow[]>(() => {
    const readyByLine = new Map(plan.ready.map(r => [r.group.line, r]));
    const refusedByLine = new Map(plan.refused.map(r => [r.group.line, r]));
    return groups.slice(0, PREVIEW_LIMIT).map(group => ({
      group,
      ready: readyByLine.get(group.line) ?? null,
      refused: refusedByLine.get(group.line) ?? null,
    }));
  }, [groups, plan.ready, plan.refused]);

  const readyWithIds = useMemo(() => plan.ready.map((entry, index) => ({ entry, id: ids?.[index] || '' })), [plan.ready, ids]);
  const toImport = readyWithIds.filter(({ id }) => id && !savedIds.has(id));
  const alreadySavedCount = readyWithIds.filter(({ id }) => id && savedIds.has(id)).length;
  const pending = toImport.length;

  const importTransactions = async (): Promise<ActionResult<ImportResult>> => {
    if (pending === 0 || importing || runRef.current) return failed(words('importIifTransactions.nothingImport'));
    const controller = new AbortController();
    runRef.current = controller;
    setImporting(true);
    setResult(null);
    try {
      const entries = iifPostingTransactions(
        toImport.map(({ entry }) => entry),
        toImport.map(({ id }) => id),
        { workspaceId, userId: userId || uid || 'system', bookCurrency },
      );
      const chunks = await migrationChunks(workspaceId, entries as Array<{ id: string }>, new Set(), BATCH_SIZE);
      let posted = 0;
      let alreadySaved = readyWithIds.filter(({ id }) => id && savedIds.has(id)).length;
      const alreadyThere = (e: unknown) => /already exists/i.test((e as Error)?.message || '');
      for (const { key: chunkKey, chunk } of chunks) {
        if (controller.signal.aborted) return failed(words('accountArchive.importCancelled'));
        try {
          await runCommand({
            path: '/api/v1/transactions/bulk',
            method: 'POST',
            headers: { 'Idempotency-Key': `iif_${chunkKey}` },
            body: { transactions: chunk, workspaceId },
            signal: controller.signal,
          });
          posted += chunk.length;
        } catch (err) {
          if (!alreadyThere(err)) throw err;
          for (const entry of chunk) {
            // leaving the screen or switching workspaces aborts the controller; do not keep writing
            if (controller.signal.aborted) return failed(words('accountArchive.importCancelled'));
            try {
              await runCommand({
                path: '/api/v1/transactions/bulk',
                method: 'POST',
                headers: { 'Idempotency-Key': `iif_${await contentKey([workspaceId, [entry]])}` },
                body: { transactions: [entry], workspaceId },
                signal: controller.signal,
              });
              posted += 1;
            } catch (one) {
              if (!alreadyThere(one)) throw one;
              alreadySaved += 1;
            }
          }
        }
      }
      if (controller.signal.aborted) return failed(words('accountArchive.importCancelled'));
      toast.success(`${posted === 1 ? words('importIifTransactions.imported1TransactionFromIif') : words('importIifTransactions.importedTransactionsFromIifFile', { posted })}${alreadySaved > 0 ? ` ${words('importIifTransactions.alreadyBooksWereSkipped', { alreadySaved })}` : ''}`);
      setResult({ posted, skipped: alreadySaved });
      return ok({ posted, skipped: alreadySaved });
    } catch (err) {
      if (controller.signal.aborted) return failed(words('accountArchive.importCancelled'));
      toast.error(words('importIifTransactions.failedImportTransactions', { message: (err as Error).message || words('importIifTransactions.unknownError') }));
      return failed(err);
    } finally {
      runRef.current = null;
      if (!controller.signal.aborted) setImporting(false);
    }
  };

  const refusedCount = plan.refused.length;

  return (
    <section className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-4 space-y-3" aria-labelledby="iif-transactions-heading" data-testid="iif-transactions-section">
      <h3 id="iif-transactions-heading" className="text-sm font-bold text-[var(--text)]">{words('importIifTransactions.transactionsFile')}</h3>
      <p className="text-xs text-[var(--muted)]">
        {fillNodes(words('importIifTransactions.everyTrnsSplEndtrnsBlock'), { count: <strong>{plan.ready.length}</strong>, refusedCount: <strong className={refusedCount > 0 ? 'text-[var(--neg)]' : undefined}>{refusedCount}</strong> })}
      </p>

      {loading && (
        <p className="text-xs text-[var(--muted)]">{words('importIifTransactions.checkingChartAccountsReviewOnly')}</p>
      )}

      {!loading && groups.length === 0 && (
        <p className="text-xs text-[var(--muted)]">{words('importIifTransactions.fileCarriesNoTransactionsLists')}</p>
      )}

      {!loading && groups.length > 0 && (
        <>
          {refusedCount > 0 && (
            <div className="text-xs text-[var(--neg)] space-y-1" role="alert" aria-label={words('importIifTransactions.refusedTransactionGroups')}>
              <p className="font-semibold">{words('importIifTransactions.refusedGroupsListedLineNumbers', { refusedCount })}</p>
              <ul className="space-y-0.5">
                {plan.refused.map(({ group, reasons }) => (
                  <li key={group.line}><span className="font-mono">{words('importIifTransactions.line', { line: group.line })}</span>{group.type ? ` (${group.type})` : ''}: {reasons.join('; ')}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="overflow-auto border border-[var(--line)] rounded-xl max-h-96" role="region" aria-label={words('importIifTransactions.firstTransactionsFile')} tabIndex={0}>
            <RowTable
              caption={words('importIifTransactions.firstTransactionsFile')}
              captionClassName="sr-only"
              tableClassName="w-full text-xs"
              headRowClassName="bg-[var(--panel)] text-[var(--muted)]"
              bodyClassName=""
              rows={previewRows}
              rowKey={row => `${row.group.line}-${row.group.type}`}
              rowHeaderColumn={false}
              rowClassName={row => (row.refused ? 'border-t border-[var(--line)] bg-[var(--neg-soft,var(--panel))]' : 'border-t border-[var(--line)]')}
              columns={[
                { header: words('importIifTransactions.line2'), headClassName: 'text-left px-3 py-2', className: 'px-3 py-1.5 font-mono', cell: row => row.group.line },
                { header: words('importIifTransactions.type'), headClassName: 'text-left px-3 py-2', className: 'px-3 py-1.5', cell: row => row.group.type || '—' },
                { header: words('importIifTransactions.date'), headClassName: 'text-left px-3 py-2', className: 'px-3 py-1.5', cell: row => formatDate(row.group.date) || '—' },
                { header: words('importIifTransactions.description'), headClassName: 'text-left px-3 py-2', className: 'px-3 py-1.5', cell: row => row.group.memo || row.group.name || '—' },
                { header: words('importIifTransactions.amount'), headClassName: 'text-right px-3 py-2', className: 'px-3 py-1.5 text-right tabular-nums', cell: row => formatCurrency(row.group.amountCents, bookCurrency) },
                { header: words('importIifTransactions.account'), headClassName: 'text-left px-3 py-2', className: 'px-3 py-1.5', cell: row => row.group.account || '—' },
                {
                  header: words('importIifTransactions.result'), headClassName: 'text-left px-3 py-2', className: 'px-3 py-1.5',
                  cell: row => (row.refused
                    ? <span className="inline-flex items-start gap-1 text-[var(--neg)]"><AlertCircle size={12} className="mt-0.5 shrink-0" aria-hidden="true" />{words('importIifTransactions.willBeRefused', { reasons: row.refused.reasons[0] })}</span>
                    : <span className="inline-flex items-center gap-1 text-[var(--pos)]"><CheckCircle2 size={12} aria-hidden="true" />{words('importIifTransactions.passedFileChecks')}</span>),
                },
              ]}
            />
          </div>

          <p className="text-xs text-[var(--muted)]">
            {words('importIifTransactions.nothingPostedUntilYouChoose')}
            {alreadySavedCount > 0 && <> {fillNodes(words('importIifTransactions.theseTransactionsAlreadyBooksWill'), { alreadySavedCount: <strong className="text-[var(--neg)]">{alreadySavedCount}</strong> })}</>}
          </p>

          <p className="text-xs text-[var(--muted)]">
            {words('importIifTransactions.invoicesBillsPostAsPlain')}
          </p>

          <button
            type="button"
            disabled={importing || idsLoading || pending === 0}
            aria-busy={importing || idsLoading || undefined}
            onClick={() => { void importTransactions(); }}
            className="px-4 py-2 rounded-lg bg-[var(--brass)] text-sm font-bold text-[var(--on-brass)] disabled:opacity-50 inline-flex items-center gap-2"
          >
            {importing && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
            {importing ? words('importIifTransactions.importing') : idsLoading ? words('importIifTransactions.checkingExistingTransactions') : pending > 0 ? pending === 1 ? words('importIifTransactions.import1Transaction') : words('importIifTransactions.importTransactions', { pending }) : words('importIifTransactions.nothingNewImport')}
          </button>

          {result && (
            <p className="text-sm text-[var(--text)]" role="status">
              {result.posted === 1 ? words('importIifTransactions.imported1TransactionFromIif') : words('importIifTransactions.importedTransactionsFromIifFile', { posted: result.posted })}
              {result.skipped > 0 && <> {words('importIifTransactions.alreadyBooksSkipped', { skipped: result.skipped })}</>}
            </p>
          )}
        </>
      )}
    </section>
  );
}
