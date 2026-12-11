import React, { useMemo, useState } from 'react';
import { ExternalLink, Scale } from 'lucide-react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { usePageSyncedState } from '../../hooks/usePageSyncedState';
import { downloadCsv } from '../../lib/csvExport';
import { isCollectionCapped } from '../../lib/ledgerCollections';
import {
  evaluateWorkspaceRuleOutcomes,
  type DecisionBucket,
  type OutcomeBillInput,
  type OutcomeInvoiceInput,
  type OutcomeItemInput,
  type OutcomePartyInput,
  type OutcomeRuleItem,
  type OutcomeViewerEntry,
} from '../../lib/rules/outcomeViewer';
import { taxCapabilityCsvValue } from '../../lib/tax/capability';
import { getLocalDateISO, workspaceYearMonth, workspaceToday } from '../../lib/utils';
import { LoadingState } from '../ui/LoadingState';
import { ShowMoreRows } from '../common/ShowMoreRows';
import { usePagedRows } from '../../hooks/usePagedRows';
import ReportEmptyState from './ReportEmptyState';
import ReportSchedule from './ReportSchedule';
import { filterWorkspaceRows, isValidPeriodRange } from '../../lib/reportFrameHelpers';
import TaxReportFrame from './TaxReportFrame';
import { useReportDates } from './useReportDates';
import { fill, useReportText } from './useReportText';

const COLLECTIONS = ['invoices', 'bills', 'customers', 'vendors', 'inventory'] as const;

interface Props {
  startDate?: string;
  endDate?: string;
  embedded?: boolean;
}

/**
 * C-57: Rule outcome viewer — evaluates the tax rule graph per entity, invoice, and bill in the
 * period, showing applied, displaced, blocked (missing verified facts), and undecided (conflicting
 * dimension facts or override loops) rules alongside official authority sources.
 */
export default function RuleOutcomeViewerReportView({
  startDate: pageStartDate,
  endDate: pageEndDate,
  embedded = false,
}: Props = {}) {
  const reportText = useReportText();
  const reportDates = useReportDates();
  const bookCurrency = useBookCurrency();
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const openRecord = useUIStore(s => s.openRecord);
  const goToPage = useUIStore(s => s.goToPage);

  const invoices = useLedgerStore(s => s.invoices);
  const bills = useLedgerStore(s => s.bills);
  const customers = useLedgerStore(s => s.customers);
  const vendors = useLedgerStore(s => s.vendors);
  const inventory = useLedgerStore(s => s.inventory);
  const truncated = useLedgerStore(s => s.truncatedCollections);

  const { loading } = useLedgerCollections('invoices', 'bills', 'customers', 'vendors', 'inventory');
  const dataHealth = useScreenDataHealth(COLLECTIONS);
  const capped = COLLECTIONS.some(k => isCollectionCapped(truncated, k));
  const complete = dataHealth.ready && !capped;

  const [startDate, setStartDate] = usePageSyncedState(
    pageStartDate || '',
    pageStartDate,
    () => `${workspaceYearMonth().year}-01-01`,
  );
  const [endDate, setEndDate] = usePageSyncedState(pageEndDate || '', pageEndDate, workspaceToday);
  const [kindFilter, setKindFilter] = useState<'all' | 'entity' | 'invoice' | 'bill'>('all');

  const dimensionOrder = useMemo(() => {
    const dims = workspace?.dimensions || [];
    const world = dims.find(d => d.isWorld)?.id;
    const rest = dims.map(d => d.id).filter(id => id !== world);
    return [...(world ? [world] : ['world']), ...rest];
  }, [workspace?.dimensions]);

  const validDates = isValidPeriodRange(startDate, endDate);

  const allEntries = useMemo(() => {
    if (!validDates) return [];
    return evaluateWorkspaceRuleOutcomes({
      profiles: workspace?.taxProfiles,
      dimensionOrder,
      bookCurrency,
      invoices: filterWorkspaceRows(invoices, workspaceId) as unknown as OutcomeInvoiceInput[],
      bills: filterWorkspaceRows(bills, workspaceId) as unknown as OutcomeBillInput[],
      customers: filterWorkspaceRows(customers, workspaceId) as unknown as OutcomePartyInput[],
      vendors: filterWorkspaceRows(vendors, workspaceId) as unknown as OutcomePartyInput[],
      items: filterWorkspaceRows(inventory, workspaceId) as unknown as OutcomeItemInput[],
      startDate,
      endDate,
    });
  }, [validDates, workspace?.taxProfiles, dimensionOrder, bookCurrency, invoices, bills, customers, vendors, inventory, workspaceId, startDate, endDate]);

  const entries = useMemo(
    () => (kindFilter === 'all' ? allEntries : allEntries.filter(e => e.kind === kindFilter)),
    [allEntries, kindFilter],
  );

  const [selectedId, setSelectedId] = useState('');
  const selected = entries.find(e => e.id === selectedId) ?? entries[0] ?? null;
  // R-5: a year has thousands of entries (2,305 on the sample year); the table draws a page at a time, the chosen
  // entry always. The counts above and the CSV still use every entry.
  const paged = usePagedRows(entries, [startDate, endDate, kindFilter].join('|'), e => e.id === selectedId);

  const kindLabel = (kind: OutcomeViewerEntry['kind']) => {
    if (kind === 'entity') return reportText('r.rov.kind.entity', 'Entity profile');
    if (kind === 'invoice') return reportText('r.rov.kind.invoice', 'Invoice');
    return reportText('r.rov.kind.bill', 'Bill');
  };

  const bucketLabel = (bucket: DecisionBucket) => {
    if (bucket === 'applied') return reportText('r.rov.bucket.applied', 'Applied');
    if (bucket === 'displaced') return reportText('r.rov.bucket.displaced', 'Displaced');
    if (bucket === 'blocked') return reportText('r.rov.bucket.blocked', 'Blocked');
    return reportText('r.rov.bucket.undecided', 'Undecided');
  };

  const exportCsv = () => {
    const capability = taxCapabilityCsvValue('rule-outcomes');
    const csvRows: Array<Array<string | number>> = [];
    for (const entry of entries) {
      if (entry.items.length === 0) {
        csvRows.push([entry.kind, entry.label, entry.date, 'none', '', '', '', '', '', '', '', capability]);
      } else {
        for (const item of entry.items) {
          csvRows.push([
            entry.kind,
            entry.label,
            entry.date,
            item.bucket,
            item.rule.id,
            item.rule.name,
            item.rule.scope,
            item.effectSummary,
            item.reason,
            item.rule.source.authority,
            item.rule.source.url,
            capability,
          ]);
        }
      }
    }
    downloadCsv(
      `rule-outcomes-${startDate}-${endDate}.csv`,
      [
        'Entry Kind', 'Entry', 'Date', 'Outcome', 'Rule ID', 'Rule Name',
        'Scope', 'Effect', 'Reason / Missing / Replaced By', 'Authority', 'Official URL', 'Capability',
      ],
      csvRows,
    );
  };

  const composedFactsList = useMemo(() => {
    if (!selected) return [];
    return Object.values(selected.composed.facts).filter((f): f is NonNullable<typeof f> => Boolean(f));
  }, [selected]);

  const kindSelect = (
    <label className="text-xs font-semibold text-[var(--muted)] flex flex-col gap-1">
      <span>{reportText('r.rov.filter-kind', 'Entry type')}</span>
      <select
        aria-label={reportText('r.rov.filter-kind', 'Entry type')}
        value={kindFilter}
        onChange={e => setKindFilter(e.target.value as typeof kindFilter)}
        className="min-h-11 rounded border border-[var(--line)] bg-[var(--panel)] px-3 text-sm text-[var(--text)]"
      >
        <option value="all">{reportText('r.all', 'All')}</option>
        <option value="entity">{reportText('r.rov.kind.entity', 'Entity profile')}</option>
        <option value="invoice">{reportText('r.rov.kind.invoice', 'Invoice')}</option>
        <option value="bill">{reportText('r.rov.kind.bill', 'Bill')}</option>
      </select>
    </label>
  );

  return (
    <TaxReportFrame
      sheetId="rule-outcomes-sheet"
      headingId="rule-outcomes-heading"
      embedded={embedded}
      icon={<Scale aria-hidden="true" size={18} className="text-[var(--brass)]" />}
      title={reportText('r.rov.title', 'Rule outcome viewer')}
      subtitle={reportText(
        'r.rov.subtitle',
        'Which tax rules applied, were displaced by an override or exclusion, were blocked awaiting verified facts, or stayed undecided on each entity profile, invoice, and bill — with official sources.',
      )}
      screenId="rule-outcomes"
      profiles={workspace?.taxProfiles}
      failedKeys={dataHealth.failedKeys}
      failureMessage={dataHealth.message}
      onRetry={dataHealth.retry}
      capped={capped}
      cappedMessage={reportText(
        'r.rov.capped',
        'Only part of the document history is loaded in the browser; rule outcomes cover loaded entries only and CSV export is disabled.',
      )}
      startDate={startDate}
      endDate={endDate}
      onStartDateChange={setStartDate}
      onEndDateChange={setEndDate}
      validDates={validDates}
      canExportCsv={entries.length > 0 && complete}
      canPrint={entries.length > 0}
      onExportCsv={exportCsv}
      extraControls={kindSelect}
    >
      {loading && !dataHealth.ready ? (
        <LoadingState what={reportText('r.rov.loading', 'documents, contacts, and items for rule evaluation')} />
      ) : (
        <>
          <ReportSchedule<OutcomeViewerEntry>
            caption={reportText('r.rov.caption', 'Rule evaluation summary per entry')}
            rows={paged.visible}
            rowKey={e => e.id}
            empty={
              <ReportEmptyState
                title={reportText('r.rov.empty.title', 'No entries to evaluate in this period')}
                description={reportText(
                  'r.rov.empty.desc',
                  'Configure your tax profile in Settings → Tax profiles or record an invoice or bill in the selected period.',
                )}
                actionLabel={reportText('r.cap.open-tax-profiles', 'Open Tax profiles')}
                onAction={() => goToPage({ tab: 'settings', sub: 'tax-profiles' })}
              />
            }
            columns={[
              {
                header: reportText('r.rov.col.entry', 'Entry'),
                cell: e => (
                  <button
                    type="button"
                    onClick={() => setSelectedId(e.id)}
                    className={`text-start font-semibold underline-offset-2 hover:underline ${
                      selected?.id === e.id ? 'text-[var(--brass)]' : 'text-[var(--text)]'
                    }`}
                  >
                    {e.label}
                  </button>
                ),
              },
              {
                header: reportText('r.trr.col.kind', 'Kind'),
                cell: e => kindLabel(e.kind),
              },
              {
                header: reportText('r.rov.col.date', 'Date'),
                cell: e => reportDates.dateText(e.date),
              },
              {
                header: reportText('r.rov.bucket.applied', 'Applied'),
                align: 'right',
                cell: e => e.appliedCount,
              },
              {
                header: reportText('r.rov.bucket.displaced', 'Displaced'),
                align: 'right',
                cell: e => e.displacedCount,
              },
              {
                header: reportText('r.rov.bucket.blocked', 'Blocked'),
                align: 'right',
                cell: e => e.blockedCount,
              },
              {
                header: reportText('r.rov.bucket.undecided', 'Undecided'),
                align: 'right',
                cell: e => e.undecidedCount,
              },
            ]}
          />
          <ShowMoreRows
            shown={paged.visible.length}
            total={paged.total}
            noun="entries"
            onMore={paged.more}
            onAll={paged.all}
            labels={{
              more: fill(reportText('r.rov.show-more', 'Show more entries ({shown} of {total})'), { shown: paged.visible.length, total: paged.total }),
              all: fill(reportText('r.rov.show-all', 'Show all {total} entries'), { total: paged.total }),
            }}
          />

          {selected && (
            <div className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-0.5">
                  <h3 className="text-sm font-black text-[var(--text)]">
                    {selected.label} ({kindLabel(selected.kind)} · {reportDates.dateText(selected.date)})
                  </h3>
                  <p className="text-xs text-[var(--muted)]">
                    {fill(
                      reportText(
                        'r.rov.detail-counts',
                        '{applied} applied · {displaced} displaced · {blocked} blocked · {undecided} undecided',
                      ),
                      {
                        applied: selected.appliedCount,
                        displaced: selected.displacedCount,
                        blocked: selected.blockedCount,
                        undecided: selected.undecidedCount,
                      },
                    )}
                  </p>
                </div>
                {selected.recordId && (selected.kind === 'invoice' || selected.kind === 'bill') && (
                  <button
                    type="button"
                    data-print-hide
                    onClick={() => openRecord({ type: selected.kind === 'invoice' ? 'invoice' : 'bill', id: selected.recordId! })}
                    className="min-h-11 rounded-xl border border-[var(--line)] px-3 text-xs font-bold"
                  >
                    {reportText('r.rov.open-record', 'Open source document')}
                  </button>
                )}
              </div>

              {selected.composed.conflicts.length > 0 && (
                <div role="status" className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-[var(--text)]">
                  {fill(
                    reportText(
                      'r.rov.conflicts',
                      'Conflicting facts across labels on: {attrs}. Rules reading those attributes stay undecided until resolved.',
                    ),
                    { attrs: selected.composed.conflicts.map(c => c.attribute).join(', ') },
                  )}
                </div>
              )}

              {composedFactsList.length > 0 && (
                <ReportSchedule<typeof composedFactsList[number]>
                  caption={reportText('r.rov.facts-caption', 'Composed facts for this entry')}
                  rows={composedFactsList}
                  rowKey={f => f.attribute}
                  columns={[
                    {
                      header: reportText('r.rov.col.fact', 'Fact attribute'),
                      cell: f => <code>{f.attribute}</code>,
                    },
                    {
                      header: reportText('r.rov.col.values', 'Value(s)'),
                      cell: f => f.values.join(', '),
                    },
                    {
                      header: reportText('r.rov.col.source-from', 'From'),
                      cell: f => f.from.join(', '),
                    },
                    {
                      header: reportText('r.rov.col.verified', 'Evidence'),
                      cell: f => (f.verified
                        ? reportText('r.rov.evidence.verified', 'Verified')
                        : reportText('r.rov.evidence.declared', 'Declared only')),
                    },
                  ]}
                />
              )}

              <ReportSchedule<OutcomeRuleItem>
                caption={reportText('r.rov.rules-caption', 'Matched, displaced, blocked, and undecided rules with official sources')}
                rows={selected.items}
                rowKey={i => i.key}
                empty={
                  <ReportEmptyState
                    title={reportText('r.rov.no-rules.title', 'No rules triggered on these facts')}
                    description={reportText(
                      'r.rov.no-rules.desc',
                      'Add place, category, or registration facts in Settings → Tax profiles or on the document to see matching rules.',
                    )}
                  />
                }
                columns={[
                  {
                    header: reportText('r.rov.col.outcome', 'Outcome'),
                    cell: i => <span className="font-bold">{bucketLabel(i.bucket)}</span>,
                  },
                  {
                    header: reportText('r.rov.col.rule', 'Rule'),
                    cell: i => (
                      <div>
                        <div className="font-semibold text-[var(--text)]">{i.rule.name}</div>
                        <div className="text-xs text-[var(--muted)]"><code>{i.rule.id}</code> · {i.rule.scope}</div>
                      </div>
                    ),
                  },
                  {
                    header: reportText('r.rov.col.effect', 'Effect'),
                    cell: i => i.effectSummary,
                  },
                  {
                    header: reportText('r.rov.col.reason', 'Why / blocker / replaced by'),
                    cell: i => i.reason || '—',
                  },
                  {
                    header: reportText('r.rov.col.authority', 'Official source'),
                    cell: i => (
                      <a
                        href={i.rule.source.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--brass)] hover:underline"
                      >
                        <span>{i.rule.source.authority}</span>
                        <ExternalLink aria-hidden="true" size={12} />
                      </a>
                    ),
                  },
                ]}
              />
            </div>
          )}
        </>
      )}
    </TaxReportFrame>
  );
}
