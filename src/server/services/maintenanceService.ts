import { getDb, type Firestore } from '../db/firestore';
import { logger } from '../utils/logger';
import { purgePendingWorkspaces } from './workspacePurgeService';
import { cleanupSandboxes } from '../db/pg/sandboxHousekeeping';
import { refillYearlyPlans } from './subscriptionLifecycleService';
import { pruneReviewManifests } from '../db/pg/reviewManifestHousekeeping';

/**
 * Daily data maintenance: expired job logs, the strategicAdvice size cap and scheduled
 * workspace purges. Runs every 24 hours in the long-running server, and from the Vercel
 * cron job (GET /api/cron/daily) when deployed on Vercel. Audit logs are never deleted.
 */
export interface DailyMaintenanceOptions {
  /** An isolated database for tests; production uses the shared database. */
  db?: Firestore;
  /** Tests may limit the destructive purge to their own workspaces; production passes no selector. */
  workspaceIds?: string[];
}

export async function runDailyMaintenance(options: DailyMaintenanceOptions = {}): Promise<void> {
  logger.info("Running data retention cleanup job");
  const db = options.db ?? getDb();
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 90); // 90 days default
  const cutoffStr = cutoff.toISOString();

  // Audit logs are permanent and must NEVER be deleted (§13A / Part 2c).
  // Each stage is independent: a failed cleanup must not starve the later safety stages.
  const failures: Error[] = [];
  const stage = async (name: string, work: () => Promise<void>) => {
    try { await work(); } catch (err) {
      failures.push(err instanceof Error ? err : new Error(String(err)));
      console.error(`[Data Lifecycle] ${name} failed:`, err);
    }
  };

  // 2. Backup retention: Purge expired job run logs older than 90 days in chunks of 450
  await stage('Job-run retention', async () => {
    let purgedJobRuns = 0;
    while (true) {
      const oldJobRuns = await db.collection('jobRuns').where('finishedAt', '<', cutoffStr).limit(450).get();
      if (oldJobRuns.empty) break;
      const batch = db.batch();
      oldJobRuns.docs.forEach(doc => batch.delete(doc.ref));
      await batch.commit();
      purgedJobRuns += oldJobRuns.size;
      if (oldJobRuns.size < 450) break;
    }
    if (purgedJobRuns > 0) logger.info("Purged expired job runs", { count: purgedJobRuns });
  });

  // 3. Cap strategicAdvice array on all workspaces to maximum 15 items to prevent database bloat
  await stage('Strategic-advice cleanup', async () => {
    const workspacesSnap = await db.collection('workspaces').get();
    for (const doc of workspacesSnap.docs) {
      try {
        const data = doc.data() || {};
        if (Array.isArray(data.strategicAdvice) && data.strategicAdvice.length > 15) {
          const cappedAdvice = data.strategicAdvice.slice(-15); // Keep the most recent 15
          await doc.ref.update({ strategicAdvice: cappedAdvice });
          logger.info("Capped strategicAdvice for workspace", { workspaceId: doc.id });
        }
      } catch (err) {
        // A single bad row must not prevent the remaining workspaces or the purge stage.
        failures.push(err instanceof Error ? err : new Error(String(err)));
        console.error(`[Data Lifecycle] Strategic-advice cleanup failed for ${doc.id}:`, err);
      }
    }
  });

  // 4. Workspace deletion purge job
  await stage('Workspace purge', async () => {
    const purgeResult = await purgePendingWorkspaces(db, options.workspaceIds);
    if (purgeResult.purgedWorkspaces.length > 0) {
      logger.info("Purged pending workspaces", { count: purgeResult.purgedWorkspaces.length, purged: purgeResult.purgedWorkspaces });
    }
    if (purgeResult.errors.length > 0) {
      failures.push(new Error(`Workspace purge encountered errors: ${purgeResult.errors.join('; ')}`));
      console.error(`[Data Lifecycle] Workspace purge encountered errors: ${purgeResult.errors.join('; ')}`);
    }
  });

  // 5. SBX-1: expired assistant sandboxes lose their overlay rows; old closed ones are purged
  await stage('Sandbox housekeeping', async () => {
    const sandboxes = await cleanupSandboxes(db);
    if (sandboxes.expired || sandboxes.clearedOverlays || sandboxes.purged) logger.info("Sandbox housekeeping", { ...sandboxes });
  });

  // 6. Section F: expired frozen review manifests without an accepted receipt are cleared.
  await stage('Review manifest cleanup', async () => {
    const prunedManifests = await pruneReviewManifests(db);
    if (prunedManifests > 0) logger.info("Purged expired review manifests", { count: prunedManifests });
  });

  // 7. #1423 CR9: a plan paid by the year gets each month the credits a plan paid by the month gets.
  await stage('Monthly credits of yearly plans', async () => {
    const refilled = await refillYearlyPlans(db);
    if (refilled > 0) logger.info("Monthly credits added to yearly plans", { count: refilled });
  });

  // Every independent stage has had a chance to run. Report all observed failures to the cron
  // runner instead of logging them and incorrectly returning a successful maintenance job.
  if (failures.length > 0) {
    throw new AggregateError(failures, failures.map(error => error.message).join('; '));
  }
}
