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

export interface BackgroundJob {
  id: string;
  cron: string;
  run: () => Promise<unknown>;
  standaloneBootReason?: string;
  /** Earlier jobs that must settle before this job starts, when this job reads what they write. */
  after?: readonly string[];
}

// `after` is only for an order that the job's data needs: the earlier job's result (or its
// failure) settles first, then this job runs. Jobs with no edge between them start together.
export const BACKGROUND_JOBS: readonly BackgroundJob[] = [
  { id: 'maintenance', cron: 'daily', run: runDailyMaintenance },
  {
    id: 'recurring', cron: 'daily', run: processAllRecurring,
    standaloneBootReason: 'drafts that fell due while the server was stopped are made at once instead of the next morning; a schedule makes one draft per date, so the extra pass cannot duplicate',
  },
  { id: 'errorDigest', cron: 'daily', run: processErrorDigest },
  { id: 'notifications', cron: 'daily', run: runNotificationJobs },
  { id: 'reminders', cron: 'daily', run: runDailyReminders },
  // Reminders update invoice status/reminder fields, and recurring creates invoices; statements read invoices.
  { id: 'statements', cron: 'daily', run: runDailyStatements, after: ['recurring', 'reminders'] },
  // Recurring writes invoices/transactions, reminders updates invoices, and scheduledReports reads both.
  // Maintenance prunes old jobRuns before scheduledReports reads them for retry state.
  { id: 'scheduledReports', cron: 'daily', run: runDailyScheduledReports, after: ['maintenance', 'recurring', 'reminders'] },
  // Ledger health reads the books recurring and reminders have just changed.
  { id: 'ledgerHealth', cron: 'daily', run: runDailyLedgerHealth, after: ['recurring', 'reminders'] },
  // Book alerts read transactions that recurring posts.
  { id: 'bookAlerts', cron: 'daily', run: runDailyBookAlerts, after: ['recurring'] },
  { id: 'assetReminders', cron: 'daily', run: runDailyAssetReminders },
  { id: 'watches', cron: 'daily', run: runDailyWatches },
  // The digest reads notifications: every earlier producer must finish first, and later writers must wait for it.
  {
    id: 'notificationDigest', cron: 'daily', run: runDailyNotificationDigest,
    after: ['recurring', 'notifications', 'reminders', 'ledgerHealth', 'bookAlerts', 'assetReminders', 'watches'],
  },
  {
    id: 'outboxSweep', cron: 'daily', run: runDailyOutboxSweep,
    standaloneBootReason: 'queued updates and connected-tool deliveries that were waiting while the server was stopped are retried at once instead of the next morning; each delivery is keyed by event id, so an extra pass cannot duplicate',
  },
  // Payout voids reopen invoices/bills and update payments after the earlier readers have seen the books.
  {
    id: 'payoutSettlement', cron: 'daily', run: runDailyPayoutSettlement,
    after: ['notifications', 'reminders', 'statements', 'scheduledReports', 'ledgerHealth', 'bookAlerts'],
  },
  // Integration sync imports invoices/bills/transactions after earlier readers and payout, and after the outbox sweep.
  {
    id: 'integrationSync', cron: 'daily', run: runDailyIntegrationSync,
    after: ['notifications', 'reminders', 'statements', 'scheduledReports', 'ledgerHealth', 'bookAlerts', 'outboxSweep', 'payoutSettlement'],
  },
  // Retention deletes old errorLogs after errorDigest read them, and deletes documents/evidence before later jobs read them.
  { id: 'retention', cron: 'daily', run: runDailyRetention, after: ['maintenance', 'errorDigest'] },
  // Maintenance refills yearly plan fields before grant expiry recomputes workspace plan mirrors.
  { id: 'platformGrantExpiry', cron: 'daily', run: runDailyPlatformGrantExpiry, after: ['maintenance'] },
  { id: 'onboardingEmails', cron: 'daily', run: runDailyOnboardingEmails },
  { id: 'floQualityRetention', cron: 'daily', run: runDailyFloRetention },
  { id: 'sellerMetering', cron: 'daily', run: runDailySellerMetering },
  // Utility bills read bills after recurring/payout/integration writes, and write notifications after the digest.
  {
    id: 'utilityBills', cron: 'daily', run: runDailyUtilityBillsWorkflow,
    after: ['recurring', 'payoutSettlement', 'integrationSync', 'notificationDigest'],
  },
  // Record matches read invoices/bills/payments/transactions after every earlier reader and accounting writer,
  // writes notifications after the digest, and uses commands after the outbox sweep. Bank matching then reads its result.
  {
    id: 'recordMatches', cron: 'daily', run: runDailyMatchRecording,
    after: ['notifications', 'reminders', 'statements', 'scheduledReports', 'ledgerHealth', 'bookAlerts', 'notificationDigest', 'outboxSweep', 'payoutSettlement', 'integrationSync', 'utilityBills'],
  },
  // after new bank lines arrived and before the list of what is left to match
  {
    id: 'bankMatching', cron: 'daily', run: runDailyBankMatchingWorkflow,
    after: ['notificationDigest', 'recordMatches'],
  },
  // Receipt processing reads unlinked documents after retention deletes expired ones, after integration sync, and writes notifications after the digest.
  {
    id: 'receiptProcessing', cron: 'daily', run: runDailyReceiptWorkflow,
    after: ['notificationDigest', 'integrationSync', 'retention'],
  },
  // Month-end reads the books after recurring, payout, integration sync and record matches have written them.
  {
    id: 'monthEndChecklist', cron: 'daily', run: runDailyMonthEndWorkflow,
    after: ['recurring', 'reminders', 'notificationDigest', 'payoutSettlement', 'integrationSync', 'recordMatches'],
  },
  // Partner schedules read evidence after retention and run proposals after sandbox cleanup, digest, and outbox sweep.
  {
    id: 'partnerWorkSchedules', cron: 'daily', run: runDailyPartnerWorkRequests,
    standaloneBootReason: 'outside-assistant work schedules that fell due while the server was stopped are run once at boot; each schedule records its last run slot so an extra pass cannot duplicate',
    after: ['maintenance', 'notificationDigest', 'outboxSweep', 'retention'],
  },
  { id: 'dailyRound', cron: 'round', run: runDailyRoundJob },
  // Evidence runs read bills/documents/evidence/outbox and can create bills, so they run after the jobs that read those rows.
  {
    id: 'backgroundJobs', cron: 'daily', run: runDailyAgentRuns,
    standaloneBootReason: 'evidence runs queued before a restart, or left with a stopped worker lease, are recovered at once instead of waiting for the next daily pass; completed steps are checkpointed and command keys make replay safe',
    after: ['maintenance', 'recurring', 'statements', 'scheduledReports', 'ledgerHealth', 'watches', 'notificationDigest', 'outboxSweep', 'payoutSettlement', 'integrationSync', 'retention', 'platformGrantExpiry', 'utilityBills', 'recordMatches', 'bankMatching', 'receiptProcessing', 'monthEndChecklist', 'partnerWorkSchedules'],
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
  // B-24: each job has its own failure boundary, so one failing job never stops the rest.
  // Jobs with no dependency edge start together; a job with `after` waits for those edges to settle
  // (success or failure), then starts. The result order still follows the registry.
  const settledById = new Map<string, Promise<unknown>>();
  const settled = await Promise.all((options.jobs || jobsFor(cronId)).map(job => {
    const predecessors = (job.after || [])
      .map(id => settledById.get(id))
      .filter((work): work is Promise<unknown> => Boolean(work));
    const work = (async () => {
      if (predecessors.length) await Promise.all(predecessors);
      try {
        await withEntryOrigin({ via: 'system', command: `daily:${job.id}` }, () => job.run());
        return [job.id, 'ok'] as const;
      } catch (err) {
        console.error(`[Cron] ${job.id} failed:`, err);
        return [job.id, `failed: ${err instanceof Error ? err.message : String(err)}`] as const;
      }
    })();
    settledById.set(job.id, work.then(() => undefined, () => undefined));
    return work;
  }));
  for (const [id, status] of settled) results[id] = status;
  const failed = Object.values(results).some(r => r !== 'ok');
  if (cronId === 'daily') {
    await recordDailyJobRun(options.db || getDb(), startedAt, results).catch(err => console.error('[Cron] could not record the run:', err));
  }
  return { failed, results };
}
