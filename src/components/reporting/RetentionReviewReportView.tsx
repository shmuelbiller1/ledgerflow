import React, { useEffect, useMemo, useState } from 'react';
import { useKeptState } from '../../hooks/useKeptState';
import { useCollection } from '../../hooks/useCollection';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { loadAttachmentLinkIndex, type AttachmentLinkIndexRow } from '../../services/attachmentActions';
import { validCustomReportPeriod } from '../../lib/reportCustomPeriod';
import { getLocalDateISO, formatDate } from '../../lib/utils';
import { normalizeSearchText } from '../../lib/textNormalization';
import { downloadCsv } from '../../lib/csvExport';
import { retentionReview, retentionReviewCsvRows, RECORD_RETENTION_REVIEW_PERIODS, RETENTION_REVIEW_CSV_HEADERS, type RetentionReviewReport, type RetentionSourceRecord } from '../../lib/retentionReview';
import ReportTableScroll from './ReportTableScroll';
import type { AttachmentCollection } from '../../lib/attachments';
import type { Bill, CreditNote, DimensionNode, Estimate, Invoice, PurchaseOrder, VendorCredit } from '../../types';
import { RowTable } from '../ui/RowTable';
import { useReportText } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';

/** Code names, paths and URL shapes shown as-is: they are not words to translate (EU-G1). */
const CODE_NAMES = { setting: 'Workspace.retention', uk: 'UK' } as const;

const field = 'min-h-11 border rounded px-3 bg-[var(--panel)] text-[var(--text)]';
const RETENTION_COLLECTIONS: AttachmentCollection[] = ['invoices', 'bills', 'estimates', 'purchaseOrders'];
const DOCUMENT_LIMIT = 10_000;

function asObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function dimensionMap(value: unknown): Record<string, string> | undefined {
  const object = asObject(value);
  if (!object) return undefined;
  const entries = Object.entries(object).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && Boolean(entry[1].trim()));
  return entries.length ? Object.fromEntries(entries) : undefined;
}

function dimensionsOf(record: { metadata?: unknown; dimensions?: unknown }, worldDimensionId: string): Record<string, string> | undefined {
  const direct = dimensionMap(record.dimensions);
  if (direct?.[worldDimensionId]) return direct;
  const metadataDimensions = dimensionMap(asObject(record.metadata)?.dimensions);
  return metadataDimensions?.[worldDimensionId] ? metadataDimensions : direct || metadataDimensions;
}

function toRetentionRecords(input: {
  workspaceId: string;
  invoices: Invoice[];
  bills: Bill[];
  creditNotes: CreditNote[];
  vendorCredits: VendorCredit[];
  estimates: Estimate[];
  purchaseOrders: PurchaseOrder[];
  worldDimensionId: string;
}): RetentionSourceRecord[] {
  const inWorkspace = <T extends { workspaceId: string }>(records: T[]) => records.filter(record => record.workspaceId === input.workspaceId);
  return [
    ...inWorkspace(input.invoices).map(invoice => ({
      collection: 'invoices' as const, id: invoice.id, number: invoice.number, date: invoice.date, status: invoice.status,
      metadata: invoice.metadata as Record<string, unknown> | undefined,
      dimensions: dimensionsOf(invoice, input.worldDimensionId),
      lineDimensions: (invoice.items || []).map(line => dimensionMap(line.dimensions)),
    })),
    ...inWorkspace(input.bills).map(bill => ({
      collection: 'bills' as const, id: bill.id, number: bill.number, date: bill.date || bill.issueDate, status: bill.status,
      metadata: bill.metadata as Record<string, unknown> | undefined,
      dimensions: dimensionsOf(bill, input.worldDimensionId),
      lineDimensions: (bill.splits || []).map(line => dimensionMap(line.dimensions)),
    })),
    ...inWorkspace(input.creditNotes).map(note => ({
      collection: 'creditNotes' as const, id: note.id, number: note.number, date: note.date, status: note.status,
      metadata: note.metadata as Record<string, unknown> | undefined,
      dimensions: dimensionsOf(note, input.worldDimensionId),
    })),
    ...inWorkspace(input.vendorCredits).map(note => ({
      collection: 'vendorCredits' as const, id: note.id, number: note.number, date: note.date, status: note.status,
      metadata: note.metadata as Record<string, unknown> | undefined,
      dimensions: dimensionsOf(note, input.worldDimensionId),
    })),
    ...inWorkspace(input.estimates).map(estimate => {
      const metadata = (estimate as Estimate & { metadata?: Record<string, unknown> }).metadata;
      return {
        collection: 'estimates' as const, id: estimate.id, number: estimate.number, date: estimate.date, status: estimate.status,
        metadata,
        dimensions: dimensionsOf(estimate as Estimate & { metadata?: Record<string, unknown> }, input.worldDimensionId),
      };
    }),
    ...inWorkspace(input.purchaseOrders).map(order => {
      const metadata = (order as PurchaseOrder & { metadata?: Record<string, unknown> }).metadata;
      return {
        collection: 'purchaseOrders' as const, id: order.id, number: order.poNumber, date: order.issueDate, status: order.status,
        metadata,
        dimensions: dimensionsOf(order as PurchaseOrder & { metadata?: Record<string, unknown> }, input.worldDimensionId),
      };
    }),
  ];
}

/** Country period table plus review list, based on stored record dates and current Tax profiles. */
export default function RetentionReviewReportView({ asOfDate = '' }: { asOfDate?: string }) {
  const workspaceId = useAuthStore(state => state.currentWorkspaceId);
  const workspace = useAuthStore(state => state.getCurrentWorkspace());
  const isGuest = useAuthStore(state => state.isGuest && !state.user);
  const dimensionNodes = useLedgerStore(state => state.dimensionNodes);
  const asOf = asOfDate || getLocalDateISO();
  const worldDimensionId = workspace?.dimensions?.find(dimension => dimension.isWorld)?.id || 'world';
  const validAsOf = validCustomReportPeriod({ startDate: asOf, endDate: asOf });

  if (isGuest || !workspaceId) {
    const report = validAsOf ? retentionReview({ records: [], profiles: workspace?.taxProfiles, worldDimensionId, dimensionNodes, asOfDate: asOf }) : null;
    return <RetentionReviewPanel report={report} asOfDate={asOf} loading={false} partial attachmentIndexAvailable={false} />;
  }

  return <RetentionReviewWorkspaceData key={workspaceId} workspaceId={workspaceId} asOfDate={asOf} worldDimensionId={worldDimensionId} dimensionNodes={dimensionNodes} />;
}

function RetentionReviewWorkspaceData({ workspaceId, asOfDate, worldDimensionId, dimensionNodes }: {
  workspaceId: string;
  asOfDate: string;
  worldDimensionId: string;
  dimensionNodes: DimensionNode[];
}) {
  const workspace = useAuthStore(state => state.getCurrentWorkspace());
  const invoices = useCollection<Invoice>('invoices', { workspaceId, limit: DOCUMENT_LIMIT });
  const bills = useCollection<Bill>('bills', { workspaceId, limit: DOCUMENT_LIMIT });
  const creditNotes = useCollection<CreditNote>('creditNotes', { workspaceId, limit: DOCUMENT_LIMIT });
  const vendorCredits = useCollection<VendorCredit>('vendorCredits', { workspaceId, limit: DOCUMENT_LIMIT });
  const estimates = useCollection<Estimate>('estimates', { workspaceId, limit: DOCUMENT_LIMIT });
  const purchaseOrders = useCollection<PurchaseOrder>('purchaseOrders', { workspaceId, limit: DOCUMENT_LIMIT });
  const [attachmentSnapshot, setAttachmentSnapshot] = useState<{
    workspaceId: string;
    rows: AttachmentLinkIndexRow[];
    loading: boolean;
    error: Error | null;
    truncated: boolean;
  } | null>(null);

  useEffect(() => {
    let active = true;
    loadAttachmentLinkIndex(workspaceId, RETENTION_COLLECTIONS)
      .then(index => {
        if (active) setAttachmentSnapshot({ workspaceId, rows: index.rows, loading: false, error: null, truncated: index.truncated });
      })
      .catch(error => {
        if (active) setAttachmentSnapshot({ workspaceId, rows: [], loading: false, error: error instanceof Error ? error : new Error(String(error)), truncated: false });
      });
    return () => { active = false; };
  }, [workspaceId]);

  const sourceRecords = useMemo(() => toRetentionRecords({
    workspaceId,
    invoices: invoices.data,
    bills: bills.data,
    creditNotes: creditNotes.data,
    vendorCredits: vendorCredits.data,
    estimates: estimates.data,
    purchaseOrders: purchaseOrders.data,
    worldDimensionId,
  }), [workspaceId, invoices.data, bills.data, creditNotes.data, vendorCredits.data, estimates.data, purchaseOrders.data, worldDimensionId]);
  const currentAttachments = attachmentSnapshot?.workspaceId === workspaceId ? attachmentSnapshot : null;
  const report = useMemo(() => {
    if (!validCustomReportPeriod({ startDate: asOfDate, endDate: asOfDate })) return null;
    return retentionReview({
      records: sourceRecords,
      attachments: currentAttachments?.rows || [],
      profiles: workspace?.taxProfiles,
      worldDimensionId,
      dimensionNodes,
      asOfDate,
    });
  }, [sourceRecords, currentAttachments?.rows, workspace?.taxProfiles, worldDimensionId, dimensionNodes, asOfDate]);

  const collections = [invoices, bills, creditNotes, vendorCredits, estimates, purchaseOrders];
  const loading = collections.some(result => result.loading) || Boolean(currentAttachments?.loading || !currentAttachments);
  const partial = collections.some(result => result.error || result.truncated) || Boolean(currentAttachments?.error || currentAttachments?.truncated);
  return <RetentionReviewPanel report={report} asOfDate={asOfDate} loading={loading} partial={partial}
    attachmentIndexAvailable={Boolean(currentAttachments)} attachmentError={Boolean(currentAttachments?.error)} />;
}

export function RetentionReviewPanel({ report, asOfDate, loading = false, partial = false, attachmentIndexAvailable = true, attachmentError = false }: {
  report: RetentionReviewReport | null;
  asOfDate: string;
  loading?: boolean;
  partial?: boolean;
  attachmentIndexAvailable?: boolean;
  attachmentError?: boolean;
}) {
  const t = useArea(reportingWords);
  const reportText = useReportText();
  const [filter, setFilter] = useKeptState<'all' | 'due' | 'not-due' | 'unclassified'>('report.retention-review.filter', 'all');
  const [search, setSearch] = useState('');
  const validAsOf = validCustomReportPeriod({ startDate: asOfDate, endDate: asOfDate });
  const query = normalizeSearchText(search.trim());
  const rows = (report?.rows || []).filter(row => {
    if (filter !== 'all' && row.reviewState !== filter) return false;
    if (!query) return true;
    return normalizeSearchText([row.recordType, row.recordNumber, row.recordId, row.entity, row.countryName, row.reason, row.relatedRecord]
      .filter(Boolean).join(' ')).includes(query);
  });

  return <section aria-label={reportText('r.record-retention-review', 'Record retention review')} className="p-4 space-y-4 min-w-0">
    <h2>{reportText('r.record-retention-review', 'Record retention review')}</h2>
    <p className="text-sm text-[var(--muted)]">
      {reportText('r.this-review-uses-the-owner-specified-il-us-and-u', 'This review uses the owner-specified IL, US and UK timetable below to identify records whose document-date anniversary after the stated calendar years has passed. Country is resolved from the books or the Company Tax profile; missing dates, missing countries and countries without a period stay unclassified. The report is read-only: it does not delete records or authorize deletion, and its timetable is not legal advice.')}
    </p>
    <p className="text-sm text-[var(--muted)]">
      {reportText('r.scope-invoices-bills-including-expense-claims-cu', 'Scope: invoices, bills (including expense claims), customer/vendor credits, estimates, purchase orders, and attached files linked to supported invoices, bills, estimates or purchase orders. Attached files inherit their source record date and entity; orphaned or unloaded sources are unclassified. This is separate from')} <code>{CODE_NAMES.setting}</code>{reportText('r.which-controls-server-log-and-workspace-recovery', ', which controls server log and workspace-recovery retention.')}
    </p>

    <ReportTableScroll>
      <RowTable
        rowClassName="border-b border-[var(--line)]/50"
        caption={(<>{reportText('r.owner-specified-country-review-timetable-verify', 'Owner-specified country review timetable — verify before acting')}</>)}
        rows={RECORD_RETENTION_REVIEW_PERIODS}
        rowKey={period => period.countryCode}
        captionClassName=""
        tableClassName="w-full text-sm"
        headRowClassName=""
        bodyClassName=""
        columns={[
          { header: reportText('r.country', 'Country'), className: "text-left font-normal py-1 px-2", headClassName: "text-left", cell: (period) => (<>{period.countryName} ({period.countryCode === 'GB' ? CODE_NAMES.uk : period.countryCode})</>) },
          { header: reportText('r.review-period', 'Review period'), className: "py-1 px-2", headClassName: "text-left", cell: (period) => (<>{period.years} {reportText('r.years', 'years')}</>) },
          { header: reportText('r.basis', 'Basis'), className: "py-1 px-2", headClassName: "text-left", cell: (period) => period.source },
        ]}
      />
    </ReportTableScroll>

    <div className="flex flex-wrap items-end gap-3" data-print-hide>
      <label className="flex flex-col gap-1 text-sm">{reportText('r.review-status', 'Review status')}
        <select aria-label={reportText('r.retention-review-status', 'Retention review status')} className={['input-field', field].filter(Boolean).join(' ')} value={filter} onChange={event => setFilter(event.target.value as typeof filter)}>
          <option value="all">{reportText('r.all-records', 'All records')}</option>
          <option value="due">{reportText('r.due-for-review', 'Due for review')}</option>
          <option value="not-due">{reportText('r.not-yet-due', 'Not yet due')}</option>
          <option value="unclassified">{reportText('r.unclassified', 'Unclassified')}</option>
        </select>
      </label>
      <label className="flex flex-col gap-1 text-sm">{reportText('r.find-a-record', 'Find a record')}
        <input aria-label={reportText('r.find-a-retained-record', 'Find a retained record')} className={['input-field', field].filter(Boolean).join(' ')} value={search} onChange={event => setSearch(event.target.value)} placeholder={reportText('r.number-entity-or-country', 'Number, entity or country')} />
      </label>
      <button type="button" className="min-h-11 px-4 rounded border border-[var(--line)]" disabled={!rows.length || loading || partial || !report} aria-busy={loading}
        onClick={() => report && downloadCsv('record-retention-review', RETENTION_REVIEW_CSV_HEADERS, retentionReviewCsvRows(rows))}>{loading ? reportText('r.loading', 'Loading…') : reportText('r.export-csv', 'Export CSV')}</button>
    </div>

    {!validAsOf && <p role="alert">{reportText('r.choose-a-valid-as-of-date', 'Choose a valid as-of date.')}</p>}
    {loading && <p role="status">{reportText('r.loading-documents-and-attachment-metadata', 'Loading documents and attachment metadata…')}</p>}
    {partial && <p role="alert">{reportText('r.the-review-history-is-incomplete-some-source-rec', 'The review history is incomplete. Some source records or linked attachments may be missing, so CSV is unavailable until all required history is available.')}</p>}
    {!attachmentIndexAvailable && !loading && <p role="note">{reportText('r.attached-file-metadata-is-not-available-in-demo', 'Attached-file metadata is not available in demo/offline mode. Source records can still be listed, but linked files are not included.')}</p>}
    {attachmentError && <p role="alert">{reportText('r.attached-file-metadata-could-not-be-loaded-the-s', 'Attached-file metadata could not be loaded. The source-document rows remain, but the attachment list is incomplete.')}</p>}

    {report && <>
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 text-sm" aria-label={reportText('r.retention-review-summary', 'Retention review summary')}>
        <p><b>{reportText('r.as-of', 'As of:')}</b> {formatDate(report.asOfDate)}</p>
        <p><b>{reportText('r.due-for-review-2', 'Due for review:')}</b> {report.dueCount}</p>
        <p><b>{reportText('r.not-yet-due-2', 'Not yet due:')}</b> {report.notDueCount}</p>
        <p><b>{reportText('r.unclassified-2', 'Unclassified:')}</b> {report.unclassifiedCount}</p>
      </div>
      <ReportTableScroll>
        <RowTable
          rowClassName="border-b border-[var(--line)]/50 align-top"
          caption={(<>{reportText('r.document-review-status-as-of', 'Document review status as of')} {formatDate(report.asOfDate)}{reportText('r.no-deletion-action-is-available-here', '; no deletion action is available here')}</>)}
          rows={rows}
          rowKey={row => row.key}
          captionClassName=""
          tableClassName="w-full text-sm"
          headRowClassName=""
          bodyClassName=""
          columns={[
            { header: reportText('r.type', 'Type'), className: "text-left font-normal py-1 px-2", headClassName: "text-left py-1 px-2", cell: (row) => row.recordType },
            { header: reportText('r.document-file', 'Document / file'), className: "py-1 px-2", headClassName: "text-left py-1 px-2", cell: (row) => (<><bdi>{row.recordNumber}</bdi><div className="text-xs text-[var(--muted)]"><code>{row.recordId}</code></div></>) },
            { header: reportText('r.date-2', 'Date'), className: "py-1 px-2", headClassName: "text-left py-1 px-2", cell: (row) => formatDate(row.recordDate) || '—' },
            { header: reportText('r.status', 'Status'), className: "py-1 px-2", headClassName: "text-left py-1 px-2", cell: (row) => row.recordStatus || '—' },
            { header: reportText('r.entity-2', 'Entity'), className: "py-1 px-2", headClassName: "text-left py-1 px-2", cell: (row) => (<><bdi>{row.entity}</bdi><div className="text-xs text-[var(--muted)]">{row.profileSource}</div></>) },
            { header: reportText('r.country', 'Country'), className: "py-1 px-2", headClassName: "text-left py-1 px-2", cell: (row) => (<>{row.countryName}{row.countryCode && row.countryName !== row.countryCode ? ` (${row.countryCode === 'GB' ? 'UK' : row.countryCode})` : ''}</>) },
            { header: reportText('r.col-period', 'Period'), className: "py-1 px-2", headClassName: "text-left py-1 px-2", cell: (row) => row.periodYears === undefined ? '—' : t('retentionReviewReportView.years', { periodYears: row.periodYears }) },
            { header: reportText('r.review-due', 'Review due'), className: "py-1 px-2", headClassName: "text-left py-1 px-2", cell: (row) => formatDate(row.reviewDueOn) || '—' },
            { header: reportText('r.review-status', 'Review status'), className: "py-1 px-2", headClassName: "text-left py-1 px-2", cell: (row) => row.reviewState === 'due' ? t('retentionReviewReportView.dueReview') : row.reviewState === 'not-due' ? t('retentionReviewReportView.notYetDue') : t('retentionReviewReportView.unclassified') },
            { header: reportText('r.reason', 'Reason'), className: "py-1 px-2", headClassName: "text-left py-1 px-2", cell: (row) => row.reason || '—' },
            { header: reportText('r.source-record', 'Source record'), className: "py-1 px-2", headClassName: "text-left py-1 px-2", cell: (row) => <bdi>{row.relatedRecord || '—'}</bdi> },
          ]}
        />
        {!loading && !rows.length && <p className="text-sm text-[var(--muted)]">{reportText('r.no-record-matches-this-review-filter', 'No record matches this review filter.')}</p>}
      </ReportTableScroll>
    </>}
  </section>;
}
