/**
 * B-24: background loop isolation. A hanging scheduled job stops waiting at the time limit and
 * the next job runs; a failing job does not stop the next; the registry keeps the main order.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Firestore } from '../server/db/firestore';
import { BACKGROUND_JOBS, JOB_TIME_LIMIT_MS, jobsFor, runCron } from '../server/jobs/jobRegistry';
import { MemoryDb } from './helpers/commandTestUtils';

describe('B-24 background job isolation', () => {
  test('a hanging job times out and the next job still runs', async () => {
    const db = new MemoryDb() as unknown as Firestore;
    const logged: string[] = [];
    const ran: string[] = [];
    const originalError = console.error;
    const originalSetTimeout = globalThis.setTimeout;
    console.error = (...args: unknown[]) => { logged.push(args.map(arg => String(arg)).join(' ')); };
    // Fire only the job time limit at once so the test does not wait an hour.
    globalThis.setTimeout = ((handler: (...args: unknown[]) => void, timeout?: number, ...args: unknown[]) =>
      originalSetTimeout(handler, timeout === JOB_TIME_LIMIT_MS ? 0 : timeout, ...args)) as typeof setTimeout;
    try {
      const outcome = await runCron('daily', {
        db,
        jobs: [
          { id: 'hangingJob', cron: 'daily', run: () => new Promise<void>(() => {}) },
          { id: 'nextJob', cron: 'daily', run: async () => { ran.push('nextJob'); } },
        ],
      });
      assert.deepEqual(ran, ['nextJob'], 'the next job runs after the timeout');
      assert.equal(outcome.failed, true);
      assert.equal(outcome.results.hangingJob, 'timed out: hangingJob');
      assert.equal(outcome.results.nextJob, 'ok');
      assert.ok(logged.some(line => line.includes('[Cron] hangingJob timed out:')));
    } finally {
      console.error = originalError;
      globalThis.setTimeout = originalSetTimeout;
    }
  });

  test('each failing job logs its own name and the next jobs still run', async () => {
    const db = new MemoryDb() as unknown as Firestore;
    const logged: string[] = [];
    const original = console.error;
    const ran: string[] = [];
    console.error = (...args: unknown[]) => { logged.push(args.map(arg => String(arg)).join(' ')); };
    try {
      const outcome = await runCron('daily', {
        db,
        jobs: [
          { id: 'scheduledReports', cron: 'daily', run: async () => { ran.push('scheduledReports'); throw new Error('reports provider down'); } },
          { id: 'reminders', cron: 'daily', run: async () => { ran.push('reminders'); throw new Error('reminder mail refused'); } },
          { id: 'retention', cron: 'daily', run: async () => { ran.push('retention'); } },
          { id: 'ledgerHealth', cron: 'daily', run: async () => { ran.push('ledgerHealth'); throw new Error('health check timed out'); } },
        ],
      });
      assert.deepEqual(ran, ['scheduledReports', 'reminders', 'retention', 'ledgerHealth'], 'every job runs in order after failures');
      assert.equal(outcome.failed, true);
      assert.equal(outcome.results.scheduledReports, 'failed: reports provider down');
      assert.equal(outcome.results.reminders, 'failed: reminder mail refused');
      assert.equal(outcome.results.ledgerHealth, 'failed: health check timed out');
      assert.equal(outcome.results.retention, 'ok');
      assert.ok(logged.some(line => line.includes('[Cron] scheduledReports failed:') && line.includes('reports provider down')));
      assert.ok(logged.some(line => line.includes('[Cron] reminders failed:') && line.includes('reminder mail refused')));
      assert.ok(logged.some(line => line.includes('[Cron] ledgerHealth failed:') && line.includes('health check timed out')));
      assert.equal(logged.some(line => line.includes('[Cron] retention failed:')), false, 'a job that succeeds logs no failure');
    } finally {
      console.error = original;
    }
  });

  test('the registered job order is unchanged from main and has no dependency graph', () => {
    assert.deepEqual(BACKGROUND_JOBS.map(job => job.id), [
      'maintenance', 'recurring', 'errorDigest', 'notifications', 'reminders', 'statements',
      'scheduledReports', 'ledgerHealth', 'bookAlerts', 'assetReminders', 'watches',
      'notificationDigest', 'outboxSweep', 'payoutSettlement', 'integrationSync', 'retention',
      'platformGrantExpiry', 'onboardingEmails', 'floQualityRetention', 'sellerMetering',
      'utilityBills', 'recordMatches', 'bankMatching', 'receiptProcessing', 'monthEndChecklist',
      'partnerWorkSchedules', 'dailyRound', 'backgroundJobs',
    ]);
    assert.deepEqual(jobsFor('daily').map(job => job.id), [
      'maintenance', 'recurring', 'errorDigest', 'notifications', 'reminders', 'statements',
      'scheduledReports', 'ledgerHealth', 'bookAlerts', 'assetReminders', 'watches',
      'notificationDigest', 'outboxSweep', 'payoutSettlement', 'integrationSync', 'retention',
      'platformGrantExpiry', 'onboardingEmails', 'floQualityRetention', 'sellerMetering',
      'utilityBills', 'recordMatches', 'bankMatching', 'receiptProcessing', 'monthEndChecklist',
      'partnerWorkSchedules', 'backgroundJobs',
    ]);
    for (const job of BACKGROUND_JOBS) {
      assert.equal('after' in job, false, `${job.id} has no dependency edge`);
    }
  });
});
