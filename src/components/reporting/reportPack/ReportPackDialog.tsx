import ReportSchedule from '../ReportSchedule';
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useDialog } from '../../../hooks/useDialog';
import ReportSkeleton from '../ReportSkeleton';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { formatCurrency, getLocalDateISO } from '../../../lib/utils';
import { PACK_REPORTS, packReportUrl, packSection } from '../../../lib/reportPack';
import type { PackReport, PackSection } from '../../../lib/reportPack';
import { printElementById } from '../../../lib/printRoot';
import { useReportDates } from '../useReportDates';
import { runCommand, ServerCommandError } from '../../../lib/runCommand';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { useDataNeedsStore } from '../../../stores/useDataNeedsStore';
import { isCollectionCapped } from '../../../lib/ledgerCollections';
import { ilVatPackReturns } from './ilVatPackReturns';

export default function ReportPackDialog({ startDate, endDate, onClose }: { startDate: string; endDate: string; onClose: () => void }) {
  const user = useAuthStore(s => s.user);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const workspace = useAuthStore(s => s.workspaces.find(w => w.id === s.currentWorkspaceId));
  const accounts = useLedgerStore(s => s.accounts);
  const { titleId, dialogProps } = useDialog(onClose);
  // H-8: every date a reader sees on the pack follows the reader's own date format. Declared above
  // the lifecycle early-return below, so the hook order never depends on the context check.
  const reportDates = useReportDates();
  const [selected, setSelected] = useState<PackReport[]>(['pl', 'bs', 'ar']);
  // C-64: the Israel VAT section is computed in the browser from these documents — they are asked
  // for only while that section is selected, so a plain P&L pack loads nothing extra.
  const vatCollections = selected.includes('ilvat')
    ? (['invoices', 'bills', 'creditNotes', 'vendorCredits', 'accounts'] as const)
    : ([] as const);
  const { loading: vatDocsLoading } = useLedgerCollections(...vatCollections);
  const [snapshot, setSnapshot] = useState<{ sections: PackSection[]; made: string; agingDate: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const generation = useRef(0);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    const lifecycle = generation;
    const requests = controller;
    return () => { lifecycle.current++; requests.current?.abort(); };
  }, []);
  const [originalContext] = useState(() => ({ uid: user?.uid, workspaceId }));
  useEffect(() => {
    if (user?.uid !== originalContext.uid || workspaceId !== originalContext.workspaceId) onClose();
  }, [user?.uid, workspaceId, onClose, originalContext]);

  async function prepare() {
    if (pending.current || !user || !workspaceId || !selected.length) return;
    pending.current = true; setBusy(true); setError(''); setSnapshot(undefined);
    const run = ++generation.current;
    const abort = new AbortController(); controller.current = abort;
    const current = () => run === generation.current && useAuthStore.getState().user?.uid === user.uid && useAuthStore.getState().currentWorkspaceId === workspaceId;
    try {
      const token = await user.getIdToken();
      if (!current()) return;
      if (!token) throw new Error('Sign in again to read the reports.');
      const names = Object.fromEntries(accounts.map(a => [a.id, a.name]));
      const sections = await Promise.all(selected.map(async kind => {
        // C-64: the Israel VAT return has no server report — it is computed here from the same
        // documents and the same function the VAT screen uses, so the pack shows its figures.
        if (kind === 'ilvat') {
          const store = useLedgerStore.getState();
          // Codex P1 on #1160: a capped or failed list is still "loaded" in the browser, so the
          // figures would be quietly incomplete. Refuse preparation instead of printing an
          // understated return — the VAT screen hides behind the same completeness rule.
          const needs = ['invoices', 'bills', 'creditNotes', 'vendorCredits', 'accounts'] as const;
          const capped = needs.filter(key => isCollectionCapped(store.truncatedCollections, key));
          const failedKeys = needs.filter(key => Boolean(useDataNeedsStore.getState().failed[key]));
          if (capped.length || failedKeys.length) {
            const problems = [...capped.map(key => `${key} (capped)`), ...failedKeys.map(key => `${key} (failed)`)];
            throw new Error(`${PACK_REPORTS.ilvat} cannot be prepared: ${problems.join(', ')} in this browser, so the figures would be incomplete. Retry the list (or open the Israel VAT report, which shows the same status), then prepare again.`);
          }
          const section = packSection('ilvat', ilVatPackReturns({
            workspace, workspaceId,
            invoices: store.invoices, bills: store.bills, creditNotes: store.creditNotes,
            vendorCredits: store.vendorCredits, accounts: store.accounts,
            startDate, endDate,
          }), names);
          if (!section.rows.length) throw new Error(`${PACK_REPORTS.ilvat} has no rows for this period: no Israeli VAT registration is in force at the period end (or there are no documents). Deselect it or set up a registration in Settings → Tax profiles before printing.`);
          return section;
        }
        // the section's own name in the sentence ("Profit and Loss could not load (503)") is what tells the
        // reader which report to deselect, so the status is read off the refusal rather than replaced
        let result: Record<string, unknown>;
        try {
          result = await runCommand<Record<string, unknown>>({ path: packReportUrl(kind, workspaceId, startDate, endDate), signal: abort.signal });
        } catch (error) {
          const status = error instanceof ServerCommandError ? error.status : 'network';
          throw new Error(`${PACK_REPORTS[kind]} could not load (${status}). Retry to prepare the whole pack.`, { cause: error });
        }
        try {
          const section = packSection(kind, result.data ?? result, names);
          // C-84: a section the service answered with nothing is not printed as a blank page — the
          // reader is told before the pack is prepared, and nothing is enabled for printing.
          if (!section.rows.length) throw new Error(`${PACK_REPORTS[kind]} has no rows for this period${section.warnings.length ? `: ${section.warnings[0]}` : ''} Deselect it or choose another period before printing.`);
          return section;
        }
        catch (cause) { throw cause instanceof Error && /has no rows/.test(cause.message) ? cause : new Error(`${PACK_REPORTS[kind]} returned incomplete report data. Retry before printing.`); }
      }));
      if (current()) setSnapshot({ sections, made: new Date().toISOString(), agingDate: getLocalDateISO() });
    } catch (cause) {
      abort.abort();
      if (current()) setError(cause instanceof Error ? cause.message : 'Could not prepare the report pack.');
    } finally {
      if (current()) { pending.current = false; setBusy(false); }
    }
  }
  if (user?.uid !== originalContext.uid || workspaceId !== originalContext.workspaceId) return null;
  const control = 'min-h-11 px-3 py-2 border border-[var(--line)] rounded-lg';
  return createPortal(<div {...dialogProps} className="report-pack-overlay fixed inset-0 z-[100] bg-[var(--surface)] overflow-auto p-4 text-[var(--text)]">
    <div data-print-hide className="max-w-4xl mx-auto space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3"><h2 id={titleId} className="text-xl font-bold">Report pack</h2><button className={control} onClick={onClose}>Close</button></div>
      <p>Accrual statements: {reportDates.periodText(startDate, endDate)}. Aging uses current balances and the server’s current-day overdue buckets, separately dated when retrieved.</p>
      <p>Choose sections, prepare the preview, then select Save as PDF in your browser’s print dialog. Other specialized reports keep their individual Print / PDF action.</p>
      <fieldset disabled={busy} className="flex flex-wrap gap-3"><legend className="font-bold">Sections</legend>
        {(Object.keys(PACK_REPORTS) as PackReport[]).map(kind => <label key={kind} className="flex items-center gap-2 min-h-11"><input type="checkbox" checked={selected.includes(kind)} onChange={e => {
          setSelected(previous => e.target.checked ? [...previous, kind] : previous.filter(k => k !== kind)); setSnapshot(undefined); setError('');
        }} />{PACK_REPORTS[kind]}</label>)}
      </fieldset>
      <div className="flex flex-wrap gap-3"><button className={control} disabled={busy || !selected.length || !user || !workspaceId || vatDocsLoading} onClick={() => void prepare()}>{busy ? 'Preparing…' : snapshot ? 'Refresh pack' : 'Prepare pack'}</button>
        {/* H-7/AI #10: the prepared pack is the print root. `reportPack.css` scopes the paper to
            `[data-report-pack-print]`, but nothing told the app-wide print rules in `src/index.css`
            which element owned the page, so Print also produced the application shell behind the
            overlay. */}
        <button className={control} disabled={!snapshot || busy} onClick={() => printElementById('report-pack-sheet')}>Print pack / PDF</button></div>
      {vatDocsLoading && <p role="status">Loading the documents the Israel VAT section needs…</p>}
      {busy && <><p role="status">Reading all selected reports…</p><ReportSkeleton rows={6} columns={2} label="Reading the selected reports for the pack" /></>}{error && <p role="alert">{error}</p>}
    </div>
    {snapshot && <article id="report-pack-sheet" data-print-root data-report-pack-print className="report-pack-paper max-w-4xl mx-auto mt-6 bg-white text-black p-4">
      <section className="report-pack-cover"><h1 className="text-3xl font-bold">Report pack</h1><h2 className="text-xl"><bdi dir="auto">{workspace?.name || workspaceId}</bdi></h2>
        {/* H-8 (AI #10): the cover writes the period the way the reader's date format does, so the
            pack and the screen reports it repeats agree on the same day. */}
        <p>Reporting period: {reportDates.periodText(startDate, endDate)}</p><p>P&L / balance sheet basis: accrual · Currency: {workspace?.currency || 'USD'}</p>
        <p>Made: {snapshot.made}</p><ol>{snapshot.sections.map(section => <li key={section.kind}>{PACK_REPORTS[section.kind]}</li>)}</ol>
        {snapshot.sections.some(s => s.kind === 'ar' || s.kind === 'ap') && <p>Aging shows current outstanding balances retrieved at {snapshot.made}. It is not a historical balance at {reportDates.dateText(endDate)}.</p>}
        {snapshot.sections.some(s => s.kind === 'budget') && <p>Budget vs actual covers one month only: {endDate.slice(0, 7)} (the month the reporting period ends in). It compares the budgets saved in the workspace with that month’s posted entries.</p>}
        {snapshot.sections.some(s => s.kind === 'stock') && <p>Stock on hand is a position at {reportDates.dateText(endDate)}, from the stock-moves history; it is not a movement report for the period.</p>}
        {snapshot.sections.some(s => s.kind === 'tax') && <p>The tax summary reads the registered Tax Summary report for the reporting period: taxable base and tax per jurisdiction/rate, ending on the net tax liability for the period.</p>}
        {snapshot.sections.some(s => s.kind === 'ilvat') && <p>The Israel VAT return is computed from this workspace's invoices and bills with the same function as the VAT report, for every Israeli registration in force at the period end; figures are the workspace's base currency, not a converted ILS filing amount.</p>}
        <p>Sections are read from the existing workspace report services. Each section is read separately; refresh if the books change while preparing.</p>
      </section>
      {snapshot.sections.map(section => <section className="report-pack-section" key={section.kind} aria-label={PACK_REPORTS[section.kind]}>
        {/* H-8 (AI #10): a section heading names its day the way the reader's format writes it. The
            aging heading keeps the retrieval date the server reported (that is when the balances
            were read); "Month of" keeps the stored YYYY-MM because it names a month, not a day. */}
        <h2 className="text-xl font-bold">{PACK_REPORTS[section.kind]}{section.kind === 'ar' || section.kind === 'ap' ? ` as of ${reportDates.dateText(snapshot.agingDate)}` : section.kind === 'stock' ? ` at ${reportDates.dateText(endDate)}` : ''}</h2>
        <p>{section.kind === 'ar' || section.kind === 'ap' ? `Current aging · retrieved ${snapshot.made}` : section.kind === 'bs' || section.kind === 'tb' ? `As of ${reportDates.dateText(endDate)} · accrual` : section.kind === 'stock' ? `Units and value on hand at ${reportDates.dateText(endDate)}` : section.kind === 'budget' ? `Month of ${endDate.slice(0, 7)}` : `${reportDates.periodText(startDate, endDate)}${section.kind === 'pl' ? ' · accrual' : ''}`}</p>
        {(section.kind === 'ar' || section.kind === 'ap') && <p>Today’s position, not the reporting period end. Buckets follow the server’s current day; the heading date is the workspace retrieval date.</p>}
        {section.warnings.map(warning => <p key={warning}>{warning}</p>)}
        <ReportSchedule
          caption={`${PACK_REPORTS[section.kind]} — details`}
          captionClassName="sr-only"
          tableClassName="w-full"
          headRowClassName=""
          bodyClassName=""
          rowClassName={(row) => (row.total ? 'font-bold border-t' : '')}
          rows={section.rows}
          rowKey={(row) => row.id}
          columns={[
            {
              header: section.kind === 'budget' ? 'Budget line / measure' : section.kind === 'stock' ? 'Item / measure' : section.kind === 'tax' || section.kind === 'ilvat' ? 'Tax line / measure' : 'Account / measure',
              headClassName: 'text-left', className: 'text-left py-1 font-[inherit]',
              cell: (row) => <bdi dir="auto">{row.label}</bdi>,
            },
            {
              header: <>Amount ({workspace?.currency || 'USD'})</>,
              headClassName: 'text-right', className: 'text-right whitespace-nowrap',
              cell: (row) => (
                <bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>
                  {formatCurrency(row.cents, workspace?.currency || 'USD')}
                </bdi>
              ),
            },
          ]}
        />
      </section>)}
    </article>}
  </div>, document.body);
}
