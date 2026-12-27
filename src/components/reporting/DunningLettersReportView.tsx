import { isMenuLanguage, languageEndonym, localized, MENU_LANGUAGES } from '../../locales/config';
import { useReportDates } from './useReportDates';
import { useKeptState } from '../../hooks/useKeptState';
import { RowTable } from '../ui/RowTable';
import React, { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useDataNeedsStore } from '../../stores/useDataNeedsStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { formatCurrency, getLocalDateISO, formatDate } from '../../lib/utils';
import { downloadCsv } from '../../lib/csvExport';
import { isOpenInvoice } from '../../lib/txFilters';
import { askableCents, openDueDay } from '../../areas/sales/domain/heldBack';
import { runCommand } from '../../lib/runCommand';
import ReportTableScroll from './ReportTableScroll';
import {
  DEFAULT_DUNNING_SCHEDULE,
  dunningLetter,
  invoiceDunningLog,
  nextDunningStep,
  parseDunningSchedule,
  resolveWorkspaceDunningSchedule,
  type DunningLanguage,
  type DunningLogEntry,
  type DunningStep,
} from '../../lib/dunningLetters';
import type { Invoice } from '../../types';
import { useReportText, fill } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';

const DAY_MS = 86_400_000;
const wholeDays = (fromIso: string, toIso: string) =>
  Math.round((new Date(toIso).getTime() - new Date(fromIso).getTime()) / DAY_MS);

const CSV_HEADERS = ['Invoice', 'Customer', 'Due date', 'Days overdue', 'Outstanding (minor units)', 'Currency', 'Letter due (step)'];

interface OverdueRow {
  invoice: Invoice;
  customerName: string;
  outstandingCents: number;
  currency: string;
  daysOverdue: number;
  stepDue: number;
  sentLog: DunningLogEntry[];
}

/**
 * A-70 (screen task A-176 + server send & schedule): dunning letters in three steps, saved as a
 * workspace setting, dispatched through the existing server email path once per step per invoice,
 * and logged on each invoice.
 */
export default function DunningLettersReportView() {
  const t = useArea(reportingWords);
  const dates = useReportDates();
  const reportText = useReportText();
  const role = useCurrentRole();
  const invoices = useLedgerStore(state => state.invoices);
  const customers = useLedgerStore(state => state.customers);
  const truncated = useLedgerStore(state => state.truncatedCollections);
  const failed = useDataNeedsStore(state => state.failed);
  const isGuest = useAuthStore(state => state.isGuest);
  const workspaceId = useAuthStore(state => state.currentWorkspaceId);
  const workspace = useAuthStore(state => state.getCurrentWorkspace());
  const { loading } = useLedgerCollections('invoices', 'customers');

  const storedSchedule = useMemo(() => resolveWorkspaceDunningSchedule(workspace), [workspace]);
  const storedEnabled = Boolean(workspace?.reminderSettings?.dunningEnabled);

  const scheduleScope = JSON.stringify([workspaceId, storedEnabled, storedSchedule]);
  const [scheduleDraft, setScheduleDraft] = useState<{ scope: string; text: [string, string, string]; enabled: boolean } | null>(null);
  const scheduleText = scheduleDraft?.scope === scheduleScope ? scheduleDraft.text
    : storedSchedule.map(s => String(s.fromDaysOverdue)) as [string, string, string];
  const autoEnabled = scheduleDraft?.scope === scheduleScope ? scheduleDraft.enabled : storedEnabled;
  const setAutoEnabled = (enabled: boolean) => setScheduleDraft({ scope: scheduleScope, text: scheduleText, enabled });
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [sendingInvoiceId, setSendingInvoiceId] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState('');
  const [actionError, setActionError] = useState('');
  const [filter, setFilter] = useKeptState<'due' | 'all'>('report.dunning-letters.filter', 'due');
  const [selectedId, setSelectedId] = useState('');
  const [language, setLanguage] = useState<DunningLanguage>('en');


  const home = workspace?.currency || openBooksCurrency();
  const company = workspace?.name || t('dunningLettersReportView.ourCompany');
  const today = getLocalDateISO();

  const canSaveSchedule = !isGuest && Boolean(workspaceId) && (role === 'owner' || role === 'accountant');
  const canSendEmail = !isGuest && Boolean(workspaceId) && (role === 'owner' || role === 'accountant' || role === 'bookkeeper');

  const schedule = useMemo<{ schedule?: DunningStep[]; problem?: string }>(() => {
    return parseDunningSchedule(scheduleText);
  }, [scheduleText]);

  const scheduleChanged = useMemo(() => {
    if (!schedule.schedule) return false;
    const sameDays = schedule.schedule.every((s, idx) => s.fromDaysOverdue === storedSchedule[idx]?.fromDaysOverdue);
    return !sameDays || autoEnabled !== storedEnabled;
  }, [autoEnabled, schedule.schedule, storedEnabled, storedSchedule]);

  const rows = useMemo<OverdueRow[]>(() => {
    if (!schedule.schedule) return [];
    const byId = new Map((customers || []).map(c => [c.id, c.name] as const));
    return (invoices || [])
      .filter(inv => !workspaceId || inv.workspaceId === workspaceId)
      .filter(inv => isOpenInvoice(inv) && inv.dueDate && openDueDay(inv) && openDueDay(inv) < today)
      .map(inv => {
        const outstandingCents = askableCents(inv, today);
        const daysOverdue = wholeDays(openDueDay(inv), today);
        const sentLog = invoiceDunningLog(inv);
        const stepDue = nextDunningStep(sentLog, inv.id, daysOverdue, schedule.schedule) || 0;
        return {
          invoice: inv,
          customerName: inv.customerName || byId.get(inv.customerId) || t('dunningLettersReportView.noCustomer'),
          outstandingCents,
          currency: inv.currency || home,
          daysOverdue,
          stepDue,
          sentLog,
        };
      })
      .filter(row => row.outstandingCents > 0)
      .sort((a, b) => b.daysOverdue - a.daysOverdue || a.invoice.id.localeCompare(b.invoice.id));
  }, [invoices, customers, workspaceId, home, today, schedule, t]);

  const shown = filter === 'all' ? rows : rows.filter(r => r.stepDue > 0);
  const selected = shown.find(r => r.invoice.id === selectedId) || shown.find(r => r.stepDue > 0) || shown[0];
  const partial = Boolean(truncated.invoices || truncated.customers || failed.invoices || failed.customers);

  const letter = selected && selected.stepDue
    ? dunningLetter({
      invoiceNumber: selected.invoice.number || selected.invoice.id,
      customerName: selected.customerName,
      companyName: company,
      dueDate: selected.invoice.dueDate,
      outstandingCents: selected.outstandingCents,
      currency: selected.currency,
      daysOverdue: selected.daysOverdue,
      step: selected.stepDue as 1 | 2 | 3,
      language,
    })
    : null;

  const setStepDay = (index: number, value: string) =>
    setScheduleDraft({ scope: scheduleScope, enabled: autoEnabled,
      text: scheduleText.map((v, i) => (i === index ? value : v)) as [string, string, string] });

  const handleSaveSchedule = async () => {
    if (!canSaveSchedule || !workspaceId || !schedule.schedule) return;
    setSavingSchedule(true);
    setActionError('');
    setActionMessage('');
    try {
      const dunningPatch = { dunningSchedule: schedule.schedule, dunningEnabled: autoEnabled };
      await runCommand({
        path: '/api/v1/commands/workspace.settings',
        method: 'POST',
        body: {
          workspaceId,
          input: { reminderSettings: dunningPatch },
        },
      });
      useAuthStore.setState(state => ({
        workspaces: state.workspaces.map(ws =>
          ws.id === workspaceId ? { ...ws, reminderSettings: { ...(ws.reminderSettings || { enabled: false, daysAfterDue: [3, 14, 30] }), ...dunningPatch } } : ws,
        ),
      }));
      const msg = reportText('r.dunning-schedule-saved', 'Dunning schedule saved.');
      setActionMessage(msg);
      toast.success(msg);
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('dunningLettersReportView.couldNotSaveDunningSchedule');
      setActionError(msg);
      toast.error(msg);
      return false;
    } finally {
      setSavingSchedule(false);
    }
  };

  const handleSendLetter = async () => {
    if (!canSendEmail || !workspaceId || !selected || !selected.stepDue) return;
    const targetInvoiceId = selected.invoice.id;
    const targetStep = selected.stepDue as 1 | 2 | 3;
    setSendingInvoiceId(targetInvoiceId);
    setActionError('');
    setActionMessage('');
    try {
      const res = await runCommand<{
        dunningStep?: 1 | 2 | 3;
        dunningLog?: DunningLogEntry[];
        to?: string;
      }>({
        path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/emails/invoices/${encodeURIComponent(targetInvoiceId)}`,
        method: 'POST',
        body: { template: 'dunning', language },
      });
      const updatedLog: DunningLogEntry[] = Array.isArray(res.dunningLog)
        ? res.dunningLog
        : [
            ...selected.sentLog,
            {
              invoiceId: targetInvoiceId,
              step: res.dunningStep || targetStep,
              sentAt: new Date().toISOString(),
              channel: 'email',
              ...(res.to ? { recipient: res.to } : {}),
              language,
            },
          ];
      useLedgerStore.setState(state => ({
        invoices: state.invoices.map(inv =>
          inv.id === targetInvoiceId
            ? {
                ...inv,
                metadata: {
                  ...(inv.metadata || {}),
                  dunningLog: updatedLog,
                  lastDunningStep: res.dunningStep || targetStep,
                },
              }
            : inv,
        ),
      }));
      const msg = fill(reportText('r.dunning-letter-sent', 'Sent step {0} email.'), { 0: res.dunningStep || targetStep });
      setActionMessage(msg);
      toast.success(msg);
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('dunningLettersReportView.emailCouldNotBeSent');
      setActionError(msg);
      toast.error(msg);
      return false;
    } finally {
      setSendingInvoiceId(null);
    }
  };

  return <section aria-label={reportText('r.dunning-letters', 'Dunning letters')} className="p-4 space-y-4 min-w-0">
    <h2>{reportText('r.dunning-letters', 'Dunning letters')}</h2>
    {isGuest ? (
      <p className="text-sm text-[var(--muted)]">
        {reportText('r.open-invoices-past-their-due-date-what-is-still', 'Open invoices past their due date, what is still owed on each, and which reminder step its age calls for — the default schedule is')} {DEFAULT_DUNNING_SCHEDULE.map(s => s.fromDaysOverdue).join('/')} {reportText('r.days-past-due-a-starting-point-the-owner-confirm', 'days past due, a starting point the owner confirms or changes when the email path saves it as a workspace setting. Each letter is ready to read in English or Hebrew.')} <b>{reportText('r.nothing-is-sent-from-this-screen', 'Nothing is sent from this screen')}</b>{reportText('r.sending-goes-through-the-existing-email-path-the', ': sending goes through the existing email path (the server\'s lane), a step is then sent only once per invoice, and the log of what went out shows here once that path lands.')}
      </p>
    ) : (
      <p className="text-sm text-[var(--muted)]">
        {reportText('r.dunning-live-note', 'Letters send through the workspace email path; each step is sent only once per invoice and recorded in the invoice log.')}
      </p>
    )}

    <div className="flex flex-wrap items-end gap-3" data-print-hide>
      {[0, 1, 2].map(slot =>
        <label key={slot + 1} className="flex flex-col gap-1 text-sm">{reportText('r.step', 'Step')} {slot + 1} {reportText('r.from-day', 'from day')}
          <input aria-label={fill(reportText('r.step-0-from-days-overdue', 'Step {0} from days overdue'), { 0: slot + 1 })} className="input-field min-h-11 w-20 border rounded px-3 bg-[var(--panel)] text-[var(--text)]"
            inputMode="numeric" value={scheduleText[slot]} onChange={event => setStepDay(slot, event.target.value)} />
        </label>)}
      {canSaveSchedule && (
        <>
          <label className="inline-flex min-h-11 items-center gap-2 text-sm px-2">
            <input
              type="checkbox"
              checked={autoEnabled}
              onChange={event => setAutoEnabled(event.target.checked)}
              className="w-4 h-4"
            />
            {reportText('r.dunning-auto-send', 'Send automatically')}
          </label>
          <button
            type="button"
            className="min-h-11 px-4 rounded border border-[var(--line)] font-semibold disabled:opacity-40"
            disabled={!schedule.schedule || !scheduleChanged || savingSchedule}
            aria-busy={savingSchedule}
            onClick={() => { void handleSaveSchedule(); }}
          >
            {savingSchedule
              ? reportText('r.dunning-saving-schedule', 'Saving…')
              : reportText('r.dunning-save-schedule', 'Save schedule')}
          </button>
        </>
      )}
      <label className="flex flex-col gap-1 text-sm">{reportText('r.show', 'Show')}
        <select aria-label={reportText('r.which-invoices', 'Which invoices')} className="input-field min-h-11 border rounded px-3 bg-[var(--panel)] text-[var(--text)]"
          value={filter} onChange={event => setFilter(event.target.value as 'due' | 'all')}>
          <option value="due">{reportText('r.invoices-with-a-letter-due', 'Invoices with a letter due')}</option>
          <option value="all">{reportText('r.every-overdue-invoice', 'Every overdue invoice')}</option>
        </select>
      </label>
      <label className="flex flex-col gap-1 text-sm">{reportText('r.letter-language', 'Letter language')}
        <select aria-label={reportText('r.letter-language', 'Letter language')} className="input-field min-h-11 border rounded px-3 bg-[var(--panel)] text-[var(--text)]"
          value={language} onChange={event => { if (isMenuLanguage(event.target.value)) setLanguage(event.target.value); }}>
          {MENU_LANGUAGES.map(code => <option key={code} value={code}>{localized({ en: reportText('r.english', 'English'), he: reportText('r.x-12', 'עברית'), es: languageEndonym('es') }, code)}</option>)}
        </select>
      </label>
      <button type="button" className="min-h-11 px-4 rounded border border-[var(--line)]" disabled={!shown.length || loading || partial} aria-busy={loading}
        onClick={() => downloadCsv('dunning-letters', CSV_HEADERS, shown.map(r =>
          [r.invoice.number || r.invoice.id, r.customerName, r.invoice.dueDate, r.daysOverdue, r.outstandingCents, r.currency, r.stepDue || '']))}>
        {loading ? reportText('r.loading', 'Loading…') : reportText('r.export-csv', 'Export CSV')}</button>
    </div>

    {schedule.problem && <p role="alert" className="text-sm">{schedule.problem}</p>}
    {actionError && <p role="alert" className="text-sm text-[var(--neg)]">{actionError}</p>}
    {actionMessage && <p role="status" className="text-sm text-[var(--text)]">{actionMessage}</p>}
    {loading && <p role="status" className="text-sm text-[var(--muted)]">{reportText('r.loading-invoices-and-customers', 'Loading invoices and customers…')}</p>}
    {partial && <p role="alert" className="text-sm text-[var(--muted)]">{reportText('r.the-loaded-invoices-or-customers-are-capped-or-f', 'The loaded invoices or customers are capped or failed at the database. These figures may be incomplete.')}</p>}
    {!loading && !rows.length && !schedule.problem && <p className="text-sm text-[var(--muted)]">{reportText('r.no-open-invoice-is-past-its-due-date-nothing-to', 'No open invoice is past its due date. Nothing to remind about.')}</p>}
    <p className="text-sm">
      {rows.length} {reportText('r.overdue-invoice-s', 'overdue invoice(s)')}{filter === 'due' ? ` ${fill(reportText('r.0-with-a-letter-due-today', '· {0} with a letter due today'), { 0: shown.length })}` : ''}
    </p>

    {shown.length > 0 && <ReportTableScroll allowDisplayedExport={false}>
      <RowTable
        caption={reportText('r.overdue-invoices-and-the-reminder-due', 'Overdue invoices and the reminder due')}
        captionClassName=""
        tableClassName="w-full text-sm"
        headRowClassName=""
        bodyClassName=""
        rowClassName={(row) => (selected?.invoice.id === row.invoice.id ? 'border-b border-[var(--line)]/50 bg-[var(--panel)]' : 'border-b border-[var(--line)]/50')}
        rows={shown}
        rowKey={(row) => row.invoice.id}
        columns={[
          {
            header: reportText('r.preview', 'Preview'),
            headClassName: 'text-left py-1 px-2', className: 'py-1 px-2',
            cell: (row) => (
              <input
                type="radio"
                name="dunning-preview"
                className="w-5 h-5 align-middle"
                aria-label={fill(reportText('r.preview-the-letter-for-0', 'Preview the letter for {0}'), { 0: row.invoice.number || row.invoice.id })}
                checked={selected?.invoice.id === row.invoice.id}
                onChange={() => setSelectedId(row.invoice.id)}
              />
            ),
          },
          {
            header: reportText('r.invoice-2', 'Invoice'),
            headClassName: 'text-left py-1 px-2',
            rowHeader: true,
            className: 'text-left font-normal py-1 px-2',
            cell: (row) => row.invoice.number || row.invoice.id,
          },
          { header: reportText('r.customer', 'Customer'), headClassName: 'text-left py-1 px-2', className: 'py-1 px-2', cell: (row) => <bdi>{row.customerName}</bdi> },
          { header: reportText('r.due-date-2', 'Due date'), headClassName: 'text-left py-1 px-2', className: 'py-1 px-2', cell: (row) => dates.dateText(row.invoice.dueDate) },
          { header: reportText('r.days-overdue', 'Days overdue'), headClassName: 'text-left py-1 px-2', className: 'py-1 px-2', cell: (row) => row.daysOverdue },
          {
            header: reportText('r.outstanding', 'Outstanding'),
            headClassName: 'text-left py-1 px-2', className: 'py-1 px-2',
            cell: (row) => <bdi>{formatCurrency(row.outstandingCents, row.currency)}</bdi>,
          },
          {
            header: reportText('r.letter-due', 'Letter due'),
            headClassName: 'text-left py-1 px-2', className: 'py-1 px-2',
            cell: (row) => (row.stepDue ? fill(reportText('r.step-0', 'Step {0}'), { 0: row.stepDue }) : '—'),
          },
          ...(!isGuest
            ? [{
                header: reportText('r.dunning-sent-log', 'Sent log'),
                headClassName: 'text-left py-1 px-2',
                className: 'py-1 px-2 text-xs text-[var(--muted)]',
                cell: (row: OverdueRow) =>
                  row.sentLog.length
                    ? row.sentLog.map(entry => `${fill(reportText('r.step-0', 'Step {0}'), { 0: entry.step })} (${dates.dateText(entry.sentAt.slice(0, 10))})`).join(', ')
                    : '—',
              }]
            : []),
        ]}
      />
    </ReportTableScroll>}

    {selected && letter && <div className="space-y-2 border rounded p-3 border-[var(--line)]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold">
          {reportText('r.letter-for', 'Letter for')} {selected.invoice.number || selected.invoice.id} {reportText('r.step-2', '— step')} {selected.stepDue} ({localized({ en: reportText('r.english', 'English'), he: 'עברית', es: languageEndonym('es') }, letter.language)})
        </h3>
        {canSendEmail && (
          <button
            type="button"
            className="min-h-11 px-4 rounded bg-[var(--pos)] text-[var(--on-pos)] text-sm font-semibold disabled:opacity-40"
            disabled={sendingInvoiceId === selected.invoice.id}
            onClick={() => { void handleSendLetter(); }}
          >
            {sendingInvoiceId === selected.invoice.id
              ? reportText('r.dunning-sending-letter', 'Sending…')
              : fill(reportText('r.dunning-send-letter', 'Send step {0} email'), { 0: selected.stepDue })}
          </button>
        )}
      </div>
      <p className="text-sm font-semibold" dir={letter.direction}><bdi>{letter.subject}</bdi></p>
      <pre className="whitespace-pre-wrap text-sm border rounded p-3 border-[var(--line)]/60 bg-[var(--panel)]" dir={letter.direction}>{letter.body}</pre>
      {selected.sentLog.length > 0 && (
        <p className="text-xs text-[var(--muted)]" data-testid="dunning-invoice-log">
          {fill(reportText('r.dunning-sent-steps', 'Sent: {0}'), {
            0: selected.sentLog.map(entry => `${fill(reportText('r.step-0', 'Step {0}'), { 0: entry.step })} · ${formatDate(entry.sentAt.slice(0, 10))}${entry.recipient ? ` (${entry.recipient})` : ''}`).join(' | '),
          })}
        </p>
      )}
      {isGuest && (
        <p className="text-sm text-[var(--muted)]">{reportText('r.preview-of-the-text-the-email-path-sends-it-is-n', 'Preview of the text the email path sends. It is not sent from here.')}</p>
      )}
    </div>}
  </section>;
}
