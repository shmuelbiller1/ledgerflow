import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Request } from 'express';
import pg from 'pg';
import { Firestore } from '../server/db/pgFirestore';
import { openSandbox, reviewSandbox } from '../server/commands/sandboxReview';
import { insertUser, makeAccount, makeWorkspace } from './helpers/secHarness';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

/** A real pool must not be starved by a live read inside a sandbox transaction. */
describe('sandbox batch connection reuse', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const workspaceId = `ws_pool_${tag}`;
  const users = Array.from({ length: 5 }, () => crypto.randomUUID());
  const applicationName = `lf_sandbox_pool_${tag}`;
  const connectionString = process.env.LF_TEST_DATABASE_URL!;
  let pool: pg.Pool | undefined;
  let db: Firestore | undefined;
  let blocker: pg.Client | undefined;
  let monitor: pg.Client | undefined;
  let sandboxIds: string[] = [];

  before(async () => {
    pool = new pg.Pool({ connectionString, max: 5, connectionTimeoutMillis: 300, application_name: applicationName });
    db = new Firestore({ pool });
    blocker = new pg.Client({ connectionString, application_name: `${applicationName}_blocker` });
    monitor = new pg.Client({ connectionString, application_name: `${applicationName}_monitor` });
    await blocker.connect();
    await monitor.connect();
    for (const uid of users) await insertUser(db, uid, `${uid}@sandbox-pool.test`);
    await makeWorkspace(db, workspaceId, 'Sandbox pool regression', users[0], Object.fromEntries(users.map(uid => [uid, 'owner'])));
    await makeAccount(db, `${workspaceId}_expense`, workspaceId, '6000', 'Operating Expense', 'expense', 'Expense');
    await makeAccount(db, `${workspaceId}_ap`, workspaceId, '2000', 'Accounts Payable', 'liability', 'Payables');
    await makeAccount(db, `${workspaceId}_cash`, workspaceId, '1000', 'Cash', 'asset', 'Asset');
    sandboxIds = [];
    for (let i = 0; i < users.length; i += 1) {
      const opened = await openSandbox(personRequest(users[i]), workspaceId, db);
      sandboxIds.push(opened.id);
    }
  });

  after(async () => {
    const cleanupErrors: unknown[] = [];
    const cleanup = async (operation: () => Promise<unknown>) => {
      try { await operation(); } catch (error) { cleanupErrors.push(error); }
    };
    if (blocker) {
      await cleanup(() => blocker!.query('rollback'));
      await cleanup(() => blocker!.end());
    }
    if (monitor) await cleanup(() => monitor!.end());
    if (pool) {
      await cleanup(() => pool!.query('delete from sandbox.sandboxes where workspace_id = $1', [workspaceId]));
      for (const table of ['agentDraftUsage', 'agentEvidence', 'agentGrants', 'agentClients', 'chartAccounts', 'transactions', 'auditLogs', 'outboxEvents', 'quotaMeters', 'workspaces']) {
        await cleanup(() => pool!.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [workspaceId]));
      }
      await cleanup(() => pool!.query('delete from auth.users where id = any($1::uuid[])', [users]));
      await cleanup(() => pool!.end());
    }
    if (cleanupErrors.length) throw new AggregateError(cleanupErrors, 'Sandbox pool regression cleanup failed');
  });

  test('five held transactions do not need a sixth connection for the draft cap', async () => {
    assert.ok(db && blocker && monitor);
    await blocker.query('begin');
    await blocker.query('select id from sandbox.sandboxes where workspace_id = $1 order by id for update', [workspaceId]);
    const attempts = users.map((uid, index) => reviewSandbox(
      personRequest(uid),
      { workspaceId, sandboxId: sandboxIds[index] },
      { kind: 'add', command: 'bill.create', input: billInput(workspaceId, index) },
      db,
    ));
    const settled = Promise.allSettled(attempts);
    let waitError: unknown;
    try {
      await waitForHeldTransactions(monitor, applicationName, users.length);
    } catch (error) {
      waitError = error;
    } finally {
      await blocker.query('commit').catch(() => {});
    }
    const outcomes = await settled;
    if (waitError) throw waitError;
    assert.deepEqual(outcomes.map(outcome => outcome.status), Array(users.length).fill('fulfilled'), outcomes.map(outcome => {
      if (outcome.status === 'fulfilled') return 'fulfilled';
      const error = outcome.reason as { message?: string; code?: string; cause?: { message?: string } };
      return `${error.message ?? String(error)} (${error.code ?? error.cause?.message ?? 'unknown'})`;
    }).join('\n'));
  });
});

function personRequest(uid: string): Request {
  return { user: { uid, admin: false }, headers: {} } as unknown as Request;
}

function billInput(workspaceId: string, index: number) {
  return { bill: {
    id: `bill_pool_${workspaceId}_${index}`,
    vendorId: `vendor_pool_${index}`,
    vendorName: `Pool Vendor ${index}`,
    date: '2026-03-15',
    dueDate: '2026-04-15',
    status: 'draft',
    currency: 'USD',
    amountCents: 1000 + index,
    taxAmountCents: 0,
    splits: [{ accountId: `${workspaceId}_expense`, amountCents: 1000 + index }],
  } };
}

async function waitForHeldTransactions(monitor: pg.Client, applicationName: string, expected: number): Promise<void> {
  const deadline = Date.now() + 5_000;
  let held = 0;
  while (Date.now() < deadline) {
    const { rows } = await monitor.query<{ held: number }>(`select count(*)::int as held from pg_stat_activity
      where application_name = $1 and wait_event_type = 'Lock' and query like '%sandbox.sandboxes%'`, [applicationName]);
    held = rows[0]?.held ?? 0;
    if (held >= expected) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error(`Expected ${expected} transactions waiting on the sandbox lock; saw ${held}`);
}
