import express from 'express';
import type { Firestore } from '../db/firestore';
import { getDb } from '../db/firestore';
import { isJobScheduleConfigured } from '../jobs/schedulerState';
import type { DailyJobRunRecord, ScheduleRecord } from '../../lib/jobSchedule';

/**
 * Settings → Schedule (BB-06): the daily run's own record, read for the screen — which jobs it covers,
 * when it last ran, whether anything in it went wrong, and when it is next due.
 *
 * Read-only, on purpose. When the jobs run belongs to the installation (`vercel.json`'s cron and the
 * secret that lets it in, or a standalone server's timer — jobs/jobRegistry.ts), not to a workspace,
 * so a control here would promise something the app cannot do. Nothing but the run's own timings is answered: no workspace figures, no counts, no secrets — the
 * same facts are already on the public status page, less the times.
 */
export const scheduleRouter = express.Router();

/** the row the daily run writes for itself */
const DAILY_RUN_ID = 'daily_latest';

/** The row the last run left, field by field. The screen puts it into words (`describeSchedule`), in the reader's language. */
export async function readSchedule(db: Firestore = getDb(), now = new Date(), cronConfigured = isJobScheduleConfigured()): Promise<ScheduleRecord> {
  const run = (await db.collection('jobRuns').doc(DAILY_RUN_ID).get()).data() as DailyJobRunRecord | undefined;
  const { startedAt, finishedAt, status, failedJobs, results } = run || {};
  return { run: run ? { startedAt, finishedAt, status, failedJobs, results } : null, cronConfigured, now: now.toISOString() };
}

scheduleRouter.get('/', async (_req, res) => {
  try {
    res.json({ status: 'ok', schedule: await readSchedule() });
  } catch (err) {
    res.status(500).json({
      status: 'error',
      message: 'The schedule could not be read. The jobs may still have run — the record of them is what is missing.',
      details: err instanceof Error ? err.message : String(err),
    });
  }
});
