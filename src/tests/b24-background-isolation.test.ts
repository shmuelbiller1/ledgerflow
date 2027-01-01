/**
 * B-24: background loop isolation. A slow job gets only its share of the call's time budget; a
 * timed-out or failing job does not stop the jobs after it; jobs skipped for time are recorded and
 * run first on the next call; and the registry keeps the main order.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Firestore } from '../server/db/firestore';
import {
  BACKGROUND_JOBS, CRON_CALL_LIMIT_MS, JOB_RUN_BUDGET_MS, MIN_JOB_TIME_MS, jobsFor, runCron,
} from '../server/jobs/jobRegistry';
import { MemoryDb } from './helpers/commandTestUtils';

/** A fake clock and timer: timers fire after the current work, move fake time by their delay plus `extra`. */
function fakeClock(extra = 0) {
  const timers = new Set<ReturnType<typeof setImmediate>>();
  const delays: number[] = [];
  let now = 0;
  let lateBy = extra;
  const wait = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
    delays.push(ms);
    if (signal?.aborted) { reject(new Error('stopped')); return; }
    const at = now + ms;
    const onAbort = () => {
      clearImmediate(handle);
      timers.delete(handle);
      reject(new Error('stopped'));
    };
    const handle = setImmediate(() => {
      timers.delete(handle);
      signal?.removeEventListener('abort', onAbort);
      now = at + lateBy;
      resolve();
    });
    timers.add(handle);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
  return {
    now: () => now,
    wait,
    delays,
    setExtra(ms: number) { lateBy = ms; },
    reset() { now = 0; lateBy = 0; delays.length = 0; },
    restore() { for (const handle of timers) clearImmediate(handle); timers.clear(); },
  };
}

function captureConsole() {
  const originalError = console.error;
  const originalWarn = console.warn;
  const errors: string[] = [];
  const warns: string[] = [];
  console.error = (...args: unknown[]) => { errors.push(args.map(arg => String(arg)).join(' ')); };
  console.warn = (...args: unknown[]) => { warns.push(args.map(arg => String(arg)).join(' ')); };
  return {
    errors,
    warns,
    restore() {
      console.error = originalError;
      console.warn = originalWarn;
    },
  };
}

describe('B-24 background job isolation', () => {
  test('a slow job gets its share of the budget, times out, and the next job runs and is recorded', async () => {
    const mem = new MemoryDb();
    const db = mem as unknown as Firestore;
    const clock = fakeClock();
    const logs = captureConsole();
    const ran: string[] = [];
    try {
      assert.ok(JOB_RUN_BUDGET_MS <= CRON_CALL_LIMIT_MS, 'the job budget fits inside the platform call limit');
      assert.ok(MIN_JOB_TIME_MS > 0);
      const outcome = await runCron('daily', {
        db,
        now: clock.now, wait: clock.wait,
        jobs: [
          { id: 'slowJob', cron: 'daily', run: () => { ran.push('slowJob'); return new Promise<void>(() => {}); } },
          { id: 'nextJob', cron: 'daily', run: async () => { ran.push('nextJob'); } },
        ],
      });
      assert.deepEqual(ran, ['slowJob', 'nextJob'], 'the next job runs after the share of time runs out');
      assert.equal(clock.delays[0], JOB_RUN_BUDGET_MS / 2, 'the first job gets half of the call budget, not an hour');
      assert.equal(outcome.failed, true);
      assert.equal(outcome.results.slowJob, 'timed out: slowJob');
      assert.equal(outcome.results.nextJob, 'ok');
      assert.ok(logs.errors.some(line => line.includes('[Cron] slowJob timed out after')), 'the timeout is logged with the job name');
      const saved = mem.read('jobRuns/daily_latest');
      assert.deepEqual(saved?.results, { slowJob: 'timed out: slowJob', nextJob: 'ok' }, 'the call record says what ran and what timed out');
    } finally {
      clock.restore();
      logs.restore();
    }
  });

  test('each failing job logs its own name and why, and the next jobs still run', async () => {
    const mem = new MemoryDb();
    const db = mem as unknown as Firestore;
    const logs = captureConsole();
    const ran: string[] = [];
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
      assert.ok(logs.errors.some(line => line.includes('[Cron] scheduledReports failed:') && line.includes('reports provider down')));
      assert.ok(logs.errors.some(line => line.includes('[Cron] reminders failed:') && line.includes('reminder mail refused')));
      assert.ok(logs.errors.some(line => line.includes('[Cron] ledgerHealth failed:') && line.includes('health check timed out')));
      assert.equal(logs.errors.some(line => line.includes('[Cron] retention failed:')), false, 'a job that succeeds logs no failure');
      assert.deepEqual(mem.read('jobRuns/daily_latest')?.results, outcome.results, 'the call record says which jobs failed');
    } finally {
      logs.restore();
    }
  });

  test('jobs skipped for time are recorded, start the next call, and the order stays stable', async () => {
    const mem = new MemoryDb();
    const db = mem as unknown as Firestore;
    const clock = fakeClock();
    const logs = captureConsole();
    const ran: string[] = [];
    const jobs = ['a', 'b', 'c'].map(id => ({ id, cron: 'daily', run: async () => { ran.push(id); } }));
    try {
      // The first job times out, and the timer fires after the whole call budget has passed.
      clock.setExtra(JOB_RUN_BUDGET_MS);
      const first = await runCron('daily', {
        db, now: clock.now, wait: clock.wait,
        jobs: [{ id: 'a', cron: 'daily', run: () => { ran.push('a'); return new Promise<void>(() => {}); } }, jobs[1], jobs[2]],
      });
      assert.deepEqual(ran, ['a'], 'after time ran out the remaining jobs are skipped, not started');
      assert.equal(first.results.a, 'timed out: a');
      assert.equal(first.results.b, 'skipped: no time left');
      assert.equal(first.results.c, 'skipped: no time left');
      assert.equal(first.failed, true);
      assert.ok(logs.warns.some(line => line.includes('[Cron] b skipped: no time left')));
      assert.deepEqual(mem.read('jobRuns/daily_latest')?.results, { a: 'timed out: a', b: 'skipped: no time left', c: 'skipped: no time left' }, 'the record shows which jobs were skipped for time');
      assert.equal(mem.read('jobRuns/cursor_daily')?.nextIndex, 1, 'the cursor points at the first skipped job');

      // Next call starts with the skipped jobs, then finishes the pass.
      clock.reset();
      ran.length = 0;
      const second = await runCron('daily', { db, now: clock.now, wait: clock.wait, jobs });
      assert.deepEqual(ran, ['b', 'c', 'a'], 'the skipped jobs run first on the next call');
      assert.equal(second.failed, false);
      assert.equal(mem.read('jobRuns/cursor_daily')?.nextIndex, 0, 'a complete pass sends the cursor back to the start');

      // A call with no time pressure keeps the registry order.
      ran.length = 0;
      const third = await runCron('daily', { db, now: clock.now, wait: clock.wait, jobs });
      assert.deepEqual(ran, ['a', 'b', 'c'], 'the order is stable after a complete pass');
      assert.equal(third.failed, false);
    } finally {
      clock.restore();
      logs.restore();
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
