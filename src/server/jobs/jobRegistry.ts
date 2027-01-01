import { runDailyMaintenance } from '../services/maintenanceService';
import { processAllRecurring } from '../services/recurringService';
import { processErrorDigest } from '../services/errorDigestService';
import { runNotificationJobs } from '../services/notificationService';
import { runDailyReminders, runDailyStatements } from '../services/reminderService';
import { recordDailyJobRun } from '../services/statusService';
import { runDailyRetention } from '../services/retentionService';
import { runDailyScheduledReports } from '../services/scheduledReportService';
import { runDailyLedgerHealth } from '../services/ledgerHealthService';
import { runDailyBookAlerts } from '../services/bookAlertService';
import { runDailyAssetReminders } from '../../areas/assets/server/assetReminderService';
import { runDailyWatches } from '../services/watchService';
import { runDailyNotificationDigest } from '../services/notificationEmailService';
import { runDailyOutboxSweep } from '../services/outboxSweepService';
import { runDailyIntegrationSync } from '../services/integrationSyncService';
import { runDailyPlatformGrantExpiry } from '../services/platformGrantService';
import { runDailyOnboardingEmails } from '../services/onboardingEmailService';
import { runDailyFloRetention } from '../services/floRetentionService';
import { runDailySellerMetering } from '../services/sellerBillingRunService';
import { runDailyAgentRuns } from '../services/agentRuns';
import { runDailyPartnerWorkRequests } from '../services/agentWorkRequests';
import { runDailyPayoutSettlement } from '../services/payoutTransferService';
import { runDailyBankMatchingWorkflow, runDailyMonthEndWorkflow, runDailyReceiptWorkflow, runDailyUtilityBillsWorkflow } from '../services/scheduledWorkflows';
import { runDailyMatchRecording } from '../services/matchRecordingService';
import { runDailyRoundJob } from '../../areas/assistant/server/dailyRound';
import { getDb, type Firestore } from '../db/firestore';
import { withEntryOrigin } from '../utils/entryOriginContext';
import { setTimeout as delay } from 'node:timers/promises';


export interface CronSchedule {
  id: string;
  path: string;
  schedule: string;
}

export const CRON_SCHEDULES: readonly CronSchedule[] = [
  { id: 'daily', path: '/api/cron/daily', schedule: '10 6 * * *' },
  // once a day at 11:00 UTC (6am New York): Vercel Hobby allows one cron run a day; upgrade the plan and return to every 15 minutes for owner-time precision
  { id: 'round', path: '/api/cron/round', schedule: '0 11 * * *' },
];

/**
 * The platform gives the API function 60 seconds (`functions["api/index.mjs"].maxDuration` in
 * vercel.json). Keep 10 seconds for recording the run and answering the cron route, and share the
 * rest between the jobs that still have to run in this call.
 */
export const CRON_CALL_LIMIT_MS = 60_000;
export const JOB_RUN_BUDGET_MS = 50_000;
/** Do not start a job with less time than this; leave it for the next call (rotation). */
export const MIN_JOB_TIME_MS = 250;
/** A call that runs the queue starts at the saved cursor, so jobs skipped last time run first. */
const CURSOR_DOC_PREFIX = 'cursor_';

export interface BackgroundJob {
  id: string;
  cron: string;
  run: () => Promise<unknown>;
  standaloneBootReason?: string;
}

export const BACKGROUND_JOBS: readonly BackgroundJob[] = [
  { id: 'maintenance', cron: 'daily', run: runDailyMaintenance },
  {
    id: 'recurring', cron: 'daily', run: processAllRecurring,
    standaloneBootReason: 'drafts that fell due while the server was stopped are made at once instead of the next morning; a schedule makes one draft per date, so the extra pass cannot duplicate',
  },
  { id: 'errorDigest', cron: 'daily', run: processErrorDigest },
  { id: 'notifications', cron: 'daily', run: runNotificationJobs },
  { id: 'reminders', cron: 'daily', run: runDailyReminders },
  { id: 'statements', cron: 'daily', run: runDailyStatements },
  { id: 'scheduledReports', cron: 'daily', run: runDailyScheduledReports },
  { id: 'ledgerHealth', cron: 'daily', run: runDailyLedgerHealth },
  { id: 'bookAlerts', cron: 'daily', run: runDailyBookAlerts },
  { id: 'assetReminders', cron: 'daily', run: runDailyAssetReminders },
  { id: 'watches', cron: 'daily', run: runDailyWatches },
  { id: 'notificationDigest', cron: 'daily', run: runDailyNotificationDigest },
  {
    id: 'outboxSweep', cron: 'daily', run: runDailyOutboxSweep,
    standaloneBootReason: 'queued updates and connected-tool deliveries that were waiting while the server was stopped are retried at once instead of the next morning; each delivery is keyed by event id, so an extra pass cannot duplicate',
  },
  { id: 'payoutSettlement', cron: 'daily', run: runDailyPayoutSettlement },
  { id: 'integrationSync', cron: 'daily', run: runDailyIntegrationSync },
  { id: 'retention', cron: 'daily', run: runDailyRetention },
  { id: 'platformGrantExpiry', cron: 'daily', run: runDailyPlatformGrantExpiry },
  { id: 'onboardingEmails', cron: 'daily', run: runDailyOnboardingEmails },
  { id: 'floQualityRetention', cron: 'daily', run: runDailyFloRetention },
  { id: 'sellerMetering', cron: 'daily', run: runDailySellerMetering },
  { id: 'utilityBills', cron: 'daily', run: runDailyUtilityBillsWorkflow },
  // after new bank lines arrived and before the list of what is left to match
  { id: 'recordMatches', cron: 'daily', run: runDailyMatchRecording },
  { id: 'bankMatching', cron: 'daily', run: runDailyBankMatchingWorkflow },
  { id: 'receiptProcessing', cron: 'daily', run: runDailyReceiptWorkflow },
  { id: 'monthEndChecklist', cron: 'daily', run: runDailyMonthEndWorkflow },
  {
    id: 'partnerWorkSchedules', cron: 'daily', run: runDailyPartnerWorkRequests,
    standaloneBootReason: 'outside-assistant work schedules that fell due while the server was stopped are run once at boot; each schedule records its last run slot so an extra pass cannot duplicate',
  },
  { id: 'dailyRound', cron: 'round', run: runDailyRoundJob },
  {
    id: 'backgroundJobs', cron: 'daily', run: runDailyAgentRuns,
    standaloneBootReason: 'evidence runs queued before a restart, or left with a stopped worker lease, are recovered at once instead of waiting for the next daily pass; completed steps are checkpointed and command keys make replay safe',
  },
];

export const jobsFor = (cronId: string): BackgroundJob[] => BACKGROUND_JOBS.filter(j => j.cron === cronId);

export interface CronRunResult {
  failed: boolean;
  results: Record<string, string>;
}

export interface CronRunOptions {
  db?: Firestore;
  jobs?: readonly BackgroundJob[];
  /** A clock injection for tests; defaults to Date.now. */
  now?: () => number;
  /** A timer injection for tests; defaults to node:timers/promises. */
  wait?: (ms: number, signal: AbortSignal) => Promise<unknown>;
}

async function readNextJobIndex(db: Firestore, cronId: string, jobCount: number): Promise<number> {
  try {
    const ref = db.collection('jobRuns').doc(`${CURSOR_DOC_PREFIX}${cronId}`);
    if (typeof (ref as { get?: unknown }).get !== 'function') return 0;
    const snap = await ref.get();
    const value = Number((snap.data() as { nextIndex?: unknown } | undefined)?.nextIndex);
    return Number.isInteger(value) && value >= 0 && value < jobCount ? value : 0;
  } catch (err) {
    console.error(`[Cron] could not read the rotation record for ${cronId}:`, err);
    return 0;
  }
}

async function writeNextJobIndex(db: Firestore, cronId: string, nextIndex: number): Promise<void> {
  try {
    await db.collection('jobRuns').doc(`${CURSOR_DOC_PREFIX}${cronId}`).set({
      cron: cronId, nextIndex, updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    console.error(`[Cron] could not save the rotation record for ${cronId}:`, err);
  }
}

export async function runCron(cronId: string, options: CronRunOptions = {}): Promise<CronRunResult> {
  const jobs = options.jobs || jobsFor(cronId);
  const startedAt = new Date().toISOString();
  const now = options.now || (() => Date.now());
  const wait = options.wait || ((ms: number, signal: AbortSignal) => delay(ms, undefined, { signal }));
  const deadline = now() + JOB_RUN_BUDGET_MS;
  const results: Record<string, string> = {};
  const db = options.db || getDb();
  // Rotate only when there is more than one job. A fresh call starts at the first job whose last
  // attempt was skipped for time; after a complete pass the cursor goes back to the registry start.
  const startIndex = jobs.length > 1 ? await readNextJobIndex(db, cronId, jobs.length) : 0;
  const ordered = jobs.map((job, index) => ({ job, index }));
  const rotation = [...ordered.slice(startIndex), ...ordered.slice(0, startIndex)];
  let nextIndex = 0;
  for (let position = 0; position < rotation.length; position += 1) {
    const { job, index } = rotation[position];
    const remainingJobs = rotation.length - position;
    const timeLeft = deadline - now();
    const shareMs = Math.floor(timeLeft / remainingJobs);
    if (timeLeft < MIN_JOB_TIME_MS || shareMs < MIN_JOB_TIME_MS) {
      nextIndex = index;
      for (const rest of rotation.slice(position)) {
        results[rest.job.id] = 'skipped: no time left';
        console.warn(`[Cron] ${rest.job.id} skipped: no time left`);
      }
      break;
    }
    const controller = new AbortController();
    const work = (async () => {
      await withEntryOrigin({ via: 'system', command: `daily:${job.id}` }, () => job.run());
    })();
    const limit = wait(shareMs, controller.signal).then(() => 'timed out' as const, () => 'stopped' as const);
    try {
      const outcome = await Promise.race([work.then(() => 'ok' as const), limit]);
      if (outcome === 'timed out') {
        console.error(`[Cron] ${job.id} timed out after ${shareMs}ms:`);
        results[job.id] = `timed out: ${job.id}`;
      } else {
        results[job.id] = 'ok';
      }
    } catch (err) {
      console.error(`[Cron] ${job.id} failed:`, err);
      results[job.id] = `failed: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      controller.abort();
    }
  }
  if (jobs.length > 1 && (startIndex !== 0 || nextIndex !== 0)) await writeNextJobIndex(db, cronId, nextIndex);
  const failed = Object.values(results).some(r => r !== 'ok');
  if (cronId === 'daily') {
    await recordDailyJobRun(db, startedAt, results).catch(err => console.error('[Cron] could not record the run:', err));
  }
  return { failed, results };
}
