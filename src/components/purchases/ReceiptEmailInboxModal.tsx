import React, { useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import { AlertTriangle, FileText, Mail, Upload, X } from 'lucide-react';
import { useDialog } from '../../hooks/useDialog';
import { translateScreenString } from '../../lib/i18n/screenTranslations';
import { useUIStore } from '../../stores/useUIStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { workspaceActor } from '../../lib/guestActor';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useEntityOperations } from '../../hooks/useEntityOperations';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { isArchivedParty } from '../../lib/contacts';
import { saveDocument } from '../../lib/recordWrites';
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

export default function ReceiptEmailInboxModal({ isOpen, onClose }: ReceiptEmailInboxModalProps) {
  const savingRef = useRef(false);
  const requestClose = () => { if (!savingRef.current) onClose(); };
  const { dialogProps, titleId } = useDialog(requestClose, isOpen);

  const user = useAuthStore(workspaceActor);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const vendors = useLedgerStore(s => s.vendors);
  useLedgerCollections('vendors');
  const { addEntity } = useEntityOperations();

  const activeVendors = vendors.filter(v => !isArchivedParty(v));
  const defaultCurrency = useBookCurrency();

  const fileInputId = useId();
  const rawInputId = useId();

  const [rawEml, setRawEml] = useState('');
  const [parsedMeta, setParsedMeta] = useState<Pick<ParsedReceiptEmail, 'fromName' | 'fromEmail' | 'subject' | 'messageId' | 'skippedAttachments'> | null>(null);
  const [rows, setRows] = useState<StagedRowState[]>([]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  if (!isOpen) return null;

  const applyParsedEmail = (emlText: string) => {
    setError('');
    if (!emlText.trim()) {
      setError('Upload or paste a raw .eml receipt message first.');
      return;
    }
    const parsed = parseReceiptEmail(emlText, { vendors: activeVendors, defaultCurrency });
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
    try {
      const text = await file.text();
      setRawEml(text);
      applyParsedEmail(text);
    } catch {
      setError('Could not read the .eml file.');
    }
  };

  const updateRow = (id: string, patch: Partial<StagedRowState>) => {
    setRows(prev => prev.map(r => (r.id === id ? { ...r, ...patch } : r)));
  };

  const selectedRows = rows.filter(r => r.selected);

  const handleStageDrafts = async () => {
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

    savingRef.current = true;
    setSaving(true);
    setError('');
    let stagedCount = 0;
    try {
      for (const row of selectedRows) {
        const amountCents = parseReceiptAmount(row.amountText, row.currency) ?? 0;
        const taxAmountCents = row.taxText.trim() ? (parseReceiptAmount(row.taxText, row.currency) ?? 0) : 0;
        const matchedVendor = activeVendors.find(v => v.id === row.vendorId);
        const vendorName = matchedVendor ? matchedVendor.name : row.vendorName.trim();

        const savedDoc = await saveDocument(workspace.id, {
          uid: user.uid,
          workspaceId: workspace.id,
          name: row.filename,
          fileUrl: row.dataUrl,
          mimeType: row.mimeType,
          sizeBytes: row.sizeBytes,
          tags: ['Receipt', 'Email Inbox'],
          source: 'email-inbox',
          ...(row.ocrText ? { ocrText: row.ocrText } : {}),
          createdAt: new Date().toISOString(),
        });

        const draftBill = buildEmailStagedDraftBill({
          vendorId: row.vendorId,
          vendorName,
          amountCents,
          taxAmountCents,
          currency: row.currency,
          date: row.date,
          ...(row.documentNumber.trim() ? { documentNumber: row.documentNumber.trim() } : {}),
          receiptDocId: savedDoc.id,
          ...(parsedMeta?.fromEmail ? { emailFrom: parsedMeta.fromEmail } : {}),
          ...(parsedMeta?.subject ? { emailSubject: parsedMeta.subject } : {}),
          ...(parsedMeta?.messageId ? { emailMessageId: parsedMeta.messageId } : {}),
        });

        const createdBill = await addEntity('bills', draftBill);
        if (!createdBill?.id) {
          throw new Error(`Could not save draft bill for ${row.filename}.`);
        }

        await saveDocument(workspace.id, {
          id: savedDoc.id,
          linkedCollection: 'bills',
          linkedId: createdBill.id,
          linkedLabel: `${vendorName} receipt (draft)`,
        });
        stagedCount += 1;
      }

      toast.success(stagedCount === 1 ? '1 draft bill staged from e-mail' : `${stagedCount} draft bills staged from e-mail`);
      savingRef.current = false;
      setSaving(false);
      onClose();
    } catch (err) {
      savingRef.current = false;
      setSaving(false);
      setError(err instanceof Error ? err.message : 'Could not stage e-mail receipt.');
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
      <div
        {...dialogProps}
        aria-labelledby={titleId}
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-xl dark:border-zinc-800 dark:bg-zinc-900"
      >
        <div className="flex items-center justify-between border-b border-zinc-200 px-6 py-4 dark:border-zinc-800">
          <div className="flex items-center gap-2.5">
            <Mail className="h-5 w-5 text-zinc-700 dark:text-zinc-300" />
            <div>
              <h2 id={titleId} className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                Receipt e-mail inbox (staging)
              </h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Extract PDF and image attachments from forwarded `.eml` messages into non-posting draft bills.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={requestClose}
            aria-label="Close"
            className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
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
                className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-zinc-300 bg-zinc-50 px-3.5 py-2 text-xs font-medium text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
              >
                <Upload className="h-3.5 w-3.5" />
                Upload .eml file
              </label>
            </div>
            <div className="space-y-1.5">
              <label htmlFor={rawInputId} className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Paste raw e-mail (.eml)
              </label>
              <textarea
                id={rawInputId}
                rows={4}
                value={rawEml}
                onChange={e => setRawEml(e.target.value)}
                placeholder="From: vendor@example.com&#10;Subject: Receipt #1042&#10;MIME-Version: 1.0..."
                className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 font-mono text-xs text-zinc-900 focus:border-zinc-900 focus:outline-hidden dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => applyParsedEmail(rawEml)}
                  className="rounded-lg bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900"
                >
                  Parse e-mail
                </button>
              </div>
            </div>
          </div>

          {parsedMeta && (
            <div className="rounded-xl border border-zinc-200 bg-zinc-50 px-4 py-2.5 text-xs dark:border-zinc-800 dark:bg-zinc-950/60">
              <div className="font-medium text-zinc-900 dark:text-zinc-100">
                {parsedMeta.subject || '(No subject)'}
              </div>
              <div className="text-zinc-500 dark:text-zinc-400">
                From: {parsedMeta.fromName} {parsedMeta.fromEmail ? `<${parsedMeta.fromEmail}>` : ''}
              </div>
              {parsedMeta.skippedAttachments.length > 0 && (
                <div className="mt-2 flex items-start gap-1.5 text-amber-700 dark:text-amber-400">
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
                <div key={row.id} className="rounded-xl border border-zinc-200 p-4 dark:border-zinc-800">
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <label className="flex items-center gap-2 text-sm font-medium text-zinc-900 dark:text-zinc-100">
                      <input
                        type="checkbox"
                        checked={row.selected}
                        onChange={e => updateRow(row.id, { selected: e.target.checked })}
                      />
                      <FileText className="h-4 w-4 text-zinc-500" />
                      <span>{row.filename}</span>
                      <span className="text-xs font-normal text-zinc-500">({row.mimeType})</span>
                    </label>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-5">
                    <div className="sm:col-span-2">
                      <label htmlFor={`${rawInputId}-vendor-${row.id}`} className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-400">Vendor</label>
                      <select
                        id={`${rawInputId}-vendor-${row.id}`}
                        aria-label={`Vendor for ${row.filename}`}
                        value={row.vendorId}
                        onChange={e => {
                          const v = activeVendors.find(item => item.id === e.target.value);
                          updateRow(row.id, { vendorId: e.target.value, ...(v ? { vendorName: v.name } : {}) });
                        }}
                        className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                      >
                        <option value="">{row.vendorName ? `${row.vendorName} (unmatched)` : 'Choose vendor'}</option>
                        {activeVendors.map(v => (
                          <option key={v.id} value={v.id}>{v.name}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor={`${rawInputId}-date-${row.id}`} className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-400">Date</label>
                      <input
                        id={`${rawInputId}-date-${row.id}`}
                        type="date"
                        aria-label={`Date for ${row.filename}`}
                        value={row.date}
                        onChange={e => updateRow(row.id, { date: e.target.value })}
                        className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                      />
                    </div>
                    <div>
                      <label htmlFor={`${rawInputId}-total-${row.id}`} className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                        Total ({row.currency})
                      </label>
                      <input
                        id={`${rawInputId}-total-${row.id}`}
                        type="text"
                        inputMode="decimal"
                        aria-label={`Total for ${row.filename}`}
                        value={row.amountText}
                        onChange={e => updateRow(row.id, { amountText: e.target.value })}
                        className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 font-mono text-xs tabular-nums text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                      />
                    </div>
                    <div>
                      <label htmlFor={`${rawInputId}-tax-${row.id}`} className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                        Tax ({row.currency})
                      </label>
                      <input
                        id={`${rawInputId}-tax-${row.id}`}
                        type="text"
                        inputMode="decimal"
                        aria-label={`Tax for ${row.filename}`}
                        value={row.taxText}
                        onChange={e => updateRow(row.id, { taxText: e.target.value })}
                        className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 font-mono text-xs tabular-nums text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {error && (
            <p role="alert" className="text-xs font-medium text-red-600 dark:text-red-400">
              {error}
            </p>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-zinc-200 px-6 py-4 dark:border-zinc-800">
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Draft bills do not post to the general ledger until approved.
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={requestClose}
              disabled={saving}
              className="rounded-xl border border-zinc-200 px-4 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={saving || selectedRows.length === 0}
              onClick={handleStageDrafts}
              className="rounded-xl bg-zinc-900 px-4 py-2 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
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

export function ReceiptEmailInboxLauncher() {
  const language = useUIStore(s => s.language);
  const purchasesText = (key: string, fallback: string) => translateScreenString('purchases', key, language, fallback);
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title={purchasesText('title.receiptInbox', 'Extract PDF and image attachments from forwarded receipt e-mails into draft bills')}
        className="px-3 py-2 text-slate-600 dark:text-slate-300 text-sm font-semibold hover:underline flex items-center gap-1.5"
      >
        <Mail className="w-4 h-4" aria-hidden="true" />
        {purchasesText('action.receiptInbox', 'Receipt inbox')}
      </button>
      {open && <ReceiptEmailInboxModal isOpen={open} onClose={() => setOpen(false)} />}
    </>
  );
}
