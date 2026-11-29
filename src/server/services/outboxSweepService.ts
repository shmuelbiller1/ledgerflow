import { getDb } from '../db/firestore';
import { sweepPendingOutboxEvents } from '../events/outboxDispatcher';
import { logger } from '../utils/logger';

/**
 * Scheduled daily / boot sweep for queued transactional outbox events and webhook retries (#1073 EVT-1).
 * Registered in `src/server/jobs/jobRegistry.ts` (`outboxSweep`); immediate post-commit delivery calls
 * `drainStagedOutboxEvents` directly so this scheduled entry point is invoked solely by the job runner.
 */
export async function runDailyOutboxSweep(): Promise<void> {
  const db = getDb();
  const summary = await sweepPendingOutboxEvents(db, { limit: 250 });
  if (summary.scanned > 0) {
    logger.info('outbox sweep completed', { ...summary });
  }
}
