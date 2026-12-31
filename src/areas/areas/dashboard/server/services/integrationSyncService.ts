import { getDb } from '../db/firestore';
import { sweepScheduledIntegrationSyncs } from '../integrations/syncEngine';
import { logger } from '../utils/logger';

/**
 * Scheduled daily incremental sync pass across active workspace integrations (#1073 §3 INT-1).
 * Registered in `src/server/jobs/jobRegistry.ts` (`integrationSync`); manual or test callers invoke
 * `runIntegrationConnectionSync` / `sweepScheduledIntegrationSyncs` directly.
 */
export async function runDailyIntegrationSync(): Promise<void> {
  const db = getDb();
  const summary = await sweepScheduledIntegrationSyncs(db, { batchSize: 100 });
  if (summary.scanned > 0) {
    logger.info('integration sync sweep completed', { ...summary });
  }
}
