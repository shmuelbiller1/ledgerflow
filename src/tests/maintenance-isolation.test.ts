import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { Firestore } from '../server/db/pgFirestore';
import { runDailyMaintenance } from '../server/services/maintenanceService';

const url = process.env.LF_TEST_DATABASE_URL;

test('a bad advice update does not starve the later purge, and the job still reports failure', {
  skip: !url && 'LF_TEST_DATABASE_URL not set',
  timeout: 30_000,
}, async t => {
  const db = new Firestore({ connectionString: url });
  const tag = randomBytes(5).toString('hex');
  const bad = `ws_maintenance_bad_${tag}`;
  const pending = `ws_maintenance_pending_${tag}`;
  const fn = `lf_maintenance_fail_${tag}`;
  const workspaces = [bad, pending];

  t.after(async () => {
    await db.pool.query(`drop trigger if exists ${fn} on public.workspaces`).catch(() => {});
    await db.pool.query(`drop function if exists public.${fn}()`).catch(() => {});
    for (const table of ['workspaces', 'jobRuns', 'auditLogs', 'transactions', 'payments', 'notifications', 'chartAccounts', 'idempotencyKeys']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = any($1::text[]) or id = any($1::text[])`, [workspaces]).catch(() => {});
    }
    await db.terminate();
  });

  await db.collection('workspaces').doc(bad).set({
    id: bad, uid: 'owner-a', name: 'Bad advice row', currency: 'USD', members: [], roles: {},
    strategicAdvice: Array.from({ length: 16 }, (_, i) => `advice-${i}`),
  });
  await db.collection('workspaces').doc(pending).set({
    id: pending, uid: 'owner-b', name: 'Pending purge', currency: 'USD', members: [], roles: {},
    status: 'pending_deletion', scheduledPurgeAt: '2026-01-01T00:00:00.000Z',
  });
  await db.pool.query(`create function public.${fn}() returns trigger language plpgsql as $$
    begin
      if old.id = '${bad}' then raise exception 'synthetic maintenance update failure'; end if;
      return new;
    end;
    $$`);
  await db.pool.query(`create trigger ${fn} before update on public.workspaces for each row execute function public.${fn}()`);

  let failure: unknown;
  try {
    await runDailyMaintenance({
      db,
      // Keep this integration test away from sandbox housekeeping and every other shared-database
      // cleanup stage. The other test database's sandboxes must remain untouched.
      workspaceIds: [bad, pending],
      onlyStages: ['strategic-advice', 'workspace-purge'],
    });
  } catch (error) {
    failure = error;
  }

  assert.ok(failure, 'the injected cleanup failure remains visible to the cron runner');
  assert.match(failure instanceof Error ? failure.message : String(failure), /synthetic maintenance update failure/);
  assert.equal((await db.collection('workspaces').doc(bad).get()).data()?.strategicAdvice?.length, 16);
  assert.equal((await db.collection('workspaces').doc(pending).get()).exists, false, 'the later purge was reached');
  assert.equal((await db.collection('jobRuns').doc(`purge_workspace_${pending}`).get()).exists, true);
});
