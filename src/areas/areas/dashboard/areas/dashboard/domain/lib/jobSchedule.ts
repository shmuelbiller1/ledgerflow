/**
 * The daily run, in words (BB-06): which jobs it covers, what each one is for, and whether the last
 * run went through. Nothing here decides when anything runs — that is the installation's schedule
 * (src/server/jobs/jobRegistry.ts: `vercel.json`'s cron calls `/api/cron/daily`, a standalone server
 * runs the same list on its own timer) — this is the reading of it for the Settings → Schedule screen, so a person can see whether a reminder is late because the
 * job did not run rather than because nothing was due.
 *
 * It is deliberately a list of *what is promised*, kept next to the list of what runs:
 * `src/tests/job-schedule.test.ts` fails if a job is in the registry and not here, or here and not in
 * the registry, so the screen cannot quietly start describing a schedule that no longer exists.
 */
import { addDaysYMD } from './fiscalCalendar';
import { formatTzDate } from './calendarDate';
import { appHelpWords } from '../locales/areas/app-help';

/** when the daily run is set for, in UTC — `vercel.json`'s cron, checked against this in a test */
export const DAILY_RUN_AT_UTC = { hour: 6, minute: 10 } as const;
const DUE_AT_UTC = `${String(DAILY_RUN_AT_UTC.hour).padStart(2, '0')}:${String(DAILY_RUN_AT_UTC.minute).padStart(2, '0')}`;
/** a run older than this is late: once a day, with room for a day of outages */
export const DAILY_LATE_HOURS = 36;

export interface DailyJobDescriptor {
  id: string;
  /** what to call it on the screen */
  name: string;
  /** what it does, in the words a person reads */
  what: string;
}

export const DAILY_JOBS: DailyJobDescriptor[] = [
  { id: 'maintenance', get name() { return appHelpWords.t('jobSchedule.keepingDataFromGrowing'); }, get what() { return appHelpWords.t('jobSchedule.jobLogsOlderThan90'); } },
  { id: 'recurring', get name() { return appHelpWords.t('jobSchedule.recurringInvoicesBills'); }, get what() { return appHelpWords.t('jobSchedule.draftCopyMadeEverySchedule'); } },
  { id: 'errorDigest', get name() { return appHelpWords.t('jobSchedule.whatWentWrong'); }, get what() { return appHelpWords.t('jobSchedule.oneEmailTeamErrorsLast'); } },
  { id: 'notifications', get name() { return appHelpWords.t('jobSchedule.teamNoticesOverdueLetters'); }, get what() { return appHelpWords.t('jobSchedule.customersToldAboutInvoicesHave'); } },
  { id: 'reminders', get name() { return appHelpWords.t('jobSchedule.invoiceReminders'); }, get what() { return appHelpWords.t('jobSchedule.remindersEachWorkspaceAskedSpacing'); } },
  { id: 'statements', get name() { return appHelpWords.t('jobSchedule.monthlyStatements'); }, get what() { return appHelpWords.t('jobSchedule.onceMonthEveryCustomerSomething'); } },
  { id: 'scheduledReports', get name() { return appHelpWords.t('jobSchedule.scheduledReports'); }, get what() { return appHelpWords.t('jobSchedule.eachReportSetSettingsScheduled'); } },
  { id: 'ledgerHealth', get name() { return appHelpWords.t('jobSchedule.ledgerHealthCheck'); }, get what() { return appHelpWords.t('jobSchedule.dataHealthChecksEveryWorkspace'); } },
  { id: 'bookAlerts', get name() { return appHelpWords.t('jobSchedule.alertsAboutBooks'); }, get what() { return appHelpWords.t('jobSchedule.fromChosenDayReminderClose'); } },
  { id: 'assetReminders', get name() { return appHelpWords.t('jobSchedule.warrantyInsuranceReminders'); }, get what() { return appHelpWords.t('jobSchedule.fixedAssetsWhoseWarrantyEnds'); } },
  { id: 'watches', get name() { return appHelpWords.t('jobSchedule.watchedRecords'); }, get what() { return appHelpWords.t('jobSchedule.eachPersonWatchingInvoiceBill'); } },
  { id: 'notificationDigest', get name() { return appHelpWords.t('jobSchedule.dailySummaryNoticesEmail'); }, get what() { return appHelpWords.t('jobSchedule.peopleWhoChoseOneEmail'); } },
  { id: 'outboxSweep', get name() { return appHelpWords.t('jobSchedule.queuedUpdatesConnectedTools'); }, get what() { return appHelpWords.t('jobSchedule.updatesWaitingReachConnectedTools'); } },
  { id: 'payoutSettlement', get name() { return appHelpWords.t('jobSchedule.vendorPayoutsNoAnswer'); }, get what() { return appHelpWords.t('jobSchedule.vendorPayoutBankNeverConfirmed'); } },
  { id: 'integrationSync', get name() { return appHelpWords.t('jobSchedule.syncingConnectedAccounts'); }, get what() { return appHelpWords.t('jobSchedule.newRecordsFromConnectedAccounts'); } },
  { id: 'retention', get name() { return appHelpWords.t('jobSchedule.whatYouAskedKeepLess'); }, get what() { return appHelpWords.t('jobSchedule.expiredPublicFreeInvoicesRemoved'); } },
  { id: 'platformGrantExpiry', get name() { return appHelpWords.t('jobSchedule.accessGrantsRanOut'); }, get what() { return appHelpWords.t('jobSchedule.complimentaryTesterGrantWhoseEnd'); } },
  { id: 'onboardingEmails', get name() { return appHelpWords.t('jobSchedule.newWorkspaceSetupEmails'); }, get what() { return appHelpWords.t('jobSchedule.day137Setup'); } },
  { id: 'floQualityRetention', get name() { return appHelpWords.t('jobSchedule.howLongFloKeepsQuality'); }, get what() { return appHelpWords.t('jobSchedule.cleanedDiagnosticsAnswerClearedAfter'); } },
  { id: 'sellerMetering', get name() { return appHelpWords.t('jobSchedule.sellerMeteringSnapshots'); }, get what() { return appHelpWords.t('jobSchedule.sellerWhoTurnedDailyRun'); } },
  { id: 'utilityBills', get name() { return appHelpWords.t('jobSchedule.utilityBillsReview'); }, get what() { return appHelpWords.t('jobSchedule.listsDueOverdueUtilityBills'); } },
  { id: 'recordMatches', get name() { return appHelpWords.t('jobSchedule.recordingCertainBankMatches'); }, get what() { return appHelpWords.t('jobSchedule.onlyWhereOwnerTurnedBank'); } },
  { id: 'bankMatching', get name() { return appHelpWords.t('jobSchedule.bankLinesMatch'); }, get what() { return appHelpWords.t('jobSchedule.listsPendingBankLinesOpen'); } },
  { id: 'receiptProcessing', get name() { return appHelpWords.t('jobSchedule.receiptsProcess'); }, get what() { return appHelpWords.t('jobSchedule.listsUnlinkedUploadedReceiptsOpted'); } },
  { id: 'monthEndChecklist', get name() { return appHelpWords.t('jobSchedule.monthEndChecklist'); }, get what() { return appHelpWords.t('jobSchedule.listsLastMonthsCloseReminder'); } },
  { id: 'partnerWorkSchedules', get name() { return appHelpWords.t('jobSchedule.outsideAssistantWorkSchedules'); }, get what() { return appHelpWords.t('jobSchedule.savedSchedulesFromConnectedExternal'); } },
  { id: 'backgroundJobs', get name() { return appHelpWords.t('jobSchedule.preparingBillsFromFiles'); }, get what() { return appHelpWords.t('jobSchedule.evidenceRunsWaitingQueueRecovered'); } },
];

/** The row the daily run writes for itself (jobRuns/daily_latest). */
export interface DailyJobRunRecord {
  startedAt?: string;
  finishedAt?: string;
  status?: string;
  failedJobs?: string[];
  /** what each job answered: 'ok', or 'failed: why'; missing on runs from before this was recorded */
  results?: Record<string, string>;
}

/** What the server answers for the screen: the run's own record, and nothing it has worded itself. */
export interface ScheduleRecord {
  run: DailyJobRunRecord | null;
  cronConfigured: boolean;
  /** the server's clock when it answered, so a wrong clock on the reader's machine cannot make a run look late */
  now: string;
}

export type JobOutcome = 'ok' | 'failed' | 'unknown';
export type ScheduleState = 'ok' | 'late' | 'failed' | 'never' | 'not_configured';

export interface ScheduledJobView extends DailyJobDescriptor {
  outcome: JobOutcome;
  /** what the run answered for this job, when it answered */
  detail: string;
}

export interface ScheduleView {
  state: ScheduleState;
  /** the line to lead with */
  headline: string;
  /** one more line under it: when it ran, and what that means */
  detail: string;
  ranAt: string | null;
  hoursSince: number | null;
  nextRunAt: string;
  lateAfterHours: number;
  jobs: ScheduledJobView[];
}

/** the next run after `now`: today's scheduled minute if it has not come, otherwise tomorrow's */
export function nextDailyRunAt(now: Date): string {
  const today = formatTzDate(now, 'UTC');
  const at = (day: string) => new Date(`${day}T${DUE_AT_UTC}:00Z`);
  const dueToday = at(today);
  return (dueToday.getTime() > now.getTime() ? dueToday : at(addDaysYMD(today, 1))).toISOString();
}

const hoursBefore = (from: string, now: Date) => Math.floor((now.getTime() - Date.parse(from)) / 3_600_000);
const agoWords = (hours: number) => {
  if (hours < 1) return appHelpWords.t('jobSchedule.lastHour');
  if (hours < 48) return hours === 1 ? appHelpWords.t('jobSchedule.1HourAgo') : appHelpWords.t('jobSchedule.hoursAgo', { hours });
  const days = Math.floor(hours / 24);
  return days === 1 ? appHelpWords.t('jobSchedule.1DayAgo') : appHelpWords.t('jobSchedule.daysAgo', { days });
};

/**
 * The screen's whole answer. A run that did not record what each job did is `unknown` rather than ok:
 * the older rows only kept the failures, and saying nothing went wrong because nothing was *said* to
 * have gone wrong is the kind of reassurance this screen exists to avoid.
 */
export function describeSchedule(input: { run?: DailyJobRunRecord | null; cronConfigured: boolean; now: Date }): ScheduleView {
  const nextRunAt = nextDailyRunAt(input.now);
  const run = input.run;
  const jobs = (job: DailyJobDescriptor): ScheduledJobView => {
    const answer = run?.results?.[job.id];
    if (!run) return { ...job, outcome: 'unknown', detail: appHelpWords.t('jobSchedule.noRunRecordedYet') };
    if (answer === 'ok') return { ...job, outcome: 'ok', detail: '' };
    if (answer && answer.startsWith('failed')) return { ...job, outcome: 'failed', detail: answer.replace(/^failed:\s*/, '') };
    const failed = Array.isArray(run.failedJobs) && run.failedJobs.includes(job.id);
    if (failed) return { ...job, outcome: 'failed', detail: appHelpWords.t('jobSchedule.runSaidWentWrongWithout') };
    return { ...job, outcome: 'unknown', detail: appHelpWords.t('jobSchedule.runDidNotSayWhat') };
  };

  const view = (state: ScheduleState, headline: string, detail: string, ranAt: string | null, hoursSince: number | null): ScheduleView =>
    ({ state, headline, detail, ranAt, hoursSince, nextRunAt, lateAfterHours: DAILY_LATE_HOURS, jobs: DAILY_JOBS.map(jobs) });

  const dueAt = appHelpWords.t('jobSchedule.utc', { dueAtUtc: DUE_AT_UTC });
  if (!input.cronConfigured) {
    return view('not_configured', appHelpWords.t('jobSchedule.nothingRunsOnItsOwn'), appHelpWords.t('jobSchedule.needsCronSecret'),
      null, null);
  }
  if (!run?.finishedAt) {
    return view('never', appHelpWords.t('jobSchedule.noRunHasBeenRecorded'), appHelpWords.t('jobSchedule.firstOneDue', { dueAt }), null, null);
  }
  const hours = hoursBefore(run.finishedAt, input.now);
  const ran = appHelpWords.t('jobSchedule.lastRan', { agoWords: agoWords(hours), tzDate: formatTzDate(new Date(run.finishedAt), 'UTC'), finishedAt: run.finishedAt.slice(11, 16) });
  if (run.status === 'failed') {
    const names = (run.failedJobs || []).map(id => DAILY_JOBS.find(j => j.id === id)?.name || id);
    return view('failed', names.length ? appHelpWords.t('jobSchedule.lastRunHadProblems', { names: names.join(', ') }) : appHelpWords.t('jobSchedule.lastRunWentWrong'), ran, run.finishedAt, hours);
  }
  if (hours > DAILY_LATE_HOURS) {
    // a run that reported no problems and then was never heard of again: the schedule stopped, the jobs did not fail
    const stopped = (run.failedJobs || []).length === 0 ? ` ${appHelpWords.t('jobSchedule.lastOneReportedNoProblems')}` : '';
    return view('late', `${appHelpWords.t('jobSchedule.didNotHappenWhenDue', { dueAt })}${stopped}`, ran, run.finishedAt, hours);
  }
  return view('ok', appHelpWords.t('jobSchedule.doingItsWork'), ran, run.finishedAt, hours);
}
