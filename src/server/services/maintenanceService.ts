import { getDb, type Firestore } from '../db/firestore';
import { logger } from '../utils/logger';
import { purgePendingWorkspaces } from './workspacePurgeService';
import { cleanupSandboxes } from '../db/pg/sandboxHousekeeping';
import { refillYearlyPlans } from './subscriptionLifecycleService';
import { pruneReviewManifests } from '../db/pg/reviewManifestHousekeeping';
import { flushShadowDecisionRows } from '../../areas/platform/server/authz/commandAuthz';

/**
 * Daily data maintenance: expired job logs, the strategicAdvice size cap and scheduled
 * workspace purges. Runs every 24 hours in the long-running server, and from the Vercel
 * cron job (GET /api/cron/daily) when deployed on Vercel. Audit logs are never deleted.
 */
export type DailyMaintenanceStage =
  | 'job-retention'
  | 'strategic-advice'
  | 'workspace-purge'
  | 'sandbox-housekeeping'
  | 'review-manifests'
  | 'yearly-plan-credits'
  | 'authz-shadow-decisions';

export interface DailyMaintenanceOptions {
  /** An isolated database for tests; production uses the shared database. */
  db?: Firestore;
  /** Tests may limit destructive work to their own workspaces; production passes no selector. */
  workspaceIds?: string[];
  /** Test-only stage selector. Production leaves this undefined and runs every stage. */
  onlyStages?: readonly DailyMaintenanceStage[];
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

  const enabled = (name: DailyMaintenanceStage): boolean => !options.onlyStages || options.onlyStages.includes(name);
  const runStage = async (stageName: DailyMaintenanceStage, logName: string, work: () => Promise<void>) => {
    if (enabled(stageName)) await stage(logName, work);
  };

  // 2. Backup retention: Purge expired job run logs older than 90 days in chunks of 450
  await runStage('job-retention', 'Job-run retention', async () => {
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
  await runStage('strategic-advice', 'Strategic-advice cleanup', async () => {
    const workspacesSnap = await db.collection('workspaces').get();
    for (const doc of workspacesSnap.docs) {
      // A test's workspace selector limits destructive work as well as its stage selection.
      if (options.workspaceIds && !options.workspaceIds.includes(doc.id)) continue;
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
  await runStage('workspace-purge', 'Workspace purge', async () => {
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
  await runStage('sandbox-housekeeping', 'Sandbox housekeeping', async () => {
    const sandboxes = await cleanupSandboxes(db);
    if (sandboxes.expired || sandboxes.clearedOverlays || sandboxes.purged) logger.info("Sandbox housekeeping", { ...sandboxes });
  });

  // 6. Section F: expired frozen review manifests without an accepted receipt are cleared.
  await runStage('review-manifests', 'Review manifest cleanup', async () => {
    const prunedManifests = await pruneReviewManifests(db);
    if (prunedManifests > 0) logger.info("Purged expired review manifests", { count: prunedManifests });
  });

  // 7. Shadow decision rows queued by old-guard refusals are written here, outside any request.
  await runStage('authz-shadow-decisions', 'Shadow decision flush', async () => {
    await flushShadowDecisionRows(db);
  });

  // 8. #1423 CR9: a plan paid by the year gets each month the credits a plan paid by the month gets.
  await runStage('yearly-plan-credits', 'Monthly credits of yearly plans', async () => {
    const refilled = await refillYearlyPlans(db);
    if (refilled > 0) logger.info("Monthly credits added to yearly plans", { count: refilled });
  });

  // Every independent stage has had a chance to run. Report all observed failures to the cron
  // runner instead of logging them and incorrectly returning a successful maintenance job.
  if (failures.length > 0) {
    throw new AggregateError(failures, failures.map(error => error.message).join('; '));
  }
}
