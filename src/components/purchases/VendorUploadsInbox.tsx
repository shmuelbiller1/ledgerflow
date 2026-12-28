import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Download, Inbox, X } from 'lucide-react';
import { toast } from 'sonner';
import { collection, doc, getDoc, getDocs, query, where } from '../../lib/db/firestore';
import { db } from '../../firebase';
import { runNamedCommand } from '../../lib/commandByName';
import { commandErrorMessage } from '../../lib/runCommand';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import { safeDownloadDocumentUrl } from '../../lib/documentUrl';
import { formatDate } from '../../lib/utils';
import type { Vendor } from '../../types';
import { pendingVendorUploads, type VendorUploadRow } from '../../lib/vendorUploads';
import { purchases } from '../../locales/areas/purchases';
import { useArea } from '../../locales/useArea';

type PurchaseText = (key: string, fallback: string) => string;

export interface VendorUploadsInboxProps {
  workspaceId: string;
  vendors: ReadonlyArray<Pick<Vendor, 'id' | 'name'>>;
  purchasesText: PurchaseText;
  /** the draft bill an accepted upload became */
  onOpenBill: (billId: string) => void;
}

/**
 * G-17 (#1207) step 4: the files vendors sent through their upload links, waiting for a person (design
 * `docs/design/G-17-vendor-portal-upload.md` §3). Accept makes a **draft** bill with the file attached
 * (`vendorupload.accept`); reject keeps the row with a reason and the file is deleted 30 days later
 * (`vendorupload.reject`). The vendor's invoice number, amount and note are shown as they typed them: hints
 * only, never read as money. Shown on the Purchases page to owners, accountants and bookkeepers, and only
 * when something is waiting.
 */
export function VendorUploadsInbox({ workspaceId, vendors, purchasesText, onOpenBill }: VendorUploadsInboxProps) {
  const t = useArea(purchases);
  // what was read, and for which workspace: a switch shows nothing until its own rows arrive
  const [loaded, setLoaded] = useState<{ workspaceId: string; rows: VendorUploadRow[] | 'failed' } | null>(null);
  const [busy, setBusy] = useState<{ id: string; action: 'accept' | 'reject' } | null>(null);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const reasonRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const snap = await getDocs(query(collection(db, 'vendorUploads'), where('workspaceId', '==', workspaceId), where('status', '==', 'pending')));
    const uploads = pendingVendorUploads(snap.docs.map(d => ({ ...d.data(), id: d.id })));
    if (uploads.length === 0) return uploads;
    let locked = new Set<string>();
    try {
      const lockedSnap = await getDocs(query(collection(db, 'documents'), where('workspaceId', '==', workspaceId), where('pdfLocked', '==', true)));
      locked = new Set(lockedSnap.docs.map(d => d.id));
    } catch { /* best-effort: a failed mark read leaves the row visible without its warning */ }
    return uploads.map(row => ({ ...row, pdfLocked: Boolean(row.documentId && locked.has(row.documentId)) }));
  }, [workspaceId]);

  useEffect(() => {
    let live = true;
    load().then(found => { if (live) setLoaded({ workspaceId, rows: found }); }, () => { if (live) setLoaded({ workspaceId, rows: 'failed' }); });
    return () => { live = false; };
  }, [load, workspaceId]);

  useEffect(() => {
    if (rejecting) reasonRef.current?.focus();
  }, [rejecting]);

  const current = loaded?.workspaceId === workspaceId ? loaded.rows : null;
  const failed = current === 'failed';
  const rows = current === 'failed' ? null : current;

  const heading = purchasesText('vendorUploads.heading', 'Files sent by vendors');
  if (current === null) return null;
  if (failed) {
    return <p role="alert" className="text-xs text-[var(--neg)] dark:text-[var(--neg)]">{purchasesText('vendorUploads.loadFailed', 'The files vendors sent could not be loaded. Reload the page to try again.')}</p>;
  }
  if (!rows || rows.length === 0) return null;

  const vendorName = (id: string) => vendors.find(v => v.id === id)?.name || purchasesText('vendorUploads.unknownVendor', 'Vendor no longer in this workspace');
  const drop = (id: string) => setLoaded(state => (state && state.rows !== 'failed' ? { ...state, rows: state.rows.filter(row => row.id !== id) } : state));

  const download = async (row: VendorUploadRow) => {
    const file = row.documentId ? (await getDoc(doc(db, 'documents', row.documentId)).catch(() => null))?.data() : undefined;
    const url = file?.workspaceId === workspaceId ? safeDownloadDocumentUrl(file.fileUrl) : null;
    if (!url) { toast.error(purchasesText('vendorUploads.fileMissing', 'That file is no longer available.')); return; }
    const link = document.createElement('a');
    link.href = url;
    link.download = row.fileName || 'vendor-file';
    link.rel = 'noreferrer';
    // a file on another host ignores `download`; keep the books open in this tab
    link.target = '_blank';
    link.click();
  };

  const accept = async (row: VendorUploadRow) => {
    setBusy({ id: row.id, action: 'accept' });
    try {
      const result = await runNamedCommand<{ billId?: string }>('vendorupload.accept', { uploadId: row.id }, { workspaceId });
      drop(row.id);
      toast.success(purchasesText('vendorUploads.accepted', 'Draft bill made. Fill in the amount and post it like any bill.'));
      if (result?.billId) onOpenBill(result.billId);
    } catch (error) {
      toast.error(commandErrorMessage(error, uiLanguageNow()) || purchasesText('vendorUploads.failed', 'That did not work. Reload and try again.'));
    } finally {
      setBusy(null);
    }
  };

  const reject = async (row: VendorUploadRow) => {
    const why = reason.trim();
    if (!why) return;
    setBusy({ id: row.id, action: 'reject' });
    try {
      await runNamedCommand('vendorupload.reject', { uploadId: row.id, reason: why }, { workspaceId });
      drop(row.id);
      setRejecting(null);
      setReason('');
      toast.success(purchasesText('vendorUploads.rejected', 'Rejected. The file is deleted in 30 days.'));
    } catch (error) {
      toast.error(commandErrorMessage(error, uiLanguageNow()) || purchasesText('vendorUploads.failed', 'That did not work. Reload and try again.'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section aria-label={heading} data-testid="vendor-uploads-inbox" aria-busy={busy !== null}
      className="p-3 sm:p-4 rounded-xl border border-[var(--brass-line)] dark:border-[var(--brass-line)] bg-[var(--brass-soft)] space-y-2">
      <h2 className="flex items-center gap-2 text-sm font-bold text-[var(--text)]">
        <Inbox className="w-4 h-4" aria-hidden="true" />{heading} ({rows.length})
      </h2>
      <p className="text-xs text-[var(--muted)]">{purchasesText('vendorUploads.help', 'Accepting makes a draft bill with the file attached; nothing is posted until you fill it in. What the vendor typed is shown as they wrote it.')}</p>
      <ul className="divide-y divide-[var(--brass-line)] dark:divide-[var(--brass-line)]">
        {rows.map(row => {
          const name = vendorName(row.vendorId);
          const hints = [
            row.invoiceNumber ? `${purchasesText('vendorUploads.invoiceNumber', 'Their number')}: ${row.invoiceNumber}` : '',
            row.amountText ? `${purchasesText('vendorUploads.amountText', 'Amount they wrote')}: ${row.amountText}` : '',
          ].filter(Boolean);
          return (
            <li key={row.id} className="py-2 space-y-1.5">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                <span className="font-semibold text-[var(--text)]"><bdi>{name}</bdi></span>
                <span className="min-w-0 truncate" title={row.fileName}><bdi>{row.fileName}</bdi></span>
                <span className="text-[var(--muted)] tabular-nums">{row.receivedAt ? formatDate(row.receivedAt.slice(0, 10)) : ''} · <bdi>{row.reference}</bdi></span>
              </div>
              {(hints.length > 0 || row.note) && (
                <p className="text-xs text-[var(--muted)]">
                  {hints.map(hint => <span key={hint} className="me-3"><bdi>{hint}</bdi></span>)}
                  {row.note && <span><bdi>{row.note}</bdi></span>}
                </p>
              )}
              {row.pdfLocked && <p role="status" className="text-xs font-semibold text-[var(--warn)] dark:text-[var(--warn)]">{t('vendorUploads.lockedPdfWarning')}</p>}
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => void download(row)} className="btn-tonal"
                  aria-label={`${purchasesText('vendorUploads.download', 'Download')} ${row.fileName}`}>
                  <Download className="w-4 h-4" aria-hidden="true" />{purchasesText('vendorUploads.download', 'Download')}
                </button>
                <button type="button" disabled={busy !== null} onClick={() => void accept(row)} className="btn-primary"
                  aria-busy={busy?.id === row.id && busy.action === 'accept'}
                  aria-label={`${purchasesText('vendorUploads.accept', 'Accept as draft bill')}: ${row.fileName}`}>
                  <Check className="w-4 h-4" aria-hidden="true" />{busy?.id === row.id && busy.action === 'accept' ? t('vendorUploads.accepting') : purchasesText('vendorUploads.accept', 'Accept as draft bill')}
                </button>
                {rejecting === row.id ? (
                  <form className="flex flex-wrap items-center gap-2" onSubmit={event => { event.preventDefault(); void reject(row); }}>
                    <label className="text-xs text-[var(--text)]">
                      <span className="sr-only">{purchasesText('vendorUploads.reason', 'Why is it rejected?')}</span>
                      <input ref={reasonRef} value={reason} maxLength={500} onChange={event => setReason(event.target.value)}
                        placeholder={purchasesText('vendorUploads.reason', 'Why is it rejected?')}
                        className="input-field min-h-11 rounded-md border border-[var(--line)] bg-[var(--surface)] px-2 text-xs" />
                    </label>
                    <button type="submit" disabled={busy !== null || !reason.trim()} aria-busy={busy?.id === row.id && busy.action === 'reject'} className="btn-danger">
                      {busy?.id === row.id && busy.action === 'reject' ? t('vendorUploads.rejecting') : purchasesText('vendorUploads.confirmReject', 'Reject')}
                    </button>
                    <button type="button" onClick={() => { setRejecting(null); setReason(''); }} className="btn-quiet">
                      {purchasesText('vendorUploads.cancel', 'Cancel')}
                    </button>
                  </form>
                ) : (
                  <button type="button" disabled={busy !== null} aria-busy={busy?.id === row.id} onClick={() => { setRejecting(row.id); setReason(''); }} className="btn-danger"
                    aria-label={`${purchasesText('vendorUploads.reject', 'Reject')}: ${row.fileName}`}>
                    <X className="w-4 h-4" aria-hidden="true" />{purchasesText('vendorUploads.reject', 'Reject')}
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export default VendorUploadsInbox;
