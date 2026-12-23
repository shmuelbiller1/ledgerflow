import { runCommand, commandErrorMessage } from '../../../lib/runCommand';
import InlineEdit from '../../ui/InlineEdit';
import { listCompletions, suggestionsFrom } from '../../../lib/inlineEdit';
import { uiLanguageNow } from '../../../lib/i18n/uiLanguageNow';
import React, { useRef, useState } from 'react';
import { CalendarClock, Send, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { getIdToken } from '../../../firebase';
import { saveWorkspaceSettings } from '../../../lib/workspaceSettingsSave';
import {
  MAX_SCHEDULES, SCHEDULED_REPORTS, WEEKDAYS, lastFinishedPeriod, parseRecipients, scheduleProblem, sendDayLabel,
  type ReportFrequency, type ScheduledReport, type ScheduledReportKind } from '../../../lib/scheduledReports';
import { getLocalDateISO } from '../../../lib/utils';
import { workspaceScope } from '../../../lib/serverAction';
import { settingsWords } from '../../../locales/areas/settings';
import { useArea } from '../../../locales/useArea';

/**
 * Settings → Scheduled reports (K-28): a report emailed by itself after each finished week (Monday to
 * Sunday) or month, with the figures in the email and a spreadsheet attached. Owners and accountants
 * add, remove and send one now; the daily job sends the rest, each period once.
 */
const field = 'px-2 py-1.5 text-sm border border-[var(--line)] rounded bg-[var(--panel)] text-[var(--text)]';

export default function ScheduledReportsSettings() {
  const t = useArea(settingsWords);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const workspaces = useAuthStore(s => s.workspaces);
  const setWorkspaces = useAuthStore(s => s.setWorkspaces);
  const userEmail = useAuthStore(s => s.user?.email) || '';
  const role = useCurrentRole();
  const canChange = role === 'owner' || role === 'accountant';
  const schedules = workspace?.scheduledReports || [];
  // I-23: the addresses these schedules already send to, most used first, and the signed-in person's; the box is
  // a comma-separated list, so a suggestion adds one address to those typed
  const knownRecipients = [...new Set([...suggestionsFrom(schedules, x => x.recipients, 200), ...(userEmail ? [userEmail] : [])].map(e => e.toLowerCase()))];
  const [report, setReport] = useState<ScheduledReportKind>('profit-and-loss');
  const [frequency, setFrequency] = useState<ReportFrequency>('monthly');
  const [sendDay, setSendDay] = useState(1); // C-86: Monday / the 1st
  const [recipients, setRecipients] = useState(userEmail);
  const [busy, setBusy] = useState('');
  // R-3: the email the new schedule would send for its last finished period, before saving it
  const latestPreview = useRef('');
  const [preview, setPreview] = useState<{ subject: string; html: string; attachments: string[] } | null>(null);
  // a preview belongs to the report and frequency it was asked for: changing either drops it, and a reply still on its way is ignored
  const dropPreview = () => { latestPreview.current = ''; setPreview(null); };
  const showPreview = async () => {
    if (!workspace?.id) return;
    // a reply for another workspace or report (the user switched while it loaded) is not shown
    const scope = workspaceScope(() => useAuthStore.getState().currentWorkspaceId);
    const asked = `${report}|${frequency}`;
    const isCurrent = () => scope.isCurrent() && latestPreview.current === asked;
    latestPreview.current = asked;
    setBusy('preview');
    try {
      const token = await getIdToken().catch(() => null);
      const data = await runCommand<{ html?: unknown; subject?: unknown; attachments?: unknown }>({
        path: `/api/v1/workspaces/${encodeURIComponent(workspace.id)}/report-schedules/preview`,
        method: 'POST',
        token,
        body: { report, frequency } });
      if (typeof data.html !== 'string') throw new Error(t('brandingSettings.previewCouldNotBeMade'));
      if (!isCurrent()) return;
      setPreview({ subject: String(data.subject || ''), html: data.html, attachments: Array.isArray(data.attachments) ? data.attachments.map(String) : [] });
    } catch (err) {
      if (!isCurrent()) return;
      setPreview(null);
      toast.error(commandErrorMessage(err, uiLanguageNow()));
    } finally {
      setBusy('');
    }
  };

  const save = async (next: ScheduledReport[], message: string) => {
    if (!workspace?.id) return false;
    setBusy('save');
    try {
      await saveWorkspaceSettings(workspace.id, { scheduledReports: next });
      setWorkspaces(workspaces.map(w => (w.id === workspace.id ? { ...w, scheduledReports: next } : w)));
      toast.success(message);
      return true;
    } catch {
      toast.error(t('scheduledReportsSettings.couldNotSaveOwnersAccountants'));
      return false;
    } finally {
      setBusy('');
    }
  };

  const add = async () => {
    const schedule: ScheduledReport = { id: `sr_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, report, frequency, recipients: parseRecipients(recipients), ...(sendDay !== 1 ? { sendDay } : {}) };
    const problem = scheduleProblem(schedule);
    if (problem) { toast.error(problem); return; }
    if (schedules.length >= MAX_SCHEDULES) { toast.error(t('scheduledReportsSettings.mostScheduledReports', { maxSchedules: MAX_SCHEDULES })); return; }
    await save([...schedules, schedule], t('scheduledReportsSettings.willBeEmailed', { scheduledReports: SCHEDULED_REPORTS[report], sendDayLabel: sendDayLabel(schedule) }));
  };

  const sendNow = async (s: ScheduledReport) => {
    if (!workspace?.id) return;
    setBusy(s.id);
    try {
      const token = await getIdToken().catch(() => null);
      const data = await runCommand<{ sent?: number; failed?: string[]; period?: { label: string } }>({
        path: `/api/v1/workspaces/${encodeURIComponent(workspace.id)}/report-schedules/${encodeURIComponent(s.id)}/send-now`,
        method: 'POST',
        token });
      if (data.failed?.length) toast.error(t('scheduledReportsSettings.sentNotSent', { sent: String(data.sent), failed: data.failed.join(', ') }));
      else toast.success(data.sent === 1 ? t('scheduledReportsSettings.sent1Address', { label: String(data.period?.label) }) : t('scheduledReportsSettings.sentAddresses', { sent: String(data.sent), label: String(data.period?.label) }));
    } catch (err) {
      toast.error(commandErrorMessage(err, uiLanguageNow()));
    } finally {
      setBusy('');
    }
  };

  const nextLabel = (s: ScheduledReport) => {
    const p = lastFinishedPeriod(s.frequency, getLocalDateISO());
    return s.frequency === 'weekly' ? t('scheduledReportsSettings.weeklyMondaySundaySentLast', { sendDayLabel: sendDayLabel(s), label: p.label }) : t('scheduledReportsSettings.monthlySentLast', { sendDayLabel: sendDayLabel(s), label: p.label });
  };

  return (
    <section aria-labelledby="scheduled-reports-title" className="space-y-4">
      <div>
        <h2 id="scheduled-reports-title" className="text-lg font-bold text-[var(--text)] flex items-center gap-2"><CalendarClock className="w-5 h-5" aria-hidden="true" /> {t('scheduledReportsSettings.scheduledReports')}</h2>
        <p className="text-sm text-[var(--muted)]">{t('scheduledReportsSettings.reportEmailedItselfAfterEach')}</p>
      </div>

      {schedules.length === 0 ? (
        <p className="text-sm text-[var(--muted)]">{t('scheduledReportsSettings.noScheduledReportsYet')}</p>
      ) : (
        <ul className="divide-y divide-[var(--line)] rounded-xl border border-[var(--line)] bg-[var(--surface)]">
          {schedules.map(s => (
            <li key={s.id} className="p-3 text-sm flex flex-wrap items-center gap-3">
              <span className="font-semibold text-[var(--text)]">{SCHEDULED_REPORTS[s.report] || s.report}</span>
              <span className="text-xs text-[var(--muted)] flex-1">{nextLabel(s)} {t('scheduledReportsSettings.to')} <InlineEdit
                value={s.recipients.join(', ')}
                display={<bdi>{s.recipients.join(', ')}</bdi>}
                label={t('scheduledReportsSettings.whoSent', { scheduledReports: SCHEDULED_REPORTS[s.report] || s.report, frequency: s.frequency })}
                canEdit={canChange && !busy}
                suggestions={draft => listCompletions(draft, knownRecipients)}
                validate={next => scheduleProblem({ ...s, recipients: parseRecipients(String(next)) })}
                onSave={async next => {
                  // I-22: the addresses change in place; a refusal keeps what was typed open
                  const changed = { ...s, recipients: parseRecipients(String(next)) };
                  if (!await save(schedules.map(x => (x.id === s.id ? changed : x)), t('scheduledReportsSettings.nowGoes', { scheduledReports: SCHEDULED_REPORTS[s.report], recipients: changed.recipients.join(', ') }))) throw new Error(t('scheduledReportsSettings.notSaved'));
                }}
              /></span>
              {canChange && (
                <>
                  <button type="button" disabled={Boolean(busy)} onClick={() => void sendNow(s)} aria-label={t('scheduledReportsSettings.sendNow', { scheduledReports: SCHEDULED_REPORTS[s.report] })}
                    className="text-xs font-semibold text-[var(--brass-text)] dark:text-[var(--brass-text)] hover:underline inline-flex items-center gap-1 disabled:opacity-50">
                    <Send className="w-3.5 h-3.5" aria-hidden="true" /> {busy === s.id ? t('scheduledReportsSettings.sending') : t('scheduledReportsSettings.sendNow2')}
                  </button>
                  <button type="button" disabled={Boolean(busy)} onClick={() => void save(schedules.filter(x => x.id !== s.id), t('scheduledReportsSettings.noLongerEmailed', { scheduledReports: SCHEDULED_REPORTS[s.report] }))}
                    aria-label={t('scheduledReportsSettings.stop', { scheduledReports: SCHEDULED_REPORTS[s.report], frequency: s.frequency })} className="text-[var(--muted)] hover:text-[var(--neg)] disabled:opacity-50">
                    <Trash2 className="w-4 h-4" aria-hidden="true" />
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      {canChange ? (
        <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3 space-y-3">
          <h3 className="text-sm font-semibold text-[var(--text)]">{t('scheduledReportsSettings.addScheduledReport')}</h3>
          <div className="flex flex-wrap items-end gap-3 text-sm">
            <label className="flex flex-col gap-1">
              <span className="text-xs text-[var(--muted)]">{t('scheduledReportsSettings.report')}</span>
              <select value={report} onChange={e => { dropPreview(); setReport(e.target.value as ScheduledReportKind); }} className={['input-field', field].filter(Boolean).join(' ')}>
                {(Object.keys(SCHEDULED_REPORTS) as ScheduledReportKind[]).map(k => <option key={k} value={k}>{SCHEDULED_REPORTS[k]}</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-xs text-[var(--muted)]">{t('scheduledReportsSettings.howOften')}</span>
              <select value={frequency} onChange={e => { dropPreview(); setFrequency(e.target.value === 'weekly' ? 'weekly' : 'monthly'); setSendDay(1); }} className={['input-field', field].filter(Boolean).join(' ')}>
                <option value="monthly">{t('scheduledReportsSettings.monthlyMonthBefore')}</option>
                <option value="weekly">{t('scheduledReportsSettings.weeklyWeekBeforeMondaySunday')}</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-xs text-[var(--muted)]">{t('scheduledReportsSettings.send')}</span>
              <select value={sendDay} onChange={e => setSendDay(Number(e.target.value))} className={['input-field', field].filter(Boolean).join(' ')}>
                {frequency === 'weekly'
                  ? WEEKDAYS.map((name, i) => <option key={name} value={i + 1}>{name}</option>)
                  : Array.from({ length: 28 }, (_, i) => <option key={i + 1} value={i + 1}>{sendDayLabel({ frequency: 'monthly', sendDay: i + 1 }).replace(' of each month', '').replace('on the ', 'the ')}</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1 flex-1 min-w-[14rem]">
              <span className="text-xs text-[var(--muted)]">{t('scheduledReportsSettings.emailCommasBetweenAddresses')}</span>
              <input value={recipients} onChange={e => setRecipients(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} dir="ltr" placeholder={t('scheduledReportsSettings.youExampleComAccountantExample')} />
            </label>
            <button type="button" disabled={Boolean(busy)} onClick={() => void showPreview()} className="px-3 py-1.5 rounded border border-[var(--line)] font-semibold disabled:opacity-50">{busy === 'preview' ? t('scheduledReportsSettings.makingPreview') : t('scheduledReportsSettings.preview')}</button>
            <button type="button" disabled={Boolean(busy)} onClick={() => void add()} className="px-3 py-1.5 rounded bg-[var(--brass)] text-[var(--on-brass)] font-semibold disabled:opacity-50">{t('scheduledReportsSettings.add')}</button>
          </div>
          {preview && (
            <div className="space-y-2" data-testid="schedule-preview">
              <p className="text-sm"><span className="text-[var(--muted)]">{t('emailSettings.subject2')}</span> <bdi>{preview.subject}</bdi></p>
              {preview.attachments.length > 0 && <p className="text-xs text-[var(--muted)]">{t('scheduledReportsSettings.attached', { attachments: preview.attachments.join(', ') })}</p>}
              {/* the email body exactly as sent, in a sandbox that runs no script */}
              <iframe title={t('scheduledReportsSettings.emailPreview')} sandbox="" srcDoc={preview.html} className="w-full h-96 rounded border border-[var(--line)] bg-[var(--panel)]" />
            </div>
          )}
        </div>
      ) : (
        <p className="text-xs text-[var(--muted)]">{t('scheduledReportsSettings.ownersAccountantsAddChangeScheduled')}</p>
      )}
    </section>
  );
}
