import { directionOf } from '../../lib/i18n/uiLanguage';
import { useShownRecord } from '../../hooks/useShownRecord';
import React, { useMemo } from 'react';
import { Download, Eye, Mail, Pencil, RotateCcw, Trash2, ExternalLink } from 'lucide-react';
import type { Customer, Invoice, Payment, Transaction } from '../../types';
import { canDraftCreditNoteFromInvoice } from '../../lib/draftCreditNoteFromInvoice';
import { useDraftCreditNoteFromInvoice } from '../../hooks/useDraftCreditNoteFromInvoice';
import { calculateAmountDue } from '../../lib/documentMath';
import { daysOverdue } from '../../lib/aging';
import { AskForPart } from '../../areas/sales/ui/AskForPart';
import { LateFeeOffer } from '../../areas/sales/ui/LateFeeOffer';
import { askableCents, HELD_BACK_DAY, heldBackCents, heldBackDay } from '../../areas/sales/domain/heldBack';
import { calculateDueDate, isFixedTerm } from '../../lib/paymentTerms';
import { formatCurrency, formatDate, getLocalDateISO, safeConfirm } from '../../lib/utils';
import { approvalDetail, approvalStatus, holdsSending } from '../../lib/invoiceApproval';
import { isPostable } from '../../lib/txFilters';
import { useAuthStore } from '../../stores/useAuthStore';
import { useDataNeedsStore } from '../../stores/useDataNeedsStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useUIStore } from '../../stores/useUIStore';
import { useEntityOperations } from '../../hooks/useEntityOperations';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { offeredSteps } from '../../hooks/useCommand';
import InlineEdit from '../ui/InlineEdit';
import { suggestionsFrom } from '../../lib/inlineEdit';
import AttachmentsPanel from '../common/AttachmentsPanel';
import RecordNotesPanel from '../common/RecordNotesPanel';
import TaxRuleTrailLink from '../common/TaxRuleTrailLink';
import { RecordPage, type RecordMetric, type RecordNextAction, type RecordStep } from '../common/RecordPage';
import { EmptyState } from '../ui/EmptyState';
import { LoadingState } from '../ui/LoadingState';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useScopedRecord } from '../../hooks/useScopedRecord';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import { salesWords } from '../../locales/areas/sales';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { serverAnswer } from '../../locales/serverAnswer';
import { stateWord } from '../../lib/stateWord';

interface InvoiceRecordPageProps {
  invoiceId: string;
  scopedLink?: boolean;
  onBack: () => void;
  onEdit: (invoice: Invoice) => void;
  /** opens the form with a new invoice filled in, such as a late fee */
  onPrepare?: (draft: Partial<Invoice>) => void;
  onSendEmail: (invoice: Invoice) => void;
  onReceivePayment: (invoice: Invoice) => void;
  onPreviewPdf: (invoice: Invoice) => void;
  onDownloadPdf: (invoice: Invoice) => void;
  onVoid: (invoice: Invoice) => void;
  onOpenCustomer: (customerId: string) => void;
}

type InvoiceWithOptionalNotes = Invoice & { notes?: string; transactionId?: string };

export default function InvoiceRecordPage({
  invoiceId,
  scopedLink = false,
  onBack,
  onEdit,
  onPrepare,
  onSendEmail,
  onReceivePayment,
  onPreviewPdf,
  onDownloadPdf,
  onVoid,
  onOpenCustomer,
}: InvoiceRecordPageProps) {
  const words = useArea(salesWords);
  useShownRecord('invoice', invoiceId);
  const { loading } = useLedgerCollections('invoices', 'customers', 'payments', 'auditLogs', 'transactions');
  const dataHealth = useScreenDataHealth(['invoices', 'customers', 'payments', 'auditLogs', 'transactions']);
  const dataNotice = <ScreenDataNotice failedKeys={dataHealth.failedKeys} message={dataHealth.message}
    onRetry={dataHealth.retry} what={words('invoiceRecordPage.invoice')} />;
  const isGuest = useAuthStore(s => s.isGuest && !s.user);
  const invoicesLoaded = useDataNeedsStore(s => s.loaded.invoices);
  const loadedWorkspace = useDataNeedsStore(s => s.loadedWorkspaceId);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const userId = useAuthStore(s => s.user?.uid || '');
  const capped = useLedgerStore(s => Boolean(s.truncatedCollections?.invoices));
  const current = !scopedLink || (!!workspaceId && loadedWorkspace === workspaceId && (isGuest || !!userId));
  const invoices = useLedgerStore(s => s.invoices);
  const customers = useLedgerStore(s => s.customers);
  const payments = useLedgerStore(s => s.payments);
  const transactions = useLedgerStore(s => s.transactions);
  const auditLogs = useLedgerStore(s => s.auditLogs);
  const language = useUIStore(s => s.language);
  const openRecord = useUIStore(s => s.openRecord);
  const approvalSettings = useAuthStore(s => s.getCurrentWorkspace()?.invoiceApproval);
  const homeCurrency = useBookCurrency();
  const canEdit = useCurrentRole() !== 'viewer';
  const { updateEntity } = useEntityOperations();
  const draftCreditNoteFromInvoice = useDraftCreditNoteFromInvoice();

  const listedInvoice = useMemo(
    () => current ? (invoices || []).find(inv => inv.id === invoiceId && (!scopedLink || inv.workspaceId === workspaceId)) as InvoiceWithOptionalNotes | undefined : undefined,
    [invoices, invoiceId, current, scopedLink, workspaceId],
  );
  const direct = useScopedRecord<InvoiceWithOptionalNotes>({ enabled: scopedLink && current && !!invoicesLoaded && capped && !listedInvoice,
    collection: 'invoices', id: invoiceId, workspaceId, sessionKey: isGuest ? 'guest' : userId });
  const invoice = listedInvoice || direct.record;

  const customer = useMemo<Customer | undefined>(
    () => (invoice?.customerId ? (customers || []).find(c => c.id === invoice.customerId && (!scopedLink || c.workspaceId === workspaceId)) : undefined),
    [customers, invoice, scopedLink, workspaceId],
  );

  const relatedPayments = useMemo<Payment[]>(() => {
    if (!invoice) return [];
    return (payments || []).filter(p => {
      if (scopedLink && p.workspaceId !== workspaceId) return false;
      if ((p as Payment & { status?: string }).status === 'void') return false;
      if ((p as Payment & { invoiceId?: string }).invoiceId === invoice.id) return true;
      return Array.isArray(p.allocations) && p.allocations.some(a => a.documentId === invoice.id);
    });
  }, [payments, invoice, scopedLink, workspaceId]);

  const linkedTx = useMemo<Transaction | undefined>(() => {
    if (!invoice) return undefined;
    // Only a live entry may be shown as the invoice's posting: a void or draft entry is not in the ledger
    // (CLAUDE.md: ledger computations go through isPostable).
    const postable = (transactions || []).filter(t => isPostable(t) && (!scopedLink || t.workspaceId === workspaceId));
    const byDocument = postable.find(t => {
      if (invoice.transactionId && t.id === invoice.transactionId) return true;
      const meta = t.metadata as Record<string, unknown> | undefined;
      return Boolean(meta && (meta.invoiceId === invoice.id || meta.sourceId === invoice.id || meta.documentId === invoice.id));
    });
    // The reference is the weakest link: a bill, payment or journal entry can carry the same number, so it
    // only answers when nothing ties the invoice id to an entry.
    if (byDocument) return byDocument;
    return invoice.number ? postable.find(t => t.reference === invoice.number) : undefined;
  }, [transactions, invoice, scopedLink, workspaceId]);

  const historyItems = useMemo(() => {
    if (!invoice) return [];
    const matchedLogs = (auditLogs || [])
      .filter(log => log.entityId === invoice.id && (!scopedLink || (log as { workspaceId?: string }).workspaceId === workspaceId))
      .map(log => ({
        id: log.id,
        when: log.timestamp,
        summary: serverAnswer(log.details?.description) || log.action,
        actor: log.userEmail || log.email || log.uid || words('invoiceRecordPage.system'),
      }));
    const derived: Array<{ id: string; when: string; summary: string; actor: string }> = [];
    if (invoice.createdAt) {
      derived.push({ id: 'created', when: invoice.createdAt, summary: words('invoiceRecordPage.invoiceCreated'), actor: words('invoiceRecordPage.workspace') });
    }
    const lastSentAt = typeof invoice.metadata?.lastSentAt === 'string' ? invoice.metadata.lastSentAt : '';
    if (lastSentAt) {
      derived.push({ id: 'sent', when: lastSentAt, summary: words('invoiceRecordPage.invoiceEmailedCustomer'), actor: words('invoiceRecordPage.workspace') });
    }
    if (invoice.approval?.decidedAt) {
      derived.push({
        id: 'approval',
        when: invoice.approval.decidedAt,
        summary: words('invoiceRecordPage.approval', { state: invoice.approval.state }),
        actor: invoice.approval.decidedBy || words('invoiceRecordPage.approver'),
      });
    }
    if (invoice.paidAt) {
      derived.push({ id: 'paid', when: invoice.paidAt, summary: words('invoiceRecordPage.invoiceMarkedPaid'), actor: words('invoiceRecordPage.payment') });
    }
    const merged = matchedLogs.length > 0 ? matchedLogs : derived;
    return merged.sort((a, b) => String(b.when).localeCompare(String(a.when)));
  }, [auditLogs, invoice, scopedLink, workspaceId, words]);

  // A deep link may open before the invoice collection arrives. Failure is not "not found":
  // let the reader retry the failed read, then keep showing loading until a fresh snapshot lands.
  if (!current || (scopedLink && isGuest && !invoicesLoaded)) return <div className="p-4 sm:p-6"><LoadingState what={words('invoiceModal.invoice')} /></div>;
  if (!invoice && dataHealth.failedKeys.includes('invoices')) return (
    <div className="p-4 sm:p-6 space-y-4">{dataNotice}<EmptyState title={words('invoiceRecordPage.invoiceUnavailable')}
      description={words('invoiceRecordPage.invoiceListCouldNotBe')} actionLabel={words('invoiceRecordPage.backInvoices')} onAction={onBack} /></div>
  );
  if (!invoice && !isGuest && ((loading && !invoicesLoaded) || dataHealth.loadingKeys.includes('invoices'))) {
    return <div className="p-4 sm:p-6 space-y-4">{dataNotice}<LoadingState what={words('invoiceModal.invoice')} /></div>;
  }

  if (!invoice && scopedLink && direct.status === 'loading') return <div className="p-4 sm:p-6"><LoadingState what={words('invoiceModal.invoice')} /></div>;
  if (!invoice && scopedLink && direct.status === 'error') return <div className="p-4 sm:p-6 space-y-3"><EmptyState title={words('invoiceRecordPage.invoiceUnavailable')} description={words('invoiceRecordPage.invoiceCouldNotBeChecked')} actionLabel={words('invoiceRecordPage.backInvoices')} onAction={onBack} /><button type="button" onClick={direct.retry}>{words('invoiceRecordPage.tryAgain')}</button></div>;
  if (!invoice && scopedLink && capped && direct.status === 'idle') return <div className="p-4 sm:p-6"><EmptyState title={words('invoiceRecordPage.invoiceNotLoadedList')} description={words('invoiceRecordPage.invoiceListIncompleteSoRecord')} actionLabel={words('invoiceRecordPage.backInvoices')} onAction={onBack} /></div>;

  if (!invoice) {
    return (
      <div className="p-6 max-w-4xl mx-auto">
        <EmptyState
          title={words('invoiceRecordPage.invoiceNotFound')}
          description={words('invoiceRecordPage.invoiceMayHaveBeenDeleted')}
          actionLabel={words('invoiceRecordPage.backInvoices')}
          onAction={onBack}
        />
      </div>
    );
  }

  const invLabel = invoice.number ? words('invoiceModal.invoice2', { number: invoice.number }) : words('invoiceRecordPage.invoice2', { id: invoice.id });
  const currency = invoice.currency || homeCurrency;
  const amountDue = calculateAmountDue(invoice);
  const held = heldBackCents(invoice);
  const isSettled = invoice.status === 'paid' || amountDue <= 0;
  const isDraft = invoice.status === 'draft';
  const isClosed = invoice.status === 'void' || invoice.status === 'cancelled' || (invoice.writtenOffCents || 0) > 0;
  const isSentOrOpen = !isDraft && !isClosed;
  const isOverdue = isSentOrOpen && !isSettled && (daysOverdue(invoice, getLocalDateISO()) > 0 || (invoice.status === 'overdue' && askableCents(invoice, getLocalDateISO()) > 0));
  const apprState = approvalStatus(invoice, approvalSettings, homeCurrency);
  const blockedFromSending = holdsSending(invoice, approvalSettings, homeCurrency);

  // U-9 Step Path: Draft → Sent → Paid
  const steps: RecordStep[] = [
    { id: 'draft', label: words('invoiceRecordPage.draft'), done: !isDraft && !isClosed, current: isDraft },
    { id: 'sent', label: words('invoiceEmailDialog.sent'), done: isSettled && !isClosed, current: isSentOrOpen && !isSettled },
    { id: 'paid', label: words('invoiceRecordPage.paid'), done: isSettled && !isClosed, current: isSettled && !isClosed },
  ];

  // What comes after a draft is sent is not a decision this page makes: the manifest names it
  // (`invoice.update` offers `payment.receive`, "Record a payment"), so the button cannot promise a step the
  // command does not offer, and the same sentence appears here and in the refusal that points at it. Sending is
  // the page's own action — it is an email, not a ledger command — so it keeps its own words.
  const paymentStep = offeredSteps('invoice.update').find(step => step.command === 'payment.receive');
  let nextStepAction: RecordNextAction | undefined;
  if (canEdit && !isClosed) {
    if (isDraft) {
      nextStepAction = {
        // a draft is not in the books and cannot be emailed: the editor makes it final and sends it in one step
        label: words('invoiceRecordPage.checkAndSend'),
        onClick: () => onEdit(invoice),
      };
    } else if (!isSettled) {
      nextStepAction = {
        label: paymentStep?.label ?? words('invoiceRecordPage.recordPayment'),
        onClick: () => onReceivePayment(invoice),
      };
    }
  }

  const metrics: RecordMetric[] = [
    {
      id: 'total',
      label: words('invoiceRecordPage.invoiceTotal'),
      value: formatCurrency(invoice.amountCents || 0, currency),
    },
    {
      id: 'paid',
      label: words('invoiceRecordPage.paid'),
      value: formatCurrency(Math.max(0, (invoice.amountCents || 0) - amountDue), currency),
      tone: (invoice.amountPaidCents || 0) > 0 ? 'positive' : 'default',
    },
    {
      id: 'due',
      label: words('invoiceRecordPage.stillDue'),
      value: formatCurrency(Math.max(0, amountDue), currency),
      tone: isOverdue && amountDue > 0 ? 'danger' : amountDue > 0 ? 'warning' : 'default',
      hint: invoice.dueDate ? words('invoiceRecordPage.due', { date: formatDate(invoice.dueDate) }) : undefined,
    },
    {
      id: 'status',
      label: words('invoiceModalOptionsAndFooter.status'),
      value: stateWord(invoice.status),
      tone: invoice.status === 'paid' ? 'positive' : isOverdue ? 'danger' : 'default',
    },
  ];

  const canEditDue = canEdit && !['paid', 'void'].includes(String(invoice.status)) && !(invoice.writtenOffCents && invoice.writtenOffCents > 0);
  const items = Array.isArray(invoice.items) ? invoice.items : [];
  const invoiceNotes = invoice.notes || '';
  // I-23: references and memos this customer's other invoices use, most used first (the workspace's when it has none)
  const others = invoices.filter(i => i.id !== invoice.id);
  const sameCustomer = others.filter(i => i.customerId && i.customerId === invoice.customerId);
  const pool = (pick: (i: Invoice) => unknown) => {
    const own = suggestionsFrom(sameCustomer, pick);
    return own.length ? own : suggestionsFrom(others, pick);
  };
  const referenceSuggestions = pool(i => i.milestone);
  const memoSuggestions = pool(i => (i as Invoice & { notes?: string }).notes);

  return (
    <RecordPage
      backLabel={words('invoiceRecordPage.backInvoices')}
      onBack={onBack}
      focusKey={invoice.id}
      dir={directionOf(language)}
      lang={language}
      title={invLabel}
      copyNumber={invoice.number}
      subtitle={
        <span className="flex flex-wrap items-center gap-2">
          <span>{invoice.customerName || words('invoiceModal.customer')}</span>
          {invoice.date && (
            <>
              <span aria-hidden="true">·</span>
              <span>{words('invoiceRecordPage.issued', { date: formatDate(invoice.date) })}</span>
            </>
          )}
        </span>
      }
      badge={
        <span className="px-2.5 py-1 rounded-lg text-xs font-bold uppercase tracking-wider border border-[var(--line)] bg-[var(--panel)] text-[var(--text)]">
          {stateWord(invoice.status)}
        </span>
      }
      steps={isClosed ? undefined : steps}
      nextStepAction={nextStepAction}
      banner={<>{dataNotice}{apprState !== 'off' && apprState !== 'not_needed' && (
        <div role="status" className="p-3 rounded-xl border border-[var(--warn-line)] dark:border-[var(--warn-line)] bg-[var(--warn-soft)] text-xs text-[var(--text)]">
          {approvalDetail(apprState, approvalSettings, invoice.approval, currency)}
        </div>
      )}</>}
      metrics={metrics}
      secondaryActions={
        <>
          {canEdit && invoice.status !== 'void' && (
            <button
              type="button"
              onClick={() => onEdit(invoice)}
              className="inline-flex min-h-11 items-center gap-1.5 px-3 py-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] text-xs font-semibold hover:bg-[var(--elevated)]"
            >
              <Pencil aria-hidden="true" size={14} />
              <span>{words('invoiceRecordPage.editInvoice')}</span>
            </button>
          )}
          {canEdit && !isDraft && !isClosed && !blockedFromSending && (
            <button
              type="button"
              onClick={() => onSendEmail(invoice)}
              className="inline-flex min-h-11 items-center gap-1.5 px-3 py-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] text-xs font-semibold hover:bg-[var(--elevated)]"
            >
              <Mail aria-hidden="true" size={14} />
              <span>{words('invoiceEmailDialog.email2')}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onPreviewPdf(invoice)}
            className="inline-flex min-h-11 items-center gap-1.5 px-3 py-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] text-xs font-semibold hover:bg-[var(--elevated)]"
          >
            <Eye aria-hidden="true" size={14} />
            <span>{words('invoiceModalOptionsAndFooter.previewPdf')}</span>
          </button>
          <button
            type="button"
            onClick={() => onDownloadPdf(invoice)}
            className="inline-flex min-h-11 items-center gap-1.5 px-3 py-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] text-xs font-semibold hover:bg-[var(--elevated)]"
          >
            <Download aria-hidden="true" size={14} />
            <span>{words('invoiceModalOptionsAndFooter.downloadPdf')}</span>
          </button>
          {canEdit && canDraftCreditNoteFromInvoice(invoice) && (
            <button
              type="button"
              onClick={() => void draftCreditNoteFromInvoice(invoice)}
              className="inline-flex min-h-11 items-center gap-1.5 px-3 py-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] text-xs font-semibold hover:bg-[var(--elevated)]"
            >
              <RotateCcw aria-hidden="true" size={14} />
              <span>{words('invoiceRecordPage.draftCreditNote')}</span>
            </button>
          )}
          {canEdit && invoice.status !== 'void' && (
            <button
              type="button"
              onClick={() => {
                if (safeConfirm(words('invoiceRecordPage.voidInvoiceStaysRecordAs', { number: invoice.number || '' }))) {
                  onVoid(invoice);
                }
              }}
              className="inline-flex min-h-11 items-center gap-1.5 px-3 py-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] text-xs font-semibold text-[var(--neg)] hover:bg-[var(--neg)]/10 dark:hover:bg-[var(--neg)]/30"
            >
              <Trash2 aria-hidden="true" size={14} />
              <span>{words('invoiceRecordPage.void')}</span>
            </button>
          )}
        </>
      }
      details={
        <div className="space-y-4">
          <h2 className="text-sm font-bold text-[var(--text)]">{words('invoiceRecordPage.editableDetails')}</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-sm">
            <div>
              <p className="text-xs text-[var(--muted)] mb-1">{words('invoiceRecordPage.invoiceDate')}</p>
              {/* I-22: like the invoice list and a draft bill, the date changes in place only while the invoice is a draft. */}
              <InlineEdit
                kind="date"
                value={invoice.date?.slice(0, 10) || ''}
                display={invoice.date ? formatDate(invoice.date) : words('invoiceRecordPage.setInvoiceDate')}
                label={words('invoiceRecordPage.date', { invLabel })}
                canEdit={canEdit && isDraft}
                onSave={async v => {
                  // updateEntity reports a refusal by returning false; throwing keeps the typed date open for a retry
                  const date = String(v);
                  const dueDate = invoice.paymentTerms && isFixedTerm(invoice.paymentTerms) ? calculateDueDate(date, invoice.paymentTerms) : undefined;
                  if (!(await updateEntity('invoices', invoice.id, { date, ...(dueDate ? { dueDate } : {}) }, words('invoiceRecordPage.invoiceDateSaved')))) throw new Error(words('invoiceRecordPage.invoiceDateWasNotSaved'));
                }}
                className="font-semibold text-[var(--text)]"
              />
            </div>
            <div>
              <p className="text-xs text-[var(--muted)] mb-1">{words('invoiceRecordPage.dueDate')}</p>
              <InlineEdit
                kind="date"
                value={invoice.dueDate?.slice(0, 10) || ''}
                display={invoice.dueDate ? formatDate(invoice.dueDate) : words('invoiceRecordPage.setDueDate')}
                label={words('invoiceRecordPage.dueDate2', { invLabel })}
                canEdit={canEditDue}
                validate={v => (invoice.date && String(v) < invoice.date.slice(0, 10) ? words('invoiceRecordPage.dueDateBeforeInvoiceDate') : null)}
                onSave={v => updateEntity('invoices', invoice.id, { dueDate: String(v) }, words('invoiceRecordPage.dueDateUpdated'))}
                className="font-semibold text-[var(--text)]"
              />
            </div>
            {held > 0 && <div>
              <p className="text-xs text-[var(--muted)] mb-1">{words('heldBack.onInvoice', { amount: formatCurrency(held, currency) })}</p>
              <InlineEdit
                kind="date"
                value={heldBackDay(invoice)}
                display={heldBackDay(invoice) ? words('heldBack.dueOn', { date: formatDate(heldBackDay(invoice)) }) : words('heldBack.setDay')}
                label={words('heldBack.dayOf', { invLabel })}
                canEdit={canEditDue}
                validate={v => (invoice.date && v && String(v) < invoice.date.slice(0, 10) ? words('invoiceRecordPage.dueDateBeforeInvoiceDate') : null)}
                onSave={v => updateEntity('invoices', invoice.id, { metadata: { ...invoice.metadata, [HELD_BACK_DAY]: String(v) } }, words('heldBack.daySaved'))}
                className="font-semibold text-[var(--text)]"
              />
            </div>}
            {isSentOrOpen && !isSettled && <AskForPart invoice={invoice} invLabel={invLabel} currency={currency} canEdit={canEditDue} />}
            {onPrepare && <LateFeeOffer invoice={invoice} currency={currency} canEdit={canEdit} onPrepare={onPrepare} />}
            <div>
              <p className="text-xs text-[var(--muted)] mb-1">{words('invoiceRecordPage.milestoneReference')}</p>
              <InlineEdit
                value={invoice.milestone || ''}
                placeholder={words('invoiceRecordPage.addMilestoneReference')}
                suggestions={referenceSuggestions}
                label={words('invoiceRecordPage.reference', { invLabel })}
                canEdit={canEdit && !isClosed}
                onSave={v => updateEntity('invoices', invoice.id, { milestone: String(v) }, words('invoiceRecordPage.referenceUpdated'))}
                className="font-semibold text-[var(--text)]"
              />
            </div>
            <div>
              <p className="text-xs text-[var(--muted)] mb-1">{words('invoiceRecordPage.customerMemo')}</p>
              <InlineEdit
                value={invoiceNotes}
                suggestions={memoSuggestions}
                placeholder={words('invoiceRecordPage.addMemoInvoice')}
                label={words('invoiceRecordPage.memo', { invLabel })}
                canEdit={canEdit && !isClosed}
                onSave={v => updateEntity('invoices', invoice.id, { notes: String(v) } as Partial<Invoice>, words('invoiceRecordPage.memoUpdated'))}
                className="font-semibold text-[var(--text)]"
              />
            </div>
          </div>
        </div>
      }
      related={
        <>
          <div className="p-5 rounded-2xl border border-[var(--line)] bg-[var(--surface)] space-y-3">
            <h2 className="text-sm font-bold text-[var(--text)]">{words('invoiceRecordPage.customerLedgerLinks')}</h2>
            <div className="space-y-2 text-xs">
              {customer ? (
                <div className="flex items-center justify-between gap-2 py-1.5 border-b border-[var(--line)]">
                  <span className="text-[var(--muted)]">{words('invoiceModal.customer')}</span>
                  <button
                    type="button"
                    onClick={() => onOpenCustomer(customer.id)}
                    className="inline-flex min-h-11 items-center gap-1 font-semibold text-[var(--brass-text)] dark:text-[var(--brass-text)] hover:underline"
                  >
                    <bdi>{customer.name}</bdi>
                    <ExternalLink aria-hidden="true" size={12} />
                  </button>
                </div>
              ) : (
                <p className="text-[var(--muted)]">{words('invoiceRecordPage.noCustomerRecordLinked')}</p>
              )}
              {linkedTx && (
                <div className="flex items-center justify-between gap-2 py-1.5">
                  <span className="text-[var(--muted)]">{words('invoiceRecordPage.journalEntry')}</span>
                  <button
                    type="button"
                    onClick={() => openRecord({ type: 'transaction', id: linkedTx.id })}
                    className="inline-flex min-h-11 items-center gap-1 font-mono font-semibold text-[var(--brass-text)] dark:text-[var(--brass-text)] hover:underline"
                  >
                    <span>{linkedTx.description || linkedTx.id}</span>
                    <ExternalLink aria-hidden="true" size={12} />
                  </button>
                </div>
              )}
            </div>
          </div>

          <div className="p-5 rounded-2xl border border-[var(--line)] bg-[var(--surface)] space-y-3">
            <h2 className="text-sm font-bold text-[var(--text)]">{words('invoiceRecordPage.payments', { count: relatedPayments.length })}</h2>
            {relatedPayments.length === 0 ? (
              <p className="text-xs text-[var(--muted)]">{words('invoiceRecordPage.noPaymentsAppliedInvoiceYet')}</p>
            ) : (
              <ul className="divide-y divide-[var(--line)] text-xs">
                {relatedPayments.map(p => (
                  <li key={p.id} className="py-2 flex items-center justify-between gap-2">
                    <div>
                      <p className="font-semibold text-[var(--text)]">{p.reference || stateWord(p.method)}</p>
                      <p className="text-[var(--muted)]">{p.date ? formatDate(p.date) : ''}</p>
                    </div>
                    <span className="font-mono font-bold tabular-nums text-[var(--pos)]">
                      {formatCurrency(p.amountCents || 0, p.currency || currency)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      }
      attachments={
        <AttachmentsPanel
          target={{ collection: 'invoices', id: invoice.id, label: invLabel }}
        />
      }
      notes={
        <RecordNotesPanel
          entityType="invoice"
          entityId={invoice.id}
          entityName={invLabel}
          metadata={invoice.metadata}
          canEdit={canEdit}
        />
      }
      history={
        <div className="space-y-3">
          <h2 className="text-sm font-bold text-[var(--text)]">{words('invoiceRecordPage.history')}</h2>
          {historyItems.length === 0 ? (
            <p className="text-xs text-[var(--muted)]">{words('invoiceRecordPage.noHistoryEntriesRecordedYet')}</p>
          ) : (
            <ul className="divide-y divide-[var(--line)] text-xs">
              {historyItems.map(item => (
                <li key={item.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-semibold text-[var(--text)]">{item.summary}</p>
                    <p className="text-[var(--muted)]">{item.actor}</p>
                  </div>
                  <time dateTime={item.when} className="font-mono text-[var(--muted)]">
                    {formatDate(item.when.slice(0, 10))}
                  </time>
                </li>
              ))}
            </ul>
          )}
        </div>
      }
    >
      <section aria-label={words('invoiceRecordPage.invoiceLines')} className="p-5 rounded-2xl border border-[var(--line)] bg-[var(--surface)] space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-[var(--text)]">{words('invoiceRecordPage.lines', { count: items.length })}</h2>
          {canEdit && invoice.status !== 'void' && (
            <button
              type="button"
              onClick={() => onEdit(invoice)}
              className="text-xs font-semibold text-[var(--brass-text)] dark:text-[var(--brass-text)] hover:underline"
            >
              {words('invoiceRecordPage.editLinesTax')}
            </button>
          )}
        </div>
        {items.length === 0 ? (
          <p className="text-xs text-[var(--muted)]">{words('invoiceRecordPage.noItemizedLinesRecorded')}</p>
        ) : (
          <ul className="divide-y divide-[var(--line)] text-xs">
            {items.map(line => (
              <li key={line.id} className="py-2.5 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-[var(--text)]"><bdi>{line.description || words('invoiceRecordPage.lineItem')}</bdi></p>
                  <p className="text-[var(--muted)]">
                    {words('invoiceRecordPage.qty', { quantity: line.quantity, amount: formatCurrency(line.rateCents || 0, currency) })}
                  </p>
                </div>
                <div className="font-mono font-bold tabular-nums text-[var(--text)]">
                  {formatCurrency(line.amountCents || 0, currency)}
                </div>
              </li>
            ))}
          </ul>
        )}
        <TaxRuleTrailLink kind="invoice" id={invoice.id} date={String(invoice.date || '')} />
      </section>
    </RecordPage>
  );
}
