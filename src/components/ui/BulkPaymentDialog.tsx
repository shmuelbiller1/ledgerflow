import { useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { resolveAccountRole } from '../../lib/accountUtils';
import { formatCurrency, getLocalDateISO } from '../../lib/utils';
import { paymentPlan, type BulkDocument, type BulkSide } from '../../lib/bulkDocuments';
import { recordPayments } from '../../services/bulkDocumentActions';
import { uiWords } from '../../locales/areas/ui';
import { useArea } from '../../locales/useArea';

interface BulkPaymentDialogProps {
  side: BulkSide;
  documents: BulkDocument[];
  onClose: () => void;
  /** Called with the ids of the documents now paid. */
  onDone: (paidIds: string[]) => void;
}

/**
 * Pay many invoices or bills in full at once (K-06): one payment per customer or vendor into (or
 * out of) the chosen bank account. The server checks each one (amount due, locked months, role).
 */
export default function BulkPaymentDialog({ side, documents, onClose, onDone }: BulkPaymentDialogProps) {
  const t = useArea(uiWords);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId) || '';
  const currency = useAuthStore(s => s.getCurrentWorkspace()?.currency) || 'USD';
  const accounts = useLedgerStore(s => s.accounts);
  const bankAccounts = useMemo(() => accounts.filter(a => !a.isArchived && resolveAccountRole(a) === 'cash'), [accounts]);
  const defaultCashAccountId = bankAccounts[0]?.id || '';
  const [initialDate] = useState(getLocalDateISO);
  const [cashAccountId, setCashAccountId] = useState(defaultCashAccountId);
  const [date, setDate] = useState(initialDate);
  const [method, setMethod] = useState('bank_transfer');
  const [remittance, setRemittance] = useState(false);
  const [saving, setSaving] = useState(false);
  const operationIds = useRef(new Map<string, string>());
  const dirty = cashAccountId !== defaultCashAccountId || date !== initialDate || method !== 'bank_transfer' || remittance;
  const requestClose = useGuardedClose(dirty, t('bulkPaymentDialog.payment'), onClose, true);
  const { dialogProps, titleId } = useDialog(requestClose, true);
  const { payments, skipped } = useMemo(() => paymentPlan(documents, side, currency), [documents, side, currency]);
  const total = payments.reduce((sum, p) => sum + p.amountCents, 0);
  const noun = side === 'invoice' ? t('bulkPaymentDialog.invoice') : t('bulkPaymentDialog.bill');
  const field = 'w-full px-3 py-2 text-sm bg-[var(--ink)] border border-[var(--line)] rounded-lg text-[var(--text)]';

  const submit = async () => {
    if (!cashAccountId || payments.length === 0) return;
    setSaving(true);
    try {
      const { done, failed, remittancesSent } = await recordPayments(payments, { workspaceId, side, cashAccountId, date, method, sendRemittance: remittance, operationIds: operationIds.current });
      const paidIds = done.flatMap(p => p.allocations.map(a => a.documentId));
      if (done.length) toast.success(side === 'invoice' ? paidIds.length === 1 ? t('bulkPaymentDialog.1InvoicePaid', { amount: formatCurrency(done.reduce((s, p) => s + p.amountCents, 0), currency) }) : t('bulkPaymentDialog.invoicesPaid', { count: paidIds.length, amount: formatCurrency(done.reduce((s, p) => s + p.amountCents, 0), currency) }) : paidIds.length === 1 ? t('bulkPaymentDialog.1BillPaid', { amount: formatCurrency(done.reduce((s, p) => s + p.amountCents, 0), currency) }) : t('bulkPaymentDialog.billsPaid', { count: paidIds.length, amount: formatCurrency(done.reduce((s, p) => s + p.amountCents, 0), currency) }));
      if (remittance && side === 'bill') toast.info(remittancesSent === 1 ? t('bulkPaymentDialog.1RemittanceAdviceEmailSent') : t('bulkPaymentDialog.remittanceAdviceEmailsSentVendors', { remittancesSent }));
      for (const f of failed) toast.error(`${f.payment.partyName}: ${f.message}`);
      onDone(paidIds);
      if (!failed.length) onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div {...dialogProps} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="bg-[var(--surface)] rounded-xl shadow-xl max-w-lg w-full border border-[var(--line)]">
        <div className="flex items-center justify-between p-5 border-b border-[var(--line)]">
          <h2 id={titleId} className="text-lg font-bold text-[var(--text)]">{side === 'invoice' ? documents.length === 1 ? t('bulkPaymentDialog.receivePayment1Invoice') : t('bulkPaymentDialog.receivePaymentInvoices', { count: documents.length }) : documents.length === 1 ? t('bulkPaymentDialog.pay1Bill') : t('bulkPaymentDialog.payBills', { count: documents.length })}</h2>
          <button type="button" onClick={requestClose} aria-label={t('bulkPaymentDialog.closePayment')} className="p-1 rounded-lg text-[var(--muted)] hover:text-[var(--text)]">
            <X aria-hidden="true" className="w-5 h-5" />
          </button>
        </div>
        <div className="p-5 space-y-4 text-sm">
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2">
              <label htmlFor="bulk-pay-account" className="block text-xs font-semibold text-[var(--muted)] mb-1">{side === 'invoice' ? t('bulkPaymentDialog.intoBankAccount') : t('bulkPaymentDialog.fromBankAccount')}</label>
              <select id="bulk-pay-account" value={cashAccountId} onChange={e => setCashAccountId(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')}>
                {bankAccounts.length === 0 && <option value="">{t('bulkPaymentDialog.addBankAccountFirst')}</option>}
                {bankAccounts.map(a => <option key={a.id} value={a.id}>{a.code ? `${a.code} · ${a.name}` : a.name}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="bulk-pay-date" className="block text-xs font-semibold text-[var(--muted)] mb-1">{t('bulkPaymentDialog.paymentDate')}</label>
              <input id="bulk-pay-date" type="date" value={date} onChange={e => setDate(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} />
            </div>
            <div>
              <label htmlFor="bulk-pay-method" className="block text-xs font-semibold text-[var(--muted)] mb-1">{t('bulkPaymentDialog.method')}</label>
              <select id="bulk-pay-method" value={method} onChange={e => setMethod(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')}>
                <option value="bank_transfer">{t('bulkPaymentDialog.bankTransfer')}</option>
                <option value="check">{t('bulkPaymentDialog.check')}</option>
                <option value="card">{t('bulkPaymentDialog.card')}</option>
                <option value="cash">{t('bulkPaymentDialog.cash')}</option>
              </select>
            </div>
          </div>
          {side === 'bill' && (
            <label className="flex items-center gap-2 text-[var(--text)]">
              <input type="checkbox" checked={remittance} onChange={e => setRemittance(e.target.checked)} />
              {t('bulkPaymentDialog.emailEachVendorRemittanceAdvice')}
            </label>
          )}
          <ul aria-label={t('bulkPaymentDialog.payments')} className="divide-y divide-[var(--line)] border border-[var(--line)] rounded-lg">
            {payments.map(p => (
              <li key={p.partyId} className="flex items-center justify-between gap-3 px-3 py-2">
                <span className="text-[var(--text)]"><span className="font-semibold">{p.partyName}</span> <span className="text-xs text-[var(--muted)]">{p.allocations.map(a => a.label).join(', ')}</span></span>
                <span className="tabular-nums font-semibold text-[var(--text)]">{formatCurrency(p.amountCents, currency)}</span>
              </li>
            ))}
            {payments.length === 0 && <li className="px-3 py-2 text-[var(--muted)]">{side === 'invoice' ? t('bulkPaymentDialog.nothingPayAmongChosenInvoices') : t('bulkPaymentDialog.nothingPayAmongChosenBills')}</li>}
          </ul>
          {skipped.length > 0 && (
            <div role="note" className="text-xs text-[var(--muted)]">
              {t('bulkPaymentDialog.leftOut', { skipped: skipped.map(s => `${s.label} (${s.reason})`).join('; ') })}
            </div>
          )}
          <div className="flex items-center justify-between gap-3">
            <span className="font-semibold text-[var(--text)]">{t('bulkPaymentDialog.total', { amount: formatCurrency(total, currency) })}</span>
            <div className="flex gap-3">
              <button type="button" onClick={requestClose} className="px-4 py-2 rounded-lg text-[var(--text)] hover:bg-[var(--ink)]">{t('bulkPaymentDialog.cancel')}</button>
              <button type="button" disabled={saving || !cashAccountId || payments.length === 0} onClick={submit} className="px-4 py-2 font-semibold rounded-lg bg-[var(--brass)] text-[var(--ink)] disabled:opacity-50">
                {saving ? t('bulkPaymentDialog.recording') : payments.length === 1 ? t('bulkPaymentDialog.record1Payment') : t('bulkPaymentDialog.recordPayments', { count: payments.length })}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
