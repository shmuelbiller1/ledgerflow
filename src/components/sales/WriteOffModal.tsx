import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import React, { useState } from 'react';
import { X, AlertTriangle } from 'lucide-react';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { Invoice } from '../../types';
import { formatCurrency } from '../../lib/utils';
import { calculateAmountDue } from '../../lib/documentMath';
import { resolveAccountRole } from '../../lib/accountUtils';
import { toast } from 'sonner';
import { describeError } from '../../lib/errorRemedies';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import { runCommand, type CommandBody } from '../../lib/runCommand';

interface WriteOffModalProps {
  isOpen: boolean;
  onClose: () => void;
  invoice: Invoice | null;
}

export default function WriteOffModal({ isOpen, onClose, invoice }: WriteOffModalProps) {
  const user = useAuthStore(s => s.user);
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const accounts = useLedgerStore(s => s.accounts) || [];
  const expenseAccounts = accounts.filter(a => resolveAccountRole(a) === 'expense' && !a.isArchived);
  const defaultBadDebt = expenseAccounts.find(a => /bad debt|uncollectible|doubtful/i.test(a.name));

  const initialAccountId = defaultBadDebt?.id || '';
  const [badDebtAccountId, setBadDebtAccountId] = useState<string>(initialAccountId);
  const [reason, setReason] = useState('Uncollectible bad debt');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const dirty = badDebtAccountId !== initialAccountId || reason !== 'Uncollectible bad debt';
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
      toast.error('Invoice has no remaining balance to write off');
      return;
    }

    setIsSubmitting(true);
    try {
      await runCommand<CommandBody>({ path: `/api/v1/workspaces/${encodeURIComponent(currentWorkspaceId)}/invoices/${encodeURIComponent(invoice.id)}/write-off`, method: 'POST', body: { reason, ...(badDebtAccountId ? { badDebtAccountId } : {}) } });
      toast.success(`Written off ${formatCurrency(remainingCents, invoice.currency)} as bad debt`);
      onClose();
    } catch (err) {
      const described = describeError(err, 'create', uiLanguageNow());
      toast.error(`Not written off: ${described.title.charAt(0).toLowerCase()}${described.title.slice(1)}`, { description: described.remedy });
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
                Bad Debt Write-off
              </h2>
              <p className="text-xs text-[var(--muted)] dark:text-[var(--faint)]">
                Invoice #{invoice.number || invoice.id}
              </p>
            </div>
          </div>
          <button type="button" onClick={guardedClose} aria-label="Close" className="text-[var(--muted)] hover:text-[var(--muted)] p-1 rounded-lg">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleWriteOff} className="p-6 space-y-4">
          <div className="p-3 bg-[var(--surface)]/50 rounded-lg text-xs space-y-1">
            <div className="flex justify-between text-[var(--muted)]">
              <span>Customer:</span>
              <strong className="text-[var(--text)]">{invoice.customerName || 'Customer'}</strong>
            </div>
            <div className="flex justify-between text-[var(--muted)]">
              <span>Outstanding Balance:</span>
              <strong className="font-mono text-[var(--warn)] dark:text-[var(--warn)] font-bold">
                {formatCurrency(remainingCents, invoice.currency)}
              </strong>
            </div>
          </div>

          <div>
            <label htmlFor="write-off-account" className="block text-xs font-semibold text-[var(--text)] mb-1">
              Bad Debt Expense Account
            </label>
            <select
              id="write-off-account"
              value={badDebtAccountId}
              onChange={e => setBadDebtAccountId(e.target.value)}
              className="input-field w-full px-3 py-2 text-sm bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]"
            >
              {!badDebtAccountId && <option value="">Choose the bad debt account…</option>}
              {expenseAccounts.map(acc => (
                <option key={acc.id} value={acc.id}>
                  {acc.code ? `${acc.code} - ` : ''}{acc.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="write-off-reason" className="block text-xs font-semibold text-[var(--text)] mb-1">
              Write-off Reason / Notes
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

          <p className="text-xs text-[var(--muted)] dark:text-[var(--faint)]">
            Debits the bad debt expense account and credits Accounts Receivable for what is still due. The sale stays in your reports. If the customer pays later, reverse the write-off first.
          </p>

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={guardedClose}
              className="px-4 py-2 text-sm font-semibold text-[var(--text)] hover:bg-[var(--elevated)] rounded-lg"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting || !badDebtAccountId}
              className="px-4 py-2 text-sm font-semibold bg-[var(--warn)] hover:bg-[var(--warn)] text-[var(--on-warn)] rounded-lg disabled:opacity-50"
            >
              {isSubmitting ? 'Writing off...' : 'Confirm Bad Debt Write-off'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
