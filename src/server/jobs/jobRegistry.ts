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
 * One hung daily job must not hold every later daily job for the rest of the day. An hour is
 * longer than a normal daily job needs. This only stops the queue waiting; the job's work already
 * started keeps running and is not cancelled.
 */
export const JOB_TIME_LIMIT_MS = 60 * 60_000;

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

export async function runCron(cronId: string, options: { db?: Firestore; jobs?: readonly BackgroundJob[] } = {}): Promise<CronRunResult> {
  const startedAt = new Date().toISOString();
  const results: Record<string, string> = {};
  // Keep the registry order. Each job has its own failure boundary and its own time limit, so one
  // failing or hanging job does not stop the jobs after it.
  for (const job of options.jobs || jobsFor(cronId)) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const work = (async () => {
      await withEntryOrigin({ via: 'system', command: `daily:${job.id}` }, () => job.run());
    })();
    const limit = new Promise<'timed out'>(resolve => {
      timer = setTimeout(() => resolve('timed out'), JOB_TIME_LIMIT_MS);
    });
    try {
      const outcome = await Promise.race([work.then(() => 'ok' as const), limit]);
      if (outcome === 'timed out') {
        console.error(`[Cron] ${job.id} timed out:`);
        results[job.id] = `timed out: ${job.id}`;
      } else {
        results[job.id] = 'ok';
      }
    } catch (err) {
      console.error(`[Cron] ${job.id} failed:`, err);
      results[job.id] = `failed: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  const failed = Object.values(results).some(r => r !== 'ok');
  if (cronId === 'daily') {
    await recordDailyJobRun(options.db || getDb(), startedAt, results).catch(err => console.error('[Cron] could not record the run:', err));
  }
  return { failed, results };
}
