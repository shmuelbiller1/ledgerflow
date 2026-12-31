import { askFor } from '../../areas/platform/ui/askFor';
import { commonWords } from '../../locales/areas/common';

import { listsWords } from '../../locales/both/lists';
import type { ColumnDef } from '@tanstack/react-table';
import { TanStackDataGrid } from '../ui/TanStackDataGrid';
import { runCommand, commandErrorMessage, ServerCommandError } from '../../lib/runCommand';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import React, { useEffect, useRef, useState } from 'react';
import { Clock } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthStore } from '../../stores/useAuthStore';
import type { Invoice } from '../../types';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useEntityOperations } from '../../hooks/useEntityOperations';
import { formatCurrency, formatDate, getLocalDateISO } from '../../lib/utils';
import { calculateDueDate } from '../../lib/paymentTerms';
import { DEFAULT_WORKSPACE_DIMENSIONS } from '../../lib/dimensionUtils';
import { entryValueCents, formatDuration, invoiceLinesFromTime, MAX_DESCRIPTION, MAX_TIME_PER_INVOICE, parseDuration, projectLabelOf, STATUS_LABEL, timeProblem, type TimeEntry, type TimeRates } from '../../areas/work/domain/timeEntries';
import { activitiesOf, activityName } from '../../areas/work/domain/activities';
import { useHandOvers } from './useHandOvers';
import TimeRatesPanel from './TimeRatesPanel';
import { EmptyState } from '../ui/EmptyState';
import AsyncButton from '../ui/AsyncButton';
import { LoadingState } from '../ui/LoadingState';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import TimeTimer from '../../areas/work/ui/TimeTimer';
import { collaborationWords } from '../../locales/areas/collaboration';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';

const field = 'px-2 py-1.5 text-sm border border-[var(--line)] rounded bg-[var(--panel)] text-[var(--text)]';

interface TimeAnswer {
  entries?: TimeEntry[];
  entry?: TimeEntry;
  rates?: TimeRates;
  canApprove?: boolean;
}

async function call(workspaceId: string, path: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE' = 'GET', body?: unknown) {
  // the time routes answer one mixed body (entries, rates, entry, canApprove); the screen reads the
  // part it asked for, so the shape is named here once rather than guessed at each call site
  return runCommand<TimeAnswer>({ path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/time${path}`, method, body });
}

/**
 * Time (V-01 time entries, V-03 billable, V-04 rates, V-05 approval, V-06 time → invoice): log what
 * you did, for which customer or project and whether it is billable; submit it; owners and
 * accountants approve or send it back and keep the hourly rates; approved billable time becomes a
 * draft invoice for its customer (src/lib/timeEntries.ts, src/server/services/timeService.ts).
 */

/** AUP-08: an invoice made for these hours whose "mark invoiced" step has not succeeded yet, kept across remounts and reloads. */
const PENDING_KEY = 'lf.time.pendingInvoice';
type PendingInvoice = { id: string; number: string };
function pendingStore(): Record<string, PendingInvoice> {
  try { const raw = localStorage.getItem(PENDING_KEY); const v = raw ? JSON.parse(raw) : {}; return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}
function writePending(all: Record<string, PendingInvoice>): void {
  try { localStorage.setItem(PENDING_KEY, JSON.stringify(all)); } catch {
    // best-effort: in private mode or with a full store the invoice's own timeEntryKey still finds it
  }
}
function readPendingTimeInvoice(workspaceId: string, hours: string): PendingInvoice | undefined {
  const found = pendingStore()[`${workspaceId}|${hours}`];
  return found && typeof found.id === 'string' ? found : undefined;
}
function rememberPendingTimeInvoice(workspaceId: string, hours: string, invoice: PendingInvoice): void {
  writePending({ ...pendingStore(), [`${workspaceId}|${hours}`]: invoice });
}
function forgetPendingTimeInvoice(workspaceId: string, hours: string): void {
  const all = pendingStore(); delete all[`${workspaceId}|${hours}`]; writePending(all);
}
/** An invoice made for these hours that has lost one of their lines since, or bills one for longer or shorter than it is now, is not theirs any more: they are billed anew. */
const billsHours = (invoice: Invoice, entries: TimeEntry[]) => {
  const billed = new Map((invoice.items || []).map(line => {
    const made = (line as { metadata?: { timeEntryId?: string; minutes?: number } }).metadata;
    return [made?.timeEntryId, made?.minutes ?? entries.find(e => e.id === made?.timeEntryId)?.minutes] as const;
  }));
  return !(invoice.items || []).length || entries.every(e => billed.has(e.id) && billed.get(e.id) === e.minutes);
};
/** The stable key for a set of billable entries: their ids sorted, so the note matches regardless of list order. */
const hoursKey = (entries: TimeEntry[]) => entries.map(e => e.id).sort((a, b) => a.localeCompare(b)).join(',');

/** The same with how long each one is: a kept draft fits only the time it was made for. */
const hoursNow = (entries: TimeEntry[]) => hoursKey(entries.map(e => ({ ...e, id: `${e.id}=${e.minutes}` })));
/** What the next invoice of a customer takes: their approved time not billed yet, the oldest first. */
const nextToBill = (entries: TimeEntry[], customerId: string) => entries
  .filter(e => e.billable && e.status === 'approved' && !e.invoiceId && e.customerId === customerId)
  .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt)).slice(0, MAX_TIME_PER_INVOICE);

export default function TimeView() {
  const t = useArea(collaborationWords);
  // the log-time form offers the customers and projects it labels time with
  const listText = useArea(listsWords);
  const { loading } = useLedgerCollections('customers', 'projects', 'invoices');
  const dataHealth = useScreenDataHealth(['customers', 'projects']);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const uid = useAuthStore(s => s.user?.uid) || '';
  const role = useCurrentRole();
  const customers = useLedgerStore(s => s.customers);
  const projects = useLedgerStore(s => s.projects);
  const invoices = useLedgerStore(s => s.invoices);
  const dimensionNodes = useLedgerStore(s => s.dimensionNodes);
  const { addEntity } = useEntityOperations();
  const { people } = useHandOvers();
  const [entries, setEntries] = useState<TimeEntry[] | null>(null);
  const [rates, setRates] = useState<TimeRates | undefined>(undefined);
  const [canApprove, setCanApprove] = useState(false);
  const [failed, setFailed] = useState('');
  const [draft, setDraft] = useState({ date: getLocalDateISO(), duration: '', description: '', customerId: '', projectId: '', activityId: '', billable: true });
  const [billFor, setBillFor] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState('');
  const workspaceId = workspace?.id || '';
  const currency = workspace?.currency || openBooksCurrency();
  const canBill = ['owner', 'accountant', 'bookkeeper'].includes(role);
  const [loadCount, setLoadCount] = useState(0);
  // AUP-08: a draft kept after a refusal about the time itself. Once the reload arrives, if these hours are no
  // longer the same set, the draft's lines no longer match and its note (keyed by the old hours) would never be
  // found again: forget it and say so, instead of leaving a silent orphan. Same hours: kept, the next press re-links.
  const staleDraft = useRef<{ hours: string; now: string; customerId: string; number: string } | null>(null);

  useEffect(() => {
    if (!workspaceId) return;
    let live = true;
    call(workspaceId, '')
      .then(data => {
        if (!live) return;
        const fresh: TimeEntry[] = data.entries || [];
        setEntries(fresh); setRates(data.rates); setCanApprove(Boolean(data.canApprove)); setFailed('');
        const stale = staleDraft.current;
        if (!stale) return;
        staleDraft.current = null;
        if (hoursNow(nextToBill(fresh, stale.customerId)) !== stale.now) {
          forgetPendingTimeInvoice(workspaceId, stale.hours);
          toast.warning(collaborationWords.t('timeView.draftInvoiceNoLongerMatches', { number: stale.number }));
        }
      })
      .catch(err => { if (live) setFailed(err instanceof Error ? err.message : String(err)); });
    return () => { live = false; };
  }, [workspaceId, loadCount]);

  if (!workspace) return <div className="p-6 md:p-8"><h1 className="text-2xl font-bold text-[var(--text)]">{t('timeView.time')}</h1><p className="text-sm text-[var(--muted)]">{t('timeView.openWorkspaceLogTimeWhat')}</p></div>;
  const minutes = parseDuration(draft.duration);
  const input = { date: draft.date, minutes: minutes ?? 0, description: draft.description, billable: draft.billable, ...(draft.customerId ? { customerId: draft.customerId } : {}), ...(draft.projectId ? { projectId: draft.projectId } : {}), ...(draft.activityId ? { activityId: draft.activityId } : {}) };
  const kindsOfWork = activitiesOf((projects || []).find(p => p.id === draft.projectId));
  const problem = draft.duration && minutes === null ? t('timeView.howLong1301') : timeProblem(input);
  const customerName = (id?: string) => (customers || []).find(c => c.id === id)?.name || '';
  const projectName = (id?: string) => (projects || []).find(p => p.id === id)?.name || '';
  const workOf = (e: TimeEntry) => activityName(projects || [], e);
  const personName = (id: string) => (id === uid ? t('timeView.you') : people.find(p => p.uid === id)?.email || t('timeView.aTeammate'));
  const replace = (changed: TimeEntry[]) => setEntries(list => (list || []).map(e => changed.find(c => c.id === e.id) || e));
  const guard = async (key: string, work: () => Promise<void>) => {
    if (busy || pending) return;
    setPending(key);
    try { await work(); } finally { setPending(''); }
  };

  const log = async () => {
    setBusy(true);
    try {
      const data = await call(workspaceId, '', 'POST', input);
      const created = data.entry;
      if (!created) throw new Error(t('timeView.entryWasSavedButServer'));
      setEntries(list => [created, ...(list || [])]);
      setDraft(d => ({ ...d, duration: '', description: '' }));
    } catch (err) { toast.error(commandErrorMessage(err, uiLanguageNow())); } finally { setBusy(false); }
  };
  const move = async (list: TimeEntry[], to: 'submitted' | 'open' | 'approved', done: string, note?: string) => {
    try {
      const data = await call(workspaceId, '/move', 'POST', { entryIds: list.map(e => e.id), to, ...(note ? { note } : {}) });
      const answer = data.entries;
      if (!answer) throw new Error(t('timeView.moveWasSentButServer'));
      replace(answer);
      toast.success(done);
    } catch (err) { toast.error(commandErrorMessage(err, uiLanguageNow())); }
  };
  const sendBack = async (e: TimeEntry) => {
    const note = await askFor({ title: t('timeView.whatShouldChangeOptional'), button: t('timeView.sendBack') });
    if (note !== null) await move([e], 'open', t('timeView.sentBack'), note);
  };
  const remove = async (e: TimeEntry) => {
    try { await call(workspaceId, `/${encodeURIComponent(e.id)}`, 'DELETE'); setEntries(list => (list || []).filter(x => x.id !== e.id)); } catch (err) { toast.error(commandErrorMessage(err, uiLanguageNow())); }
  };

  const all = entries || [];
  const timeLabel = t(canApprove ? 'timeView.everyonesTimeTitle' : 'timeView.yourTimeTitle');
  const timeCaption = t(canApprove ? 'timeView.everyonesTime' : 'timeView.yourTime', { hours: formatDuration(all.reduce((sum, entry) => sum + entry.minutes, 0)) });
  const mineOpen = all.filter(e => e.person === uid && e.status === 'open');
  const waiting = all.filter(e => e.status === 'submitted');
  const billable = nextToBill(all, billFor);
  const billLater = all.filter(e => e.billable && e.status === 'approved' && !e.invoiceId && e.customerId === billFor).length - billable.length;
  const billCustomers = [...new Set(all.filter(e => e.billable && e.status === 'approved' && !e.invoiceId).map(e => e.customerId || ''))].filter(Boolean);
  const lines = invoiceLinesFromTime(billable, rates, projectLabelOf(projects || [], workspace?.dimensions || DEFAULT_WORKSPACE_DIMENSIONS, dimensionNodes || []), workOf);
  const billTotal = lines.reduce((s, l) => s + l.amountCents, 0);

  // #97: an invoice made for these hours whose "mark invoiced" step failed; a retry links that one
  // instead of making a second invoice for the same time
  const makeInvoice = async () => {
    if (!billFor || lines.length === 0) return;
    setBusy(true);
    const hours = hoursKey(billable);
    // AUP-08: the invoice made for these hours is found again after a remount or reload, both from this
    // browser's note and from the invoice itself (it names the time it was made from), so no second one is made
    // a noted invoice the loaded list shows as voided since is dropped, so a fresh one is made for these hours;
    // one not in the list (just made, or not loaded) is trusted, and a deleted one is dropped when linking says so
    const voided = (id: string) => (invoices || []).some(inv => inv.id === id && (inv.status === 'void' || !billsHours(inv, billable)));
    const noted = readPendingTimeInvoice(workspaceId, hours);
    if (noted && voided(noted.id)) forgetPendingTimeInvoice(workspaceId, hours);
    const pending = (noted && !voided(noted.id) ? noted : undefined)
      ?? (invoices || []).filter(inv => inv.metadata?.timeEntryKey === hours && inv.status !== 'void' && billsHours(inv, billable)).map(inv => ({ id: inv.id, number: String(inv.number || '') }))[0];
    try {
      if (pending) {
        try {
          await call(workspaceId, '/invoiced', 'POST', { entryIds: billable.map(e => e.id), invoiceId: pending.id });
        } catch (err) {
          // the invoice itself was deleted or voided since: forget it, so the next press makes a fresh invoice
          const code = err instanceof ServerCommandError ? (err.body as { code?: unknown } | undefined)?.code : undefined;
          if (code === 'INVOICE_MISSING' || code === 'INVOICE_VOID') {
            forgetPendingTimeInvoice(workspaceId, hours);
            throw new Error(t('timeView.draftInvoiceNoLongerUsable', { number: pending.number, commandErrorMessage: commandErrorMessage(err, uiLanguageNow()) }), { cause: err });
          }
          // some of the time changed (removed, sent back, linked elsewhere): keep the invoice and reload the time
          if (err instanceof ServerCommandError && (err.status === 404 || err.status === 409)) {
            staleDraft.current = { hours, now: hoursNow(billable), customerId: billFor, number: pending.number };
            setLoadCount(n => n + 1);
            throw new Error(t('timeView.someTimeChangedSinceList', { commandErrorMessage: commandErrorMessage(err, uiLanguageNow()), number: pending.number }), { cause: err });
          }
          throw err;
        }
        forgetPendingTimeInvoice(workspaceId, hours);
        setEntries(list => (list || []).map(e => (billable.some(b => b.id === e.id) ? { ...e, status: 'invoiced', invoiceId: pending.id } : e)));
        toast.success(t('timeView.timeLinkedDraftInvoice', { number: pending.number }));
        return;
      }
      const number = (await runCommand<{ number?: string }>({
        path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/next-number`,
        method: 'POST',
        body: { type: 'invoice' },
      })).number;
      if (!number) throw new Error(t('timeView.couldNotGetNextInvoice'));
      const today = getLocalDateISO();
      const ref = await addEntity('invoices', {
        number, customerId: billFor, customerName: customerName(billFor), date: today, dueDate: calculateDueDate(today, 'net_30'),
        amountCents: billTotal, amountPaidCents: 0, status: 'draft', currency, items: lines, metadata: { fromTime: true, timeEntryKey: hours },
      });
      if (!ref) return;
      rememberPendingTimeInvoice(workspaceId, hours, { id: ref.id, number });
      try {
        await call(workspaceId, '/invoiced', 'POST', { entryIds: billable.map(e => e.id), invoiceId: ref.id });
      } catch (err) {
        throw new Error(t('timeView.draftInvoiceWasSavedBut', { number, commandErrorMessage: commandErrorMessage(err, uiLanguageNow()) }), { cause: err });
      }
      forgetPendingTimeInvoice(workspaceId, hours);
      setEntries(list => (list || []).map(e => (billable.some(b => b.id === e.id) ? { ...e, status: 'invoiced', invoiceId: ref.id } : e)));
      toast.success(t(lines.length === 1 ? 'timeView.draftInvoiceMadeFrom1' : 'timeView.draftInvoiceMadeFromTime', { number, amount: formatCurrency(billTotal, currency), count: lines.length }));
    } catch (err) { toast.error(commandErrorMessage(err, uiLanguageNow())); } finally { setBusy(false); }
  };

  return (
    <div className="h-full overflow-auto p-6 md:p-8">
      <div className="max-w-5xl mx-auto space-y-5">
        <ScreenDataNotice failedKeys={dataHealth.failedKeys} message={dataHealth.message} onRetry={dataHealth.retry} what={t('timeView.screen')} />
        <header className="space-y-1">
          <h1 className="text-2xl font-bold text-[var(--text)] flex items-center gap-2"><Clock className="w-6 h-6" aria-hidden="true" /> {t('timeView.time')}</h1>
          <p className="text-sm text-[var(--muted)]">{t('timeView.logWhatYouWorkedSubmit')}</p>
        </header>

        <fieldset disabled={busy} className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3 text-sm">
          <legend className="px-1 font-semibold text-[var(--text)]">{t('timeView.logTime')}</legend>
          <TimeTimer workspaceId={workspaceId} description={draft.description} onStop={(m, d) => setDraft(x => ({ ...x, date: getLocalDateISO(), duration: formatDuration(m), description: x.description || d }))} />
          <div className="flex flex-wrap gap-3">
            <label className="flex flex-col gap-1 text-[var(--muted)]">{t('timeView.day')}<input type="date" value={draft.date} onChange={e => setDraft(d => ({ ...d, date: e.target.value }))} className={['input-field', field].filter(Boolean).join(' ')} /></label>
            <label className="flex flex-col gap-1 text-[var(--muted)]">{t('timeView.howLong')}<input value={draft.duration} placeholder="1:30" onChange={e => setDraft(d => ({ ...d, duration: e.target.value }))} className={`input-field ${field} w-24`} /></label>
            <label className="flex flex-col gap-1 text-[var(--muted)] flex-1 min-w-60">{t('timeView.whatWasDone')}<input value={draft.description} maxLength={MAX_DESCRIPTION} onChange={e => setDraft(d => ({ ...d, description: e.target.value }))} className={['input-field', field].filter(Boolean).join(' ')} /></label>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-[var(--muted)]">{t('timeView.customer')}
              <select value={draft.customerId} onChange={e => setDraft(d => ({ ...d, customerId: e.target.value }))} className={['input-field', field].filter(Boolean).join(' ')}>
                <option value="">{t('timeView.none')}</option>
                {[...(customers || [])].sort((a, b) => a.name.localeCompare(b.name)).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-[var(--muted)]">{t('timeView.project')}
              <select value={draft.projectId} onChange={e => setDraft(d => ({ ...d, projectId: e.target.value, activityId: '' }))} className={['input-field', field].filter(Boolean).join(' ')}>
                <option value="">{t('timeView.none')}</option>
                {(projects || []).filter(p => p.status !== 'archived').map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
            {kindsOfWork.length > 0 && (
              <label className="flex flex-col gap-1 text-[var(--muted)]">{t('timeView.kindOfWork')}
                <select value={draft.activityId} onChange={e => setDraft(d => ({ ...d, activityId: e.target.value }))} className={['input-field', field].filter(Boolean).join(' ')}>
                  <option value="">{t('timeView.none')}</option>
                  {kindsOfWork.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              </label>
            )}
            <label className="flex items-center gap-2 text-[var(--text)]"><input type="checkbox" checked={draft.billable} onChange={e => setDraft(d => ({ ...d, billable: e.target.checked }))} />{t('timeView.billable')}</label>
            <AsyncButton type="button" disabled={Boolean(problem)} loading={busy} onClick={() => log()} loadingText={commonWords.t('saving')}>{t('timeView.log')}</AsyncButton>
          </div>
          {(draft.duration || draft.description) && problem && <p role="status" className="text-xs text-[var(--warn)] dark:text-[var(--warn)]">{problem}</p>}
        </fieldset>

        {failed && <p role="alert" className="text-sm text-[var(--neg)]">{failed}</p>}
        {!entries && !failed && <LoadingState what={t('timeView.loggedTime')} />}

        {mineOpen.length > 0 && (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span className="text-[var(--text)]">{t('timeView.yourEntriesNotSubmittedH', { count: mineOpen.length, duration: formatDuration(mineOpen.reduce((s, e) => s + e.minutes, 0)) })}</span>
            <AsyncButton type="button" variant="secondary" loading={pending === 'submit'} disabled={busy || Boolean(pending)} onClick={() => guard('submit', () => move(mineOpen, 'submitted', t('timeView.submittedApproval')))} loadingText={commonWords.t('sending')}>{t('timeView.submitMyTime')}</AsyncButton>
          </div>
        )}

        {canApprove && waiting.length > 0 && (
          <section aria-label={t('timeView.waitingApproval')} className="rounded-xl border border-[var(--warn-line)] bg-[var(--warn-soft)] p-4 space-y-2 text-sm">
            <h2 className="font-semibold text-[var(--text)]">{t('timeView.waitingApproval2', { count: waiting.length })}</h2>
            <ul className="space-y-1">
              {waiting.map(e => (
                <li key={e.id} className="flex flex-wrap items-center justify-between gap-2">
                  <span><bdi>{personName(e.person)}</bdi> · {formatDate(e.date)} · {formatDuration(e.minutes)} h · <bdi>{e.description}</bdi>{e.customerId ? ` · ${customerName(e.customerId)}` : ''}</span>
                  <span className="flex gap-2 text-xs">
                    <AsyncButton type="button" variant="ghost" size="sm" loading={pending === `approve:${e.id}`} disabled={busy || Boolean(pending)} onClick={() => guard(`approve:${e.id}`, () => move([e], 'approved', t('timeView.approvedOne')))} className="text-[var(--pos)] link-affordance" loadingText={commonWords.t('approving')}>{t('timeView.approve')}<span className="sr-only"> {e.description}</span></AsyncButton>
                    <AsyncButton type="button" variant="ghost" size="sm" loading={pending === `send:${e.id}`} disabled={busy || Boolean(pending)} onClick={() => guard(`send:${e.id}`, () => sendBack(e))} className="text-[var(--neg)] link-affordance" loadingText={commonWords.t('sending')}>{t('timeView.sendBack')}<span className="sr-only"> {e.description}</span></AsyncButton>
                  </span>
                </li>
              ))}
            </ul>
            <AsyncButton type="button" loading={pending === 'approveAll'} disabled={busy || Boolean(pending)} onClick={() => guard('approveAll', () => move(waiting, 'approved', t('timeView.approved', { count: waiting.length })))} loadingText={commonWords.t('approving')}>{t('timeView.approveAll')}</AsyncButton>
          </section>
        )}

        {entries && (
          <section aria-label={timeLabel}><h2 className="font-semibold">{timeCaption}</h2>
            <TanStackDataGrid
            data={all}
            getRowId={(e) => e.id}
            emptyState={
              loading ? (
                <LoadingState what={t('timeView.loggedTime')} />
              ) : (
                <EmptyState
                  title={t('timeView.noTimeLoggedYet')}
                  description={t('timeView.hoursLoggedAboveShowHere')}
                />
              )
            }
            caption={timeCaption}
            columnScope="time"
            columnLabel={timeLabel}
            rowHeaderColumn="what"
            hidePaginationOnSinglePage

            columns={[
              { id: 'day', header: listText('list.day'), accessorFn: (e) => e.date, cell: ({ row: { original: e } }) => <div className="font-mono">{formatDate(e.date)}</div> },
              ...(canApprove
                ? [{ id: 'who', header: listText('list.who'), accessorFn: (e) => personName(e.person), cell: ({ row: { original: e } }) => <bdi>{personName(e.person)}</bdi> }] satisfies ColumnDef<TimeEntry>[]
                : []),
              {
                id: 'what', header: listText('list.what'), accessorFn: (e) => e.description,
                cell: ({ row: { original: e } }) => (
                  <>
                    <bdi>{e.description}</bdi>
                    <span className="text-xs text-[var(--muted)]">
                      {[customerName(e.customerId), projectName(e.projectId), workOf(e), e.billable ? t('timeView.billable') : '']
                        .filter(Boolean)
                        .map((x) => ` · ${x}`)
                        .join('')}
                    </span>
                    {e.note && (
                      <span className="block text-xs text-[var(--neg)]">
                        {fillNodes(t('timeView.sentBack2'), { note: <bdi>{e.note}</bdi> })}
                      </span>
                    )}
                  </>
                ),
              },
              {
                id: 'hours', header: listText('list.hours'), accessorFn: (e) => e.minutes,
                cell: ({ row: { original: e } }) => <div className="text-right font-mono">{formatDuration(e.minutes)}</div>,
              },
              ...(rates
                ? [
                    {
                      id: 'value', header: listText('list.value'), accessorFn: (e) => (e.billable ? entryValueCents(e, rates) : 0),
                      cell: ({ row: { original: e } }) => <div className="text-right font-mono">{e.billable ? formatCurrency(entryValueCents(e, rates), currency) : ''}</div>,
                    },
                  ] satisfies ColumnDef<TimeEntry>[]
                : []),
              { id: 'status', header: listText('list.status'), accessorFn: (e) => e.status, cell: ({ row: { original: e } }) => STATUS_LABEL[e.status] },
              {
                id: 'remove',
                header: listText('list.remove'),
                cell: ({ row: { original: e } }) => (
                  <div className="text-right">
                    {((e.person === uid && e.status === 'open') || (canApprove && e.status !== 'invoiced')) && (
                      <AsyncButton type="button" variant="ghost" size="sm" loading={pending === `remove:${e.id}`} disabled={busy || Boolean(pending)} onClick={() => guard(`remove:${e.id}`, () => remove(e))} className="text-xs text-[var(--neg)] link-affordance" loadingText={commonWords.t('deleting')}>
                        {t('tasksView.remove')}
                        <span className="sr-only">
                          {' '}
                          {t('timeView.on', { description: e.description, date: formatDate(e.date) })}
                        </span>
                      </AsyncButton>
                    )}
                  </div>
                ),
              },
            ]}
          /></section>
        )}

        {canBill && billCustomers.length > 0 && (
          <section aria-label={t('timeView.billApprovedTime')} className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-2 text-sm">
            <h2 className="font-semibold text-[var(--text)]">{t('timeView.billApprovedTime')}</h2>
            <label className="flex items-center gap-2 text-[var(--muted)]">{t('timeView.customer')}
              <select value={billFor} onChange={e => setBillFor(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')}>
                <option value="">{t('tasksView.choose')}</option>
                {billCustomers.map(id => <option key={id} value={id}>{customerName(id) || id}</option>)}
              </select>
            </label>
            {billFor && <p className="text-[var(--text)]">{t(lines.length === 1 ? rates && lines.some(l => l.rateCents === 0) ? 'timeView.1EntrySomeHaveNo' : 'timeView.1Entry' : rates && lines.some(l => l.rateCents === 0) ? 'timeView.entriesSomeHaveNoRate' : 'timeView.entries', { count: lines.length, amount: formatCurrency(billTotal, currency) })}</p>}
            {billLater > 0 && <p className="text-[var(--muted)]">{t('timeView.restOnNextInvoice', { count: billLater })}</p>}
            <AsyncButton type="button" disabled={!billFor || lines.length === 0} loading={busy} onClick={() => makeInvoice()} loadingText={commonWords.t('saving')}>{t('timeView.makeDraftInvoice')}</AsyncButton>
          </section>
        )}

        {canApprove && rates && <TimeRatesPanel workspaceId={workspaceId} rates={rates} onSaved={setRates} people={people} />}
      </div>
    </div>
  );
}
