import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import React, { useState } from 'react';
import { X, AlertTriangle } from 'lucide-react';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { Invoice } from '../../types';
import { formatCurrency, getLocalDateISO } from '../../lib/utils';
import { calculateAmountDue } from '../../lib/documentMath';
import { resolveAccountRole } from '../../lib/accountUtils';
import { toast } from 'sonner';
import { describeError } from '../../lib/errorRemedies';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import { runCommand, type CommandBody } from '../../lib/runCommand';
import { salesWords } from '../../locales/areas/sales';
import { useArea } from '../../locales/useArea';

interface WriteOffModalProps {
  isOpen: boolean;
  onClose: () => void;
  invoice: Invoice | null;
}

export default function WriteOffModal({ isOpen, onClose, invoice }: WriteOffModalProps) {
  const t = useArea(salesWords);
  const user = useAuthStore(s => s.user);
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const accounts = useLedgerStore(s => s.accounts) || [];
  const expenseAccounts = accounts.filter(a => resolveAccountRole(a) === 'expense' && !a.isArchived);
  const defaultBadDebt = expenseAccounts.find(a => /bad debt|uncollectible|doubtful/i.test(a.name));

  const initialAccountId = defaultBadDebt?.id || '';
  const [badDebtAccountId, setBadDebtAccountId] = useState<string>(initialAccountId);
  const [reason, setReason] = useState('Uncollectible bad debt');
  const [date, setDate] = useState<string>(getLocalDateISO());
  const [isSubmitting, setIsSubmitting] = useState(false);

  const dirty = badDebtAccountId !== initialAccountId || reason !== 'Uncollectible bad debt' || date !== getLocalDateISO();
  const guardedClose = useGuardedClose(dirty && !isSubmitting, 'write-off', onClose, isOpen && !!invoice);
  const { dialogProps, titleId } = useDialog(guardedClose, isOpen && !!invoice);
  if (!isOpen || !invoice) return null;

  const remainingCents = calculateAmountDue(invoice);

  // The server posts DR bad debt / CR receivables and settles the invoice in one database
  // transaction (src/server/services/badDebtService.ts). The sale itself stays: it was earned.
  const handleWriteOff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentWorkspaceId || !user || !invoice.id) return;
    if (remainingCents <= 0) {
      toast.error(t('writeOffModal.invoiceHasNoRemainingBalance'));
      return;
    }

    setIsSubmitting(true);
    try {
      await runCommand<CommandBody>({ path: `/api/v1/workspaces/${encodeURIComponent(currentWorkspaceId)}/invoices/${encodeURIComponent(invoice.id)}/write-off`, method: 'POST', body: { reason, date, ...(badDebtAccountId ? { badDebtAccountId } : {}) } });
      toast.success(t('writeOffModal.writtenOffAsBadDebt', { amount: formatCurrency(remainingCents, invoice.currency) }));
      onClose();
    } catch (err) {
      const described = describeError(err, 'create', uiLanguageNow());
      toast.error(t('writeOffModal.notWrittenOff', { title: described.title.charAt(0).toLowerCase(), title2: described.title.slice(1) }), { description: described.remedy });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div {...dialogProps} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4">
      <div className="bg-[var(--panel)] rounded-xl shadow-xl max-w-md w-full border border-[var(--line)] overflow-hidden">
        <div className="flex items-center justify-between p-6 border-b border-[var(--line)] bg-[var(--warn-soft)]">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-[var(--warn)]/10 text-[var(--warn)] dark:text-[var(--warn)]">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div>
              <h2 id={titleId} className="text-lg font-bold text-[var(--text)]">
                {t('writeOffModal.badDebtWriteOff')}
              </h2>
              <p className="text-xs text-[var(--text)]">
                {t('writeOffModal.invoice', { number: invoice.number || invoice.id })}
              </p>
            </div>
          </div>
          <button type="button" onClick={guardedClose} aria-label={t('customerTaxCertificatesButton.close')} className="dialog-close text-[var(--muted)] hover:text-[var(--muted)] p-1 rounded-lg">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleWriteOff} className="p-6 space-y-4">
          <div className="p-3 bg-[var(--surface)]/50 rounded-lg text-xs space-y-1">
            <div className="flex justify-between text-[var(--muted)]">
              <span>{t('writeOffModal.customer')}</span>
              <strong className="text-[var(--text)]">{invoice.customerName || t('invoiceModal.customer')}</strong>
            </div>
            <div className="flex justify-between text-[var(--muted)]">
              <span>{t('writeOffModal.outstandingBalance')}</span>
              <strong className="font-mono text-[var(--warn)] dark:text-[var(--warn)] font-bold">
                {formatCurrency(remainingCents, invoice.currency)}
              </strong>
            </div>
          </div>

          <div>
            <label htmlFor="write-off-account" className="block text-xs font-semibold text-[var(--text)] mb-1">
              {t('writeOffModal.badDebtExpenseAccount')}
            </label>
            <select
              id="write-off-account"
              value={badDebtAccountId}
              onChange={e => setBadDebtAccountId(e.target.value)}
              className="input-field w-full px-3 py-2 text-sm bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]"
            >
              {!badDebtAccountId && <option value="">{t('writeOffModal.chooseBadDebtAccount')}</option>}
              {expenseAccounts.map(acc => (
                <option key={acc.id} value={acc.id}>
                  {acc.code ? `${acc.code} - ` : ''}{acc.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="write-off-date" className="block text-xs font-semibold text-[var(--text)] mb-1">
              {t('writeOffModal.writeOffDate')}
            </label>
            <input
              id="write-off-date"
              type="date"
              value={date}
              onChange={e => setDate(e.target.value)}
              required
              min={String(invoice.date || '').slice(0, 10) || undefined}
              className="input-field w-full px-3 py-2 text-sm bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]"
            />
          </div>

          <div>
            <label htmlFor="write-off-reason" className="block text-xs font-semibold text-[var(--text)] mb-1">
              {t('writeOffModal.writeOffReasonNotes')}
            </label>
            <textarea
              id="write-off-reason"
              value={reason}
              onChange={e => setReason(e.target.value)}
              rows={3}
              required
              className="input-field w-full px-3 py-2 text-sm bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]"
            />
          </div>

          <p className="text-xs text-[var(--text)]">
            {t('writeOffModal.debitsBadDebtExpenseAccount')}
          </p>

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={guardedClose}
              className="px-4 py-2 text-sm font-semibold text-[var(--text)] hover:bg-[var(--elevated)] rounded-lg"
            >
              {t('invoiceModalOptionsAndFooter.cancel')}
            </button>
            <button
              type="submit"
              disabled={isSubmitting || !badDebtAccountId || !date}
              className="px-4 py-2 text-sm font-semibold bg-[var(--warn)] hover:bg-[var(--warn)] text-[var(--on-warn)] rounded-lg disabled:opacity-100 disabled:cursor-not-allowed disabled:bg-[var(--surface)] disabled:text-[var(--muted)]"
            >
              {isSubmitting ? t('writeOffModal.writingOff') : t('writeOffModal.confirmBadDebtWriteOff')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
