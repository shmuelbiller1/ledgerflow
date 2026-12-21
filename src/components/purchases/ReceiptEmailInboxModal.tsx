import { workspaceActionScope } from '../../lib/workspaceActionScope';
import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import { AlertTriangle, FileText, Mail, Upload, X } from 'lucide-react';
import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import { useAuthStore } from '../../stores/useAuthStore';
import { workspaceActor } from '../../lib/guestActor';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { isArchivedParty } from '../../lib/contacts';
import { stageEmailReceiptDraft, type EmailReceiptFile } from '../../lib/emailReceiptStaging';
import { getLocalDateISO } from '../../lib/utils';
import { parseReceiptAmount, receiptAmountText } from '../../lib/snapReceipt';
import {
  buildEmailStagedDraftBill,
  parseReceiptEmail,
  type ParsedReceiptEmail,
} from '../../lib/receiptEmailParser';

interface StagedRowState {
  id: string;
  selected: boolean;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  dataUrl: string;
  ocrText?: string;
  vendorId: string;
  vendorName: string;
  currency: string;
  amountText: string;
  taxText: string;
  date: string;
  documentNumber: string;
}

export interface ReceiptEmailInboxModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export default function ReceiptEmailInboxModal(props: ReceiptEmailInboxModalProps) {
  const workspaceId = useAuthStore(state => state.currentWorkspaceId);
  const uid = useAuthStore(state => state.user?.uid);
  const isGuest = useAuthStore(state => state.isGuest);
  const [epoch, setEpoch] = useState(0);
  useLayoutEffect(() => useAuthStore.subscribe((next, previous) => {
    if (next.user !== previous.user || next.currentWorkspaceId !== previous.currentWorkspaceId || next.isGuest !== previous.isGuest) {
      setEpoch(value => value + 1);
    }
  }), []);
  // Remount even for batched away-and-back switches; never carry a receipt draft into another book.
  return props.isOpen ? <ReceiptEmailInboxSession key={`${workspaceId}:${uid}:${isGuest}:${epoch}`} {...props} /> : null;
}

function ReceiptEmailInboxSession({ isOpen, onClose }: ReceiptEmailInboxModalProps) {
  const mounted = useRef(false);
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const savingRef = useRef(false);
  const fileRequest = useRef(0);

  const user = useAuthStore(workspaceActor);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const vendors = useLedgerStore(s => s.vendors);
  useLedgerCollections('vendors');

  const activeVendors = vendors.filter(v => !isArchivedParty(v));
  const defaultCurrency = useBookCurrency();

  const fileInputId = useId();
  const rawInputId = useId();

  const [rawEml, setRawEml] = useState('');
  const [parsedMeta, setParsedMeta] = useState<Pick<ParsedReceiptEmail, 'fromName' | 'fromEmail' | 'subject' | 'messageId' | 'skippedAttachments'> | null>(null);
  const [rows, setRows] = useState<StagedRowState[]>([]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const inboxDirty = Boolean(rawEml.trim() || rows.length > 0);
  const guardedClose = useGuardedClose(inboxDirty, 'staged receipt e-mail', onClose, isOpen);
  const requestClose = () => { if (!savingRef.current) guardedClose(); };
  const { dialogProps, titleId } = useDialog(requestClose, isOpen);

  if (!isOpen) return null;

  const applyParsedEmail = (emlText: string) => {
    setError('');
    if (!emlText.trim()) {
      setError('Upload or paste a raw .eml receipt message first.');
      return;
    }
    const parsed = parseReceiptEmail(emlText, { vendors: activeVendors, defaultCurrency, timezone: workspace?.timezone });
    setParsedMeta({
      fromName: parsed.fromName,
      fromEmail: parsed.fromEmail,
      subject: parsed.subject,
      messageId: parsed.messageId,
      skippedAttachments: parsed.skippedAttachments,
    });
    const fallbackDate = parsed.sentDate || getLocalDateISO();
    const staged: StagedRowState[] = parsed.attachments.map(att => ({
      id: att.id,
      selected: true,
      filename: att.filename,
      mimeType: att.mimeType,
      sizeBytes: att.sizeBytes,
      dataUrl: att.dataUrl,
      ...(att.ocrText ? { ocrText: att.ocrText } : {}),
      vendorId: att.matchedVendorId || (activeVendors.length === 1 ? activeVendors[0].id : ''),
      vendorName: att.matchedVendorId
        ? att.suggestedVendorName
        : (activeVendors.length === 1 ? activeVendors[0].name : att.suggestedVendorName),
      currency: att.currency,
      amountText: att.amountCents > 0 ? receiptAmountText(att.amountCents, att.currency) : '',
      taxText: att.taxAmountCents > 0 ? receiptAmountText(att.taxAmountCents, att.currency) : '',
      date: fallbackDate,
      documentNumber: att.documentNumber || '',
    }));
    setRows(staged);
    if (staged.length === 0) {
      setError('No valid PDF or image receipt attachments were found in this e-mail.');
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const scope = workspaceActionScope();
    const request = ++fileRequest.current;
    try {
      const text = await file.text();
      if (!scope.isCurrent() || !mounted.current || request !== fileRequest.current) return false;
      setRawEml(text);
      applyParsedEmail(text);
      return true;
    } catch {
      if (scope.isCurrent() && mounted.current && request === fileRequest.current) setError('Could not read the .eml file.');
      return false;
    } finally { scope.dispose(); }
  };

  const updateRow = (id: string, patch: Partial<StagedRowState>) => {
    setRows(prev => prev.map(r => (r.id === id ? { ...r, ...patch } : r)));
  };

  const selectedRows = rows.filter(r => r.selected);

  const handleStageDrafts = async () => {
    if (savingRef.current) return false;
    if (!user || !workspace) {
      setError('Sign in to a workspace before staging receipts.');
      return;
    }
    if (selectedRows.length === 0) {
      setError('Select at least one attachment to stage.');
      return;
    }
    for (const row of selectedRows) {
      if (!row.vendorId && !row.vendorName.trim()) {
        setError(`Choose or enter a vendor for ${row.filename}.`);
        return;
      }
      const amt = parseReceiptAmount(row.amountText, row.currency);
      if (amt === null || amt <= 0) {
        setError(`Enter a valid amount for ${row.filename} in ${row.currency}.`);
        return;
      }
      const tax = row.taxText.trim() ? parseReceiptAmount(row.taxText, row.currency) : 0;
      if (tax === null || tax < 0 || tax > amt) {
        setError(`Enter a valid tax amount (not exceeding the total) for ${row.filename}.`);
        return;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(row.date)) {
        setError(`Choose the receipt date for ${row.filename}.`);
        return;
      }
    }

    const scope = workspaceActionScope();
    savingRef.current = true;
    setSaving(true);
    setError('');
    let stagedCount = 0;
    try {
      for (const row of selectedRows) {
        if (!scope.isCurrent() || !mounted.current) return false;
        const amountCents = parseReceiptAmount(row.amountText, row.currency) ?? 0;
        const taxAmountCents = row.taxText.trim() ? (parseReceiptAmount(row.taxText, row.currency) ?? 0) : 0;
        const matchedVendor = activeVendors.find(v => v.id === row.vendorId);
        const vendorName = matchedVendor ? matchedVendor.name : row.vendorName.trim();

        const draftBill = buildEmailStagedDraftBill({
          vendorId: row.vendorId,
          vendorName,
          amountCents,
          taxAmountCents,
          currency: row.currency,
          date: row.date,
          ...(row.documentNumber.trim() ? { documentNumber: row.documentNumber.trim() } : {}),
          receiptDocId: '', // replaced by the server-owned atomic receipt identity
          ...(parsedMeta?.fromEmail ? { emailFrom: parsedMeta.fromEmail } : {}),
          ...(parsedMeta?.subject ? { emailSubject: parsedMeta.subject } : {}),
          ...(parsedMeta?.messageId ? { emailMessageId: parsedMeta.messageId } : {}),
        });

        await stageEmailReceiptDraft(workspace.id, draftBill, {
          name: row.filename,
          fileUrl: row.dataUrl,
          mimeType: row.mimeType as EmailReceiptFile['mimeType'],
          sizeBytes: row.sizeBytes,
          ...(row.ocrText ? { ocrText: row.ocrText } : {}),
          ...(parsedMeta?.messageId ? { messageId: parsedMeta.messageId } : {}),
        });
        if (!scope.isCurrent() || !mounted.current) return false;
        // A later row's refusal leaves completed rows deselected; retry only the unfinished work.
        setRows(prev => prev.map(r => r.id === row.id ? { ...r, selected: false } : r));
        stagedCount += 1;
      }

      toast.success(stagedCount === 1 ? '1 draft bill staged from e-mail' : `${stagedCount} draft bills staged from e-mail`);
      savingRef.current = false;
      setSaving(false);
      onClose();
      return true;
    } catch (err) {
      if (!scope.isCurrent() || !mounted.current) return false;
      savingRef.current = false;
      setSaving(false);
      setError(`${stagedCount} receipt(s) staged. ${err instanceof Error ? err.message : 'Could not stage e-mail receipt.'} Retry only the remaining selected receipts.`);
      return false;
    } finally { scope.dispose(); savingRef.current = false; }
  };

  return createPortal(
    <div {...dialogProps} aria-labelledby={titleId} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
      <div
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[var(--line)] bg-white shadow-xl dark:border-[var(--line)] dark:bg-[var(--surface)]"
      >
        <div className="flex items-center justify-between border-b border-[var(--line)] px-6 py-4 dark:border-[var(--line)]">
          <div className="flex items-center gap-2.5">
            <Mail className="h-5 w-5 text-[var(--text)] dark:text-[var(--faint)]" />
            <div>
              <h2 id={titleId} className="text-base font-semibold text-[var(--text)] dark:text-[var(--faint)]">
                Receipt e-mail inbox (staging)
              </h2>
              <p className="text-xs text-[var(--muted)] dark:text-[var(--faint)]">
                Extract PDF and image attachments from forwarded `.eml` messages into non-posting draft bills.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={requestClose}
            aria-label="Close"
            className="rounded-lg p-1.5 text-[var(--muted)] hover:bg-[var(--surface)] dark:hover:bg-[var(--surface)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-6">
          <div className="grid gap-3 sm:grid-cols-[auto_1fr] sm:items-start">
            <div>
              <input
                id={fileInputId}
                type="file"
                accept=".eml,message/rfc822"
                onChange={handleFileUpload}
                className="sr-only"
              />
              <label
                htmlFor={fileInputId}
                className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3.5 py-2 text-xs font-medium text-[var(--text)] hover:bg-[var(--surface)] dark:border-[var(--line)] dark:bg-[var(--surface)] dark:text-[var(--faint)]"
              >
                <Upload className="h-3.5 w-3.5" />
                Upload .eml file
              </label>
            </div>
            <div className="space-y-1.5">
              <label htmlFor={rawInputId} className="block text-xs font-medium text-[var(--text)] dark:text-[var(--faint)]">
                Paste raw e-mail (.eml)
              </label>
              <textarea
                id={rawInputId}
                rows={4}
                value={rawEml}
                onChange={e => { fileRequest.current += 1; setRawEml(e.target.value); }}
                placeholder="From: vendor@example.com&#10;Subject: Receipt var(--brass-line)&#10;MIME-Version: 1.0..."
                className="input-field w-full rounded-xl border border-[var(--line)] bg-white px-3 py-2 font-mono text-xs text-[var(--text)] focus:border-[var(--line)] focus:outline-hidden dark:border-[var(--line)] dark:bg-[var(--surface)] dark:text-[var(--faint)]"
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => applyParsedEmail(rawEml)}
                  className="rounded-lg bg-[var(--contrast-bg)] px-3 py-1.5 text-xs font-medium text-[var(--contrast-fg)] hover:brightness-95 dark:bg-[var(--contrast-bg)] dark:text-[var(--contrast-fg)]"
                >
                  Parse e-mail
                </button>
              </div>
            </div>
          </div>

          {parsedMeta && (
            <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] px-4 py-2.5 text-xs dark:border-[var(--line)] dark:bg-[var(--surface)]/60">
              <div className="font-medium text-[var(--text)] dark:text-[var(--faint)]">
                {parsedMeta.subject || '(No subject)'}
              </div>
              <div className="text-[var(--muted)] dark:text-[var(--faint)]">
                From: {parsedMeta.fromName} {parsedMeta.fromEmail ? `<${parsedMeta.fromEmail}>` : ''}
              </div>
              {parsedMeta.skippedAttachments.length > 0 && (
                <div className="mt-2 flex items-start gap-1.5 text-[var(--warn)] dark:text-[var(--warn)]">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>
                    Skipped {parsedMeta.skippedAttachments.length} attachment(s):{' '}
                    {parsedMeta.skippedAttachments.map(s => `${s.filename} (${s.reason})`).join('; ')}
                  </span>
                </div>
              )}
            </div>
          )}

          {rows.length > 0 && (
            <div className="space-y-3">
              {rows.map(row => (
                <div key={row.id} className="rounded-xl border border-[var(--line)] p-4 dark:border-[var(--line)]">
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <label className="flex items-center gap-2 text-sm font-medium text-[var(--text)] dark:text-[var(--faint)]">
                      <input
                        type="checkbox"
                        checked={row.selected}
                        onChange={e => updateRow(row.id, { selected: e.target.checked })}
                      />
                      <FileText className="h-4 w-4 text-[var(--muted)]" />
                      <span>{row.filename}</span>
                      <span className="text-xs font-normal text-[var(--muted)]">({row.mimeType})</span>
                    </label>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-5">
                    <div className="sm:col-span-2">
                      <label htmlFor={`${rawInputId}-vendor-${row.id}`} className="mb-1 block text-xs font-medium text-[var(--muted)] dark:text-[var(--faint)]">Vendor</label>
                      <select
                        id={`${rawInputId}-vendor-${row.id}`}
                        aria-label={`Vendor for ${row.filename}`}
                        value={row.vendorId}
                        onChange={e => {
                          const v = activeVendors.find(item => item.id === e.target.value);
                          updateRow(row.id, { vendorId: e.target.value, ...(v ? { vendorName: v.name } : {}) });
                        }}
                        className="input-field w-full rounded-lg border border-[var(--line)] bg-white px-2.5 py-1.5 text-xs text-[var(--text)] dark:border-[var(--line)] dark:bg-[var(--surface)] dark:text-[var(--faint)]"
                      >
                        <option value="">{row.vendorName ? `${row.vendorName} (unmatched)` : 'Choose vendor'}</option>
                        {activeVendors.map(v => (
                          <option key={v.id} value={v.id}>{v.name}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor={`${rawInputId}-date-${row.id}`} className="mb-1 block text-xs font-medium text-[var(--muted)] dark:text-[var(--faint)]">Date</label>
                      <input
                        id={`${rawInputId}-date-${row.id}`}
                        type="date"
                        aria-label={`Date for ${row.filename}`}
                        value={row.date}
                        onChange={e => updateRow(row.id, { date: e.target.value })}
                        className="input-field w-full rounded-lg border border-[var(--line)] bg-white px-2.5 py-1.5 text-xs text-[var(--text)] dark:border-[var(--line)] dark:bg-[var(--surface)] dark:text-[var(--faint)]"
                      />
                    </div>
                    <div>
                      <label htmlFor={`${rawInputId}-total-${row.id}`} className="mb-1 block text-xs font-medium text-[var(--muted)] dark:text-[var(--faint)]">
                        Total ({row.currency})
                      </label>
                      <input
                        id={`${rawInputId}-total-${row.id}`}
                        type="text"
                        inputMode="decimal"
                        aria-label={`Total for ${row.filename}`}
                        value={row.amountText}
                        onChange={e => updateRow(row.id, { amountText: e.target.value })}
                        className="input-field w-full rounded-lg border border-[var(--line)] bg-white px-2.5 py-1.5 font-mono text-xs tabular-nums text-[var(--text)] dark:border-[var(--line)] dark:bg-[var(--surface)] dark:text-[var(--faint)]"
                      />
                    </div>
                    <div>
                      <label htmlFor={`${rawInputId}-tax-${row.id}`} className="mb-1 block text-xs font-medium text-[var(--muted)] dark:text-[var(--faint)]">
                        Tax ({row.currency})
                      </label>
                      <input
                        id={`${rawInputId}-tax-${row.id}`}
                        type="text"
                        inputMode="decimal"
                        aria-label={`Tax for ${row.filename}`}
                        value={row.taxText}
                        onChange={e => updateRow(row.id, { taxText: e.target.value })}
                        className="input-field w-full rounded-lg border border-[var(--line)] bg-white px-2.5 py-1.5 font-mono text-xs tabular-nums text-[var(--text)] dark:border-[var(--line)] dark:bg-[var(--surface)] dark:text-[var(--faint)]"
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {error && (
            <p role="alert" className="text-xs font-medium text-[var(--neg)]">
              {error}
            </p>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--line)] px-6 py-4 dark:border-[var(--line)]">
          <p className="text-xs text-[var(--muted)] dark:text-[var(--faint)]">
            Draft bills do not post to the general ledger until approved.
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={requestClose}
              disabled={saving}
              className="rounded-xl border border-[var(--line)] px-4 py-2 text-xs font-medium text-[var(--text)] hover:bg-[var(--surface)] dark:border-[var(--line)] dark:text-[var(--faint)]"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={saving || selectedRows.length === 0}
              onClick={handleStageDrafts}
              className="rounded-xl bg-[var(--contrast-bg)] px-4 py-2 text-xs font-semibold text-[var(--contrast-fg)] hover:brightness-95 disabled:opacity-50 dark:bg-[var(--contrast-bg)] dark:text-[var(--contrast-fg)]"
            >
              {saving
                ? 'Staging…'
                : `Stage ${selectedRows.length} draft ${selectedRows.length === 1 ? 'bill' : 'bills'}`}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
