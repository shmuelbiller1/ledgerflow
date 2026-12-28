import { directionOf } from '../../../lib/i18n/uiLanguage';
import { monthTitle } from '../../../lib/monthTitle';
import ReportSchedule from '../ReportSchedule';
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useDialog } from '../../../hooks/useDialog';
import ReportSkeleton from '../ReportSkeleton';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useUIStore } from '../../../stores/useUIStore';
import { formatCurrency, getLocalDateISO } from '../../../lib/utils';
import { PACK_REPORTS, packReportUrl, packSection } from '../../../lib/reportPack';
import type { PackReport, PackSection } from '../../../lib/reportPack';
import { printElementById } from '../../../lib/printRoot';
import { useReportDates } from '../useReportDates';
import { useReportText, fill } from '../useReportText';
import { runCommand, ServerCommandError } from '../../../lib/runCommand';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { useDataNeedsStore } from '../../../stores/useDataNeedsStore';
import { isCollectionCapped } from '../../../lib/ledgerCollections';
import { ilVatPackReturns } from './ilVatPackReturns';
import { openBooksCurrency } from '../../../lib/currencyMinorUnits';

export default function ReportPackDialog({ startDate, endDate, onClose }: { startDate: string; endDate: string; onClose: () => void }) {
  const user = useAuthStore(s => s.user);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const workspace = useAuthStore(s => s.workspaces.find(w => w.id === s.currentWorkspaceId));
  const accounts = useLedgerStore(s => s.accounts);
  const { titleId, dialogProps } = useDialog(onClose);
  // C-51/P2: the pack is portalled into document.body, so it carries the reader's direction
  // itself (the document root already sets dir; this keeps the dialog self-contained, print included).
  const language = useUIStore(s => s.language);
  // H-8: every date a reader sees on the pack follows the reader's own date format. Declared above
  // the lifecycle early-return below, so the hook order never depends on the context check.
  const reportDates = useReportDates();
  // C-51: the pack speaks the reader's language — section names, cover, headings and refusals
  // all go through reportText (EN/HE, checked by the reports translation guard).
  const reportText = useReportText();
  /** One section's name in the reader's language. Literal keys so the translation guard can check each. */
  const kindName = (kind: PackReport): string => {
    if (kind === 'pl') return reportText('r.pack.kind.pl', 'Profit and loss');
    if (kind === 'bs') return reportText('r.pack.kind.bs', 'Balance sheet');
    if (kind === 'ar') return reportText('r.pack.kind.ar', 'Receivables aging');
    if (kind === 'tb') return reportText('r.pack.kind.tb', 'Trial balance');
    if (kind === 'cf') return reportText('r.pack.kind.cf', 'Cash flow');
    if (kind === 'ap') return reportText('r.pack.kind.ap', 'Payables aging');
    if (kind === 'budget') return reportText('r.pack.kind.budget', 'Budget vs actual');
    if (kind === 'stock') return reportText('r.pack.kind.stock', 'Stock on hand by age');
    if (kind === 'tax') return reportText('r.pack.kind.tax', 'Tax summary');
    return reportText('r.pack.kind.ilvat', 'Israel VAT return');
  };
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
      if (!token) throw new Error(reportText('r.pack.err-signin', 'Sign in again to read the reports.'));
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
            throw new Error(fill(reportText('r.pack.err-ilvat-capped', '{name} cannot be prepared: {problems} in this browser, so the figures would be incomplete. Retry the list (or open the Israel VAT report, which shows the same status), then prepare again.'), { name: kindName('ilvat'), problems: problems.join(', ') }));
          }
          const section = packSection('ilvat', ilVatPackReturns({
            workspace, workspaceId,
            invoices: store.invoices, bills: store.bills, creditNotes: store.creditNotes,
            vendorCredits: store.vendorCredits, accounts: store.accounts,
            startDate, endDate,
          }), names);
          if (!section.rows.length) throw new Error(fill(reportText('r.pack.err-ilvat-no-rows', '{name} has no rows for this period: no Israeli VAT registration is in force at the period end (or there are no documents). Deselect it or set up a registration in Settings → Tax profiles before printing.'), { name: kindName('ilvat') }));
          return section;
        }
        // the section's own name in the sentence ("Profit and Loss could not load (503)") is what tells the
        // reader which report to deselect, so the status is read off the refusal rather than replaced
        let result: Record<string, unknown>;
        try {
          result = await runCommand<Record<string, unknown>>({ path: packReportUrl(kind, workspaceId, startDate, endDate), signal: abort.signal });
        } catch (error) {
          const status = error instanceof ServerCommandError ? error.status : 'network';
          throw new Error(fill(reportText('r.pack.err-load', '{name} could not load ({status}). Retry to prepare the whole pack.'), { name: kindName(kind), status: String(status) }), { cause: error });
        }
        try {
          const section = packSection(kind, result.data ?? result, names);
          // C-84: a section the service answered with nothing is not printed as a blank page — the
          // reader is told before the pack is prepared, and nothing is enabled for printing.
          if (!section.rows.length) {
            const refusal = section.warnings.length
              ? fill(reportText('r.pack.err-no-rows-warn', '{name} has no rows for this period: {warning} Deselect it or choose another period before printing.'), { name: kindName(kind), warning: section.warnings[0] })
              : fill(reportText('r.pack.err-no-rows', '{name} has no rows for this period. Deselect it or choose another period before printing.'), { name: kindName(kind) });
            // C-51: the reader's language decides the words, not the message text — the refusal is
            // marked instead of recognised by its English wording, so Hebrew keeps the same path.
            const noRows = new Error(refusal) as Error & { packNoRows?: boolean };
            noRows.packNoRows = true;
            throw noRows;
          }
          return section;
        }
        catch (cause) { throw cause instanceof Error && (cause as Error & { packNoRows?: boolean }).packNoRows ? cause : new Error(fill(reportText('r.pack.err-incomplete', '{name} returned incomplete report data. Retry before printing.'), { name: kindName(kind) })); }
      }));
      if (current()) setSnapshot({ sections, made: new Date().toISOString(), agingDate: getLocalDateISO() });
    } catch (cause) {
      abort.abort();
      if (current()) setError(cause instanceof Error ? cause.message : reportText('r.pack.could-not', 'Could not prepare the report pack.'));
    } finally {
      if (current()) { pending.current = false; setBusy(false); }
    }
  }
  if (user?.uid !== originalContext.uid || workspaceId !== originalContext.workspaceId) return null;
  return createPortal(<div {...dialogProps} dir={directionOf(language)} className="report-pack-overlay fixed inset-0 z-[100] bg-[var(--surface)] overflow-auto p-4 text-[var(--text)]">
    <div data-print-hide className="max-w-4xl mx-auto space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3"><h2 id={titleId} className="text-xl font-bold">{reportText('r.pack.title', 'Report pack')}</h2><button className="btn-tonal" onClick={onClose}>{reportText('r.close', 'Close')}</button></div>
      <p>{fill(reportText('r.pack.intro-accrual', 'Accrual statements: {period}. Aging uses current balances and the server’s current-day overdue buckets, separately dated when retrieved.'), { period: reportDates.periodText(startDate, endDate) })}</p>
      <p>{reportText('r.pack.intro-choose', 'Choose sections, prepare the preview, then select Save as PDF in your browser’s print dialog. Other specialized reports keep their individual Print / PDF action.')}</p>
      <fieldset disabled={busy} className="flex flex-wrap gap-3"><legend className="font-bold">{reportText('r.pack.sections', 'Sections')}</legend>
        {(Object.keys(PACK_REPORTS) as PackReport[]).map(kind => <label key={kind} className="flex items-center gap-2 min-h-11"><input type="checkbox" checked={selected.includes(kind)} onChange={e => {
          setSelected(previous => e.target.checked ? [...previous, kind] : previous.filter(k => k !== kind)); setSnapshot(undefined); setError('');
        }} />{kindName(kind)}</label>)}
      </fieldset>
      <div className="flex flex-wrap gap-3"><button className="btn-primary" disabled={busy || !selected.length || !user || !workspaceId || vatDocsLoading} aria-busy={busy} onClick={() => void prepare()}>{busy ? reportText('r.pack.preparing', 'Preparing…') : snapshot ? reportText('r.pack.refresh', 'Refresh pack') : reportText('r.pack.prepare', 'Prepare pack')}</button>
        {/* H-7/AI #10: the prepared pack is the print root. `reportPack.css` scopes the paper to
            `[data-report-pack-print]`, but nothing told the app-wide print rules in `src/index.css`
            which element owned the page, so Print also produced the application shell behind the
            overlay. */}
        <button className="btn-tonal" disabled={!snapshot || busy} aria-busy={busy} onClick={() => printElementById('report-pack-sheet')}>{busy ? reportText('r.pack.preparing', 'Preparing…') : reportText('r.pack.print', 'Print pack / PDF')}</button></div>
      {vatDocsLoading && <p role="status">{reportText('r.pack.vat-loading', 'Loading the documents the Israel VAT section needs…')}</p>}
      {busy && <><p role="status">{reportText('r.pack.reading', 'Reading all selected reports…')}</p><ReportSkeleton rows={6} columns={2} label={reportText('r.pack.skeleton-label', 'Reading the selected reports for the pack')} /></>}{error && <p role="alert">{error}</p>}
    </div>
    {snapshot && <article id="report-pack-sheet" data-print-root data-report-pack-print className="report-pack-paper max-w-4xl mx-auto mt-6 bg-[var(--paper)] text-[var(--paper-ink)] p-4">
      <section className="report-pack-cover"><h1 className="text-3xl font-bold">{reportText('r.pack.title', 'Report pack')}</h1><h2 className="text-xl"><bdi dir="auto">{workspace?.name || workspaceId}</bdi></h2>
        {/* H-8 (AI #10): the cover writes the period the way the reader's date format does, so the
            pack and the screen reports it repeats agree on the same day. */}
        <p>{fill(reportText('r.pack.cover-period', 'Reporting period: {period}'), { period: reportDates.periodText(startDate, endDate) })}</p><p>{fill(reportText('r.pack.cover-basis', 'P&L / balance sheet basis: accrual · Currency: {currency}'), { currency: workspace?.currency || openBooksCurrency() })}</p>
        <p>{fill(reportText('r.pack.cover-made', 'Made: {made}'), { made: snapshot.made })}</p><ol>{snapshot.sections.map(section => <li key={section.kind}>{kindName(section.kind)}</li>)}</ol>
        {snapshot.sections.some(s => s.kind === 'ar' || s.kind === 'ap') && <p>{fill(reportText('r.pack.cover-aging', 'Aging shows current outstanding balances retrieved at {made}. It is not a historical balance at {date}.'), { made: snapshot.made, date: reportDates.dateText(endDate) })}</p>}
        {snapshot.sections.some(s => s.kind === 'budget') && <p>{fill(reportText('r.pack.cover-budget', 'Budget vs actual covers one month only: {month} (the month the reporting period ends in). It compares the budgets saved in the workspace with that month’s posted entries.'), { month: monthTitle(endDate.slice(0, 7)) })}</p>}
        {snapshot.sections.some(s => s.kind === 'stock') && <p>{fill(reportText('r.pack.cover-stock', 'Stock on hand is a position at {date}, from the stock-moves history; it is not a movement report for the period.'), { date: reportDates.dateText(endDate) })}</p>}
        {snapshot.sections.some(s => s.kind === 'tax') && <p>{reportText('r.pack.cover-tax', 'The tax summary reads the registered Tax Summary report for the reporting period: taxable base and tax per jurisdiction/rate, ending on the net tax liability for the period.')}</p>}
        {snapshot.sections.some(s => s.kind === 'ilvat') && <p>{reportText('r.pack.cover-ilvat', 'The Israel VAT return is computed from this workspace\'s invoices and bills with the same function as the VAT report, for every Israeli registration in force at the period end; figures are the workspace\'s base currency, not a converted ILS filing amount.')}</p>}
        <p>{reportText('r.pack.cover-read', 'Sections are read from the existing workspace report services. Each section is read separately; refresh if the books change while preparing.')}</p>
      </section>
      {snapshot.sections.map(section => <section className="report-pack-section" key={section.kind} aria-label={kindName(section.kind)}>
        {/* H-8 (AI #10): a section heading names its day the way the reader's format writes it. The
            aging heading keeps the retrieval date the server reported (that is when the balances
            were read); "Month of" keeps the stored YYYY-MM because it names a month, not a day. */}
        <h2 className="text-xl font-bold">{kindName(section.kind)}{section.kind === 'ar' || section.kind === 'ap'
          ? fill(reportText('r.pack.as-of', ' as of {date}'), { date: reportDates.dateText(snapshot.agingDate) })
          : section.kind === 'stock'
            ? fill(reportText('r.pack.at', ' at {date}'), { date: reportDates.dateText(endDate) })
            : ''}</h2>
        <p>{section.kind === 'ar' || section.kind === 'ap'
          ? fill(reportText('r.pack.sub-aging', 'Current aging · retrieved {made}'), { made: snapshot.made })
          : section.kind === 'bs' || section.kind === 'tb'
            ? fill(reportText('r.pack.sub-asof', 'As of {date} · accrual'), { date: reportDates.dateText(endDate) })
            : section.kind === 'stock'
              ? fill(reportText('r.pack.sub-stock', 'Units and value on hand at {date}'), { date: reportDates.dateText(endDate) })
              : section.kind === 'budget'
                ? fill(reportText('r.pack.sub-month', 'Month of {month}'), { month: monthTitle(endDate.slice(0, 7)) })
                : <>
                    {reportDates.periodText(startDate, endDate)}
                    {section.kind === 'pl' && reportText('r.pack.accrual-suffix', ' · accrual')}
                  </>}</p>
        {(section.kind === 'ar' || section.kind === 'ap') && <p>{reportText('r.pack.aging-note', 'Today’s position, not the reporting period end. Buckets follow the server’s current day; the heading date is the workspace retrieval date.')}</p>}
        {section.warnings.map(warning => <p key={warning}>{warning}</p>)}
        <ReportSchedule
          caption={fill(reportText('r.pack.caption', '{name} — details'), { name: kindName(section.kind) })}
          captionClassName="sr-only"
          tableClassName="w-full"
          headRowClassName=""
          bodyClassName=""
          rowClassName={(row) => (row.total ? 'font-bold border-t' : '')}
          rows={section.rows}
          rowKey={(row) => row.id}
          columns={[
            {
              header: section.kind === 'budget'
                ? reportText('r.pack.col.budget', 'Budget line / measure')
                : section.kind === 'stock'
                  ? reportText('r.pack.col.stock', 'Item / measure')
                  : section.kind === 'tax' || section.kind === 'ilvat'
                    ? reportText('r.pack.col.tax', 'Tax line / measure')
                    : reportText('r.pack.col.account', 'Account / measure'),
              headClassName: 'text-left', className: 'text-left py-1 font-[inherit]',
              cell: (row) => <bdi dir="auto">{row.label}</bdi>,
            },
            {
              header: fill(reportText('r.pack.col.amount', 'Amount ({currency})'), { currency: workspace?.currency || openBooksCurrency() }),
              headClassName: 'text-right', className: 'text-right whitespace-nowrap',
              cell: (row) => (
                <bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>
                  {formatCurrency(row.cents, workspace?.currency || openBooksCurrency())}
                </bdi>
              ),
            },
          ]}
        />
      </section>)}
    </article>}
  </div>, document.body);
}
