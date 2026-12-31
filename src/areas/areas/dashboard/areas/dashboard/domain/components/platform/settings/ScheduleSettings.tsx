import { formatDate } from '../../../lib/utils';
import { runCommand, ServerCommandError } from '../../../lib/runCommand';
import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, HelpCircle } from 'lucide-react';
import { describeSchedule, type ScheduledJobView, type ScheduleRecord } from '../../../lib/jobSchedule';
import { SCHEDULED_WORK } from '../../../lib/scheduledWork';
import { scheduledWork } from '../../../locales/areas/scheduled-work';
import { useArea } from '../../../locales/useArea';
import AutomationStopSetting from '../AutomationStopSetting';
import RecordMatchesSetting from '../RecordMatchesSetting';
import ScheduledWorkSetting from '../ScheduledWorkSetting';
import DailyRoundSetting from '../../../areas/assistant/ui/DailyRoundSetting';
import { appHelpWords } from '../../../locales/areas/app-help';
import { settingsRulesWords } from '../../../locales/areas/settings-rules';

/**
 * Settings → Schedule (BB-06): what the daily run takes care of, when it last did it, whether anything
 * in it went wrong, and when it is next due, and the daily work an owner can turn on. The run itself is read-only, because when jobs run is the installation's
 * schedule (`vercel.json`'s cron) and not a workspace setting — a switch here would promise something
 * the app cannot do. Nothing to fix from this screen either: a job that failed is fixed by what it
 * failed about, which is written next to its name.
 */
const OUTCOME_ICON = { ok: CheckCircle2, failed: AlertTriangle, unknown: HelpCircle } as const;
const OUTCOME_WORD = { get ok() { return settingsRulesWords.t('scheduleSettings.ran'); }, get failed() { return settingsRulesWords.t('scheduleSettings.wentWrong'); }, get unknown() { return settingsRulesWords.t('scheduleSettings.notReported'); } } as const;

// The response crosses an HTTP boundary: a success status alone does not make its contents safe to render.
const isText = (value: unknown) => value === undefined || value === null || typeof value === 'string';
const isMoment = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value) && Number.isFinite(Date.parse(value));
function isScheduleRecord(value: unknown): value is ScheduleRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { run, cronConfigured, now } = value as Record<string, unknown>;
  if (typeof cronConfigured !== 'boolean' || !isMoment(now)) return false;
  if (run === null) return true;
  if (!run || typeof run !== 'object' || Array.isArray(run)) return false;
  const { startedAt, finishedAt, status, failedJobs, results } = run as Record<string, unknown>;
  return isText(startedAt) && isText(status) && (!finishedAt || isMoment(finishedAt)) &&
    (failedJobs === undefined || failedJobs === null || (Array.isArray(failedJobs) && failedJobs.every(id => typeof id === 'string'))) &&
    (results === undefined || results === null || (typeof results === 'object' && !Array.isArray(results) && Object.values(results).every(isText)));
}

function JobRow({ job }: { job: ScheduledJobView }) {
  const Icon = OUTCOME_ICON[job.outcome];
  return (
    <li className="flex items-start gap-3 py-2 border-t border-[var(--line)] first:border-t-0">
      <Icon aria-hidden="true" className={`mt-0.5 h-4 w-4 shrink-0 ${job.outcome === 'ok' ? 'text-[var(--pos)]' : job.outcome === 'failed' ? 'text-[var(--neg)]' : 'text-[var(--muted)]'}`} />
      <div className="min-w-0">
        <p className="text-sm font-bold text-[var(--text)]">
          {job.name}
          <span className="ml-2 text-xs font-black uppercase tracking-widest text-[var(--muted)]">{OUTCOME_WORD[job.outcome]}</span>
        </p>
        <p className="text-xs text-[var(--muted)]">{job.what}</p>
        {job.detail && <p className={`text-xs ${job.outcome === 'failed' ? 'text-[var(--neg)]' : 'text-[var(--muted)]'}`}>{job.detail}</p>}
      </div>
    </li>
  );
}

export default function ScheduleSettings() {
  const words = useArea(settingsRulesWords);
  const t = useArea(scheduledWork);
  useArea(appHelpWords); // describeSchedule's sentences: drawn again when their language arrives
  const [record, setRecord] = useState<ScheduleRecord | null>(null);
  const schedule = record && describeSchedule({ ...record, now: new Date(record.now) });
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const data = await runCommand<{ status?: string; message?: string; schedule?: unknown }>({ path: '/api/v1/schedule' });
        if (!live) return;
        if (!data || data.status !== 'ok' || !isScheduleRecord(data.schedule)) throw new Error(settingsRulesWords.t('scheduleSettings.invalidScheduleResponse'));
        setRecord(data.schedule);
      } catch (err) {
        // the server's own sentence when it answered, our words when it did not answer at all.
        // A refusal arrives as ServerCommandError carrying that sentence; a dead connection does not.
        const answered = err instanceof ServerCommandError ? err.message : '';
        if (live) setError(answered || settingsRulesWords.t('scheduleSettings.scheduleCouldNotBeRead'));
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => { live = false; };
  }, []);

  const stateClass = schedule?.state === 'ok'
    ? 'border-[var(--pos)]/30 bg-[var(--pos)]/10 text-[var(--pos)]'
    : schedule?.state === 'not_configured' || schedule?.state === 'never'
      ? 'border-[var(--line)] bg-[var(--surface)] text-[var(--text)]'
      : 'border-[var(--neg)]/30 bg-[var(--neg)]/10 text-[var(--neg)]';

  return (
    <section aria-labelledby="schedule-title" className="p-6 bg-[var(--surface)] border border-[var(--line)] rounded-xl space-y-4">
      <div className="space-y-1">
        <h2 id="schedule-title" className="text-base font-black text-[var(--text)] uppercase tracking-tight">{words('scheduleSettings.schedule')}</h2>
        <p className="text-xs text-[var(--muted)] max-w-2xl">
          {words('scheduleSettings.onceDayServerDoesWork')}
        </p>
      </div>

      {loading && <p role="status" className="text-xs text-[var(--muted)]">{words('scheduleSettings.readingLastRun')}</p>}
      {!loading && error && (
        <p role="alert" className="rounded-lg border border-[var(--neg)]/30 bg-[var(--neg)]/10 p-3 text-xs text-[var(--neg)]">{error}</p>
      )}
      {!loading && !error && schedule && (
        <>
          <div className={`rounded-lg border p-3 ${stateClass}`} role="status">
            <p className="text-sm font-bold">{schedule.headline}</p>
            <p className="mt-0.5 text-xs">{schedule.detail}</p>
            <p className="mt-1 flex items-center gap-1.5 text-xs">
              <Clock aria-hidden="true" className="h-3.5 w-3.5" />
              {words('scheduleSettings.nextRunDueUtc', { nextRunAt: formatDate(schedule.nextRunAt.slice(0, 10)), nextRunAt2: schedule.nextRunAt.slice(11, 16) })}
            </p>
          </div>
          <ul className="rounded-lg border border-[var(--line)] bg-[var(--ink)] px-3 py-1">
            {schedule.jobs.map(job => <JobRow key={job.id} job={job} />)}
          </ul>
          {schedule.state === 'not_configured' && (
            <p className="text-xs text-[var(--muted)]">
              {words('scheduleSettings.whoeverRunsInstallationSetsCron')}
              <code className="mx-1 rounded bg-[var(--ink)] px-1 py-0.5 font-mono">vercel.json</code>
              {words('scheduleSettings.sameEveryWorkspace')}
            </p>
          )}
        </>
      )}

      <div className="rounded-lg border border-[var(--line)] p-3">
        <h3 className="text-sm font-bold text-[var(--text)]">{t('title')}</h3>
        <p className="text-xs text-[var(--muted)]">{t('intro')}</p>
        <ScheduledWorkSetting works={SCHEDULED_WORK} />
      </div>
      <DailyRoundSetting />
      <RecordMatchesSetting />
      <AutomationStopSetting />
    </section>
  );
}
