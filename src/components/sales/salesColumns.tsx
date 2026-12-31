import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ColumnDef } from '@tanstack/react-table';
import { differenceInDays } from 'date-fns/differenceInDays';
import { toast } from 'sonner';
import {
  Bell, BellOff, Ban, Copy, DollarSign, Download, Eye, Mail, MoreHorizontal, Pencil, Plus, Trash2, Undo2, Users,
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

interface InvoiceMenuAction {
  key: string;
  label: string;
  icon?: React.ReactNode;
  onSelect: () => void;
  danger?: boolean;
}

/** Primary row buttons stay in the row; the rest live in a fixed menu so a long status never cuts them off. */
function InvoiceRowActions({ moreLabel, edit, pay, writeOff, actions }: {
  moreLabel: string;
  edit?: { label: string; title: string; onSelect: () => void };
  pay?: { label: string; title: string; onSelect: () => void };
  writeOff?: { label: string; onSelect: () => void };
  actions: InvoiceMenuAction[];
}) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<{ left: number; top?: number; bottom?: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const close = useCallback((returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) requestAnimationFrame(() => triggerRef.current?.focus());
  }, []);
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && (menuRef.current?.contains(target) || triggerRef.current?.contains(target))) return;
      close(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      close(true);
    };
    const onDismiss = () => close(false);
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onDismiss);
    window.addEventListener('scroll', onDismiss, true);
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onDismiss);
      window.removeEventListener('scroll', onDismiss, true);
    };
  }, [open, close]);
  const toggle = () => {
    if (open) { close(true); return; }
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const width = 240;
    const margin = 8;
    const estimatedHeight = Math.min(actions.length * 44 + 16, window.innerHeight - margin * 2);
    const openingUp = rect.bottom + 4 + estimatedHeight > window.innerHeight && rect.top - 4 > estimatedHeight;
    setPlace({
      left: Math.max(margin, Math.min(rect.right - width, window.innerWidth - width - margin)),
      ...(openingUp ? { bottom: window.innerHeight - rect.top + 4 } : { top: rect.bottom + 4 }),
    });
    setOpen(true);
  };
  const onMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []);
    if (!items.length) return;
    event.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : event.key === 'ArrowDown' ? (at < 0 ? 0 : (at + 1) % items.length) : (at <= 0 ? items.length - 1 : at - 1);
    items[next].focus();
  };
  const run = (action: () => void) => { setOpen(false); triggerRef.current?.focus(); action(); };
  const iconButton = 'btn-quiet btn-icon min-h-0 min-w-0 inline-block bg-[var(--surface)] border-[var(--line)] p-2.5 rounded-lg text-base font-normal text-[var(--muted)] hover:text-[var(--brass-text)]';
  return (
    <div className="flex items-center justify-end gap-1.5 opacity-100 lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100 transition-opacity">
      {edit && (
        <button type="button" onClick={edit.onSelect} className={iconButton} title={edit.title} aria-label={edit.label}>
          <Pencil aria-hidden="true" size={15} />
        </button>
      )}
      {pay && (
        <button type="button" onClick={pay.onSelect} className="btn-primary btn-icon min-h-0 min-w-0 inline-block border-0 p-2.5 rounded-lg text-base font-normal shadow-sm" title={pay.title} aria-label={pay.label}>
          <DollarSign aria-hidden="true" size={15} />
        </button>
      )}
      {writeOff && (
        <button type="button" onClick={writeOff.onSelect} className="btn-danger btn-icon min-h-0 min-w-0 inline-block bg-[var(--neg)]/10 border-[var(--neg)]/30 p-2.5 rounded-lg text-base font-normal" title={writeOff.label} aria-label={writeOff.label}>
          <Ban aria-hidden="true" size={15} />
        </button>
      )}
      <button ref={triggerRef} type="button" onClick={toggle} aria-haspopup="menu" aria-expanded={open} aria-controls={menuId} aria-label={moreLabel} title={moreLabel} className={iconButton}>
        <MoreHorizontal aria-hidden="true" size={15} />
      </button>
      {open && place && createPortal(
        <div ref={menuRef} id={menuId} role="menu" aria-label={moreLabel} tabIndex={-1} onKeyDown={onMenuKeyDown}
          style={{ position: 'fixed', left: place.left, top: place.top, bottom: place.bottom, width: 240, maxHeight: 'min(70vh, 420px)' }}
          className="z-[150] overflow-y-auto rounded-xl border border-[var(--line)] bg-[var(--surface)] p-1.5 shadow-xl">
          {actions.map(action => (
            <button key={action.key} type="button" role="menuitem" onClick={() => run(action.onSelect)}
              className={cn('flex min-h-11 w-full items-center justify-start gap-2 rounded-lg px-3 py-2 text-start text-sm hover:bg-[var(--ink)]', action.danger ? 'btn-danger border-0 bg-transparent text-[var(--neg)]' : 'btn-tonal border-0 bg-transparent font-normal text-[var(--text)] shadow-none')}>
              {action.icon}{action.label}
            </button>
          ))}
        </div>, document.body)}
    </div>
  );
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
            {inv.status === 'pending' && (() => {
              const daysLeft = differenceInDays(parseLocalDate(inv.dueDate), new Date());
              return (
                <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest mt-0.5 opacity-60">
                  {daysLeft === 0 ? salesText('status.dueToday', 'Due today') : `${daysLeft} ${salesText('status.daysLeft', 'T-Days Left')}`}
                </span>
              );
            })()}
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
        const statusLabel = salesText(`status.${inv.status}`, inv.status.replaceAll('_', ' '));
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
        const number = inv.number || inv.id;
        const edit = canEditContacts && inv.status !== 'void' ? {
          label: salesWords.t('invoiceModal.editInvoice', { number: inv.number || '' }).trim(),
          title: salesWords.t('invoiceRecordPage.editInvoice'),
          onSelect: () => onEditInvoice(inv),
        } : undefined;
        const pay = canEditContacts && inv.status !== 'paid' ? {
          label: salesWords.t('salesColumns.receivePaymentInvoice', { number }),
          title: salesWords.t('salesColumns.receivePayment'),
          onSelect: () => onOpenPayment(inv),
        } : undefined;
        const writeOff = canEditContacts && inv.status !== 'draft' && (inv.status === 'overdue' || (inv.status !== 'paid' && inv.status !== 'void' && daysOverdue(inv, getLocalDateISO()) > 0)) ? {
          label: salesWords.t('salesColumns.writeOffInvoice', { number }),
          onSelect: () => onWriteOffInvoice(inv),
        } : undefined;
        const actions: InvoiceMenuAction[] = [];
        if (canApplyDeposit && deposit) {
          actions.push({
            key: 'deposit',
            label: `${salesText('action.applyDeposit', 'Apply deposit')} ${formatCurrency(Math.min(deposit.unappliedCents, due), inv.currency)}`,
            onSelect: () => void applyEstimateDeposits(currentWorkspaceId || '', inv, deposit.waiting, due),
          });
        }
        if (canEditContacts && !['draft', 'void', 'rejected', 'cancelled'].includes(String(inv.status))) {
          if (inv.revenueSchedule) {
            actions.push({
              key: 'spread',
              label: salesText('action.undoSpread', 'Undo spread'),
              onSelect: async () => {
                if (safeConfirm(salesWords.t('salesColumns.undoSpreadInvoiceItsMonthly', { number: inv.number || '' }))
                  && await undoSpreadRequest('invoice', currentWorkspaceId || '', inv.id)) toast.success(salesWords.t('salesColumns.spreadUndone'));
              },
            });
          } else {
            actions.push({
              key: 'spread',
              label: salesText('action.spread', 'Spread'),
              onSelect: () => onSpreadInvoice(inv),
            });
          }
        }
        if (canEditContacts && (inv.writtenOffCents || 0) > 0) {
          actions.push({
            key: 'reverseWriteOff',
            label: salesWords.t('salesColumns.reverseBadDebtWriteOff'),
            icon: <Undo2 aria-hidden="true" size={15} />,
            onSelect: () => onReverseWriteOff(inv),
          });
        }
        if (canEditContacts && inv.status !== 'draft' && inv.status !== 'void') {
          actions.push({
            key: 'email',
            label: salesWords.t('salesColumns.emailInvoice'),
            icon: <Mail aria-hidden="true" size={15} />,
            onSelect: () => onEmailInvoice(inv),
          });
        }
        actions.push({
          key: 'preview',
          label: salesWords.t('invoiceModalOptionsAndFooter.previewPdf'),
          icon: <Eye aria-hidden="true" size={15} />,
          onSelect: () => onPreviewPdf(inv),
        });
        actions.push({
          key: 'download',
          label: salesWords.t('invoiceModalOptionsAndFooter.downloadPdf'),
          icon: <Download aria-hidden="true" size={15} />,
          onSelect: () => downloadDocumentPdf('invoice', inv.id, currentWorkspaceId || 'default', `invoice_${inv.number || inv.id}.pdf`),
        });
        if (canEditContacts) {
          actions.push({
            key: 'duplicate',
            label: salesWords.t('salesColumns.duplicateAsNewDraft'),
            icon: <Copy aria-hidden="true" size={15} />,
            onSelect: () => {
              // a copy of one that repeats is an ordinary invoice until it is set to repeat itself
              const { type: _type, recurringInterval: _interval, ...fields } = freshCopy(inv);
              onDuplicateInvoice({ ...fields, ...(inv.type === 'recurring' ? {} : { type: inv.type }), date: getLocalDateISO(), status: 'draft' });
            },
          });
          actions.push({
            key: 'void',
            label: salesWords.t('salesColumns.voidInvoice'),
            icon: <Trash2 aria-hidden="true" size={15} />,
            danger: true,
            onSelect: async () => {
              const spread = inv.revenueSchedule ? ` ${salesWords.t('salesColumns.itsSpreadOverMonthsUndone')}` : '';
              if (safeConfirm(salesWords.t('salesColumns.voidInvoiceStaysRecordAs', { number: inv.number || '', customerName: inv.customerName || salesWords.t('salesColumns.customer'), amount: formatCurrency(inv.amountCents || 0, inv.currency), spread }))) {
                await onVoidInvoice(inv);
              }
            },
          });
        }
        return <InvoiceRowActions moreLabel={salesWords.t('salesColumns.moreActionsInvoice', { number })} edit={edit} pay={pay} writeOff={writeOff} actions={actions} />;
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
