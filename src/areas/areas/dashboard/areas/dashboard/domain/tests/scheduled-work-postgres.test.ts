/**
 * The switch for daily work on real PostgreSQL and the real HTTP app: an owner turns it on, the daily run prepares the
 * bill, and turning it off stops it. A browser cannot turn it. The rules in detail: scheduled-work.test.ts.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { Server } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { insertUser, makeAccount, makeWorkspace, mintJwt, readDoc, request, restoreEnv, saveEnv, setTestEnv, startServer, type Db } from './helpers/secHarness';
import type { ScheduledWorkflows } from '../lib/scheduledWork';
import { holdBackgroundJobs, type BackgroundJobLock } from './helpers/backgroundJobLock';

const MIGRATION = 'supabase/migrations/20261223040000_workspace_scheduled_work.sql';
/** Other tests run the daily job for every workspace in this database. Three years ahead, none of them reaches these runs. */
const START = Date.now() + 3 * 365 * 86_400_000;

describe('daily work switches on PostgreSQL', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_daily_${tag}`;
  const guardedWs = `ws_daily_guard_${tag}`;
  const [owner, bookkeeper] = [crypto.randomUUID(), crypto.randomUUID()];
  const savedEnv = saveEnv();
  let db: Db;
  let jobs: BackgroundJobLock;
  let server: Server | undefined;
  let base = '';
  const tokens = new Map<string, string>();

  const turn = async (uid: string, work: string, on: boolean) => {
    const result = await request(base, 'POST', '/api/v1/commands/workspace.scheduledwork', tokens.get(uid), { workspaceId: ws, input: { work, on } });
    return result.status < 300 ? 'ok' : `${result.status} ${(result.json as { code?: string }).code}`;
  };
  const stored = async (id = ws) => (await readDoc(db)('workspaces', id))?.scheduledWorkflows as ScheduledWorkflows | undefined;

  before(async () => {
    jobs = await holdBackgroundJobs();
    setTestEnv('scheduled-work');
    const { getDb } = await import('../server/db/firestore');
    const { createApp } = await import('../../server');
    db = getDb();
    for (const [uid, name] of [[owner, 'owner'], [bookkeeper, 'bookkeeper']]) {
      await insertUser(db, uid, `${name}_${tag}@daily.test`);
      tokens.set(uid, await mintJwt(uid, `${name}_${tag}@daily.test`));
    }
    await makeWorkspace(db, ws, 'Daily Books', owner, { [owner]: 'owner', [bookkeeper]: 'bookkeeper' });
    await makeAccount(db, `${ws}_ap`, ws, '2000', 'Accounts Payable', 'liability', 'Payables');
    await makeAccount(db, `${ws}_exp`, ws, '6000', 'Operating Expense', 'expense', 'Expense');
    await makeAccount(db, `${ws}_cash`, ws, '1000', 'Cash', 'asset', 'Cash');
    ({ server, base } = await startServer(createApp));
  });
  after(async () => {
    await jobs?.release();
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    if (db) for (const table of ['documents', 'bills', 'agentRuns', 'backgroundJobs']) await db.pool.query(`delete from public."${table}" where workspace_id = $1`, [ws]);
    if (db) await db.pool.query('delete from public.workspaces where id = any($1)', [[ws, guardedWs]]);
    restoreEnv(savedEnv);
  });

  const addFile = async (name: string, when = START) => {
    const createdAt = new Date(when).toISOString();
    await db.doc(`documents/${name}_${tag}`).create({ id: `${name}_${tag}`, workspaceId: ws, uid: owner, name: `${name}.pdf`, tags: ['General'], source: 'vault', mimeType: 'application/pdf', sizeBytes: 9,
      fileUrl: `data:application/pdf;base64,${Buffer.from(`%PDF-1.4\n${name}\n%%EOF\n`).toString('base64')}`,
      metadata: { ocrText: `Vendor: Daily Co\nInvoice #${name}\nDate: 2026-12-21\nTotal: $12.00` }, createdAt, updatedAt: createdAt });
  };

  it('the daily run prepares new files after an owner turns it on, and stops when it is turned off', async () => {
    const { startScheduledBillPreparation } = await import('../server/services/scheduledBillPreparation');
    const { drainBackgroundJobs, listAgentRuns } = await import('../server/services/agentRuns');
    const prepared = async () => {
      await startScheduledBillPreparation(db, new Date(START));
      await drainBackgroundJobs(db, { workspaceId: ws, now: () => new Date(START + 150_000) });
      return (await db.collection('bills').where('workspaceId', '==', ws).get()).docs.map(doc => [doc.data().number, doc.data().status]).sort();
    };
    await addFile('BEFORE-1', Date.now());
    assert.equal(await turn(bookkeeper, 'prepareBills', true), '403 ROLE_REQUIRED');
    assert.equal(await stored(), undefined);
    assert.deepEqual(await prepared(), []);

    assert.equal(await turn(owner, 'prepareBills', true), 'ok');
    assert.equal((await stored())!.prepareBills!.byUid, owner);
    await addFile('AFTER-1');
    assert.deepEqual(await prepared(), [['AFTER-1', 'draft']], 'only the file added after it was turned on');

    assert.equal(await turn(owner, 'prepareBills', false), 'ok');
    await addFile('LATER-1');
    assert.deepEqual(await prepared(), [['AFTER-1', 'draft']]);
    assert.equal((await listAgentRuns(db, ws)).length, 1);
  });

  it('two switches turned at the same moment are both kept', async () => {
    assert.deepEqual(await Promise.all([turn(owner, 'bankMatching', true), turn(owner, 'utilityBills', true)]), ['ok', 'ok']);
    const now = (await stored())!;
    assert.deepEqual([now.bankMatching?.enabled, now.utilityBills?.enabled], [true, true]);
  });

  it('a browser cannot turn it, even with the table open to it', async () => {
    const client = await db.pool.connect();
    const attempt = async (patch: Record<string, unknown>) => {
      await client.query('begin');
      try {
        // the table and its policies are out of the way, so only the row guard is left to refuse
        await client.query('alter table public.workspaces disable row level security');
        await client.query('grant update on public.workspaces to authenticated');
        await client.query('set local role authenticated');
        await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: owner, role: 'authenticated', aal: 'aal2' })]);
        return (await client.query('update public.workspaces set data = data || $2::jsonb where id = $1', [guardedWs, JSON.stringify(patch)])).rowCount;
      } finally { await client.query('rollback'); }
    };
    try {
      await client.query('insert into public.workspaces (id, data) values ($1, $2::jsonb)', [guardedWs, JSON.stringify({ uid: owner, name: 'Guarded Books', currency: 'USD' })]);
      assert.equal(await attempt({ name: 'Renamed' }), 1, 'the guard lets an ordinary field through');
      await assert.rejects(attempt({ scheduledWorkflows: { prepareBills: { enabled: true, byUid: owner } } }), { code: '42501', message: /scheduledWorkflows/ });
    } finally { client.release(); }
  });

  it('the migration teaches the row guard the field once, however often it runs', async () => {
    const client = await db.pool.connect();
    const sql = fs.readFileSync(MIGRATION, 'utf8');
    try {
      await client.query('begin');
      await client.query(`update public.lf_rules set allowed_keys = array_remove(allowed_keys, 'scheduledWorkflows'), immutable_keys = array_remove(immutable_keys, 'scheduledWorkflows') where table_name = 'workspaces'`);
      await client.query(sql);
      await client.query(sql);
      const { rows } = await client.query(`select cardinality(array_positions(allowed_keys, 'scheduledWorkflows')) a, cardinality(array_positions(immutable_keys, 'scheduledWorkflows')) i from public.lf_rules where table_name = 'workspaces'`);
      assert.deepEqual(rows[0], { a: 1, i: 1 });
    } finally { await client.query('rollback'); client.release(); }
  });
});
