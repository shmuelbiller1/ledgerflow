import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useKeptState } from '../../hooks/useKeptState';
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
  type OutcomeLineTrail,
  type OutcomeViewerEntry,
  type FactAttribute,
} from '../../lib/rules/outcomeViewer';
import type { Condition } from '../../lib/rules/rules';
import { readRuleTrailFocus } from '../../lib/rules/ruleTrailFocus';
import { taxCapabilityCsvValue } from '../../lib/tax/capability';
import { workspaceYearMonth, workspaceToday } from '../../lib/utils';
import { LoadingState } from '../ui/LoadingState';
import { ShowMoreRows } from '../common/ShowMoreRows';
import { usePagedRows } from '../../hooks/usePagedRows';
import ReportEmptyState from './ReportEmptyState';
import ReportSchedule from './ReportSchedule';
import { filterWorkspaceRows, isValidPeriodRange } from '../../lib/reportFrameHelpers';
import TaxReportFrame from './TaxReportFrame';
import { useReportDates } from './useReportDates';
import { fill, useReportText } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';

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
  const t = useArea(reportingWords);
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
  const [kindFilter, setKindFilter] = useKeptState<'all' | 'entity' | 'invoice' | 'bill'>('report.rule-outcome-viewer.kindFilter', 'all');

  const dimensionOrder = useMemo(() => {
    const dims = workspace?.dimensions || [];
    const world = dims.find(d => d.isWorld)?.id;
    const rest = dims.map(d => d.id).filter(id => id !== world);
    return [...(world ? [world] : ['world']), ...rest];
  }, [workspace?.dimensions]);

  const validDates = isValidPeriodRange(startDate, endDate);

  // A document link can focus an uncounted draft, which should stay out of normal date summaries.
  const [focusId, setFocusId] = useState(() => (typeof window === 'undefined' ? '' : readRuleTrailFocus(window.location.search)));
  const [selectedId, setSelectedId] = useState(focusId);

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
      focusDocumentId: focusId,
    });
  }, [validDates, workspace?.taxProfiles, dimensionOrder, bookCurrency, invoices, bills, customers, vendors, inventory, workspaceId, startDate, endDate, focusId]);

  const entries = useMemo(
    () => (kindFilter === 'all' ? allEntries : allEntries.filter(e => e.kind === kindFilter)),
    [allEntries, kindFilter],
  );

  // #1319 line 92: a link from an invoice or a bill opens the viewer on that document (`?focus=invoice:<id>`)
  useEffect(() => {
    const follow = () => {
      const next = readRuleTrailFocus(window.location.search);
      setFocusId(next);
      if (next) { setSelectedId(next); setKindFilter('all'); }
    };
    window.addEventListener('ledgerflow:report-link', follow);
    window.addEventListener('popstate', follow);
    return () => {
      window.removeEventListener('ledgerflow:report-link', follow);
      window.removeEventListener('popstate', follow);
    };
  }, [setKindFilter]);
  const choose = useCallback((id: string) => {
    setSelectedId(id);
    // the address names the entry on screen, so a copied link reopens this one and not the one first linked
    if (typeof window === 'undefined' || !readRuleTrailFocus(window.location.search)) return;
    const url = new URL(window.location.href);
    url.searchParams.set('focus', id);
    window.history.replaceState(window.history.state, '', url.toString());
    setFocusId(id);
  }, []);
  const focusMissing = Boolean(focusId) && selectedId === focusId && !entries.some(e => e.id === focusId);
  // a linked document that is not here is said so; another document is never shown in its place
  const selected = focusMissing ? null : entries.find(e => e.id === selectedId) ?? entries[0] ?? null;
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
        className="input-field min-h-11 rounded border border-[var(--line)] bg-[var(--panel)] px-3 text-sm text-[var(--text)]"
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
      icon={<Scale aria-hidden="true" size={18} className="text-[var(--brass-text)]" />}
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
                    onClick={() => choose(e.id)}
                    className={`text-start font-semibold underline-offset-2 hover:underline ${
                      selected?.id === e.id ? 'text-[var(--brass-text)]' : 'text-[var(--text)]'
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
            noun={t('journalSheetReportView.entries')}
            onMore={paged.more}
            onAll={paged.all}
            labels={{
              more: fill(reportText('r.rov.show-more', 'Show more entries ({shown} of {total})'), { shown: paged.visible.length, total: paged.total }),
              all: fill(reportText('r.rov.show-all', 'Show all {total} entries'), { total: paged.total }),
            }}
          />

          {focusMissing && dataHealth.ready && (
            <p role="status" className="rounded-xl border border-[var(--warn-line)]/35 bg-[var(--warn)]/10 px-4 py-3 text-xs text-[var(--text)]">
              {reportText('r.rov.focus-missing', 'The document from the link is not among the entries for these dates, or it is not loaded.')}
            </p>
          )}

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

              {selected.kind !== 'entity' && (
                <p className="text-xs text-[var(--muted)]">
                  {reportText('r.rov.not-set-by-rules', 'The rules are worked out from the facts on the document and its labels. The tax charged on a document is the tax code chosen on it: the rules suggest a rate, they do not set it.')}
                </p>
              )}

              {selected.composed.conflicts.length > 0 && (
                <div role="status" className="rounded-xl border border-[var(--warn-line)]/35 bg-[var(--warn)]/10 px-4 py-3 text-xs text-[var(--text)]">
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

              {selected.lines && selected.lines.length > 0 && (
                <ReportSchedule<OutcomeLineTrail>
                  caption={reportText('r.rov.lines-caption', 'By line: the rules found for each line on its own')}
                  rows={selected.lines}
                  rowKey={l => String(l.index)}
                  columns={[
                    {
                      header: reportText('r.rov.col.line', 'Line'),
                      cell: l => <bdi>{l.label
                        ? fill(reportText('r.rov.line-name-desc', 'Line {n}: {desc}'), { n: l.index + 1, desc: l.label })
                        : fill(reportText('r.rov.line-name', 'Line {n}'), { n: l.index + 1 })}</bdi>,
                    },
                    {
                      header: reportText('r.rov.col.line-applied', 'Applied'),
                      cell: l => <LineRules items={l.items.filter(i => i.bucket === 'applied')} names={[...l.items, ...selected.items]} />,
                    },
                    {
                      header: reportText('r.rov.col.line-displaced', 'Replaced or switched off'),
                      cell: l => <LineRules items={l.items.filter(i => i.bucket === 'displaced')} names={[...l.items, ...selected.items]} why />,
                    },
                    {
                      header: reportText('r.rov.col.line-open', 'Blocked or undecided'),
                      cell: l => <LineRules items={l.items.filter(i => i.bucket === 'blocked' || i.bucket === 'undecided')} names={[...l.items, ...selected.items]} why />,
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
                    cell: i => <RuleWhy item={i} items={selected.items} />,
                  },
                  {
                    header: reportText('r.rov.col.authority', 'Official source'),
                    cell: i => (
                      <a
                        href={i.rule.source.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--brass-text)] hover:underline"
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

/** The reader's name for a fact attribute (literal keys, so every one is in the translation table). */
function useAttributeName(): (attribute: FactAttribute) => string {
  const reportText = useReportText();
  return useMemo(() => {
    const names: Record<FactAttribute, string> = {
      legalForm: reportText('r.rov.attr.legalForm', 'Legal form'),
      taxTreatment: reportText('r.rov.attr.taxTreatment', 'Tax treatment'),
      exemptStatus: reportText('r.rov.attr.exemptStatus', 'Exempt status'),
      country: reportText('r.rov.attr.country', 'Country'),
      state: reportText('r.rov.attr.state', 'State or region'),
      county: reportText('r.rov.attr.county', 'County'),
      city: reportText('r.rov.attr.city', 'City'),
      district: reportText('r.rov.attr.district', 'District or special area'),
      activity: reportText('r.rov.attr.activity', 'Business activity'),
      productCategory: reportText('r.rov.attr.productCategory', 'Product tax category'),
      accountingMethod: reportText('r.rov.attr.accountingMethod', 'Accounting method'),
      channel: reportText('r.rov.attr.channel', 'Sales channel'),
      paymentType: reportText('r.rov.attr.paymentType', 'Payment type'),
      payeeResidence: reportText('r.rov.attr.payeeResidence', 'Payee residence'),
      buyerCountry: reportText('r.rov.attr.buyerCountry', 'Buyer country'),
      buyerVatStatus: reportText('r.rov.attr.buyerVatStatus', 'Buyer VAT number'),
      supplyKind: reportText('r.rov.attr.supplyKind', 'Goods or services'),
      taxCollectedBySeller: reportText('r.rov.attr.taxCollectedBySeller', 'Tax charged by the seller'),
      schemeCategory: reportText('r.rov.attr.schemeCategory', 'Scheme category'),
      registration: reportText('r.rov.attr.registration', 'Tax registration'),
    };
    return (attribute: FactAttribute) => names[attribute] ?? attribute;
  }, [reportText]);
}

/** One condition in words: the attribute named for a reader, the values as recorded (codes such as US or TX). */
function useConditionText(): (condition: Condition) => string {
  const reportText = useReportText();
  const name = useAttributeName();
  return useCallback((c: Condition) => {
    const attr = name(c.attribute);
    const values = (c.values || []).join(reportText('r.rov.op.or', ' or '));
    switch (c.op) {
      case 'in': return fill(reportText('r.rov.op.in', '{attr} is {values}'), { attr, values });
      case 'notIn': return fill(reportText('r.rov.op.notIn', '{attr} is not {values}'), { attr, values });
      case 'exists': return fill(reportText('r.rov.op.exists', '{attr} is stated'), { attr });
      case 'missing': return fill(reportText('r.rov.op.missing', '{attr} is not stated'), { attr });
    }
  }, [name, reportText]);
}

/**
 * #1319 line 92: why a rule is where it is, structured. Applied: each condition that held. Blocked: the facts to
 * verify. Displaced: the rule that replaced or switched it off, by name. Undecided: the facts in conflict, or the
 * loop of overrides. Nothing here is decided by the screen: it reads what `evaluateRules` returned.
 */
export function RuleWhy({ item, items }: { item: OutcomeRuleItem; items: OutcomeRuleItem[] }) {
  const reportText = useReportText();
  const name = useAttributeName();
  const condition = useConditionText();
  const ruleName = (id: string) => items.find(i => i.rule.id === id)?.rule.name || id;
  const facts = (list: FactAttribute[] | undefined) => (list || []).map(name).join(', ');
  if (item.bucket === 'applied') {
    if (!item.because || item.because.length === 0) return <span>{reportText('r.rov.why.always', 'Applies on every entry in its dates (no conditions).')}</span>;
    return (
      <div>
        <span className="font-semibold">{reportText('r.rov.why.applied', 'Applied because:')}</span>
        <ul className="list-disc ps-4">{item.because.map(c => <li key={`${c.attribute}:${c.op}:${(c.values || []).join('|')}`}><bdi>{condition(c)}</bdi></li>)}</ul>
      </div>
    );
  }
  if (item.bucket === 'blocked') {
    return <span>{fill(reportText('r.rov.why.blocked', 'Its conditions hold, but these must be verified, not only declared, before it applies: {facts}.'), { facts: facts(item.missing) })}</span>;
  }
  if (item.bucket === 'displaced') {
    // every rule that displaced it (one per line can differ), each named; an exclusion switches off, an override replaces
    const by = item.replacedBy ?? (item.reason ? [item.reason] : []);
    const excludes = (id: string) => items.find(i => i.rule.id === id)?.rule.combine === 'exclude';
    const switchedOff = by.filter(excludes);
    const replaced = by.filter(id => !excludes(id));
    return (
      <span>
        {replaced.length > 0 && fill(reportText('r.rov.why.replaced', 'Replaced by {rule}.'), { rule: replaced.map(ruleName).join(', ') })}
        {replaced.length > 0 && switchedOff.length > 0 && ' '}
        {switchedOff.length > 0 && fill(reportText('r.rov.why.switched-off', 'Switched off by {rule}.'), { rule: switchedOff.map(ruleName).join(', ') })}
      </span>
    );
  }
  if (item.conflicting && item.conflicting.length > 0) {
    return <span>{fill(reportText('r.rov.why.conflict', 'The facts disagree on {facts}, so nothing is decided until a person resolves it.'), { facts: facts(item.conflicting) })}</span>;
  }
  return <span>{fill(reportText('r.rov.why.cycle', 'It overrides and is overridden in a loop with {rules}, so a person must decide.'), { rules: (item.cycle || []).map(ruleName).join(', ') })}</span>;
}

/**
 * A line's rules in a cell: each rule's name and effect, why it did not apply when it did not (this line's own
 * reason, so two lines with different overrides read differently), and its official source. Or "None".
 */
function LineRules({ items, names, why = false }: { items: OutcomeRuleItem[]; names: OutcomeRuleItem[]; why?: boolean }) {
  const reportText = useReportText();
  if (items.length === 0) return <span className="text-[var(--muted)]">{reportText('r.rov.line-none', 'None')}</span>;
  return (
    <ul className="space-y-1.5">
      {items.map(i => (
        <li key={i.key}>
          <span className="font-semibold">{i.rule.name}</span> · {i.effectSummary}
          {why && <div><RuleWhy item={i} items={names} /></div>}
          <a href={i.rule.source.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--brass-text)] hover:underline">
            <span>{i.rule.source.authority}</span>
            <ExternalLink aria-hidden="true" size={12} />
          </a>
        </li>
      ))}
    </ul>
  );
}
