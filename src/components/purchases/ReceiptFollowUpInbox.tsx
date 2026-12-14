import { useEffect, useId, useRef, useState } from 'react';
import { AlertTriangle, Clock3, Download, ExternalLink, FileText, Inbox, RotateCw, Search, X } from 'lucide-react';
import { useDialog } from '../../hooks/useDialog';
import { useAuthStore } from '../../stores/useAuthStore';
import { getDoc, doc } from '../../lib/db/firestore';
import { db } from '../../firebase';
import { runCommand } from '../../lib/runCommand';
import { attachmentPreviewKind } from '../../lib/attachments';
import type { Attachment } from '../../lib/attachments';
import { safeDownloadDocumentUrl, safeEmbeddedDocumentUrl } from '../../lib/documentUrl';
import { normalizeSearchText } from '../../lib/textNormalization';
import { formatCurrency } from '../../lib/utils';
import { receiptDocumentMatches, type ReceiptFollowUpResult, type ReceiptFollowUpRow } from '../../lib/receiptFollowUp';
import { downloadCsv } from '../../lib/csvExport';
import { RECEIPT_FOLLOW_UP_CSV_HEADERS, receiptFollowUpCsvFilename, receiptFollowUpCsvRows } from '../../lib/receiptFollowUpCsv';
import { LoadingState } from '../ui/LoadingState';

type LoadState = 'loading' | 'ready' | 'failed';
type BankStatusFilter = 'all' | 'unmatched' | 'not-checked';

function parseReceiptFollowUp(raw: unknown): ReceiptFollowUpResult {
  if (!raw || typeof raw !== 'object') throw new Error('The receipt follow-up answer was not in the expected format.');
  const envelope = raw as { status?: unknown; data?: unknown };
  if (envelope.status !== 'success' || !envelope.data || typeof envelope.data !== 'object') {
    throw new Error('The receipt follow-up answer was not in the expected format.');
  }
  const data = envelope.data as Partial<ReceiptFollowUpResult>;
  if (!Array.isArray(data.rows) || !data.complete || typeof data.truncated !== 'boolean'
    || typeof data.rowLimitReached !== 'boolean' || typeof data.cutoffAt !== 'string' || typeof data.asOf !== 'string') {
    throw new Error('The receipt follow-up answer was incomplete. Try again.');
  }
  return data as ReceiptFollowUpResult;
}

function isStillCurrent(workspaceId: string, uid: string): boolean {
  const state = useAuthStore.getState();
  return state.currentWorkspaceId === workspaceId && state.user?.uid === uid;
}

type ReceiptReader = (workspaceId: string, row: ReceiptFollowUpRow) => Promise<Attachment>;

async function readReceiptDocument(workspaceId: string, row: ReceiptFollowUpRow): Promise<Attachment> {
  // The metadata list is only a pointer. Re-read the file by id through the workspace RLS boundary,
  // then verify both its workspace and bill link before any file URL is rendered.
  const snapshot = await getDoc(doc(db, 'documents', row.attachmentId));
  const data = snapshot.exists() ? snapshot.data() : undefined;
  if (!receiptDocumentMatches(data, workspaceId, row)) {
    throw new Error('This receipt is no longer available in the open workspace. Refresh the inbox and try again.');
  }
  return { ...data, id: row.attachmentId };
}

export function ReceiptFollowUpInbox({ readReceipt = readReceiptDocument }: { readReceipt?: ReceiptReader } = {}) {
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const uid = useAuthStore(s => s.user?.uid);
  return <ReceiptFollowUpSession key={`${workspaceId || ''}:${uid || ''}`} workspaceId={workspaceId} uid={uid} readReceipt={readReceipt} />;
}

function ReceiptFollowUpSession({ workspaceId, uid, readReceipt }: {
  workspaceId: string | null;
  uid: string | undefined;
  readReceipt: ReceiptReader;
}) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const { dialogProps, titleId } = useDialog(close, open);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={!workspaceId || !uid}
        className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 text-sm font-semibold text-[var(--text)] hover:bg-[var(--elevated)] disabled:opacity-50"
      >
        <Inbox size={16} aria-hidden="true" /> Receipts to match
      </button>
      {open && workspaceId && uid && (
        <ReceiptFollowUpDialog
          key={`${workspaceId}:${uid}`}
          workspaceId={workspaceId}
          uid={uid}
          dialogProps={dialogProps}
          titleId={titleId}
          onClose={close}
          readReceipt={readReceipt}
        />
      )}
    </>
  );
}

function ReceiptFollowUpDialog({
  workspaceId,
  uid,
  dialogProps,
  titleId,
  onClose,
  readReceipt,
}: {
  workspaceId: string;
  uid: string;
  dialogProps: React.HTMLAttributes<HTMLDivElement>;
  titleId: string;
  onClose: () => void;
  readReceipt: ReceiptReader;
}) {
  const [state, setState] = useState<LoadState>('loading');
  const [result, setResult] = useState<ReceiptFollowUpResult | null>(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<Attachment | null>(null);
  const previewOpenerRef = useRef<HTMLButtonElement | null>(null);
  const [openingId, setOpeningId] = useState('');
  const [filter, setFilter] = useState('');
  const [bankStatusFilter, setBankStatusFilter] = useState<BankStatusFilter>('all');
  const [retry, setRetry] = useState(0);
  const previewTitleId = useId();
  const previewCloseButtonRef = useRef<HTMLButtonElement>(null);
  const previewFrameRef = useRef<HTMLIFrameElement>(null);
  const { dialogProps: previewProps } = useDialog(() => setSelected(null), Boolean(selected));

  useEffect(() => {
    if (selected || !previewOpenerRef.current) return;
    const opener = previewOpenerRef.current;
    previewOpenerRef.current = null;
    if (opener.isConnected) opener.focus();
  }, [selected]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    runCommand<ReceiptFollowUpResult>({
      path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/receipt-follow-up`,
      signal: controller.signal,
      parse: parseReceiptFollowUp,
    }).then(payload => {
      if (!active || !isStillCurrent(workspaceId, uid)) return;
      setResult(payload);
      setState('ready');
    }).catch(failure => {
      if (!active || controller.signal.aborted || !isStillCurrent(workspaceId, uid)) return;
      setError(failure instanceof Error ? failure.message : 'The receipt follow-up could not be loaded.');
      setState('failed');
    });
    return () => { active = false; controller.abort(); };
  }, [workspaceId, uid, retry]);


  const exportVisibleRows = () => {
    if (!result || visibleRows.length === 0) return;
    downloadCsv(receiptFollowUpCsvFilename(result.asOf), [...RECEIPT_FOLLOW_UP_CSV_HEADERS], receiptFollowUpCsvRows(visibleRows));
  };

  const openReceipt = async (row: ReceiptFollowUpRow, opener: HTMLButtonElement) => {
    if (openingId) return;
    setOpeningId(row.attachmentId);
    setError('');
    try {
      const receipt = await readReceipt(workspaceId, row);
      if (!isStillCurrent(workspaceId, uid)) return;
      previewOpenerRef.current = opener;
      setSelected(receipt);
    } catch (failure) {
      if (isStillCurrent(workspaceId, uid)) setError(failure instanceof Error ? failure.message : 'The receipt could not be opened.');
    } finally {
      setOpeningId('');
    }
  };

  const selectedKind = selected ? attachmentPreviewKind(selected) : null;
  const previewUrl = selected ? safeEmbeddedDocumentUrl(selected.fileUrl) : null;
  const downloadUrl = selected ? safeDownloadDocumentUrl(selected.fileUrl) : null;
  const normalizedFilter = normalizeSearchText(filter.trim());
  const allRows = result?.rows ?? [];
  const unmatchedCount = allRows.filter(row => row.bankStatus === 'unmatched').length;
  const notCheckedCount = allRows.length - unmatchedCount;
  const visibleRows = allRows.filter(row => (bankStatusFilter === 'all' || row.bankStatus === bankStatusFilter)
    && (!normalizedFilter || [row.receiptName, row.vendorName, row.billNumber, row.billId]
      .some(value => normalizeSearchText(value).includes(normalizedFilter))));

  return (
    <div {...dialogProps} role="dialog" aria-modal="true" aria-labelledby={titleId}
      className="fixed inset-0 z-[500] flex items-center justify-center bg-black/60 p-3 sm:p-6">
      <section className="relative flex max-h-[92dvh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--surface)] shadow-2xl">
        <header className="flex flex-col gap-4 border-b border-[var(--line)] p-4 sm:flex-row sm:items-start sm:justify-between sm:p-6">
          <div className="min-w-0">
            <h2 id={titleId} className="text-xl font-bold text-[var(--text)]">Receipt follow-up</h2>
            <p className="mt-1 text-sm text-[var(--muted)]">Receipts at least 14 days old with a bill payment that has no confirmed bank-line match, oldest first.</p>
          </div>
          <div className="flex items-center gap-2 self-end sm:shrink-0">
            {state === 'ready' && <button type="button" onClick={exportVisibleRows} disabled={visibleRows.length === 0}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--line)] px-3 text-sm font-semibold hover:bg-[var(--elevated)] disabled:opacity-50"
              aria-label="Export visible receipts as CSV">
              <Download size={15} aria-hidden="true" /> Export CSV
            </button>}
            {state === 'ready' && <button type="button" onClick={() => { setError(''); setState('loading'); setRetry(value => value + 1); }}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--line)] px-3 text-sm font-semibold hover:bg-[var(--elevated)]" aria-label="Refresh receipt follow-up">
              <RotateCw size={15} aria-hidden="true" /> Refresh
            </button>}
            <button type="button" onClick={onClose} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg hover:bg-[var(--elevated)]" aria-label="Close receipt follow-up">
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-auto p-4 sm:p-6">
          {state === 'loading' && <LoadingState what="receipt follow-up" />}
          {state === 'failed' && (
            <div role="alert" className="rounded-xl border border-[var(--line)] p-4">
              <p className="font-semibold text-[var(--text)]">Couldn't load receipt follow-up.</p>
              <p className="mt-1 text-sm text-[var(--muted)]">{error}</p>
              <button type="button" onClick={() => { setResult(null); setError(''); setState('loading'); setRetry(value => value + 1); }} className="mt-3 inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--line)] px-4 text-sm font-semibold">
                <RotateCw size={15} aria-hidden="true" /> Try again
              </button>
            </div>
          )}
          {state === 'ready' && result && (
            <>
              <p className="mb-3 text-xs text-[var(--muted)]">Checked {new Date(result.asOf).toLocaleString()} · follow-up age cutoff {new Date(result.cutoffAt).toLocaleDateString()}</p>
              {result.truncated && (
                <div role="status" className="mb-4 flex gap-2 rounded-xl border border-amber-400/60 bg-amber-50 p-3 text-sm text-amber-950 dark:bg-amber-950/30 dark:text-amber-100">
                  <AlertTriangle size={17} className="mt-0.5 shrink-0" aria-hidden="true" />
                  <p>
                    {result.rowLimitReached && <>The inbox reached its {result.rows.length}-row display limit, so newer receipts may be omitted. </>}
                    {Object.values(result.complete).some(value => !value) && <>Some records could not be checked because a source reached its read limit. </>}
                    Rows marked “Not checked” are not confirmed unmatched; the list may be incomplete.
                  </p>
                </div>
              )}
              {error && <p role="alert" className="mb-3 text-sm text-[var(--neg)]">{error}</p>}
              {result.rows.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--line)] p-8 text-center">
                  <Clock3 size={24} className="mx-auto text-[var(--muted)]" aria-hidden="true" />
                  <p className="mt-3 font-semibold text-[var(--text)]">No older receipts need bank matching.</p>
                  <p className="mt-1 text-sm text-[var(--muted)]">This inbox includes only receipts at least 14 days old on bills with a payment to reconcile.</p>
                </div>
              ) : (
                <>
                  <div role="group" aria-label="Filter by bank match status" className="mb-3 flex flex-wrap gap-2">
                    {([
                      { id: 'all', label: 'All', count: allRows.length },
                      { id: 'unmatched', label: 'No match', count: unmatchedCount },
                      { id: 'not-checked', label: 'Not checked', count: notCheckedCount },
                    ] as const).map(option => (
                      <button key={option.id} type="button" aria-pressed={bankStatusFilter === option.id}
                        onClick={() => setBankStatusFilter(option.id)}
                        className={`min-h-10 rounded-full border px-3 text-sm font-semibold ${bankStatusFilter === option.id
                          ? 'border-[var(--ink)] bg-[var(--ink)] text-white'
                          : 'border-[var(--line)] text-[var(--text)] hover:bg-[var(--elevated)]'}`}>
                        {option.label} <span className="tabular-nums">{option.count}</span>
                      </button>
                    ))}
                  </div>
                  <label className="mb-2 flex min-h-11 items-center gap-2 rounded-lg border border-[var(--line)] px-3 focus-within:ring-2 focus-within:ring-[var(--accent)]">
                    <Search size={16} className="shrink-0 text-[var(--muted)]" aria-hidden="true" />
                    <input
                      type="search"
                      value={filter}
                      onChange={event => setFilter(event.target.value)}
                      placeholder="Search receipts, vendors, or bills"
                      aria-label="Search receipts, vendors, or bills"
                      className="min-w-0 flex-1 bg-transparent text-sm text-[var(--text)] outline-none placeholder:text-[var(--muted)]"
                    />
                  </label>
                  <p className="mb-1 text-xs text-[var(--muted)]" aria-live="polite">
                    Showing {visibleRows.length} of {result.rows.length} receipts
                  </p>
                  {visibleRows.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-[var(--line)] p-6 text-center">
                      <p className="text-sm text-[var(--muted)]">
                        {normalizedFilter ? <>No receipts match “{filter.trim()}” in this status filter.</> : 'No receipts in this status filter.'}
                      </p>
                      <button type="button" onClick={() => { setFilter(''); setBankStatusFilter('all'); }}
                        className="mt-2 min-h-10 rounded-lg px-3 text-sm font-semibold text-[var(--text)] underline underline-offset-2">
                        Clear filters
                      </button>
                    </div>
                  ) : (
                    <ul aria-label="Receipts awaiting bank-line matching" className="divide-y divide-[var(--line)]">
                      {visibleRows.map(row => (
                        <li key={row.attachmentId} className="grid gap-3 py-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <FileText size={16} className="shrink-0 text-[var(--muted)]" aria-hidden="true" />
                              <span className="break-words font-semibold text-[var(--text)]"><bdi>{row.receiptName}</bdi></span>
                              <span className="text-xs text-[var(--muted)]">{row.ageDays} days old · received {row.receivedAt.slice(0, 10)}</span>
                            </div>
                            <p className="mt-1 text-sm text-[var(--muted)]"><bdi>{row.vendorName}</bdi> · Bill <bdi>{row.billNumber}</bdi>
                              {row.amountCents !== null && row.currency ? ` · ${formatCurrency(row.amountCents, row.currency)}` : ''}
                            </p>
                            <p className={`mt-1 text-xs font-semibold ${row.bankStatus === 'unmatched' ? 'text-amber-700 dark:text-amber-300' : 'text-[var(--muted)]'}`}>
                              {row.bankStatus === 'unmatched' ? 'No bank line matched' : 'Bank match not checked'}
                            </p>
                          </div>
                          <button type="button" onClick={event => void openReceipt(row, event.currentTarget)} disabled={openingId === row.attachmentId}
                            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-[var(--line)] px-4 text-sm font-semibold hover:bg-[var(--elevated)] disabled:opacity-50">
                            <ExternalLink size={15} aria-hidden="true" /> {openingId === row.attachmentId ? 'Opening…' : 'Open receipt'}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </>
          )}
        </div>
        {selected && (
          <div {...previewProps} onBlurCapture={event => {
              const destination = event.relatedTarget;
              if (destination && destination !== previewFrameRef.current) return;
              requestAnimationFrame(() => {
                if (document.activeElement === previewFrameRef.current || document.activeElement === document.body) {
                  previewCloseButtonRef.current?.focus();
                }
              });
            }} role="dialog" aria-modal="true" aria-labelledby={previewTitleId}
            className="fixed inset-0 z-[510] flex items-center justify-center bg-black/70 p-3 sm:p-6">
            <section className="flex max-h-[92dvh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--surface)]">
              <header className="flex items-center justify-between gap-3 border-b border-[var(--line)] p-4">
                <h3 id={previewTitleId} className="min-w-0 truncate font-semibold text-[var(--text)]"><bdi>{selected.name}</bdi></h3>
                <button ref={previewCloseButtonRef} type="button" onClick={() => setSelected(null)} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg hover:bg-[var(--elevated)]" aria-label="Close receipt preview"><X size={18} aria-hidden="true" /></button>
              </header>
              <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-[var(--panel)] p-3 sm:p-6">
                {selectedKind === 'image' && previewUrl ? <img src={previewUrl} alt={selected.name} className="max-h-full max-w-full object-contain" referrerPolicy="no-referrer" />
                    : selectedKind === 'pdf' && previewUrl ? <iframe ref={previewFrameRef} src={previewUrl} title={`Preview ${selected.name}`} sandbox="" tabIndex={-1}
                      onFocus={event => { event.currentTarget.blur(); previewCloseButtonRef.current?.focus(); }}
                      className="h-[70dvh] w-full rounded-lg border border-[var(--line)] bg-white" />
                    : <p className="text-sm text-[var(--muted)]">A safe preview is not available for this file type.</p>}
              </div>
              {downloadUrl && <footer className="border-t border-[var(--line)] p-3 text-right"><a href={downloadUrl} download={selected.name} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-lg bg-[var(--ink)] px-4 text-sm font-semibold text-white">Download receipt</a></footer>}
            </section>
          </div>
        )}
      </section>
    </div>
  );
}
