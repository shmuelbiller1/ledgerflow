/**
 * A-49 / A-175, A-35, A-18: Customer quotes, one-page proposals and recurring estimate schedules.
 * - Lists open, signed and expired estimates and proposals per customer (customerOpenQuotes,
 *   acceptQuoteProblem) with the Y-20 signing link (/e/<signToken>) used on the customer portal.
 * - Builds and previews a one-page proposal with cover letter, sections and optional items
 *   (proposalFromEstimate, proposalTotals, proposalProblem, proposalText).
 * - Previews recurring estimate schedules and draft quotes due (recurringEstimateSchedule,
 *   estimateDraftsDue, ESTIMATE_FREQUENCIES).
 */
import { TanStackDataGrid } from '../ui/TanStackDataGrid';
import { useKeptState } from '../../hooks/useKeptState';
import ExpandableSection from '../ui/ExpandableSection';
import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useDataNeedsStore } from '../../stores/useDataNeedsStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useEntityOperations } from '../../hooks/useEntityOperations';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import {
  acceptQuoteProblem,
  customerOpenQuotes,
  type CustomerQuoteItem,
} from '../../lib/customerQuotes';
import {
  proposalFromEstimate,
  proposalProblem,
  proposalText,
  proposalTotals,
  type Proposal,
} from '../../lib/proposals';
import {
  ESTIMATE_FREQUENCIES,
  estimateDraftsDue,
  estimateValidityDays,
  recurringEstimateProblem,
  recurringEstimateSchedule,
} from '../../lib/recurringEstimates';
import { csvMoneyIn, downloadCsv } from '../../lib/csvExport';
import { runCommand } from '../../lib/runCommand';
import { workspaceActionScope } from '../../lib/workspaceActionScope';
import { formatDate, formatCurrency, getLocalDateISO } from '../../lib/utils';
import { EstimateSignLink } from '../sales/EstimateSignLink';
import type { Customer, Estimate, RecurringTransaction } from '../../types';
import { fill, useReportText } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';

/** Code names, paths and URL shapes shown as-is: they are not words to translate (EU-G1). */
const CODE_NAMES = { signLink: '/e/<token>' } as const;

export default function CustomerQuotesReportView() {
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const userId = useAuthStore(s => s.user?.uid);
  return <CustomerQuotesContent key={JSON.stringify([userId, workspaceId])} />;
}

function CustomerQuotesContent() {
  const t = useArea(reportingWords);
  const reportText = useReportText();
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const homeCurrency = (workspace?.currency || openBooksCurrency()).toUpperCase();
  const truncated = useLedgerStore(s => s.truncatedCollections);
  const failed = useDataNeedsStore(s => s.failed);
  const { loading } = useLedgerCollections('estimates', 'customers', 'recurring');

  const estimates = useLedgerStore(s => s.estimates) as Estimate[];
  const customers = useLedgerStore(s => s.customers) as Customer[];
  const recurring = useLedgerStore(s => s.recurring) as Array<RecurringTransaction & { sourceEstimateId?: string }>;

  const [today, setToday] = useState<string>(() => getLocalDateISO());
  const [quoteState, setQuoteState] = useKeptState('report.customer-quotes.quoteState', 'all');
  const [customerFilter, setCustomerFilter] = useState<string>('__all__');
  const [selectedEstId, setSelectedEstId] = useState<string>('');
  const [proposalTitle, setProposalTitle] = useState<string>('');
  const [coverLetter, setCoverLetter] = useState<string>('');
  const [optionalPositions, setOptionalPositions] = useState<Record<number, boolean>>({});
  const [frequency, setFrequency] = useState<RecurringTransaction['frequency']>('monthly');

  const wsCustomers = useMemo(
    () => (customers || []).filter(c => !workspaceId || !c.workspaceId || c.workspaceId === workspaceId),
    [customers, workspaceId],
  );
  const wsEstimates = useMemo(
    () => (estimates || []).filter(e => !workspaceId || !e.workspaceId || e.workspaceId === workspaceId),
    [estimates, workspaceId],
  );
  const selectedEstimate = useMemo(
    () => wsEstimates.find(e => e.id === selectedEstId) || wsEstimates[0],
    [wsEstimates, selectedEstId],
  );

  const activeProposal = useMemo<Proposal | null>(() => {
    if (!selectedEstimate) return null;
    const base = proposalFromEstimate(selectedEstimate);
    const title = proposalTitle.trim() || base.title;
    const sections = base.sections.map(sec => ({
      ...sec,
      items: sec.items.map((item, idx) => ({
        ...item,
        optional: Boolean(optionalPositions[idx]),
      })),
    }));
    return {
      ...base,
      title,
      coverLetter,
      sections,
    };
  }, [selectedEstimate, proposalTitle, coverLetter, optionalPositions]);

  const proposalsMap = useMemo(() => {
    const out: Record<string, Pick<Proposal, 'title'>> = {};
    if (selectedEstimate && activeProposal && proposalTitle.trim()) {
      out[selectedEstimate.id] = { title: activeProposal.title };
    }
    return out;
  }, [selectedEstimate, activeProposal, proposalTitle]);

  const allQuoteRows = useMemo<Array<CustomerQuoteItem & { customerName: string; problem: string | null }>>(() => {
    const customerIds = customerFilter === '__all__'
      ? Array.from(new Set(wsEstimates.map(e => e.customerId).filter(Boolean)))
      : [customerFilter];
    const rows: Array<CustomerQuoteItem & { customerName: string; problem: string | null }> = [];
    for (const cid of customerIds) {
      const customerName = wsCustomers.find(c => c.id === cid)?.name || wsEstimates.find(e => e.customerId === cid)?.customerName || cid;
      for (const row of customerOpenQuotes(wsEstimates, cid, today, proposalsMap)) {
        rows.push({
          ...row,
          customerName,
          problem: acceptQuoteProblem(row, { name: customerName, agree: true }),
        });
      }
    }
    return rows;
  }, [wsEstimates, wsCustomers, customerFilter, today, proposalsMap]);

  const quoteRows = allQuoteRows.filter(row => quoteState === 'all' || row.state === quoteState);

  const propTotals = useMemo(
    () => (activeProposal ? proposalTotals(activeProposal.sections) : null),
    [activeProposal],
  );
  const propProblem = useMemo(
    () => (activeProposal ? proposalProblem(activeProposal) : null),
    [activeProposal],
  );
  const propPageText = useMemo(
    () => (activeProposal ? proposalText(activeProposal, homeCurrency) : ''),
    [activeProposal, homeCurrency],
  );

  const recurringInfo = useMemo(() => {
    if (!selectedEstimate) return null;
    const problem = recurringEstimateProblem({ frequency, customerId: selectedEstimate.customerId, lines: selectedEstimate.lines || [] });
    if (problem) return { problem, nextOccurrence: '', drafts: [], validityDays: 0 };
    const schedule = recurringEstimateSchedule(selectedEstimate, frequency, today);
    const validityDays = estimateValidityDays(selectedEstimate);
    const drafts = estimateDraftsDue(
      [{
        id: selectedEstimate.id,
        isActive: schedule.isActive,
        nextOccurrence: schedule.nextOccurrence,
        frequency: schedule.frequency,
        anchorDay: schedule.anchorDay,
        status: 'active',
      }],
      today,
    );
    return { problem: null, nextOccurrence: schedule.nextOccurrence, drafts, validityDays };
  }, [selectedEstimate, frequency, today]);
  const { addEntity } = useEntityOperations();
  const role = useCurrentRole();
  const canUseSignLink = role === 'owner' || role === 'accountant' || role === 'bookkeeper';
  const canRepeat = canUseSignLink;
  const [repeating, setRepeating] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);
  const csvExportAlive = useRef(false);
  const csvExportScope = useRef<ReturnType<typeof workspaceActionScope> | null>(null);
  useLayoutEffect(() => {
    csvExportAlive.current = true;
    return () => {
      csvExportAlive.current = false;
      csvExportScope.current?.dispose();
      csvExportScope.current = null;
    };
  }, []);
  // CC-04: saves the schedule; the daily job makes a draft estimate (next number) on each date
  // one schedule per estimate: an estimate already repeating is not set up again
  const alreadyRepeating = Boolean(selectedEstimate && (recurring || []).some(r => r.sourceEstimateId === selectedEstimate.id && r.isActive !== false && r.status !== 'completed'));
  // until the full list of schedules is here, absence does not prove there is none
  const schedulesUnknown = loading || Boolean(truncated.recurring || failed.recurring);
  const repeat = (): void => {
    if (!selectedEstimate || repeating || alreadyRepeating || schedulesUnknown || recurringEstimateProblem({ frequency, customerId: selectedEstimate.customerId, lines: selectedEstimate.lines || [] })) return;
    setRepeating(true);
    // the saved schedule starts from the real date; the assessment date only drives the preview
    void addEntity('recurring', recurringEstimateSchedule(selectedEstimate, frequency, getLocalDateISO()), t('customerQuotesReportView.estimateWillRepeat', { number: String(selectedEstimate.number), frequency }))
      .finally(() => setRepeating(false));
  };

  const partial = Boolean(
    truncated.estimates || truncated.customers || failed.estimates || failed.customers,
  );

  const exportCsv = async () => {
    if (loading || partial || exportingCsv) return;
    const actionScope = workspaceActionScope();
    csvExportScope.current = actionScope;
    const stillCurrent = () => csvExportAlive.current && actionScope.isCurrent();
    setExportingCsv(true);
    try {
      const tokens = new Map<string, string>();
      if (canUseSignLink && workspaceId) {
        // Links are returned only to an authorized writer by the server-only signing-link command.
        // Exporting the accept-link column is an explicit request to generate/return those links.
        for (const row of quoteRows) {
          if (!row.canAccept) continue;
          if (!stillCurrent()) return;
          try {
            const body = await runCommand<{ token?: string }>({
              path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/estimates/${encodeURIComponent(row.estimateId)}/sign-link`,
              method: 'POST',
              signal: actionScope.signal,
              timeoutMs: 30_000,
            });
            // An answer that belongs to an earlier user, session, workspace, or component is never
            // retained or downloaded, even if the request ignored its abort signal.
            if (!stillCurrent()) return;
            if (typeof body?.token === 'string' && body.token.trim()) tokens.set(row.estimateId, body.token);
          } catch {
            if (!stillCurrent()) return;
            // The report may assess an estimate as open on a historical date even though the live
            // signing endpoint now rejects it. Preserve that historical CSV row with an empty link.
          }
        }
      }
      // Revalidate synchronously at the download boundary; quoteRows and bearer links are scoped to
      // the identity and component that initiated this export, not merely the workspace ID.
      if (!stillCurrent()) return;
      downloadCsv(
        `customer-quotes-${today}.csv`,
        ['Quote #', 'Kind', 'Title', 'Customer', 'Date', 'Expiry Date', 'Amount', 'Currency', 'State', 'Portal Accept Link'],
        quoteRows.map(r => [
          r.number,
          r.kind,
          r.title,
          r.customerName,
          r.date,
          r.expiryDate || '',
          csvMoneyIn(r.currency || homeCurrency)(r.amountCents),
          (r.currency || homeCurrency).toUpperCase(),
          r.state,
          tokens.has(r.estimateId) ? `/e/${tokens.get(r.estimateId)}` : '',
        ]),
      );
    } catch (err) {
      if (stillCurrent()) toast.error(err instanceof Error ? err.message : t('customerQuotesReportView.customerQuotesCsvCouldNot'));
    } finally {
      actionScope.dispose();
      if (csvExportScope.current === actionScope) csvExportScope.current = null;
      if (csvExportAlive.current) setExportingCsv(false);
    }
  };

  return (
    <section aria-label={reportText('r.customer-quotes-and-proposals', 'Customer quotes and proposals')} className="p-4 space-y-5 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2>{reportText('r.customer-quotes-proposals-recurring-estimates', 'Customer quotes, proposals & recurring estimates')}</h2>
          <p className="text-sm text-[var(--muted)]">
            {reportText('r.open-estimates-and-one-page-proposals-by-custome', 'Open estimates and one-page proposals by customer with their portal signing link (')}<code>{CODE_NAMES.signLink}</code>{reportText('r.optional-proposal-items-and-recurring-estimate-s', '), optional proposal items, and recurring estimate schedules.')}
          </p>
        </div>
        <button
          type="button"
          onClick={() => { void exportCsv(); }}
          disabled={!quoteRows.length || loading || partial || exportingCsv}
          aria-busy={loading || exportingCsv}
          className="min-h-11 px-3 py-1.5 rounded border text-sm disabled:opacity-50"
        >
          {loading ? reportText('r.loading', 'Loading…') : exportingCsv ? reportText('r.preparing-csv', 'Preparing CSV…') : reportText('r.download-csv', 'Download CSV')}
        </button>
      </div>

      {loading && <p role="status" className="text-sm text-[var(--muted)]">{reportText('r.loading-estimates-and-customers', 'Loading estimates and customers…')}</p>}
      {partial && (
        <p role="alert" className="text-sm text-[var(--warn)]">
          {reportText('r.estimates-or-customers-are-only-partly-loaded-qu', 'Estimates or customers are only partly loaded; quotes outside the loaded list are not shown.')}
        </p>
      )}

      <div className="flex flex-wrap items-end gap-3" data-print-hide>
        <label className="flex flex-col gap-1 text-sm">{reportText('r.quote-state', 'Quote state')}
          <select aria-label={reportText('r.quote-state', 'Quote state')} value={quoteState} onChange={event => setQuoteState(event.target.value)}
            className="input-field min-h-11 border rounded px-3 bg-[var(--panel)] text-[var(--text)]">
            <option value="all">{reportText('r.all-states', 'All states')}</option><option value="open">{reportText('r.open', 'Open')}</option><option value="expired">{reportText('r.expired', 'Expired')}</option><option value="signed">{reportText('r.signed', 'Signed')}</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {reportText('r.customer', 'Customer')}
          <select
            aria-label={reportText('r.filter-by-customer', 'Filter by customer')}
            value={customerFilter}
            onChange={e => setCustomerFilter(e.target.value)}
            className="input-field min-h-11 border rounded px-3 bg-[var(--panel)] text-[var(--text)]"
          >
            <option value="__all__">{reportText('r.all-customers', 'All customers')}</option>
            {wsCustomers.map(c => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1 text-sm">
          {reportText('r.assessment-date', 'Assessment date')}
          <input
            aria-label={reportText('r.assessment-date', 'Assessment date')}
            type="date"
            value={today}
            onChange={e => setToday(e.target.value)}
            className="input-field min-h-11 border rounded px-3 bg-[var(--panel)] text-[var(--text)]"
          />
        </label>
      </div>

      {quoteRows.length === 0 && !loading ? (
        <p className="text-sm text-[var(--muted)]">{reportText('r.no-open-or-signed-customer-quotes-match-the-sele', 'No open or signed customer quotes match the selected filter.')}</p>
      ) : (
          <TanStackDataGrid
            loading={loading}
            data={quoteRows.map((r) => {
              const cur = (r.currency || homeCurrency).toUpperCase();
              return { r, cur };
            })}
            getRowId={({ r }) => r.estimateId}
            caption={reportText('r.customer-quotes-and-proposals-as-of', 'Customer quotes and proposals as of') + ' ' + today}
            columnScope="customer-quotes-report"
            columnLabel={reportText('r.customer-quotes-and-proposals-as-of', 'Customer quotes and proposals as of') + ' ' + today}
            rowHeaderColumn="quote"
            hidePaginationOnSinglePage
            enableGlobalFilter={false}
            columns={[
              {
                id: 'quote', header: reportText('r.quote', 'Quote #'), accessorFn: ({ r }) => r.number,
                cell: ({ row: { original: { r } } }) => <div className="font-mono">{r.number}</div>,
              },
              {
                id: 'kind', header: reportText('r.kind', 'Kind'), accessorFn: ({ r }) => r.kind,
                cell: ({ row: { original: { r } } }) => r.kind,
              },
              {
                id: 'title', header: reportText('r.title', 'Title'), accessorFn: ({ r }) => r.title,
                cell: ({ row: { original: { r } } }) => <bdi>{r.title}</bdi>,
              },
              {
                id: 'customer', header: reportText('r.customer', 'Customer'), accessorFn: ({ r }) => r.customerName,
                cell: ({ row: { original: { r } } }) => <bdi>{r.customerName}</bdi>,
              },
              {
                id: 'date', header: reportText('r.date-2', 'Date'), accessorFn: ({ r }) => r.date,
                cell: ({ row: { original: { r } } }) => <div className="tabular-nums">{formatDate(r.date)}</div>,
              },
              {
                id: 'expiry', header: reportText('r.valid-until-2', 'Valid Until'), accessorFn: ({ r }) => r.expiryDate,
                cell: ({ row: { original: { r } } }) => <div className="tabular-nums">{formatDate(r.expiryDate) || '—'}</div>,
              },
              {
                id: 'amount', header: reportText('r.amount', 'Amount'), accessorFn: ({ r }) => r.amountCents,
                cell: ({ row: { original: { r, cur } } }) => <div className="text-right tabular-nums">{formatCurrency(r.amountCents, cur)}</div>,
              },
              {
                id: 'state', header: reportText('r.state', 'State'), accessorFn: ({ r }) => r.state,
                cell: ({ row: { original: { r } } }) => r.state,
              },
              {
                id: 'link',
                header: reportText('r.portal-accept-link', 'Portal Accept Link'),
                cell: ({ row: { original: { r } } }) =>
                  r.canAccept && canUseSignLink && workspaceId ? (
                    <EstimateSignLink workspaceId={workspaceId} estimate={{ id: r.estimateId, number: r.number }} />
                  ) : r.canAccept ? (
                    <span className="text-[var(--muted)]">{reportText('r.sign-link-writer-required', 'Only an owner, accountant or bookkeeper can create a signing link.')}</span>
                  ) : (
                    <span className="text-[var(--muted)]">{r.problem || reportText('r.send-estimate-to-generate-signing-link', 'Send estimate to generate signing link')}</span>
                  ),
              },
              {
                id: 'followUp',
                header: reportText('r.follow-up', 'Follow-up'),
                cell: ({ row: { original: { r } } }) =>
                  r.state === 'open' || r.state === 'expired' ? (
                    <ExpandableSection title={reportText('r.follow-up-draft', 'Follow-up draft')} className="font-normal">
                      <p className="text-sm text-[var(--muted)]">
                        {reportText(
                          'r.select-and-copy-this-draft-then-review-it-before',
                          'Select and copy this draft, then review it before sending through your usual channel. Nothing is sent or saved here.',
                        )}
                      </p>
                      <label className="block">
                        {reportText('r.draft-for', 'Draft for')} <bdi>{r.number}</bdi>
                        <textarea
                          aria-label={fill(reportText('r.follow-up-draft-for-0', 'Follow-up draft for {0}'), { 0: r.number })}
                          dir="auto"
                          readOnly
                          rows={6}
                          onFocus={(event) => event.currentTarget.select()}
                          className="input-field block min-h-11 w-64 max-w-full border rounded p-2 bg-[var(--panel)] text-[var(--text)]"
                          value={`Hello ${r.customerName},\n\nFollowing up on quote ${r.number}.${r.state === 'expired' ? ` Its recorded validity ended${r.expiryDate ? ` on ${r.expiryDate}` : ''}; please contact us for an updated quote before accepting.` : r.expiryDate ? ` Its recorded validity runs through ${formatDate(r.expiryDate)}.` : ''}\n\nWould you like to discuss next steps?`}
                        />
                      </label>
                    </ExpandableSection>
                  ) : (
                    reportText('r.no-follow-up-draft-for-this-state', 'No follow-up draft for this state')
                  ),
              },
            ]}
          />
      )}

      {selectedEstimate && activeProposal && propTotals && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-2 border-t border-[var(--line)]">
          <div className="border border-[var(--line)] rounded p-4 space-y-3 bg-[var(--panel)]">
            <h3 className="font-semibold text-base">{reportText('r.one-page-proposal-builder', 'One-page proposal builder (')}{selectedEstimate.number})</h3>
            <div className="flex flex-wrap gap-3">
              <label className="flex min-w-0 max-w-full flex-col gap-1 text-sm">
                {reportText('r.estimate', 'Estimate')}
                <select
                  aria-label={reportText('r.proposal-estimate', 'Proposal estimate')}
                  value={selectedEstimate.id}
                  onChange={e => {
                    setSelectedEstId(e.target.value);
                    setOptionalPositions({});
                  }}
                  className="input-field min-h-11 min-w-0 max-w-full border rounded px-3 bg-[var(--panel)] text-[var(--text)]"
                >
                  {wsEstimates.map(e => (
                    <option key={e.id} value={e.id}>{e.number} · {e.customerName}</option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-sm flex-1 min-w-[14rem]">
                {reportText('r.proposal-title', 'Proposal title')}
                <input
                  aria-label={reportText('r.proposal-title', 'Proposal title')}
                  type="text"
                  dir="auto"
                  value={proposalTitle}
                  placeholder={activeProposal.title}
                  onChange={e => setProposalTitle(e.target.value)}
                  className="input-field min-h-11 border rounded px-3 bg-[var(--panel)] text-[var(--text)]"
                />
              </label>
            </div>
            <label className="flex flex-col gap-1 text-sm">
              {reportText('r.cover-letter', 'Cover letter')}
              <textarea
                aria-label={reportText('r.proposal-cover-letter', 'Proposal cover letter')}
                rows={2}
                dir="auto"
                value={coverLetter}
                onChange={e => setCoverLetter(e.target.value)}
                placeholder={reportText('r.scope-summary-and-introduction-for-the-customer', 'Scope summary and introduction for the customer')}
                className="input-field border rounded p-2 bg-[var(--panel)] text-[var(--text)]"
              />
            </label>
            <div className="space-y-1 text-sm">
              <div className="font-medium">{reportText('r.line-items-tick-optional-add-ons', 'Line items (tick optional add-ons):')}</div>
              {activeProposal.sections[0]?.items.map((item, pos) => (
                <label key={`${selectedEstimate.id}:${item.description}:${item.unitPriceCents}`} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    aria-label={fill(reportText('r.optional-item-0', 'Optional item {0}'), { 0: item.description })}
                    checked={Boolean(optionalPositions[pos])}
                    onChange={e => setOptionalPositions(prev => ({ ...prev, [pos]: e.target.checked }))}
                  />
                  <span><bdi>{item.description}</bdi> ({item.quantity} × {formatCurrency(item.unitPriceCents, homeCurrency)})</span>
                </label>
              ))}
            </div>
            {propProblem && <p role="alert" className="text-sm text-[var(--warn)]">{propProblem}</p>}
            <p className="text-sm text-[var(--muted)]">
              {reportText('r.required-total', 'Required total:')} <strong>{formatCurrency(propTotals.requiredCents, homeCurrency)}</strong>
              {propTotals.optionalItems > 0 && (
                <> {reportText('r.optional-add-ons', '· Optional add-ons:')} <strong>{formatCurrency(propTotals.optionalCents, homeCurrency)}</strong> {reportText('r.with-optionals', '(with optionals:')} {formatCurrency(propTotals.withOptionalsCents, homeCurrency)})</>
              )}
            </p>
            <pre aria-label={reportText('r.one-page-proposal-text', 'One-page proposal text')} className="text-xs p-3 rounded border bg-[var(--surface)] whitespace-pre-wrap overflow-x-auto">
              {propPageText}
            </pre>
          </div>

          {recurringInfo && (
            <div className="border border-[var(--line)] rounded p-4 space-y-3 bg-[var(--panel)]">
              <h3 className="font-semibold text-base">{reportText('r.recurring-estimate-schedule', 'Recurring estimate schedule (')}{selectedEstimate.number})</h3>
              <p className="text-xs text-[var(--muted)]">
                {reportText('r.each-repeat-is-a-new-draft-estimate-with-the-nex', 'Each repeat is a new draft estimate with the next number, made by the daily job on its date; nothing is sent. Shown: drafts due on or before')} {formatDate(today)} {reportText('r.validity-window', '(validity window:')} {recurringInfo.validityDays} {reportText('r.days', 'days).')}
              </p>
              <div className="flex flex-wrap gap-3">
                <label className="flex flex-col gap-1 text-sm">
                  {reportText('r.frequency', 'Frequency')}
                  <select
                    aria-label={reportText('r.recurring-frequency', 'Recurring frequency')}
                    value={frequency}
                    onChange={e => setFrequency(e.target.value as RecurringTransaction['frequency'])}
                    className="input-field min-h-11 border rounded px-3 bg-[var(--panel)] text-[var(--text)]"
                  >
                    {ESTIMATE_FREQUENCIES.map(f => (
                      <option key={f} value={f}>{f}</option>
                    ))}
                  </select>
                </label>
                {canRepeat && (
                  <button type="button" onClick={repeat} disabled={repeating || alreadyRepeating || schedulesUnknown || Boolean(recurringInfo.problem)} aria-busy={repeating}
                    className="self-end min-h-11 px-3 rounded border text-sm disabled:opacity-50">
                    {repeating ? reportText('r.repeating-estimate', 'Repeating…') : alreadyRepeating ? reportText('r.already-repeating', 'Already repeating') : reportText('r.repeat-this-estimate', 'Repeat this estimate')}
                  </button>
                )}
              </div>
              {recurringInfo.problem ? (
                <p role="alert" className="text-sm text-[var(--warn)]">{recurringInfo.problem}</p>
              ) : (
                <div className="space-y-2 text-sm">
                  <div>
                    {reportText('r.first-draft-if-it-had-been-set-to-repeat-on', 'First draft if it had been set to repeat on')} {formatDate(today)} {reportText('r.a-schedule-saved-now-starts-from-today-s-date', '(a schedule saved now starts from today\'s date):')}{' '}
                    <strong>{formatDate(recurringInfo.nextOccurrence) || reportText('r.none', 'None')}</strong>
                  </div>
                  <div>
                    {reportText('r.draft-quotes-due-now', 'Draft quotes due now:')} <strong>{recurringInfo.drafts.length}</strong>
                    {recurringInfo.drafts.length > 0 && (
                      <span className="text-[var(--muted)]">
                        {' '}({recurringInfo.drafts.map(d => t('customerQuotesReportView.next', { dueDate: formatDate(d.dueDate), nextOccurrence: formatDate(d.nextOccurrence) })).join('; ')})
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
