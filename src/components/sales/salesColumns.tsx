import React from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { differenceInDays } from 'date-fns/differenceInDays';
import { toast } from 'sonner';
import {
  Bell, BellOff, Ban, Copy, DollarSign, Download, Eye, Mail, Pencil, Plus, Trash2, Undo2, Users,
} from 'lucide-react';
import type { Customer, Invoice, Payment } from '../../types';
import type { InvoiceApprovalSettings } from '../../lib/invoiceApproval';
import { cn, formatCurrency, formatDate, getLocalDateISO, parseLocalDate, safeConfirm } from '../../lib/utils';
import { calculateAmountDue } from '../../lib/documentMath';
import { daysOverdue } from '../../lib/aging';
import { estimateDeposits } from '../../lib/advancePayments';
import { applyEstimateDeposits } from '../../services/depositActions';
import { spreadProgress } from '../../lib/prepaidSchedule';
import { undoSpreadRequest } from '../../services/spreadActions';
import { downloadDocumentPdf } from '../../services/documentDownloads';
import { inBackground } from '../../lib/inBackground';
import InlineEdit from '../ui/InlineEdit';
import InvoiceApprovalFlag from './InvoiceApprovalFlag';
import { StageChip } from '../collaboration/StageChip';
import { PartyDetailButton } from '../common/PartyDetailButton';
import PartyRowActions, { ArchivedBadge } from '../common/PartyRowActions';
import RowActionsMenu, { type RowActionItem } from '../ui/RowActionsMenu';
import { salesWords } from '../../locales/areas/sales';
import { freshCopy } from '../../lib/freshCopy';

export type SalesTextFn = (key: string, fallback: string) => string;

export interface InvoiceColumnDeps {
  salesText: SalesTextFn;
  canEditContacts: boolean;
  payments: Payment[];
  currentWorkspaceId: string | null;
  approvalSettings?: InvoiceApprovalSettings;
  homeCurrency: string;
  canDecideApproval: boolean;
  openRecord: (record: { type: 'invoice'; id: string }) => void;
  invoiceOpenerId: (id: string) => string;
  updateEntity: (collection: 'invoices', id: string, updates: Partial<Invoice>, successMessage?: string) => Promise<unknown>;
  onEditInvoice: (inv: Invoice) => void;
  onDuplicateInvoice: (draft: Partial<Invoice>) => void;
  onOpenPayment: (inv: Invoice) => void;
  onSpreadInvoice: (inv: Invoice) => void;
  onReverseWriteOff: (inv: Invoice) => void;
  onWriteOffInvoice: (inv: Invoice) => void;
  onEmailInvoice: (inv: Invoice) => void;
  onPreviewPdf: (inv: Invoice) => void;
  onDecideApproval: (inv: Invoice, decision: 'approved' | 'rejected') => void;
  onVoidInvoice: (inv: Invoice) => Promise<void>;
}

function getStatusColor(status: Invoice['status']) {
  switch (status) {
    case 'paid': return 'bg-[var(--pos)]/10 text-[var(--pos)] border-[var(--pos)]/30';
    case 'sent':
    case 'pending':
      return 'bg-[var(--brass-soft)] text-[var(--brass-text)] border-[var(--brass-line)]';
    case 'overdue': return 'bg-[var(--neg)]/10 text-[var(--neg)] border-[var(--neg)]/30';
    case 'void': return 'bg-[var(--surface)] text-[var(--muted)] border-[var(--line)] line-through';
    default: return 'bg-[var(--ink)] text-[var(--muted)] border-[var(--line)]';
  }
}

export function buildInvoiceColumns(deps: InvoiceColumnDeps): ColumnDef<Invoice, unknown>[] {
  const {
    salesText, canEditContacts, payments, currentWorkspaceId, approvalSettings, homeCurrency,
    canDecideApproval, openRecord, invoiceOpenerId, updateEntity, onEditInvoice, onDuplicateInvoice,
    onOpenPayment, onSpreadInvoice, onReverseWriteOff, onWriteOffInvoice, onEmailInvoice,
    onPreviewPdf, onDecideApproval, onVoidInvoice,
  } = deps;

  return [
    {
      accessorKey: 'number',
      header: salesText('table.number', 'Number'),
      cell: ({ row }) => {
        const inv = row.original;
        return (
          <button
            type="button"
            id={invoiceOpenerId(inv.id)}
            onClick={() => openRecord({ type: 'invoice', id: inv.id })}
            className="inline-flex min-h-11 items-center whitespace-nowrap font-mono font-bold text-[var(--text)] link-affordance cursor-pointer"
          >
            {inv.number || inv.id}
          </button>
        );
      },
    },
    {
      accessorKey: 'customerName',
      header: salesText('table.customer', 'Customer'),
      cell: ({ row }) => <span className="inline-block min-w-[8.5rem] font-semibold text-[var(--text)] text-sm leading-snug tracking-tight">{row.original.customerName}</span>,
    },
    {
      accessorKey: 'date',
      header: salesText('table.date', 'Date'),
      cell: ({ row }) => {
        const inv = row.original;
        return (
          <InlineEdit
            kind="date"
            value={inv.date?.slice(0, 10)}
            display={inv.date ? formatDate(inv.date) : 'N/A'}
            label={salesWords.t('salesColumns.dateInvoice', { number: inv.number || '' }).trim()}
            canEdit={canEditContacts && inv.status === 'draft'}
            onSave={v => updateEntity('invoices', inv.id, { date: String(v) }, salesWords.t('salesColumns.dateSaved'))}
            className="whitespace-nowrap font-semibold text-[var(--text)]"
          />
        );
      },
    },
    {
      accessorKey: 'dueDate',
      header: salesText('table.due', 'Due'),
      cell: ({ row }) => {
        const inv = row.original;
        const daysLeft = inv.dueDate ? differenceInDays(parseLocalDate(inv.dueDate), new Date()) : NaN;
        return (
          <div className="flex flex-col">
            <InlineEdit
              kind="date"
              value={inv.dueDate?.slice(0, 10)}
              display={inv.dueDate ? formatDate(inv.dueDate) : 'N/A'}
              label={salesWords.t('salesColumns.dueDateInvoice', { number: inv.number || '' }).trim()}
              canEdit={canEditContacts && !['paid', 'void', 'written_off'].includes(String(inv.status))}
              validate={v => (inv.date && String(v) < inv.date.slice(0, 10) ? salesWords.t('invoiceRecordPage.dueDateBeforeInvoiceDate') : null)}
              onSave={v => updateEntity('invoices', inv.id, { dueDate: String(v) }, salesWords.t('salesColumns.dueDateSaved'))}
              className={cn('whitespace-nowrap font-semibold text-[var(--text)]', inv.status === 'overdue' && 'text-[var(--neg)]')}
            />
            {inv.status === 'pending' && Number.isFinite(daysLeft) && (
              <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest mt-0.5 opacity-60">
                {daysLeft === 0 ? salesText('status.dueToday', 'Due today') : `${daysLeft} ${salesText('status.daysLeft', 'T-Days Left')}`}
              </span>
            )}
          </div>
        );
      },
    },
    {
      accessorKey: 'amountCents',
      header: () => <span className="block text-end">{salesText('table.amount', 'Amount')}</span>,
      cell: ({ row }) => (
        <span className="block whitespace-nowrap text-end font-semibold font-mono text-[var(--text)] text-sm tracking-tight tabular-nums">
          {formatCurrency(row.original.amountCents || 0, row.original.currency)}
        </span>
      ),
    },
    {
      accessorKey: 'status',
      header: salesText('table.state', 'State'),
      cell: ({ row }) => {
        const inv = row.original;
        const statusKey = String(inv.status || '').toLowerCase();
        const statusLabel = salesText(`status.${statusKey}`, statusKey.replaceAll('_', ' '));
        return (
          <div className="flex flex-col items-center gap-1">
            <div className="flex flex-wrap items-center justify-center gap-1">
              <span className={cn('px-3 py-1 rounded-lg text-xs font-bold uppercase tracking-wider border shadow-2xs', getStatusColor(inv.status))}>
                {statusLabel}
              </span>
              {Boolean(inv.metadata?.saleReceipt) && (
                <span className="px-2 py-0.5 rounded-lg text-xs font-bold uppercase tracking-wider border border-[var(--line)] text-[var(--muted)]">
                  {salesText('status.receipt', 'Receipt')}
                </span>
              )}
              {(inv.writtenOffCents || 0) > 0 && (
                <span className="text-xs text-[var(--warn)] dark:text-[var(--warn)] font-bold" title={inv.writeOffReason || undefined}>
                  {salesText('status.writtenOff', 'written off')} {formatCurrency(inv.writtenOffCents || 0, inv.currency || homeCurrency)}
                </span>
              )}
            </div>
            {inv.viewedAt && inv.status !== 'paid' && (
              <div className="text-center text-xs text-[var(--muted)]" title={inv.lastViewedAt ? (salesWords.t((inv.viewCount || 0) > 1 ? 'salesColumns.lastOpenedTimes' : 'salesColumns.lastOpened', { date: formatDate(inv.lastViewedAt.slice(0, 10)), viewCount: String(inv.viewCount) })) : undefined}>
                {salesText('status.openedByCustomer', 'Opened by the customer')} {formatDate(inv.viewedAt.slice(0, 10))}
              </div>
            )}
            {inv.revenueSchedule && <div className="text-center text-xs text-[var(--muted)]">{spreadProgress(inv.revenueSchedule, getLocalDateISO())}</div>}
            <StageChip kind="invoice" id={inv.id} label={`invoice ${inv.number || ''}`.trim()} />
            <InvoiceApprovalFlag
              invoice={inv}
              settings={approvalSettings}
              currency={homeCurrency}
              canDecide={canDecideApproval}
              onDecide={d => onDecideApproval(inv, d)}
            />
            {inv.metadata?.cogsPending && (
              <div className="flex items-center justify-center gap-2 text-xs text-[var(--neg)]">
                <span title={salesText('help.costNotRecorded', 'The cost of the items sold was not recorded: add an Inventory and a Cost of Goods Sold account, then retry.')}>
                  {salesText('status.costNotRecorded', 'Cost not recorded')}
                </span>
                {canEditContacts && (
                  <button type="button" onClick={() => void updateEntity('invoices', inv.id, {}, salesWords.t('salesColumns.invoiceRePosted'))} className="underline font-bold">
                    {salesText('action.retry', 'Retry')}
                  </button>
                )}
              </div>
            )}
          </div>
        );
      },
    },
    {
      id: 'actions',
      enableSorting: false,
      header: () => <span className="sr-only">{salesText('table.actions', 'Actions')}</span>,
      cell: ({ row }) => {
        const inv = row.original;
        const estId = inv.metadata?.convertedFromEstimateId as string | undefined;
        const deposit = estId ? estimateDeposits(payments || [], estId) : null;
        const due = calculateAmountDue(inv);
        const canApplyDeposit = Boolean(
          canEditContacts && deposit && deposit.unappliedCents > 0 && due > 0 &&
          !['draft', 'void', 'rejected', 'cancelled', 'paid'].includes(String(inv.status)),
        );
        const menuActions: RowActionItem[] = [];
        if (canEditContacts && inv.status !== 'void') {
          menuActions.push({ key: 'edit', label: salesWords.t('invoiceRecordPage.editInvoice'), onSelect: () => onEditInvoice(inv) });
        }
        if (canEditContacts && inv.status !== 'paid') {
          menuActions.push({ key: 'payment', label: salesWords.t('salesColumns.receivePayment'), primary: true, onSelect: () => onOpenPayment(inv) });
        }
        if (canApplyDeposit && deposit) {
          menuActions.push({ key: 'deposit', label: `${salesText('action.applyDeposit', 'Apply deposit')} ${formatCurrency(Math.min(deposit.unappliedCents, due), inv.currency)}`, onSelect: () => { void applyEstimateDeposits(currentWorkspaceId || '', inv, deposit.waiting, due); } });
        }
        if (canEditContacts && !['draft', 'void', 'rejected', 'cancelled'].includes(String(inv.status))) {
          menuActions.push(inv.revenueSchedule ? {
            key: 'undo-spread',
            label: salesText('action.undoSpread', 'Undo spread'),
            onSelect: () => { if (safeConfirm(salesWords.t('salesColumns.undoSpreadInvoiceItsMonthly', { number: inv.number || '' }))) void undoSpreadRequest('invoice', currentWorkspaceId || '', inv.id).then(ok => { if (ok) toast.success(salesWords.t('salesColumns.spreadUndone')); }); },
          } : {
            key: 'spread',
            label: salesText('action.spread', 'Spread'),
            onSelect: () => onSpreadInvoice(inv),
          });
        }
        if (canEditContacts && (inv.writtenOffCents || 0) > 0) {
          menuActions.push({ key: 'reverse-writeoff', label: salesWords.t('salesColumns.reverseBadDebtWriteOff'), onSelect: () => onReverseWriteOff(inv) });
        }
        if (canEditContacts && inv.status !== 'draft' && (inv.status === 'overdue' || (inv.status !== 'paid' && inv.status !== 'void' && daysOverdue(inv, getLocalDateISO()) > 0))) {
          menuActions.push({ key: 'writeoff', label: salesText('action.writeOff', 'Write off'), danger: true, onSelect: () => onWriteOffInvoice(inv) });
        }
        if (canEditContacts && inv.status !== 'draft' && inv.status !== 'void') {
          menuActions.push({ key: 'email', label: salesWords.t('salesColumns.emailInvoice'), onSelect: () => onEmailInvoice(inv) });
        }
        menuActions.push({ key: 'preview', label: salesWords.t('invoiceModalOptionsAndFooter.previewPdf'), onSelect: () => onPreviewPdf(inv) });
        menuActions.push({ key: 'download', label: salesWords.t('invoiceModalOptionsAndFooter.downloadPdf'), onSelect: () => { void downloadDocumentPdf('invoice', inv.id, currentWorkspaceId || 'default', `invoice_${inv.number || inv.id}.pdf`); } });
        if (canEditContacts) {
          menuActions.push({ key: 'duplicate', label: salesWords.t('salesColumns.duplicateAsNewDraft'), onSelect: () => {
            const { type: _type, recurringInterval: _interval, ...fields } = freshCopy(inv);
            onDuplicateInvoice({ ...fields, ...(inv.type === 'recurring' ? {} : { type: inv.type }), date: getLocalDateISO(), status: 'draft' });
          } });
        }
        if (canEditContacts) {
          menuActions.push({ key: 'void', label: salesWords.t('salesColumns.voidInvoice'), danger: true, onSelect: () => {
            const spread = inv.revenueSchedule ? ` ${salesWords.t('salesColumns.itsSpreadOverMonthsUndone')}` : '';
            if (safeConfirm(salesWords.t('salesColumns.voidInvoiceStaysRecordAs', { number: inv.number || '', customerName: inv.customerName || salesWords.t('salesColumns.customer'), amount: formatCurrency(inv.amountCents || 0, inv.currency), spread }))) void onVoidInvoice(inv);
          } });
        }
        return (
          <div className="flex items-center justify-end gap-1.5">
          <div className="hidden xl:flex flex-wrap items-center justify-end gap-1.5 opacity-100 lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100 transition-opacity">
            {canEditContacts && inv.status !== 'void' && (
              <button
                type="button"
                onClick={() => onEditInvoice(inv)}
                className="btn-quiet btn-icon min-h-0 min-w-0 inline-block bg-[var(--surface)] border-[var(--line)] p-2.5 rounded-lg text-base font-normal text-[var(--muted)] hover:text-[var(--brass-text)]"
                title={salesWords.t('invoiceRecordPage.editInvoice')}
                aria-label={salesWords.t('invoiceModal.editInvoice', { number: inv.number || '' }).trim()}
              >
                <Pencil aria-hidden="true" size={15} />
              </button>
            )}
            {canEditContacts && inv.status !== 'paid' && (
              <button
                type="button"
                onClick={() => onOpenPayment(inv)}
                className="btn-primary btn-icon min-h-0 min-w-0 inline-block border-0 p-2.5 rounded-lg text-base font-normal shadow-sm"
                title={salesWords.t('salesColumns.receivePayment')}
                aria-label={salesWords.t('salesColumns.receivePaymentInvoice', { number: inv.number || inv.id })}
              >
                <DollarSign aria-hidden="true" size={15} />
              </button>
            )}
            {canApplyDeposit && deposit && (
              <button
                type="button"
                onClick={() => void applyEstimateDeposits(currentWorkspaceId || '', inv, deposit.waiting, due)}
                className="btn-tonal min-h-0 min-w-0 inline-block border-[var(--pos)]/30 bg-transparent px-3 py-2 rounded-lg text-xs font-semibold text-[var(--pos)] whitespace-normal hover:bg-[var(--pos)]/10"
                aria-label={salesWords.t('salesColumns.applyEstimatesDepositInvoice', { number: inv.number || '' }).trim()}
              >
                {salesText('action.applyDeposit', 'Apply deposit')} {formatCurrency(Math.min(deposit.unappliedCents, due), inv.currency)}
              </button>
            )}
            {canEditContacts && !['draft', 'void', 'rejected', 'cancelled'].includes(String(inv.status)) && (inv.revenueSchedule ? (
              <button
                type="button"
                onClick={async () => {
                  if (safeConfirm(salesWords.t('salesColumns.undoSpreadInvoiceItsMonthly', { number: inv.number || '' }))
                    && await undoSpreadRequest('invoice', currentWorkspaceId || '', inv.id)) toast.success(salesWords.t('salesColumns.spreadUndone'));
                }}
                className="btn-quiet min-h-0 min-w-0 inline-block border-0 px-3 py-2 rounded-xl text-xs font-normal whitespace-normal"
                aria-label={salesWords.t('salesColumns.undoSpreadInvoice', { number: inv.number || '' }).trim()}
              >
                {salesText('action.undoSpread', 'Undo spread')}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onSpreadInvoice(inv)}
                className="btn-quiet min-h-0 min-w-0 inline-block border-0 px-3 py-2 rounded-lg text-xs font-normal text-[var(--brass-text)] whitespace-normal link-affordance"
                title={salesWords.t('salesColumns.incomeEarnedOverTimeSubscription')}
                aria-label={salesWords.t('salesColumns.spreadInvoiceOverMonths', { number: inv.number || '' }).replace('  ', ' ')}
              >
                {salesText('action.spread', 'Spread')}
              </button>
            ))}
            {canEditContacts && (inv.writtenOffCents || 0) > 0 && (
              <button
                type="button"
                onClick={() => onReverseWriteOff(inv)}
                className="btn-tonal btn-icon min-h-0 min-w-0 inline-block bg-[var(--surface)] border-[var(--line)] p-2.5 rounded-lg text-base font-normal text-[var(--brass-text)]"
                title={salesWords.t('salesColumns.customerPaidAfterAllReverse')}
                aria-label={salesWords.t('salesColumns.reverseBadDebtWriteOff')}
              >
                <Undo2 aria-hidden="true" size={15} />
              </button>
            )}
            {canEditContacts && inv.status !== 'draft' && (inv.status === 'overdue' || (inv.status !== 'paid' && inv.status !== 'void' && daysOverdue(inv, getLocalDateISO()) > 0)) && (
              <button
                type="button"
                onClick={() => onWriteOffInvoice(inv)}
                className="btn-danger btn-icon min-h-0 min-w-0 inline-block bg-[var(--neg)]/10 border-[var(--neg)]/30 p-2.5 rounded-lg text-base font-normal"
                aria-label={salesWords.t('salesColumns.writeOffInvoice', { number: inv.number || inv.id })}
              >
                <Ban aria-hidden="true" size={15} />
              </button>
            )}
            {canEditContacts && inv.status !== 'draft' && inv.status !== 'void' && (
              <button
                type="button"
                onClick={() => onEmailInvoice(inv)}
                className="btn-quiet btn-icon min-h-0 min-w-0 inline-block bg-[var(--surface)] border-[var(--line)] p-2.5 rounded-lg text-base font-normal text-[var(--muted)] hover:text-[var(--brass-text)]"
                title={salesWords.t('salesColumns.emailInvoiceReminderSeeEmails')}
                aria-label={salesWords.t('salesColumns.emailInvoice')}
              >
                <Mail aria-hidden="true" size={15} />
              </button>
            )}
            <button
              type="button"
              onClick={() => onPreviewPdf(inv)}
              className="btn-quiet btn-icon min-h-0 min-w-0 inline-block bg-[var(--surface)] border-[var(--line)] p-2.5 rounded-lg text-base font-normal text-[var(--muted)] hover:text-[var(--brass-text)]"
              title={salesWords.t('invoiceModalOptionsAndFooter.previewPdf')}
              aria-label={salesWords.t('invoiceModalOptionsAndFooter.previewPdf')}
            >
              <Eye aria-hidden="true" size={15} />
            </button>
            <button
              type="button"
              onClick={() => downloadDocumentPdf('invoice', inv.id, currentWorkspaceId || 'default', `invoice_${inv.number || inv.id}.pdf`)}
              className="btn-quiet btn-icon min-h-0 min-w-0 inline-block bg-[var(--surface)] border-[var(--line)] p-2.5 rounded-lg text-base font-normal text-[var(--muted)] hover:text-[var(--brass-text)]"
              title={salesWords.t('invoiceModalOptionsAndFooter.downloadPdf')}
              aria-label={salesWords.t('salesColumns.downloadPdfInvoice', { number: inv.number || inv.id })}
            >
              <Download aria-hidden="true" size={15} />
            </button>
            {canEditContacts && (
            <button
              type="button"
              onClick={() => {
                // a copy of one that repeats is an ordinary invoice until it is set to repeat itself
                const { type: _type, recurringInterval: _interval, ...fields } = freshCopy(inv);
                onDuplicateInvoice({ ...fields, ...(inv.type === 'recurring' ? {} : { type: inv.type }), date: getLocalDateISO(), status: 'draft' });
              }}
              className="btn-quiet btn-icon min-h-0 min-w-0 inline-block bg-[var(--surface)] border-[var(--line)] p-2.5 rounded-lg text-base font-normal text-[var(--muted)] hover:text-[var(--brass-text)]"
              title={salesWords.t('salesColumns.duplicateAsNewDraft')}
              aria-label={salesWords.t('salesColumns.duplicateAsNewDraft')}
            >
              <Copy aria-hidden="true" size={15} />
            </button>
            )}
            {canEditContacts && (
            <button
              type="button"
              onClick={async () => {
                const spread = inv.revenueSchedule ? ` ${salesWords.t('salesColumns.itsSpreadOverMonthsUndone')}` : '';
                if (safeConfirm(salesWords.t('salesColumns.voidInvoiceStaysRecordAs', { number: inv.number || '', customerName: inv.customerName || salesWords.t('salesColumns.customer'), amount: formatCurrency(inv.amountCents || 0, inv.currency), spread }))) {
                  await onVoidInvoice(inv);
                }
              }}
              className="btn-danger btn-icon min-h-0 min-w-0 inline-block bg-[var(--surface)] border-[var(--line)] p-2.5 rounded-xl text-base font-normal text-[var(--muted)] hover:border-[var(--line)] hover:text-[var(--neg)]"
              title={salesWords.t('salesColumns.voidInvoice')}
              aria-label={salesWords.t('salesColumns.voidInvoice')}
            >
              <Trash2 aria-hidden="true" size={15} />
            </button>
            )}
          </div>
          <div className="xl:hidden">
            <RowActionsMenu
              label={salesWords.t('salesColumns.invoiceActionsFor', { number: inv.number || inv.id })}
              actions={menuActions}
            />
          </div>
          </div>
        );
      },
    },
  ];
}

export interface CustomerColumnDeps {
  salesText: SalesTextFn;
  canEditContacts: boolean;
  customerBalances: Record<string, number>;
  homeCurrency: string;
  detailOpenerId: (id: string) => string;
  updateEntity: (collection: 'customers', id: string, updates: Partial<Customer>, successMessage?: string) => Promise<unknown>;
  onSelectCustomer: (customerId: string) => void;
  onEnterInvoice: (cust: Customer) => void;
}

export function buildCustomerColumns(deps: CustomerColumnDeps): ColumnDef<Customer, unknown>[] {
  const { salesText, canEditContacts, customerBalances, homeCurrency, detailOpenerId, updateEntity, onSelectCustomer, onEnterInvoice } = deps;

  return [
    {
      accessorKey: 'name',
      header: salesText('customer.table.profile', 'Customer Profile'),
      cell: ({ row }) => {
        const cust = row.original;
        return (
          <div className="flex items-center gap-4">
            <div className="w-11 h-11 bg-[var(--contrast-bg)] rounded-2xl flex items-center justify-center text-[var(--contrast-fg)] font-black text-sm border border-white/10 shadow-sm shrink-0">
              {(cust.name || 'CU').slice(0, 2).toUpperCase()}
            </div>
            <div className="flex flex-col min-w-0">
              <InlineEdit
                value={cust.name}
                label={salesWords.t('sales.name', { name: cust.name })}
                canEdit={canEditContacts}
                validate={v => (String(v) ? null : salesWords.t('sales.customerNeedsName'))}
                onSave={v => updateEntity('customers', cust.id, { name: String(v) }, salesWords.t('sales.nameSaved'))}
                className="font-bold text-[var(--text)] text-base tracking-tight"
              />
              <ArchivedBadge party={cust} />
              <PartyDetailButton id={detailOpenerId(cust.id)} side="customer" name={cust.name} onOpen={() => onSelectCustomer(cust.id)} />
              {canEditContacts && (
                <button
                  type="button"
                  onClick={e => {
                    e.stopPropagation();
                    inBackground(updateEntity('customers', cust.id, { noReminders: !cust.noReminders }, cust.noReminders ? salesWords.t('salesColumns.automaticReminders', { name: cust.name }) : salesWords.t('salesColumns.noAutomaticReminders', { name: cust.name })));
                  }}
                  className="option-state btn-quiet min-h-11 gap-1.5 px-2 text-xs font-medium uppercase tracking-widest"
                  aria-pressed={!cust.noReminders}
                  title={salesWords.t('salesColumns.automaticPaymentRemindersSettingsEmails')}
                >
                  {cust.noReminders ? <BellOff size={10} aria-hidden="true" /> : <Bell size={10} aria-hidden="true" />}
                  {cust.noReminders ? salesText('action.remindersOff', 'No reminders') : salesText('action.remindersOn', 'Reminders on')}
                </button>
              )}
            </div>
          </div>
        );
      },
    },
    {
      accessorKey: 'email',
      header: salesText('customer.table.contact', 'Contact'),
      cell: ({ row }) => {
        const cust = row.original;
        return (
          <div className="flex items-center gap-2">
            <Users aria-hidden="true" size={16} className="text-[var(--muted)] opacity-40 shrink-0" />
            <div className="flex flex-col gap-1 min-w-0">
              <InlineEdit
                kind="email"
                value={cust.email}
                label={salesWords.t('salesColumns.email', { name: cust.name })}
                placeholder={salesWords.t('salesColumns.addEmail')}
                canEdit={canEditContacts}
                onSave={v => updateEntity('customers', cust.id, { email: String(v) }, salesWords.t('salesColumns.emailSaved'))}
                className="font-semibold text-[var(--text)]"
              />
              <InlineEdit
                kind="tel"
                value={cust.phone}
                label={salesWords.t('salesColumns.phone', { name: cust.name })}
                placeholder={salesWords.t('salesColumns.addPhone')}
                canEdit={canEditContacts}
                onSave={v => updateEntity('customers', cust.id, { phone: String(v) }, salesWords.t('salesColumns.phoneSaved'))}
                className="text-xs text-[var(--muted)]"
              />
            </div>
          </div>
        );
      },
    },
    {
      id: 'receivable',
      accessorFn: cust => customerBalances[cust.id] ?? 0,
      header: () => <span className="block text-end">{salesText('customer.table.receivable', 'Net Receivable')}</span>,
      cell: ({ row }) => (
        <span className="block whitespace-nowrap text-end font-semibold font-mono text-[var(--text)] text-base tracking-tight tabular-nums">
          {formatCurrency(customerBalances[row.original.id] ?? 0, homeCurrency)}
        </span>
      ),
    },
    {
      id: 'actions',
      enableSorting: false,
      header: () => <span className="sr-only">{salesText('table.actions', 'Actions')}</span>,
      cell: ({ row }) => {
        const cust = row.original;
        return (
          <div className="flex items-center gap-1 opacity-100 lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100 transition-all justify-end">
            {canEditContacts && (
              <button
                type="button"
                onClick={e => {
                  e.stopPropagation();
                  onEnterInvoice(cust);
                }}
                className="btn-quiet btn-icon text-[var(--pos)]"
                title={salesWords.t('sales.enterInvoice')}
                aria-label={salesWords.t('sales.enterInvoice2', { name: cust.name })}
              >
                <Plus aria-hidden="true" size={14} />
              </button>
            )}
            {canEditContacts && <PartyRowActions side="customer" party={cust} />}
          </div>
        );
      },
    },
  ];
}
