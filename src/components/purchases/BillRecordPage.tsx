import { directionOf } from '../../lib/i18n/uiLanguage';
import { useShownRecord } from '../../hooks/useShownRecord';
import React, { useMemo } from 'react';
import { Eye, ExternalLink, Pencil, Trash2 } from 'lucide-react';
import type { Bill, Payment, Vendor } from '../../types';
import { calculateAmountDue, calculateDocumentNet, calculateDocumentTax } from '../../lib/documentMath';
import { purchaseTaxClaimable } from '../../lib/tax/purchaseTax';
import { daysOverdue } from '../../lib/aging';
import { claimOf, decisionProblem } from '../../lib/expenseClaims';
import { formatCurrency, formatDate, getLocalDateISO } from '../../lib/utils';
import { offeredSteps } from '../../hooks/useCommand';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { useEntityOperations } from '../../hooks/useEntityOperations';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useScopedRecord } from '../../hooks/useScopedRecord';
import { useDataNeedsStore } from '../../stores/useDataNeedsStore';
import { COMMAND_MANIFEST } from '../../generated/commands';
import { roleMayRun } from '../../lib/paletteRoleFilter';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import AttachmentsPanel from '../common/AttachmentsPanel';
import RecordNotesPanel from '../common/RecordNotesPanel';
import TaxRuleTrailLink from '../common/TaxRuleTrailLink';
import { RecordPage, type RecordMetric, type RecordNextAction, type RecordStep } from '../common/RecordPage';
import InlineEdit from '../ui/InlineEdit';
import { EmptyState } from '../ui/EmptyState';
import { LoadingState } from '../ui/LoadingState';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { billMayBeVoided } from './billVoidEligibility';
import { billHeldForApproval, mayDecideHeldBills, type BillApprovalRecord } from '../../lib/billApproval';
import BillApprovalDecision from './BillApprovalDecision';
import { useArea } from '../../locales/useArea';
import { purchases } from '../../locales/areas/purchases';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { serverAnswer } from '../../locales/serverAnswer';
import { stateWord } from '../../lib/stateWord';

export interface BillRecordPageProps {
  billId: string;
  scopedLink?: boolean;
  onBack: () => void;
  onEdit: (bill: Bill) => void;
  onPay: (bill: Bill) => void;
  onPreviewPdf: (bill: Bill) => void;
  onVoid: (bill: Bill) => void;
  onOpenVendor: (vendorId: string) => void;
  onApproveClaim: (bill: Bill) => void;
}

/** A saved bill on the same record shell as an invoice: entered → approved → paid, with one real next step. */
export default function BillRecordPage({
  billId, scopedLink = false, onBack, onEdit, onPay, onPreviewPdf, onVoid, onOpenVendor, onApproveClaim,
}: BillRecordPageProps) {
  useShownRecord('bill', billId);
  const t = useArea(purchases);
  const { loading } = useLedgerCollections('bills', 'vendors', 'payments', 'auditLogs', 'accounts');
  const dataHealth = useScreenDataHealth(['bills', 'vendors', 'payments', 'auditLogs']);
  const dataNotice = <ScreenDataNotice failedKeys={dataHealth.failedKeys} message={dataHealth.message}
    onRetry={dataHealth.retry} what={t('billRecordPage.bill')} />;
  const bills = useLedgerStore(s => s.bills);
  const vendors = useLedgerStore(s => s.vendors);
  const payments = useLedgerStore(s => s.payments);
  const auditLogs = useLedgerStore(s => s.auditLogs);
  const accounts = useLedgerStore(s => s.accounts);
  const language = useUIStore(s => s.language);
  const homeCurrency = useBookCurrency();
  const actor = useAuthStore(s => s.user?.uid || '');
  const actorEmail = useAuthStore(s => s.user?.email || '');
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const isGuest = useAuthStore(s => s.isGuest && !s.user);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const billsLoaded = useDataNeedsStore(s => s.loaded.bills);
  const loadedWorkspace = useDataNeedsStore(s => s.loadedWorkspaceId);
  const capped = useLedgerStore(s => Boolean(s.truncatedCollections?.bills));
  const current = !scopedLink || (!!workspaceId && loadedWorkspace === workspaceId && (isGuest || !!actor));
  const role = useCurrentRole();
  const { updateEntity } = useEntityOperations();

  const listedBill = useMemo(() => current ? (bills || []).find(b => b.id === billId && (!scopedLink || b.workspaceId === workspaceId)) : undefined, [bills, billId, current, scopedLink, workspaceId]);
  const direct = useScopedRecord<Bill>({ enabled: scopedLink && current && !!billsLoaded && capped && !listedBill,
    collection: 'bills', id: billId, workspaceId, sessionKey: isGuest ? 'guest' : actor });
  const bill = listedBill || direct.record;
  const vendor = useMemo<Vendor | undefined>(
    () => (bill?.vendorId ? (vendors || []).find(v => v.id === bill.vendorId && (!scopedLink || v.workspaceId === workspaceId)) : undefined),
    [vendors, bill, scopedLink, workspaceId],
  );
  const relatedPayments = useMemo<Array<Payment & { appliedToBillCents: number }>>(() => {
    if (!bill) return [];
    return (payments || []).filter(p =>
      (!scopedLink || p.workspaceId === workspaceId) && p.direction === 'made' && p.status !== 'void' &&
      ((p as Payment & { billId?: string }).billId === bill.id ||
        (Array.isArray(p.allocations) && p.allocations.some(a => a.documentType === 'bill' && a.documentId === bill.id))),
    ).map(payment => {
      // A single vendor payment can settle several bills: the related row must show this bill's
      // allocation, not the entire payment. Older records only carry billId and keep their total.
      const allocations = payment.allocations?.filter(a => a.documentType === 'bill' && a.documentId === bill.id) || [];
      return { ...payment, appliedToBillCents: allocations.length
        ? allocations.reduce((sum, allocation) => sum + allocation.amountCents, 0)
        : payment.amountCents };
    });
  }, [payments, bill, scopedLink, workspaceId]);
  const historyItems = useMemo(() => {
    if (!bill) return [];
    const logs = (auditLogs || []).filter(log => (!scopedLink || (log as { workspaceId?: string }).workspaceId === workspaceId) && log.entityId === bill.id && ['bill', 'bills'].includes(log.entityType || ''))
      .map(log => ({ id: log.id, when: log.timestamp, summary: serverAnswer(log.details?.description) || log.action, actor: log.userEmail || log.email || log.uid || t('billRecordPage.system') }));
    const derived = [
      ...(bill.createdAt ? [{ id: 'created', when: bill.createdAt, summary: t('billRecordPage.billRecorded'), actor: t('billRecordPage.workspace') }] : []),
      ...(bill.paidAt ? [{ id: 'paid', when: bill.paidAt, summary: t('billRecordPage.billMarkedPaid'), actor: t('billRecordPage.payment') }] : []),
    ];
    return (logs.length ? logs : derived).sort((a, b) => String(b.when).localeCompare(String(a.when)));
  }, [auditLogs, bill, scopedLink, workspaceId, t]);

  // N-12: the approval record stores uids; the names come from this workspace's own audit trail
  // (who wrote what is already loaded here), falling back to the uid rather than inventing a name.
  const peopleByEmail = useMemo(() => {
    const map = new Map<string, string>();
    for (const log of auditLogs || []) {
      if (scopedLink && (log as { workspaceId?: string }).workspaceId !== workspaceId) continue;
      const uid = String(log.uid || '');
      const label = String(log.email || log.userEmail || '');
      if (uid && label && !map.has(uid)) map.set(uid, label);
    }
    return map;
  }, [auditLogs, scopedLink, workspaceId]);

  if (!current || (scopedLink && isGuest && !billsLoaded)) return <div className="p-4 sm:p-6"><LoadingState what={t('billModal.bill')} /></div>;
  if (!bill && dataHealth.failedKeys.includes('bills')) return (
    <div className="p-4 sm:p-6 space-y-4">{dataNotice}<EmptyState title={t('billRecordPage.billUnavailable')}
      description={t('billRecordPage.billListCouldNotBe')} actionLabel={t('billRecordPage.backBills')} onAction={onBack} /></div>
  );
  if (loading && !bill && dataHealth.loadingKeys.includes('bills')) return <div className="p-4 sm:p-6"><LoadingState what={t('billModal.bill')} /></div>;
  if (!bill && scopedLink && direct.status === 'loading') return <div className="p-4 sm:p-6"><LoadingState what={t('billModal.bill')} /></div>;
  if (!bill && scopedLink && direct.status === 'error') return <div className="p-4 sm:p-6 space-y-3"><EmptyState title={t('billRecordPage.billUnavailable')} description={t('billRecordPage.billCouldNotBeChecked')} actionLabel={t('billRecordPage.backBills')} onAction={onBack} /><button type="button" className="btn-tonal" onClick={direct.retry}>{t('billRecordPage.tryAgain')}</button></div>;
  if (!bill && scopedLink && capped && direct.status === 'idle') return <div className="p-4 sm:p-6"><EmptyState title={t('billRecordPage.billNotLoadedList')} description={t('billRecordPage.billListIncompleteSoRecord')} actionLabel={t('billRecordPage.backBills')} onAction={onBack} /></div>;
  if (!bill) return (
    <div className="p-4 sm:p-6"><EmptyState title={t('billRecordPage.billNotFound')}
      description={t('billRecordPage.billMayHaveBeenDeleted')}
      actionLabel={t('billRecordPage.backBills')} onAction={onBack} /></div>
  );

  const label = bill.number ? t('billRecordPage.bill2', { number: bill.number }) : t('billRecordPage.bill3', { id: bill.id });
  const currency = bill.currency || homeCurrency;
  const isClosed = ['void', 'cancelled', 'rejected'].includes(bill.status);
  const isDraft = bill.status === 'draft';
  const amountDue = calculateAmountDue(bill);
  // A legacy 'paid' document need not carry amountPaidCents: its status is the settled result.
  const isSettled = !isClosed && (bill.status === 'paid' || (bill.amountCents > 0 && amountDue === 0));
  // A void/rejected bill is no longer payable, even when its old amountPaidCents is zero.
  const remaining = isClosed || isSettled ? 0 : amountDue;
  const paidCents = isSettled ? bill.amountCents || 0 : Math.max(0, (bill.amountCents || 0) - amountDue);
  const isApproved = ['approved', 'partially_paid', 'overdue', 'unpaid', 'paid'].includes(bill.status) || isSettled;
  const isOverdue = !isClosed && !isDraft && !isSettled && remaining > 0 && daysOverdue(bill, getLocalDateISO()) > 0;
  const claim = claimOf(bill);
  // N-12: who asked for this bill's approval, who decided it, and over which limit — from the
  // server's record on the bill (`metadata.approval`), never recomputed on the screen.
  const approvalRecord = (bill.metadata as { approval?: BillApprovalRecord } | undefined)?.approval;
  const nameOf = (uid?: string | null): string => {
    if (!uid) return t('billRecordPage.nameOf.someone');
    if (uid === actor && actorEmail) return actorEmail;
    return peopleByEmail.get(uid) || uid;
  };
  // the reason a reviewer gave when rejecting it (P-1: "the person who entered the bill sees this reason"),
  // shown only while the bill stays rejected — a bill sent for approval again starts a new decision
  const rawReason = (bill.metadata as { rejectionReason?: unknown } | undefined)?.rejectionReason;
  const rejectedNow = bill.status === 'rejected' || approvalRecord?.state === 'rejected';
  const rejectionReason = rejectedNow && typeof rawReason === 'string' && rawReason.trim() ? rawReason.trim() : null;
  const heldOverLimit = claim?.state !== 'submitted' && billHeldForApproval(bill, homeCurrency, workspace?.invoiceApproval);
  const approvalNotice = ((): string | null => {
    if (!approvalRecord) {
      if (rejectionReason) return t('billRecordPage.approvalNotice.thisBillWasRejected');
      if (bill.status !== 'pending') return null;
      // only a bill the books really hold is over a limit; any other is simply not approved yet
      return heldOverLimit ? t('billRecordPage.approvalNotice.waitingApprovalBillOverLimit') : t('billRecordPage.approvalNotice.notApprovedYet');
    }
    const iso = approvalRecord.decidedAt || approvalRecord.requestedAt;
    const date = iso ? formatDate(iso.slice(0, 10)) : '—';
    const asked = approvalRecord.state === 'awaiting';
    const who = nameOf(asked ? approvalRecord.requestedBy : approvalRecord.decidedBy);
    const self = approvalRecord.selfApproved
      ? (t('billRecordPage.self.approvedTheirOwnOnlyApprover'))
      : '';
    if (asked) {
      const limit = formatCurrency(approvalRecord.thresholdCents, homeCurrency);
      return t('billRecordPage.approvalNotice.waitingApprovalOverLimitAsked', { limit, who, date });
    }
    if (approvalRecord.state === 'approved') {
      return t('billRecordPage.approvalNotice.approvedWhoDateSelf', { who, date, self });
    }
    return t('billRecordPage.approvalNotice.rejectedWhoDateSelf', { who, date, self });
  })();
  const canEdit = role !== 'viewer';
  // P-1: a bill held over the limit is decided here by whoever may decide it — the same people the bill
  // dialog lets approve (owners, accountants, an active delegate; nobody signed in is left to the server).
  // Who may really decide, and the second-person rule, stay the server's (billApprovalGuard).
  const mayDecideHeld = canEdit && mayDecideHeldBills(workspace, actor, new Date().toISOString(), isGuest);
  const showDecision = heldOverLimit && mayDecideHeld;
  const decide = async (decision: 'approved' | 'rejected', reason?: string): Promise<boolean> => {
    // the approval record is the server's: never send it back, only the status (and a reject's reason)
    const { approval: _serverRecord, ...ownMetadata } = (bill.metadata || {}) as Record<string, unknown>;
    const metadata: Record<string, unknown> = {
      ...ownMetadata,
      ...(ownMetadata.approvalHeld ? { approvalHeld: false } : {}),
      ...(decision === 'rejected' && reason ? { rejectionReason: reason } : {}),
    };
    const changed = decision === 'rejected' || ownMetadata.approvalHeld;
    try {
      return await updateEntity('bills', bill.id, { status: decision, ...(changed ? { metadata } : {}) },
        decision === 'approved' ? t('billRecordPage.approved', { label }) : t('billRecordPage.rejected', { label }));
    } catch {
      // the save already told the person why, in plain words (reportError → errorRemedies)
      return false;
    }
  };
  // A submitted expense claim is decided by the existing owner/accountant action, not by
  // opening an ordinary bill editor (whose Approve Bill button does not decide the claim).
  const canEditBill = canEdit && !isClosed && claim?.state !== 'submitted';
  const canVoidBill = canEdit && billMayBeVoided(bill);

  // The saved document's lifecycle is about this bill, not the whole vendor relationship. A pending
  // bill opens the existing editor for approval; an expense claim uses its existing decision action.
  // The payment button is the manifest's `bill.update → payment.receive` offer, shown only when owed.
  const steps: RecordStep[] = [
    { id: 'entered', label: t('billRecordPage.entered'), done: !isDraft, current: isDraft },
    { id: 'approved', label: t('billRecordPage.approved2'), done: isApproved, current: !isDraft && !isSettled },
    { id: 'paid', label: t('billRecordPage.paid'), done: isSettled, current: isSettled },
  ];
  const paymentStep = offeredSteps('bill.update').find(step => step.command === 'payment.receive');
  const paymentCommand = COMMAND_MANIFEST.find(command => command.name === paymentStep?.command);
  let nextStepAction: RecordNextAction | undefined;
  if (!isClosed && !isSettled && canEdit) {
    if (claim?.state === 'submitted') {
      if (!decisionProblem(claim, role, actor)) {
        nextStepAction = { label: t('billRecordPage.approveClaim'), onClick: () => onApproveClaim(bill) };
      }
    } else if (showDecision) {
      // the decision panel in the banner is the next step; no second Approve button that opens the editor
    } else if (isDraft || bill.status === 'pending') {
      nextStepAction = { label: t('billRecordPage.reviewApprove'), onClick: () => onEdit(bill) };
    } else if (bill.vendorId && remaining > 0 &&
        ['approved', 'unpaid', 'overdue', 'partially_paid'].includes(bill.status) &&
        paymentStep && roleMayRun(paymentCommand?.roles, role)) {
      nextStepAction = { label: paymentStep.label, onClick: () => onPay(bill) };
    }
  }

  const metrics: RecordMetric[] = [
    { id: 'total', label: t('billRecordPage.billTotal'), value: formatCurrency(bill.amountCents || 0, currency) },
    { id: 'paid', label: t('billRecordPage.paid'), value: formatCurrency(paidCents, currency), tone: paidCents > 0 ? 'positive' : 'default' },
    { id: 'due', label: t('billRecordPage.stillDue'), value: formatCurrency(remaining, currency), tone: isOverdue ? 'danger' : remaining > 0 && !isClosed ? 'warning' : 'default', hint: bill.dueDate ? t('billRecordPage.due', { date: formatDate(bill.dueDate) }) : undefined },
    { id: 'status', label: t('billModal.status'), value: stateWord(bill.status), tone: isSettled ? 'positive' : isOverdue ? 'danger' : 'default' },
  ];
  const canEditDue = canEditBill && !isSettled;
  // F-11: a recoverable input tax posts as its own line; show the split on the saved bill.
  const billTaxCents = Math.max(0, calculateDocumentTax(bill));
  const taxRecoverable = billTaxCents > 0 && purchaseTaxClaimable(workspace, bill);
  const taxAccount = taxRecoverable ? (accounts || []).find(a => a.id === bill.taxAccountId) : undefined;
  const netExpenseCents = taxRecoverable ? Math.max(0, calculateDocumentNet(bill)) : 0;
  const splitKeys = new Map<string, number>();
  const splits = (bill.splits || []).map(line => {
    // An old split need not have an id; identical lines still need distinct React keys.
    const content = JSON.stringify([line.accountId, line.description || '', line.amountCents, line.itemId || '']);
    const occurrence = (splitKeys.get(content) || 0) + 1;
    splitKeys.set(content, occurrence);
    return { line, key: `${content}:${occurrence}` };
  });

  return (
    <RecordPage backLabel={t('billRecordPage.backBills')} onBack={onBack} focusKey={bill.id}
      dir={directionOf(language)} lang={language}
      title={label}
      copyNumber={bill.number}
      subtitle={<>{bill.vendorName || vendor?.name || t('billModal.vendor')}{bill.date && <> {t('billRecordPage.entered2', { date: formatDate(bill.date) })}</>}</>}
      badge={<span className="px-2.5 py-1 rounded-lg text-xs font-bold uppercase tracking-wider border border-[var(--line)] bg-[var(--panel)] text-[var(--text)]">{stateWord(bill.status)}</span>}
      steps={isClosed ? undefined : steps}
      nextStepAction={nextStepAction}
      banner={<>{dataNotice}{approvalNotice && <p role="status" data-testid="bill-approval-notice"
        className="p-3 rounded-xl border border-[var(--warn-line)] dark:border-[var(--warn-line)] bg-[var(--warn-soft)] text-sm text-[var(--text)]">
        {approvalNotice}
        {rejectionReason && <span data-testid="bill-rejection-reason" className="block mt-1 font-semibold">
          {t('billRecordPage.billRejectionReason.reason')}<bdi>{rejectionReason}</bdi>
        </span>}
      </p>}{showDecision && <BillApprovalDecision billLabel={label} onDecide={decide} />}{claim?.state === 'submitted' && <p role="status" className="p-3 rounded-xl border border-[var(--warn-line)] dark:border-[var(--warn-line)] bg-[var(--warn-soft)] text-sm text-[var(--text)]">
        {t('billRecordPage.expenseClaimAwaitingApproval')} {decisionProblem(claim, role, actor) || t('billRecordPage.reviewBeforeBillCanBe')}
      </p>}</>}
      metrics={metrics}
      secondaryActions={<>
        {canEditBill && <button type="button" onClick={() => onEdit(bill)}
          className="btn-tonal">
          <Pencil aria-hidden="true" size={14} /> {t('billRecordPage.editBill')}
        </button>}
        <button type="button" onClick={() => onPreviewPdf(bill)}
          className="btn-tonal">
          <Eye aria-hidden="true" size={14} /> {t('billRecordPage.previewPdf')}
        </button>
        {canVoidBill && <button type="button" onClick={() => onVoid(bill)}
          className="btn-danger">
          <Trash2 aria-hidden="true" size={14} /> {t('billRecordPage.void')}
        </button>}
      </>}
      details={<div className="space-y-3">
        <h2 className="text-sm font-bold text-[var(--text)]">{t('billRecordPage.editableDetails')}</h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-sm">
          <div>
            <p className="text-xs text-[var(--muted)] mb-1">{t('billRecordPage.billNumber')}</p>
            <InlineEdit value={bill.number || ''} display={bill.number || bill.id.slice(0, 8).toUpperCase()}
              label={t('billRecordPage.number', { label })} canEdit={canEditBill}
              onSave={value => updateEntity('bills', bill.id, { number: String(value) }, t('billRecordPage.billNumberSaved'))}
              className="font-semibold text-[var(--text)]" />
          </div>
          <div>
            <p className="text-xs text-[var(--muted)] mb-1">{t('billRecordPage.billDate')}</p>
            <InlineEdit kind="date" value={bill.date?.slice(0, 10) || ''} display={bill.date ? formatDate(bill.date) : t('billRecordPage.setBillDate')}
              label={t('billRecordPage.date', { label })} canEdit={canEditBill && isDraft}
              onSave={value => updateEntity('bills', bill.id, { date: String(value) }, t('billRecordPage.billDateSaved'))}
              className="font-semibold text-[var(--text)]" />
          </div>
          <div>
            <p className="text-xs text-[var(--muted)] mb-1">{t('billRecordPage.dueDate')}</p>
            <InlineEdit kind="date" value={bill.dueDate?.slice(0, 10) || ''} display={bill.dueDate ? formatDate(bill.dueDate) : t('billRecordPage.setDueDate')}
              label={t('billRecordPage.dueDate2', { label })} canEdit={canEditDue}
              validate={value => (bill.date && String(value) < bill.date.slice(0, 10) ? t('billRecordPage.dueDateBeforeBillDate') : null)}
              onSave={value => updateEntity('bills', bill.id, { dueDate: String(value) }, t('billRecordPage.dueDateSaved'))}
              className="font-semibold text-[var(--text)]" />
          </div>
        </div>
      </div>}
      related={<>
        <div className="p-5 rounded-2xl border border-[var(--line)] bg-[var(--surface)] space-y-3">
          <h2 className="text-sm font-bold text-[var(--text)]">{t('billModal.vendor')}</h2>
          {vendor ? <button type="button" onClick={() => onOpenVendor(vendor.id)}
            className="inline-flex min-h-11 items-center gap-1 font-semibold text-[var(--brass-text)] dark:text-[var(--brass-text)] link-affordance">
            <bdi>{vendor.name}</bdi><ExternalLink aria-hidden="true" size={12} />
          </button> : <p className="text-xs text-[var(--muted)]">{t('billRecordPage.noVendorRecordLinked')}</p>}
        </div>
        <div className="p-5 rounded-2xl border border-[var(--line)] bg-[var(--surface)] space-y-3">
          <h2 className="text-sm font-bold text-[var(--text)]">{t('billRecordPage.payments', { count: relatedPayments.length })}</h2>
          {relatedPayments.length === 0 ? <p className="text-xs text-[var(--muted)]">{t('billRecordPage.noPaymentsAppliedBillYet')}</p> :
            <ul className="divide-y divide-[var(--line)] text-xs">
              {relatedPayments.map(payment => <li key={payment.id} className="py-2 flex items-center justify-between gap-2">
                <div><p className="font-semibold text-[var(--text)]">{payment.reference || stateWord(payment.method)}</p>
                  <p className="text-[var(--muted)]">{formatDate(payment.date)}</p></div>
                <span className="font-mono font-bold tabular-nums text-[var(--pos)]">{formatCurrency(payment.appliedToBillCents, payment.currency || currency)}</span>
              </li>)}
            </ul>}
        </div>
      </>}
      attachments={<AttachmentsPanel target={{ collection: 'bills', id: bill.id, label }} />}
      notes={<RecordNotesPanel entityType="bill" entityId={bill.id} entityName={label} metadata={bill.metadata} canEdit={canEditBill} />}
      history={<div className="space-y-3">
        <h2 className="text-sm font-bold text-[var(--text)]">{t('billRecordPage.history')}</h2>
        {historyItems.length === 0 ? <p className="text-xs text-[var(--muted)]">{t('billRecordPage.noHistoryEntriesRecordedYet')}</p> :
          <ul className="divide-y divide-[var(--line)] text-xs">{historyItems.map(item =>
            <li key={item.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
              <div><p className="font-semibold text-[var(--text)]">{item.summary}</p><p className="text-[var(--muted)]">{item.actor}</p></div>
              <time dateTime={item.when} className="font-mono text-[var(--muted)]">{formatDate(item.when.slice(0, 10))}</time>
            </li>)}</ul>}
      </div>}
    >
      <section aria-label={t('billRecordPage.billLines')} className="p-5 rounded-2xl border border-[var(--line)] bg-[var(--surface)] space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-[var(--text)]">{t('billRecordPage.lines', { count: splits.length })}</h2>
          {canEditBill && <button type="button" onClick={() => onEdit(bill)}
            className="min-h-11 text-xs font-semibold text-[var(--brass-text)] dark:text-[var(--brass-text)] link-affordance">{t('billRecordPage.editLinesTax')}</button>}
        </div>
        {splits.length === 0 ? <p className="text-xs text-[var(--muted)]">{t('billRecordPage.noCostLinesRecorded')}</p> :
          <ul className="divide-y divide-[var(--line)] text-xs">{splits.map(({ line, key }) =>
            <li key={key} className="py-2.5 flex flex-wrap items-center justify-between gap-3">
              <span className="min-w-0 flex-1 font-semibold text-[var(--text)]"><bdi>{line.description || t('billRecordPage.costLine')}</bdi></span>
              <span className="font-mono font-bold tabular-nums text-[var(--text)]">{formatCurrency(line.amountCents || 0, currency)}</span>
            </li>)}</ul>}
        {billTaxCents > 0 && (taxRecoverable ? (
          <div data-testid="bill-tax-split" className="border-t border-[var(--line)] pt-3 space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-[var(--text)]">{t('billRecordPage.expenseNetOfTax')}</span>
              <span className="font-mono font-bold tabular-nums text-[var(--text)]">{formatCurrency(netExpenseCents, currency)}</span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-[var(--text)]">{t('billRecordPage.inputTaxRecoverable')}{taxAccount?.name ? ` — ${taxAccount.name}` : ''}</span>
              <span className="font-mono font-bold tabular-nums text-[var(--text)]">{formatCurrency(billTaxCents, currency)}</span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] pt-2">
              <span className="font-bold text-[var(--text)]">{t('billRecordPage.billTotal')}</span>
              <span className="font-mono font-bold tabular-nums text-[var(--text)]">{formatCurrency(bill.amountCents || 0, currency)}</span>
            </div>
          </div>
        ) : (
          <p data-testid="bill-tax-split" className="border-t border-[var(--line)] pt-3 text-xs text-[var(--muted)]">
            {t('billRecordPage.taxIncludedInExpense', { tax: formatCurrency(billTaxCents, currency) })}
          </p>
        ))}
        <TaxRuleTrailLink kind="bill" id={bill.id} date={String(bill.date || bill.issueDate || '')} />
      </section>
    </RecordPage>
  );
}
