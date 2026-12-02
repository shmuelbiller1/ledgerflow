import React, { useMemo, useState } from 'react';
import { Download, ExternalLink, Printer, Scale } from 'lucide-react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { usePageSyncedState } from '../../hooks/usePageSyncedState';
import { downloadCsv } from '../../lib/csvExport';
import { isCollectionCapped } from '../../lib/ledgerCollections';
import { printElementById } from '../../lib/printRoot';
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
import { getLocalDateISO, workspaceYearMonth } from '../../lib/utils';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import ReportEmptyState from './ReportEmptyState';
import ReportSchedule from './ReportSchedule';
import TaxCapabilityNotice from './TaxCapabilityNotice';
import { fill, useReportText } from './useReportText';

const COLLECTIONS = ['invoices', 'bills', 'customers', 'vendors', 'inventory'] as const;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const inWorkspace = <T extends { workspaceId?: string }>(rows: T[] | undefined, workspaceId?: string | null) =>
  (rows || []).filter(r => !workspaceId || !r.workspaceId || r.workspaceId === workspaceId);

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
  const Heading = embedded ? 'h2' : 'h1';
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

  useLedgerCollections(...COLLECTIONS);
  const dataHealth = useScreenDataHealth(COLLECTIONS);
  const capped = COLLECTIONS.some(k => isCollectionCapped(truncated, k));
  const complete = dataHealth.ready && !capped;

  const [startDate, setStartDate] = usePageSyncedState(
    pageStartDate || '',
    pageStartDate,
    () => `${workspaceYearMonth().year}-01-01`,
  );
  const [endDate, setEndDate] = usePageSyncedState(pageEndDate || '', pageEndDate, getLocalDateISO);
  const [kindFilter, setKindFilter] = useState<'all' | 'entity' | 'invoice' | 'bill'>('all');

  const dimensionOrder = useMemo(() => {
    const dims = workspace?.dimensions || [];
    const world = dims.find(d => d.isWorld)?.id;
    const rest = dims.map(d => d.id).filter(id => id !== world);
    return [...(world ? [world] : ['world']), ...rest];
  }, [workspace?.dimensions]);

  const validDates = DATE_RE.test(startDate) && DATE_RE.test(endDate) && startDate <= endDate;

  const allEntries = useMemo(() => {
    if (!validDates) return [];
    return evaluateWorkspaceRuleOutcomes({
      profiles: workspace?.taxProfiles,
      dimensionOrder,
      invoices: inWorkspace(invoices, workspaceId) as unknown as OutcomeInvoiceInput[],
      bills: inWorkspace(bills, workspaceId) as unknown as OutcomeBillInput[],
      customers: inWorkspace(customers, workspaceId) as unknown as OutcomePartyInput[],
      vendors: inWorkspace(vendors, workspaceId) as unknown as OutcomePartyInput[],
      items: inWorkspace(inventory, workspaceId) as unknown as OutcomeItemInput[],
      startDate,
      endDate,
    });
  }, [validDates, workspace?.taxProfiles, dimensionOrder, invoices, bills, customers, vendors, inventory, workspaceId, startDate, endDate]);

  const entries = useMemo(
    () => (kindFilter === 'all' ? allEntries : allEntries.filter(e => e.kind === kindFilter)),
    [allEntries, kindFilter],
  );

  const [selectedId, setSelectedId] = useState('');
  const selected = entries.find(e => e.id === selectedId) ?? entries[0] ?? null;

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

  return (
    <section
      id="rule-outcomes-sheet"
      data-print-root
      className="space-y-5"
      aria-labelledby="rule-outcomes-heading"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <Heading id="rule-outcomes-heading" className="text-lg font-black text-[var(--text)] flex items-center gap-2">
            <Scale aria-hidden="true" size={18} className="text-[var(--brass)]" />
            {reportText('r.rov.title', 'Rule outcome viewer')}
          </Heading>
          <p className="text-xs text-[var(--muted)] max-w-3xl">
            {reportText(
              'r.rov.subtitle',
              'Which tax rules applied, were displaced by an override or exclusion, were blocked awaiting verified facts, or stayed undecided on each entity profile, invoice, and bill — with official sources.',
            )}
          </p>
        </div>
        <div className="flex flex-wrap gap-2" data-print-hide>
          <button
            type="button"
            onClick={exportCsv}
            disabled={entries.length === 0 || !complete}
            className="min-h-11 rounded-xl border border-[var(--line)] px-4 text-xs font-bold flex items-center gap-2 disabled:opacity-50"
          >
            <Download aria-hidden="true" size={14} />
            {reportText('action.exportCsv', 'Export CSV')}
          </button>
          <button
            type="button"
            onClick={() => printElementById('rule-outcomes-sheet')}
            disabled={entries.length === 0}
            className="min-h-11 rounded-xl border border-[var(--line)] px-4 text-xs font-bold flex items-center gap-2 disabled:opacity-50"
          >
            <Printer aria-hidden="true" size={14} />
            {reportText('r.trr.print', 'Print')}
          </button>
        </div>
      </div>

      <TaxCapabilityNotice screenId="rule-outcomes" profiles={workspace?.taxProfiles} />

      <ScreenDataNotice failedKeys={dataHealth.failedKeys} message={dataHealth.message} onRetry={dataHealth.retry} />

      {capped && (
        <div role="status" className="rounded-xl border border-amber-500/30 bg-amber-500/5 px-4 py-3 text-xs text-[var(--muted)]">
          {reportText(
            'r.rov.capped',
            'Only part of the document history is loaded in the browser; rule outcomes cover loaded entries only and CSV export is disabled.',
          )}
        </div>
      )}

      <div className="flex flex-wrap items-end gap-3" data-print-hide>
        <label className="text-xs font-semibold text-[var(--muted)] flex flex-col gap-1">
          <span>{reportText('r.trr.period-from', 'From')}</span>
          <input
            type="date"
            aria-label={reportText('r.reporting-period-start-date', 'Reporting period start date')}
            value={startDate}
            onChange={e => setStartDate(e.target.value)}
            className="min-h-11 rounded border border-[var(--line)] bg-[var(--panel)] px-3 text-sm text-[var(--text)]"
          />
        </label>
        <label className="text-xs font-semibold text-[var(--muted)] flex flex-col gap-1">
          <span>{reportText('r.trr.period-to', 'To')}</span>
          <input
            type="date"
            aria-label={reportText('r.reporting-period-end-date', 'Reporting period end date')}
            value={endDate}
            onChange={e => setEndDate(e.target.value)}
            className="min-h-11 rounded border border-[var(--line)] bg-[var(--panel)] px-3 text-sm text-[var(--text)]"
          />
        </label>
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
      </div>

      {!validDates ? (
        <ReportEmptyState
          title={reportText('r.trr.invalid-dates', 'Choose a valid start and end date')}
          description={reportText('r.trr.invalid-dates-help', 'The start date must be on or before the end date.')}
        />
      ) : (
        <ReportSchedule<OutcomeViewerEntry>
          caption={reportText('r.rov.caption', 'Rule evaluation summary per entry')}
          rows={entries}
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
              cell: e => e.date,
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
      )}

      {selected && (
        <div className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-0.5">
              <h3 className="text-sm font-black text-[var(--text)]">
                {selected.label} ({kindLabel(selected.kind)} · {selected.date})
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
                  header: reportText('r.rov.col.from', 'Source'),
                  cell: f => f.from.join(', '),
                },
                {
                  header: reportText('r.rov.col.evidence', 'Evidence'),
                  cell: f => (f.verified
                    ? reportText('r.rov.verified', 'Verified')
                    : reportText('r.rov.declared', 'Declared only')),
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
                cell: i => <span className="font-semibold">{bucketLabel(i.bucket)}</span>,
              },
              {
                header: reportText('r.rov.col.rule', 'Rule'),
                cell: i => (
                  <div>
                    <div className="font-semibold">{i.rule.name}</div>
                    <div className="text-xs text-[var(--muted)]"><code>{i.rule.id}</code></div>
                  </div>
                ),
              },
              {
                header: reportText('r.rov.col.effect', 'Effect'),
                cell: i => i.effectSummary,
              },
              {
                header: reportText('r.rov.col.why', 'Why / blocker / override'),
                cell: i => <span className="text-xs">{i.reason || '—'}</span>,
              },
              {
                header: reportText('r.rov.col.authority', 'Official source'),
                cell: i => (
                  <a
                    href={i.rule.source.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--brass)] underline-offset-2 hover:underline"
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
    </section>
  );
}
