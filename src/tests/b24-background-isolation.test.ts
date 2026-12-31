/**
 * B-24: background loop isolation. A slow scheduled job does not hold up the other jobs, and each
 * failing job is logged with its own name while the others still run.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Firestore } from '../server/db/firestore';
import { runCron, type BackgroundJob } from '../server/jobs/jobRegistry';
import { MemoryDb } from './helpers/commandTestUtils';

describe('B-24 background job isolation', () => {
  test('a slow scheduled job does not hold up the other scheduled jobs', async () => {
    const db = new MemoryDb() as unknown as Firestore;
    let releaseSlow!: () => void;
    const slowGate = new Promise<void>(resolve => { releaseSlow = resolve; });
    const finished: string[] = [];
    const jobs: BackgroundJob[] = [
      { id: 'scheduledReports', cron: 'daily', run: async () => { await slowGate; finished.push('scheduledReports'); } },
      { id: 'reminders', cron: 'daily', run: async () => { finished.push('reminders'); } },
      { id: 'retention', cron: 'daily', run: async () => { finished.push('retention'); } },
      { id: 'ledgerHealth', cron: 'daily', run: async () => { finished.push('ledgerHealth'); } },
    ];
    const running = runCron('daily', { db, jobs });
    try {
      for (let i = 0; i < 30 && finished.length < 3; i++) await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual([...finished].sort(), ['ledgerHealth', 'reminders', 'retention'], 'the other jobs finish while scheduledReports waits');
    } finally {
      releaseSlow();
    }
    const outcome = await running;
    assert.equal(outcome.failed, false);
    assert.deepEqual(outcome.results, { scheduledReports: 'ok', reminders: 'ok', retention: 'ok', ledgerHealth: 'ok' });
    assert.equal(finished.includes('scheduledReports'), true);
  });

  test('each failing job logs its own name and the other jobs still run', async () => {
    const db = new MemoryDb() as unknown as Firestore;
    const logged: string[] = [];
    const original = console.error;
    let retentionRan = false;
    console.error = (...args: unknown[]) => { logged.push(args.map(arg => String(arg)).join(' ')); };
    try {
      const outcome = await runCron('daily', {
        db,
        jobs: [
          { id: 'scheduledReports', cron: 'daily', run: async () => { throw new Error('reports provider down'); } },
          { id: 'reminders', cron: 'daily', run: async () => { throw new Error('reminder mail refused'); } },
          { id: 'retention', cron: 'daily', run: async () => { retentionRan = true; } },
          { id: 'ledgerHealth', cron: 'daily', run: async () => { throw new Error('health check timed out'); } },
        ],
      });
      assert.equal(retentionRan, true, 'a job after the failures still runs');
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
});
