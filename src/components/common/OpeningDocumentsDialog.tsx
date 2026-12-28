import ReportSchedule from '../reporting/ReportSchedule';
import { commonWords } from '../../locales/areas/common';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import { currentIdentity, useAuthStore } from '../../stores/useAuthStore';
import { identityScope } from '../../lib/serverAction';
import { readReportFile, REPORT_FILES } from '../../lib/movedReports';
import { readUnpaidReport, type DayOrder } from '../../lib/unpaidReport';
import { openingRowsCsv } from '../../lib/partyOpeningBalance';
import type { OpenItemRow } from '../../lib/openItemImport';
import { formatDate, formatCurrency } from '../../lib/utils';

import { BRAND_NAME } from '../../config/brand';
import { commandErrorMessage, runCommand, ServerCommandError } from '../../lib/runCommand';
import { contactsWords } from '../../locales/areas/contacts';
import { useArea } from '../../locales/useArea';
import FileField from '../ui/FileField';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';
import { serverAnswer } from '../../locales/serverAnswer';
/**
 * Opening invoices or bills (CA-08, on the EG-14 import): paste the unpaid invoices (bills) of the old system from a
 * spreadsheet — contact, number, date, due date, amount still owed — check them, and add them. The dialog makes no
 * document itself: "Check" sends the lines to POST /api/v1/open-items/preview, which reads them against the books and
 * names each row's problem; "Add" sends the very same file to /confirm, which reads it again and saves every row as an
 * open invoice (bill) against Opening Balance Equity, or nothing when a row has a problem. A contact not in the books
 * is refused (owner decision, FOR_YOU EG-14): add it first.
 */
interface ServerResult { status: 'success' | 'error'; message?: string; rows?: OpenItemRow[]; openTotalCents?: number; created?: string[]; cutOverDate?: string }

async function callOpenItems(mode: 'preview' | 'confirm', body: { workspaceId: string; side: 'customer' | 'vendor'; csv: string }): Promise<ServerResult> {
  // This helper answers with a result object rather than throwing, so a refusal is unpacked here — including
  // the server's own reason, which is what the dialog shows next to the rows it could not read.
  try {
    const json = await runCommand<ServerResult>({ path: `/api/v1/open-items/${mode}`, method: 'POST', body });
    if (!json || json.status !== 'success') return { status: 'error', message: serverAnswer(json?.message) || contactsWords.t('openingDocumentsDialog.openItemsCouldNotBe'), rows: json?.rows || [] };
    return json;
  } catch (error) {
    // A refusal still carries the **rows**: this one says which line failed and why ("Already in the books for
    // this contact"), and that sentence next to the row is the whole reason the dialog shows a table. Dropping
    // the rows here left the person with a message and no idea which line to fix.
    const body = error instanceof ServerCommandError ? error.body : null;
    const refusal = (body && typeof body === 'object' ? body : {}) as { message?: string; rows?: OpenItemRow[] };
    return {
      status: 'error',
      message: refusal.message || commandErrorMessage(error, uiLanguageNow()),
      rows: Array.isArray(refusal.rows) ? refusal.rows : [],
    };
  }
}

export default function OpeningDocumentsDialog(props: { side: 'customer' | 'vendor'; onClose: () => void }) {
  // A checked file is valid only for the person, books and document side that checked it.
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const identity = useAuthStore(() => currentIdentity());
  return <ScopedOpeningDocumentsDialog key={JSON.stringify([identity, workspaceId, props.side])} {...props} />;
}

function ScopedOpeningDocumentsDialog({ side, onClose }: { side: 'customer' | 'vendor'; onClose: () => void }) {
  const t = useArea(contactsWords);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const signedIn = useAuthStore(s => Boolean(s.user));
  const mounted = useRef(false);
  const inFlight = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const captureScope = () => identityScope(currentIdentity, () => useAuthStore.getState().currentWorkspaceId);
  const currency = workspace?.currency || openBooksCurrency();
  const startDate = workspace?.openingBalanceDate;
  const [text, setText] = useState('');
  const guardedClose = useGuardedClose(text.trim() !== '', side === 'customer' ? t('openingDocumentsDialog.openingInvoices') : t('openingDocumentsDialog.openingBills'), onClose);
  const [busy, setBusy] = useState<'preview' | 'confirm' | null>(null);
  const requestClose = () => { if (!busy) guardedClose(); };
  const { dialogProps, titleId } = useDialog(requestClose, true);
  // the file the preview was made from: confirm sends exactly this, so it is the file that was checked
  const [checked, setChecked] = useState<{ csv: string; lines: number[]; rows: OpenItemRow[]; openTotalCents: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // the report another program saved; kept until its dates are certain
  const [report, setReport] = useState<{ rows: string[][]; order: DayOrder | ''; ask: boolean; credits: number } | null>(null);
  const file = useMemo(() => openingRowsCsv(text), [text]);
  const current = checked && checked.csv === file.csv ? checked : null;
  const rows = current?.rows || [];
  const ok = rows.filter(r => !r.problem);
  const problems = rows.length - ok.length;
  const pastedLine = (r: OpenItemRow) => current?.lines[r.line - 2] ?? r.line;

  const fill = (cells: string[][], order: DayOrder | '') => {
    const read = readUnpaidReport(cells, order || undefined);
    if (!read?.lines.length) { setReport(null); setError(t('openingDocumentsDialog.reportNotRead')); return; }
    setError(null);
    setReport({ rows: cells, order, ask: read.askOrder, credits: read.credits });
    // dates that fit both ways are not shown as certain: the lines come once the person has said which it is
    setText(read.askOrder && !order ? '' : read.lines.map(line => line.join('\t')).join('\n'));
  };
  const openReport = async (chosen: File | undefined) => {
    if (!chosen) return;
    const scope = captureScope();
    try {
      const cells = await readReportFile(chosen);
      if (mounted.current && scope.isCurrent()) fill(cells, '');
    } catch (err) {
      if (mounted.current && scope.isCurrent()) setError(err instanceof Error ? err.message : String(err));
    }
  };

  const preview = async () => {
    if (!file.csv || busy || inFlight.current || !workspace) return;
    const scope = captureScope();
    if (!scope.uid || scope.workspaceId !== workspace.id) return;
    const isCurrent = () => mounted.current && scope.isCurrent();
    inFlight.current = true;
    setBusy('preview');
    setError(null);
    try {
      const result = await callOpenItems('preview', { workspaceId: workspace.id, side, csv: file.csv });
      if (!isCurrent()) return;
      if (result.status !== 'success') { setChecked(null); setError(result.message || t('openingDocumentsDialog.linesCouldNotBeChecked')); return; }
      setChecked({ csv: file.csv, lines: file.lines, rows: result.rows || [], openTotalCents: result.openTotalCents || 0 });
    } catch (err) {
      if (isCurrent()) setError(err instanceof Error ? err.message : String(err));
    } finally {
      inFlight.current = false;
      if (isCurrent()) setBusy(null);
    }
  };

  const add = async () => {
    if (!current || !ok.length || problems || busy || inFlight.current || !workspace) return;
    const scope = captureScope();
    if (!scope.uid || scope.workspaceId !== workspace.id) return;
    const isCurrent = () => mounted.current && scope.isCurrent();
    inFlight.current = true;
    setBusy('confirm');
    setError(null);
    try {
      const result = await callOpenItems('confirm', { workspaceId: workspace.id, side, csv: current.csv });
      if (!isCurrent()) return;
      if (result.status !== 'success') {
        setError(result.message || t('openingDocumentsDialog.nothingWasAdded'));
        if (result.rows?.length) setChecked({ ...current, rows: result.rows });
        return;
      }
      const added = result.created?.length || 0;
      toast.success(side === 'customer' ? added === 1 ? t('openingDocumentsDialog.1OpeningInvoiceAdded') : t('openingDocumentsDialog.openingInvoicesAdded', { added }) : added === 1 ? t('openingDocumentsDialog.1OpeningBillAdded') : t('openingDocumentsDialog.openingBillsAdded', { added }));
      if (added) onClose();
    } catch (err) {
      if (isCurrent()) setError(err instanceof Error ? err.message : String(err));
    } finally {
      inFlight.current = false;
      if (isCurrent()) setBusy(null);
    }
  };

  return (
    <div {...dialogProps} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div role="region" aria-labelledby={titleId} tabIndex={0} className="bg-[var(--surface)] rounded-xl shadow-xl max-w-3xl w-full max-h-[90vh] overflow-y-auto border border-[var(--line)]">
        <div className="flex items-center justify-between p-5 border-b border-[var(--line)]">
          <h2 id={titleId} className="text-lg font-bold text-[var(--text)]">{side === 'customer' ? t('openingDocumentsDialog.openingInvoices2') : t('openingDocumentsDialog.openingBills2')}</h2>
          <button type="button" onClick={requestClose} disabled={!!busy} aria-busy={false} aria-label={t('openingDocumentsDialog.close')} className="dialog-close p-1 rounded-lg text-[var(--muted)] hover:text-[var(--text)] disabled:opacity-50"><X aria-hidden="true" className="w-5 h-5" /></button>
        </div>
        <div className="p-5 space-y-4 text-sm">
          <p className="text-xs text-[var(--muted)]">
            {side === 'customer' ? t('openingDocumentsDialog.invoicesStillUnpaidWhenYou', { product: BRAND_NAME }) : t('openingDocumentsDialog.billsStillUnpaidWhenYou', { product: BRAND_NAME })}{` ${t('openingDocumentsDialog.number')}`}{` ${t('openingDocumentsDialog.date')}`}{` ${t('openingDocumentsDialog.dueDateOptional')}`}{` ${t('openingDocumentsDialog.amountStillOwed')} `}{t('openingDocumentsDialog.datesAsYyyyMmDd')}{startDate ? ` ${t('openingDocumentsDialog.datedBeforeDayBooksStart', { startDate: formatDate(startDate) })}` : ''}{side === 'customer' ? ` ${t('openingDocumentsDialog.eachContactMustAlreadyBe')} ` : ` ${t('openingDocumentsDialog.eachContactMustAlreadyBe2')} `}{side === 'customer' ? t('openingDocumentsDialog.theyCountTowardsWhatCustomers') : t('openingDocumentsDialog.theyCountTowardsWhatYou')}
          </p>
          <label className="block">
            <span className="block text-xs font-semibold text-[var(--muted)] mb-1">{side === 'customer' ? t('openingDocumentsDialog.reportOfInvoices') : t('openingDocumentsDialog.reportOfBills')}</span>
            <FileField accept={REPORT_FILES} disabled={!!busy} onChange={e => { void openReport(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
          {report?.ask && (
            <label className="block">
              <span className="block text-xs font-semibold text-[var(--muted)] mb-1">{t('openingDocumentsDialog.whichDateOrder')}</span>
              <select value={report.order} onChange={e => fill(report.rows, e.target.value as DayOrder | '')} className="input-field min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--panel)] px-3 text-sm text-[var(--text)]">
                <option value="">{t('openingDocumentsDialog.chooseDateOrder')}</option>
                <option value="month">{t('openingDocumentsDialog.monthFirst')}</option>
                <option value="day">{t('openingDocumentsDialog.dayFirst')}</option>
              </select>
            </label>
          )}
          {!!report?.credits && <p className="text-xs text-[var(--warn)]">{t('openingDocumentsDialog.creditsLeftOut', { count: report.credits })}</p>}
          <label className="block">
            <span className="block text-xs font-semibold text-[var(--muted)] mb-1">{side === 'customer' ? t('openingDocumentsDialog.pasteInvoices') : t('openingDocumentsDialog.pasteBills')}</span>
            <textarea value={text} onChange={e => setText(e.target.value)} rows={6} dir="auto"
              placeholder={side === 'customer' ? 'Acme Ltd\tINV-0912\t2026-08-14\t2026-09-13\t1,250.00' : 'Paper Co\tB-77\t2026-08-20\t2026-09-19\t310.00'}
              className="input-field w-full px-3 py-2 font-mono text-xs bg-[var(--ink)] border border-[var(--line)] rounded-lg text-[var(--text)]" />
          </label>
          {!signedIn && <p className="text-xs text-[var(--muted)]">{t('openingDocumentsDialog.signCheckImportOpeningDocuments')}</p>}
          <p className="text-xs text-[var(--muted)]">{t('openingDocumentsDialog.savingCanStopAfterSome')}</p>
          {error && <p role="alert" className="text-xs text-[var(--neg)]">{error}</p>}
          {current && rows.length > 0 && (
            <ReportSchedule
              caption={
                <>
                  {t('openingDocumentsDialog.previewAdd', { count: ok.length })}{` · ${formatCurrency(current.openTotalCents, currency)}`}{problems ? problems === 1 ? ` ${t('openingDocumentsDialog.1ProblemFixTakeOut')}` : ` ${t('openingDocumentsDialog.problemFixThemTakeThem', { problems })}` : ''}
                </>
              }
              captionClassName="text-left text-xs font-semibold text-[var(--muted)] mb-1"
              tableClassName="w-full text-xs"
              headRowClassName="text-[var(--muted)]"
              bodyClassName=""
              rowClassName={(r) => (r.problem ? 'text-[var(--neg)]' : '')}
              rows={rows}
              rowKey={(r) => r.line}
              rowHeaderClassName="font-normal text-start"
              columns={[
                { header: t('openingDocumentsDialog.line'), headClassName: 'text-left', cell: (r) => pastedLine(r) },
                { header: side === 'customer' ? t('openingDocumentsDialog.customer') : t('openingDocumentsDialog.vendor'), headClassName: 'text-left', cell: (r) => <bdi>{r.contactName}</bdi> },
                { header: t('openingDocumentsDialog.number2'), headClassName: 'text-left', cell: (r) => r.number },
                { header: t('openingDocumentsDialog.date2'), headClassName: 'text-left', cell: (r) => formatDate(r.date) },
                { header: t('openingDocumentsDialog.due'), headClassName: 'text-left', cell: (r) => formatDate(r.dueDate) },
                {
                  header: t('openingDocumentsDialog.owed'),
                  headClassName: 'text-right', className: 'text-right tabular-nums',
                  cell: (r) => (r.problem ? r.problem : formatCurrency(r.openCents, currency)),
                },
              ]}
            />
          )}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={requestClose} disabled={!!busy} aria-busy={false} className="px-3 py-2 text-[var(--muted)] link-affordance disabled:opacity-50">{t('mergePartyDialog.cancel')}</button>
            <button type="button" onClick={() => void preview()} disabled={!signedIn || !file.csv || !!busy || !!current} aria-busy={busy === 'preview'} aria-label={t('openingDocumentsDialog.check')}
              className="px-4 py-2 rounded-lg border border-[var(--line)] text-[var(--text)] font-semibold disabled:opacity-100 disabled:cursor-not-allowed disabled:bg-[var(--surface)] disabled:text-[var(--muted)]" title={busy === 'preview' ? commonWords.t('loading') : undefined}>
              {busy === 'preview' ? t('openingDocumentsDialog.checking') : t('openingDocumentsDialog.check')}
            </button>
            <button type="button" onClick={() => void add()} disabled={!signedIn || !current || !ok.length || !!problems || !!busy} aria-busy={busy === 'confirm'} aria-label={side === 'customer' ? ok.length === 1 ? t('openingDocumentsDialog.add1OpeningInvoice') : t('openingDocumentsDialog.addOpeningInvoices', { count: ok.length }) : ok.length === 1 ? t('openingDocumentsDialog.add1OpeningBill') : t('openingDocumentsDialog.addOpeningBills', { count: ok.length })}
              className="px-4 py-2 rounded-lg bg-[var(--brass)] text-[var(--on-brass)] font-semibold disabled:opacity-100 disabled:cursor-not-allowed disabled:bg-[var(--surface)] disabled:text-[var(--muted)]" title={busy === 'confirm' ? commonWords.t('loading') : undefined}>
              {busy === 'confirm' ? t('openingDocumentsDialog.adding') : side === 'customer' ? ok.length === 1 ? t('openingDocumentsDialog.add1OpeningInvoice') : t('openingDocumentsDialog.addOpeningInvoices', { count: ok.length }) : ok.length === 1 ? t('openingDocumentsDialog.add1OpeningBill') : t('openingDocumentsDialog.addOpeningBills', { count: ok.length })}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
