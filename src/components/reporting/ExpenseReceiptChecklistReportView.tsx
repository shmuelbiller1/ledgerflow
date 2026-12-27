import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useDataNeedsStore } from '../../stores/useDataNeedsStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useCurrentReportReadiness } from '../../hooks/useCurrentReportReadiness';
import { PartyBalanceBoundary } from './PartyBalanceBoundary';
import { LoadingState } from '../ui/LoadingState';
import { loadAttachmentLinkIndex, type AttachmentLinkIndexRow } from '../../services/attachmentActions';
import { receiptChecklist, receiptChecklistCsvRows, RECEIPT_CHECKLIST_CSV_HEADERS, type ReceiptChecklistSummary } from '../../lib/receiptChecklist';
import { validCustomReportPeriod } from '../../lib/reportCustomPeriod';
import { formatCurrency, formatDate } from '../../lib/utils';
import { downloadCsv } from '../../lib/csvExport';
import ReportTableScroll from './ReportTableScroll';
import { RowTable } from '../ui/RowTable';
import { useReportText, fill } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';

/** A-133: expense claims are bills; linked file metadata is loaded without selecting file contents. */
export default function ExpenseReceiptChecklistReportView({ startDate = '', endDate = '' }: { startDate?: string; endDate?: string }) {
  const reportText = useReportText();
  const bills = useLedgerStore(state => state.bills);
  const truncated = useLedgerStore(state => state.truncatedCollections);
  const failed = useDataNeedsStore(state => state.failed);
  const workspaceId = useAuthStore(state => state.currentWorkspaceId);
  const uid = useAuthStore(state => state.user?.uid);
  const isGuest = useAuthStore(state => state.isGuest && !state.user);
  const workspace = useAuthStore(state => state.getCurrentWorkspace());
  useLedgerCollections('bills');
  const readiness = useCurrentReportReadiness(['bills']);
  const scopeVersion = useRef(0);
  const [version, setVersion] = useState(0);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => useAuthStore.subscribe((next, previous) => {
    if (next.user?.uid !== previous.user?.uid || next.currentWorkspaceId !== previous.currentWorkspaceId || next.isGuest !== previous.isGuest) {
      scopeVersion.current += 1;
      setVersion(scopeVersion.current);
    }
  }), []);
  const [attachmentSnapshot, setAttachmentSnapshot] = useState<{
    workspaceId: string;
    uid: string | undefined;
    version: number;
    attempt: number;
    rows: AttachmentLinkIndexRow[];
    loading: boolean;
    error: Error | null;
    truncated: boolean;
    available: boolean;
  } | null>(null);

  useEffect(() => {
    let active = true;
    if (!workspaceId || isGuest) return () => { active = false; };
    loadAttachmentLinkIndex(workspaceId, ['bills'])
      .then(index => {
        if (active && scopeVersion.current === version) setAttachmentSnapshot({ workspaceId, uid, version, attempt, rows: index.rows, loading: false, error: null, truncated: index.truncated, available: true });
      })
      .catch(error => {
        if (active && scopeVersion.current === version) setAttachmentSnapshot({ workspaceId, uid, version, attempt, rows: [], loading: false, error: error instanceof Error ? error : new Error(String(error)), truncated: false, available: true });
      });
    return () => { active = false; };
  }, [workspaceId, uid, isGuest, version, attempt]);

  const currentAttachmentSnapshot = !isGuest && attachmentSnapshot?.workspaceId === (workspaceId || '') && attachmentSnapshot.uid === uid && attachmentSnapshot.version === version && attachmentSnapshot.attempt === attempt ? attachmentSnapshot : null;
  const attachmentLoading = !isGuest && Boolean(workspaceId) && (!currentAttachmentSnapshot || currentAttachmentSnapshot.loading);
  const attachmentIndexComplete = currentAttachmentSnapshot?.available === true && !currentAttachmentSnapshot.loading &&
    !currentAttachmentSnapshot.error && !currentAttachmentSnapshot.truncated;
  const periodValid = (!startDate && !endDate) || validCustomReportPeriod({ startDate: startDate || endDate, endDate: endDate || startDate });
  const scopedBills = useMemo(() => bills.filter(bill => !workspaceId || bill.workspaceId === workspaceId), [bills, workspaceId]);
  const report = useMemo(() => receiptChecklist({
    bills: scopedBills,
    attachmentLinks: currentAttachmentSnapshot?.rows || [],
    attachmentIndexComplete,
    from: startDate || undefined,
    to: endDate || undefined,
    homeCurrency: workspace?.currency || openBooksCurrency(),
  }), [scopedBills, currentAttachmentSnapshot?.rows, attachmentIndexComplete, startDate, endDate, workspace?.currency]);

  const loading = attachmentLoading;
  const partial = Boolean(truncated.bills || failed.bills || currentAttachmentSnapshot?.truncated || currentAttachmentSnapshot?.error);
  return <PartyBalanceBoundary readiness={readiness} partial={false} server={false}>
    {loading ? <LoadingState label={reportText('r.loading-expense-claims-and-linked-file-metadata', 'Loading expense claims and linked-file metadata…')} /> : <ExpenseReceiptChecklistPanel
    report={report}
    from={startDate}
    to={endDate}
    loading={loading}
    partial={partial}
    attachmentIndexAvailable={currentAttachmentSnapshot?.available === true}
    attachmentError={Boolean(currentAttachmentSnapshot?.error)}
    onRetryAttachment={() => setAttempt(n => n + 1)}
    periodValid={periodValid}
  />}
  </PartyBalanceBoundary>;
}

export function ExpenseReceiptChecklistPanel({
  report,
  from = '',
  to = '',
  loading = false,
  partial = false,
  attachmentIndexAvailable = true,
  attachmentError = false,
  onRetryAttachment,
  periodValid = true,
}: {
  report: ReceiptChecklistSummary;
  from?: string;
  to?: string;
  loading?: boolean;
  partial?: boolean;
  attachmentIndexAvailable?: boolean;
  attachmentError?: boolean;
  onRetryAttachment?: () => void;
  periodValid?: boolean;
}) {
  const t = useArea(reportingWords);
  const reportText = useReportText();
  const exportRows = () => downloadCsv('expense-receipt-checklist', RECEIPT_CHECKLIST_CSV_HEADERS, receiptChecklistCsvRows(report.rows));
  const evidenceLabel = (row: ReceiptChecklistSummary['rows'][number]) => {
    if (row.receiptUrlRecorded && row.attachmentCount) return t('expenseReceiptChecklistReportView.receiptUrlLinkedFileS', { attachmentCount: row.attachmentCount });
    if (row.receiptUrlRecorded) return t('expenseReceiptChecklistReportView.receiptUrlRecordedLinkNot');
    if (row.attachmentCount) return t('expenseReceiptChecklistReportView.linkedFileSContentNot', { attachmentCount: row.attachmentCount });
    if (row.evidenceStatus === 'missing') return t('expenseByEmployeeReportView.noReceiptUrlLinkedFile');
    if (attachmentError) return t('expenseReceiptChecklistReportView.notCheckedAttachmentMetadataFailed');
    if (!attachmentIndexAvailable) return t('expenseReceiptChecklistReportView.notCheckedDemoOfflineMode');
    return t('expenseByEmployeeReportView.notChecked');
  };

  return <section aria-label={reportText('r.expense-receipt-checklist', 'Expense receipt checklist')} className="p-4 space-y-4 min-w-0">
    <h2>{reportText('r.expense-receipt-checklist', 'Expense receipt checklist')}</h2>
    <p className="text-sm text-[var(--muted)]">
      {reportText('r.expense-claims-are-bills-carrying-an-expense-cla', 'Expense claims are bills carrying an expense-claim record. Claims with no receipt URL or linked bill file are grouped for review by employee; the bill date follows the Reports period. A linked file is not inspected and may not be a receipt, so absence is a review cue, not an approval or deletion decision.')}
    </p>

    {!periodValid && <p role="alert">{reportText('r.choose-a-valid-report-period', 'Choose a valid report period.')}</p>}
    {loading && <p role="status">{reportText('r.loading-expense-claims-and-linked-file-metadata', 'Loading expense claims and linked-file metadata…')}</p>}
    {partial && <p role="alert">{reportText('r.claim-or-attachment-history-is-capped-or-failed', 'Claim or attachment history is capped or failed to load. Results may be incomplete; attachment absence is marked missing only when linked-file metadata is complete, and CSV is unavailable until the loaded history is complete.')}</p>}
    {attachmentError && onRetryAttachment && <button type="button" className="min-h-11 px-4 rounded border border-[var(--line)]" onClick={onRetryAttachment}>{reportText('r.retry-attachment-metadata', 'Retry loading linked-file metadata')}</button>}
    {!attachmentIndexAvailable && !loading && <p role="note">{reportText('r.the-attachment-index-is-not-available-in-demo-of', 'The attachment index is not available in demo/offline mode. A receipt URL can still be shown, but no file is assumed missing.')}</p>}

    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-sm" aria-label={reportText('r.receipt-checklist-summary', 'Receipt checklist summary')}>
      <p><b>{reportText('r.claims-in-period', 'Claims in period:')}</b> {report.rows.length}</p>
      <p><b>{reportText('r.no-receipt-link-or-file-recorded', 'No receipt link or file recorded:')}</b> {report.missingClaims}</p>
      <p><b>{reportText('r.not-checked', 'Not checked:')}</b> {report.notCheckedClaims}</p>
    </div>

    {report.missingByEmployee.length > 0 && <div className="space-y-2">
      <h3 className="font-semibold">{reportText('r.claims-to-review-by-employee', 'Claims to review by employee')}</h3>
      <ul className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
        {report.missingByEmployee.map(employee => <li key={employee.employeeName}><bdi>{employee.employeeName}</bdi>: {employee.claims}</li>)}
      </ul>
    </div>}

    <div data-print-hide>
      <button type="button" className="min-h-11 px-4 rounded border border-[var(--line)]" onClick={exportRows} disabled={!report.rows.length || loading || partial || !attachmentIndexAvailable} aria-busy={loading}>{loading ? reportText('r.loading', 'Loading…') : reportText('r.export-csv', 'Export CSV')}</button>
    </div>

    <ReportTableScroll>
      <RowTable
        rowClassName="border-b border-[var(--line)]/50 align-top"
        caption={(<>{reportText('r.expense-claims', 'Expense claims')}{from || to ? ` ${fill(reportText('r.from-0-to-1', 'from {0} to {1}'), { 0: formatDate(from) || t('expenseByEmployeeReportView.anyDate'), 1: formatDate(to) || t('expenseByEmployeeReportView.anyDate') })}` : ` ${reportText('r.in-the-loaded-history', 'in the loaded history')}`}{reportText('r.receipt-evidence-is-not-verified', '; receipt evidence is not verified')}</>)}
        rows={report.rows}
        rowKey={row => row.billId}
        captionClassName=""
        tableClassName="w-full text-sm"
        headRowClassName=""
        bodyClassName=""
        columns={[
          { header: reportText('r.employee', 'Employee'), className: "text-left font-normal py-1 px-2", headClassName: "text-left py-1 px-2", cell: (row) => <bdi>{row.employeeName}</bdi> },
          { header: reportText('r.submitted-by', 'Submitted by'), className: "py-1 px-2", headClassName: "text-left py-1 px-2", cell: (row) => <bdi>{row.submittedBy || '—'}</bdi> },
          { header: reportText('r.date-2', 'Date'), className: "py-1 px-2", headClassName: "text-left py-1 px-2", cell: (row) => formatDate(row.date) || '—' },
          { header: reportText('r.claim', 'Claim'), className: "py-1 px-2", headClassName: "text-left py-1 px-2", cell: (row) => <bdi>{row.billNumber}</bdi> },
          { header: reportText('r.claim-state', 'Claim state'), className: "py-1 px-2", headClassName: "text-left py-1 px-2", cell: (row) => row.state },
          { header: reportText('r.amount', 'Amount'), className: "py-1 px-2 text-right tabular-nums", headClassName: "text-left py-1 px-2", cell: (row) => formatCurrency(row.amountCents, row.currency) },
          { header: reportText('r.receipt-record', 'Receipt record'), className: "py-1 px-2", headClassName: "text-left py-1 px-2", cell: (row) => evidenceLabel(row) },
        ]}
      />
      {!loading && report.rows.length === 0 && <p className="text-sm text-[var(--muted)]">{partial ? reportText('r.receipts-none-loaded', 'No expense claims are in the loaded preview; records may be incomplete.') : reportText('r.no-expense-claim-is-recorded-in-this-period-ordi', 'No expense claim is recorded in this period. Ordinary bills are not included.')}</p>}
    </ReportTableScroll>
  </section>;
}
