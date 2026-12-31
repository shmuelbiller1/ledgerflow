import { Ban, Copy, DollarSign, Download, Eye, Mail, Pencil, Trash2, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import type { Invoice } from '../../../types';
import type { InvoiceColumnDeps } from '../../../components/sales/salesColumns';
import { formatCurrency, getLocalDateISO, safeConfirm } from '../../../lib/utils';
import { calculateAmountDue } from '../../../lib/documentMath';
import { daysOverdue } from '../../../lib/aging';
import { estimateDeposits } from '../../../lib/advancePayments';
import { freshCopy } from '../../../lib/freshCopy';
import { applyEstimateDeposits } from '../../../services/depositActions';
import { undoSpreadRequest } from '../../../services/spreadActions';
import { downloadDocumentPdf } from '../../../services/documentDownloads';
import { salesWords } from '../../../locales/areas/sales';
import { RowActionsMenu, type RowAction } from '../../../ui/RowActionsMenu';

export function InvoiceRowActions({ inv, deps }: { inv: Invoice; deps: InvoiceColumnDeps }) {
  const {
    salesText, canEditContacts, payments, currentWorkspaceId,
    onEditInvoice, onOpenPayment, onSpreadInvoice, onReverseWriteOff, onWriteOffInvoice,
    onEmailInvoice, onPreviewPdf, onDuplicateInvoice, onVoidInvoice,
  } = deps;
  const estId = inv.metadata?.convertedFromEstimateId as string | undefined;
  const deposit = estId ? estimateDeposits(payments || [], estId) : null;
  const due = calculateAmountDue(inv);
  const canApplyDeposit = Boolean(
    canEditContacts && deposit && deposit.unappliedCents > 0 && due > 0 &&
    !['draft', 'void', 'rejected', 'cancelled', 'paid'].includes(String(inv.status)),
  );
  const actions: RowAction[] = [];
  const number = inv.number || inv.id;

  if (canEditContacts && inv.status !== 'void') {
    actions.push({
      key: 'edit',
      label: salesWords.t('invoiceModal.editInvoice', { number: inv.number || '' }).trim(),
      text: salesWords.t('invoiceRecordPage.editInvoice'),
      icon: <Pencil size={16} />,
      tone: 'quiet',
      onSelect: () => onEditInvoice(inv),
    });
  }
  if (canEditContacts && inv.status !== 'paid') {
    actions.push({
      key: 'payment',
      label: salesWords.t('salesColumns.receivePaymentInvoice', { number }),
      text: salesWords.t('salesColumns.receivePayment'),
      icon: <DollarSign size={16} />,
      tone: 'primary',
      onSelect: () => onOpenPayment(inv),
    });
  }
  if (canApplyDeposit && deposit) {
    actions.push({
      key: 'deposit',
      label: salesWords.t('salesColumns.applyEstimatesDepositInvoice', { number: inv.number || '' }).trim(),
      text: `${salesText('action.applyDeposit', 'Apply deposit')} ${formatCurrency(Math.min(deposit.unappliedCents, due), inv.currency)}`,
      tone: 'tonal',
      onSelect: () => { void applyEstimateDeposits(currentWorkspaceId || '', inv, deposit.waiting, due); },
    });
  }
  if (canEditContacts && !['draft', 'void', 'rejected', 'cancelled'].includes(String(inv.status))) {
    if (inv.revenueSchedule) {
      actions.push({
        key: 'undo-spread',
        label: salesWords.t('salesColumns.undoSpreadInvoice', { number: inv.number || '' }).trim(),
        text: salesText('action.undoSpread', 'Undo spread'),
        tone: 'quiet',
        onSelect: () => {
          void (async () => {
            if (safeConfirm(salesWords.t('salesColumns.undoSpreadInvoiceItsMonthly', { number: inv.number || '' }))
              && await undoSpreadRequest('invoice', currentWorkspaceId || '', inv.id)) {
              toast.success(salesWords.t('salesColumns.spreadUndone'));
            }
          })();
        },
      });
    } else {
      actions.push({
        key: 'spread',
        label: salesWords.t('salesColumns.spreadInvoiceOverMonths', { number: inv.number || '' }).replace('  ', ' '),
        text: salesText('action.spread', 'Spread'),
        tone: 'link',
        onSelect: () => onSpreadInvoice(inv),
      });
    }
  }
  if (canEditContacts && (inv.writtenOffCents || 0) > 0) {
    actions.push({
      key: 'reverse-write-off',
      label: salesWords.t('salesColumns.reverseBadDebtWriteOff'),
      text: salesWords.t('salesColumns.reverseBadDebtWriteOff'),
      icon: <Undo2 size={16} />,
      tone: 'tonal',
      onSelect: () => onReverseWriteOff(inv),
    });
  }
  if (canEditContacts && inv.status !== 'draft' &&
    (inv.status === 'overdue' || (inv.status !== 'paid' && inv.status !== 'void' && daysOverdue(inv, getLocalDateISO()) > 0))) {
    actions.push({
      key: 'write-off',
      label: salesWords.t('salesColumns.writeOffInvoice', { number }),
      text: salesWords.t('salesColumns.writeOffBadDebt'),
      icon: <Ban size={16} />,
      tone: 'danger',
      onSelect: () => onWriteOffInvoice(inv),
    });
  }
  if (canEditContacts && inv.status !== 'draft' && inv.status !== 'void') {
    actions.push({
      key: 'email',
      label: salesWords.t('salesColumns.emailInvoice'),
      icon: <Mail size={16} />,
      tone: 'quiet',
      onSelect: () => onEmailInvoice(inv),
    });
  }
  actions.push({
    key: 'preview',
    label: salesWords.t('invoiceModalOptionsAndFooter.previewPdf'),
    icon: <Eye size={16} />,
    tone: 'quiet',
    onSelect: () => onPreviewPdf(inv),
  });
  actions.push({
    key: 'download',
    label: salesWords.t('salesColumns.downloadPdfInvoice', { number }),
    text: salesWords.t('invoiceModalOptionsAndFooter.downloadPdf'),
    icon: <Download size={16} />,
    tone: 'quiet',
    onSelect: () => downloadDocumentPdf('invoice', inv.id, currentWorkspaceId || 'default', `invoice_${inv.number || inv.id}.pdf`),
  });
  if (canEditContacts) {
    actions.push({
      key: 'duplicate',
      label: salesWords.t('salesColumns.duplicateAsNewDraft'),
      icon: <Copy size={16} />,
      tone: 'quiet',
      onSelect: () => {
        // a copy of one that repeats is an ordinary invoice until it is set to repeat itself
        const { type: _type, recurringInterval: _interval, ...fields } = freshCopy(inv);
        onDuplicateInvoice({ ...fields, ...(inv.type === 'recurring' ? {} : { type: inv.type }), date: getLocalDateISO(), status: 'draft' });
      },
    });
    actions.push({
      key: 'void',
      label: salesWords.t('salesColumns.voidInvoice'),
      icon: <Trash2 size={16} />,
      tone: 'danger',
      onSelect: () => {
        void (async () => {
          const spread = inv.revenueSchedule ? ` ${salesWords.t('salesColumns.itsSpreadOverMonthsUndone')}` : '';
          if (safeConfirm(salesWords.t('salesColumns.voidInvoiceStaysRecordAs', {
            number: inv.number || '',
            customerName: inv.customerName || salesWords.t('salesColumns.customer'),
            amount: formatCurrency(inv.amountCents || 0, inv.currency),
            spread,
          }))) {
            await onVoidInvoice(inv);
          }
        })();
      },
    });
  }

  return (
    <RowActionsMenu
      triggerLabel={salesWords.t('salesColumns.moreActionsInvoice', { number })}
      menuLabel={salesWords.t('salesColumns.moreActionsInvoice', { number })}
      actions={actions}
    />
  );
}

