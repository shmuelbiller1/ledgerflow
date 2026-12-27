import { useState } from 'react';
import { Banknote, Download, Mail, X } from 'lucide-react';
import { toast } from 'sonner';
import { downloadDocumentsZip } from '../../services/documentDownloads';
import { emailInvoices } from '../../services/bulkDocumentActions';
import { selectionTotals, sendPlan, type BulkDocument } from '../../lib/bulkDocuments';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { formatMoney } from '../../lib/moneyFormat';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import BulkPaymentDialog from './BulkPaymentDialog';
import type { PdfDocumentKind } from './PdfPreviewModal';
import { uiWords } from '../../locales/areas/ui';
import { useArea } from '../../locales/useArea';

interface DocumentBulkBarProps {
  type: Exclude<PdfDocumentKind, 'statement'>;
  /** which documents the list holds */
  noun: 'invoice' | 'bill';
  ids: string[];
  workspaceId: string;
  onClear: () => void;
  /** The ticked invoices or bills themselves: adds paying them (and emailing invoices). */
  documents?: BulkDocument[];
}

/**
 * Acting on the documents ticked in a list (K-06): download them all as PDFs in one zip (Y-18);
 * invoices and bills can also be paid in full at once, and invoices emailed (not for viewers).
 */
export default function DocumentBulkBar({ type, noun: documentKind, ids, workspaceId, onClear, documents }: DocumentBulkBarProps) {
  const t = useArea(uiWords);
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [paying, setPaying] = useState(false);
  const role = useCurrentRole();
  const home = useBookCurrency();
  if (ids.length === 0) return null;
  const canAct = !!documents?.length && role !== 'viewer' && (type === 'invoice' || type === 'bill');
  const email = async () => {
    const { send, skipped } = sendPlan(documents || []);
    for (const s of skipped) toast.info(t('documentBulkBar.notEmailed', { label: s.label, reason: s.reason }));
    if (send.length === 0) return;
    setSending(true);
    try {
      const { sent, failed } = await emailInvoices(send, workspaceId);
      if (sent.length) toast.success(sent.length === 1 ? t('documentBulkBar.1InvoiceEmailed') : t('documentBulkBar.invoicesEmailed', { count: sent.length }));
      for (const f of failed) toast.error(t('documentBulkBar.notEmailed2', { label: f.label, message: f.message }));
    } finally {
      setSending(false);
    }
  };
  const download = async () => {
    setBusy(true);
    try {
      await downloadDocumentsZip(type, ids, workspaceId);
      toast.success(documentKind === 'invoice' ? ids.length === 1 ? t('documentBulkBar.1InvoiceDownloaded') : t('documentBulkBar.invoicesDownloaded', { count: ids.length }) : ids.length === 1 ? t('documentBulkBar.1BillDownloaded') : t('documentBulkBar.billsDownloaded', { count: ids.length }));
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div role="toolbar" aria-label={documentKind === 'invoice' ? t('documentBulkBar.selectedInvoices') : t('documentBulkBar.selectedBills')} className="flex flex-wrap items-center gap-3 px-4 py-2 rounded-xl border border-[var(--brass-line)] bg-[var(--brass-soft)] text-sm text-[var(--text)]">
      <span className="font-semibold">{documentKind === 'invoice' ? ids.length === 1 ? t('documentBulkBar.1InvoiceSelected') : t('documentBulkBar.invoicesSelected', { count: ids.length }) : ids.length === 1 ? t('documentBulkBar.1BillSelected') : t('documentBulkBar.billsSelected', { count: ids.length })}</span>
      {documents && selectionTotals(documents, home).map(sum => (
        <span key={sum.currency} className="tabular-nums">{t('documentBulkBar.sum', { total: formatMoney(sum.totalCents, sum.currency), owed: formatMoney(sum.owedCents, sum.currency) })}</span>
      ))}
      <button type="button" disabled={busy} onClick={download} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--surface)] border border-[var(--line)] font-semibold disabled:opacity-50">
        <Download aria-hidden="true" className="w-4 h-4" /> {busy ? t('documentBulkBar.preparing') : t('documentBulkBar.downloadPdfsZip')}
      </button>
      {canAct && type === 'invoice' && (
        <button type="button" disabled={sending} onClick={email} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--surface)] border border-[var(--line)] font-semibold disabled:opacity-50">
          <Mail aria-hidden="true" className="w-4 h-4" /> {sending ? t('documentBulkBar.sending') : t('documentBulkBar.emailCustomers')}
        </button>
      )}
      {canAct && (
        <button type="button" onClick={() => setPaying(true)} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--surface)] border border-[var(--line)] font-semibold">
          <Banknote aria-hidden="true" className="w-4 h-4" /> {type === 'invoice' ? t('documentBulkBar.recordPayment') : t('documentBulkBar.payBills')}
        </button>
      )}
      {paying && documents && (
        <BulkPaymentDialog side={type === 'bill' ? 'bill' : 'invoice'} documents={documents} onClose={() => setPaying(false)}
          onDone={paid => { if (paid.length) onClear(); }} />
      )}
      <button type="button" onClick={onClear} aria-label={t('documentBulkBar.clearSelection')} className="ml-auto p-1 rounded-lg text-[var(--muted)] hover:text-[var(--text)]">
        <X aria-hidden="true" className="w-4 h-4" />
      </button>
    </div>
  );
}
