/**
 * B-24: background loop isolation. Jobs always run in the fixed registry order. Each job gets the
 * time that is left inside the call budget, less a small reserve for each job still waiting; a
 * slow job no longer cuts off work that fits in the budget. A timed-out or failing job does not
 * stop the jobs after it; started work stays registered with the platform waitUntil hook; jobs
 * never started are recorded and logged; and the registry keeps the main order.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Firestore } from '../server/db/firestore';
import {
  BACKGROUND_JOBS, CRON_CALL_LIMIT_MS, JOB_RESERVE_MS, JOB_RUN_BUDGET_MS, MIN_JOB_TIME_MS, jobsFor, runCron,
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
  test('a job that never returns is reported as not finished, stays registered, and the next job runs inside the limit', async () => {
    const mem = new MemoryDb();
    const db = mem as unknown as Firestore;
    const clock = fakeClock();
    const logs = captureConsole();
    const ran: string[] = [];
    const waitUntilTasks: Promise<unknown>[] = [];
    const contextKey = Symbol.for('@vercel/request-context');
    const previousContext = (globalThis as Record<symbol, unknown>)[contextKey];
    (globalThis as Record<symbol, unknown>)[contextKey] = {
      get: () => ({ waitUntil: (task: Promise<unknown>) => { waitUntilTasks.push(task); } }),
    };
    let releaseSlow: (() => void) | undefined;
    let slowFinished = false;
    try {
      assert.ok(JOB_RUN_BUDGET_MS < CRON_CALL_LIMIT_MS, 'the job budget leaves time for the run record and answer');
      assert.ok(MIN_JOB_TIME_MS > 0);
      assert.ok(JOB_RESERVE_MS > 0);
      const outcome = await runCron('daily', {
        db, now: clock.now, wait: clock.wait,
        jobs: [
          {
            id: 'slowJob', cron: 'daily', run: async () => {
              ran.push('slowJob');
              await new Promise<void>(resolve => { releaseSlow = resolve; });
              slowFinished = true;
            },
          },
          { id: 'nextJob', cron: 'daily', run: async () => { ran.push('nextJob'); } },
        ],
      });
      assert.deepEqual(ran, ['slowJob', 'nextJob'], 'the next job runs after the share of time runs out');
      assert.equal(clock.delays[0], JOB_RUN_BUDGET_MS - JOB_RESERVE_MS, 'the first job gets the budget left after the reserve for the job still waiting');
      assert.equal(clock.delays[1], JOB_RESERVE_MS, 'the next job gets the time kept for it');
      assert.equal(outcome.failed, true);
      assert.equal(outcome.results.slowJob, 'timed out: slowJob');
      assert.notEqual(outcome.results.slowJob, 'ok', 'a job that hits the deadline is reported as not finished');
      assert.equal(outcome.results.nextJob, 'ok');
      assert.ok(logs.errors.some(line => line.includes('[Cron] slowJob timed out after')), 'the timeout is logged with the job name');
      assert.ok(clock.now() <= CRON_CALL_LIMIT_MS, 'the run ends inside the platform call limit');
      const saved = mem.read('jobRuns/daily_latest');
      assert.deepEqual(saved?.results, { slowJob: 'timed out: slowJob', nextJob: 'ok' }, 'the call record says what ran and what timed out');
      assert.equal(slowFinished, false, 'the slow job is still running when the call ends');
      assert.ok(waitUntilTasks.length >= 2, 'every started job is registered with the platform waitUntil hook');
      releaseSlow?.();
      releaseSlow = undefined;
      await Promise.all(waitUntilTasks);
      assert.equal(slowFinished, true, 'the registered work can finish after the call returns');
    } finally {
      releaseSlow?.();
      if (previousContext === undefined) delete (globalThis as Record<symbol, unknown>)[contextKey];
      else (globalThis as Record<symbol, unknown>)[contextKey] = previousContext;
      clock.restore();
      logs.restore();
    }
  });

  test('one 3-second job and all the others instant: every job is done in about 3 seconds, not the whole 50-second budget', async () => {
    const mem = new MemoryDb();
    const db = mem as unknown as Firestore;
    const logs = captureConsole();
    const daily = jobsFor('daily');
    const ran: string[] = [];
    const jobs = daily.map((job, index) => ({
      ...job,
      run: async () => {
        ran.push(job.id);
        if (index === 0) await new Promise<void>(resolve => setTimeout(resolve, 3_000));
      },
    }));
    try {
      const startedAt = Date.now();
      const outcome = await runCron('daily', { db, jobs });
      const elapsed = Date.now() - startedAt;
      assert.deepEqual(ran, daily.map(job => job.id), 'every job runs in the fixed registry order');
      assert.equal(outcome.failed, false);
      assert.deepEqual(outcome.results, Object.fromEntries(daily.map(job => [job.id, 'ok'])), 'every job is done and none is reported as timed out');
      assert.equal(logs.errors.some(line => line.includes('timed out')), false, 'no job times out');
      assert.ok(elapsed >= 2_500, `the run waits for the 3-second job (${elapsed}ms)`);
      assert.ok(elapsed < 10_000, `the run takes about 3 seconds, not the 50-second budget (${elapsed}ms)`);
    } finally {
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

  test('jobs that never start are recorded and logged, and the next call still starts at the fixed first job', async () => {
    const mem = new MemoryDb();
    const db = mem as unknown as Firestore;
    const clock = fakeClock();
    const logs = captureConsole();
    const ran: string[] = [];
    const jobs = ['a', 'b', 'c'].map(id => ({ id, cron: 'daily', run: async () => { ran.push(id); } }));
    let releaseA: (() => void) | undefined;
    try {
      // The first job times out, and the timer fires after the whole call budget has passed.
      clock.setExtra(JOB_RUN_BUDGET_MS);
      const first = await runCron('daily', {
        db, now: clock.now, wait: clock.wait,
        jobs: [
          { id: 'a', cron: 'daily', run: async () => { ran.push('a'); await new Promise<void>(resolve => { releaseA = resolve; }); } },
          jobs[1], jobs[2],
        ],
      });
      assert.deepEqual(ran, ['a'], 'after time ran out the remaining jobs are never started');
      assert.equal(first.results.a, 'timed out: a');
      assert.equal(first.results.b, 'not started: no time left');
      assert.equal(first.results.c, 'not started: no time left');
      assert.equal(first.failed, true);
      assert.ok(logs.warns.some(line => line.includes('[Cron] b not started: no time left')));
      assert.ok(logs.warns.some(line => line.includes('[Cron] c not started: no time left')));
      assert.deepEqual(mem.read('jobRuns/daily_latest')?.results, { a: 'timed out: a', b: 'not started: no time left', c: 'not started: no time left' }, 'the record shows which jobs never started');
      assert.equal(mem.read('jobRuns/cursor_daily'), undefined, 'no rotation cursor is kept');
      releaseA?.();
      releaseA = undefined;
      await new Promise(resolve => setImmediate(resolve));

      // Next call uses the fixed registry order, not a rotation from the job that did not start.
      clock.reset();
      ran.length = 0;
      const second = await runCron('daily', { db, now: clock.now, wait: clock.wait, jobs });
      assert.deepEqual(ran, ['a', 'b', 'c'], 'the next call still starts at the fixed first job');
      assert.equal(second.failed, false);
      assert.deepEqual(second.results, { a: 'ok', b: 'ok', c: 'ok' });
      assert.equal(mem.read('jobRuns/cursor_daily'), undefined, 'a complete pass writes no cursor');
    } finally {
      releaseA?.();
      clock.restore();
      logs.restore();
    }
  });

  test('a job stopped by the timer is recorded as stopped, and a thrown value that is not an Error is kept', async () => {
    const mem = new MemoryDb();
    const db = mem as unknown as Firestore;
    const logs = captureConsole();
    const ran: string[] = [];
    let release: (() => void) | undefined;
    try {
      const stopped = await runCron('daily', {
        db,
        jobs: [
          { id: 'stoppedJob', cron: 'daily', run: async () => { ran.push('stoppedJob'); await new Promise<void>(resolve => { release = resolve; }); } },
        ],
        // The timer refuses instead of timing out: the job is stopped before it finishes.
        wait: async () => { throw new Error('stopped'); },
      });
      assert.deepEqual(ran, ['stoppedJob']);
      assert.equal(stopped.failed, true);
      assert.equal(stopped.results.stoppedJob, 'stopped: stoppedJob');
      assert.ok(logs.errors.some(line => line.includes('[Cron] stoppedJob stopped before it finished')), 'the stopped job is logged with its name');
      assert.deepEqual(mem.read('jobRuns/daily_latest')?.results, { stoppedJob: 'stopped: stoppedJob' });
      release?.();
      release = undefined;
      await new Promise(resolve => setImmediate(resolve));

      logs.errors.length = 0;
      ran.length = 0;
      const plainFailure = await runCron('daily', {
        db,
        jobs: [
          { id: 'plainFailure', cron: 'daily', run: async () => { ran.push('plainFailure'); throw 'a plain failure'; } },
        ],
      });
      assert.deepEqual(ran, ['plainFailure']);
      assert.equal(plainFailure.failed, true);
      assert.equal(plainFailure.results.plainFailure, 'failed: a plain failure', 'a thrown value that is not an Error is kept as its string');
      assert.ok(logs.errors.some(line => line.includes('[Cron] plainFailure failed:') && line.includes('a plain failure')));
    } finally {
      release?.();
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
