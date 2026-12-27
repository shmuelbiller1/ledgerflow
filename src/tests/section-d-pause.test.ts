/** #1470 D11: a background run can be paused, continued and stopped, and no bill is made twice or left behind. */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { Firestore } from '../server/db/firestore';
import { enqueueBackgroundJob } from '../server/jobs/backgroundJobs';
import { cancelAgentRun, setAgentRunPaused } from '../server/services/agentRunControl';
import { isStalledRun } from '../server/services/agentRunView';
import { saveRunGuarded } from '../server/services/agentRunWorkerSupport';
import { drainBackgroundJobs, EVIDENCE_INTAKE_JOB_KIND, getAgentRun, listAgentRuns, scheduleBackgroundDrain, startEvidenceIntakeRun, type AgentRunRecord } from '../server/services/agentRuns';
import { buildRunStepStages } from '../server/services/agentRunStages';
import { holdBackgroundJobs, type BackgroundJobLock } from './helpers/backgroundJobLock';

const url = process.env.LF_TEST_DATABASE_URL;
/** Other tests run the daily job for every workspace in this database. Two years ahead, none of them reaches these runs. */
const START = Date.now() + 730 * 86_400_000;

it('a paused run is never taken for one that got stuck', () => {
  const run = { status: 'queued' as const, updatedAt: '2026-12-01T00:00:00.000Z' };
  assert.equal(isStalledRun(run), true);
  assert.equal(isStalledRun({ ...run, pausedAt: '2026-12-01T00:00:00.000Z' }), false);
});

describe('pause and continue a background run (PostgreSQL)', { skip: !url && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_sdp_${tag}`;
  const owner = `owner_${tag}`;
  let db: Firestore;
  let jobs: BackgroundJobLock;

  before(async () => {
    jobs = await holdBackgroundJobs();
    db = new Firestore({ connectionString: url, max: 4 });
    await db.doc(`workspaces/${ws}`).create({ uid: owner, name: 'Pause', members: [owner], currency: 'USD', timezone: 'UTC', rolloutControls: { review: { enabled: true }, ingestion: { enabled: true }, jobs: { enabled: true }, externalClient: { enabled: true }, bulkApproval: { enabled: true } } });
    for (const [key, name, type, category] of [['ap', 'Accounts Payable', 'liability', 'Payables'], ['exp', 'Operating Expense', 'expense', 'Expense'], ['cash', 'Cash', 'asset', 'Cash']]) {
      await db.doc(`chartAccounts/${ws}_${key}`).create({ id: `${ws}_${key}`, workspaceId: ws, name, type, category });
    }
  });
  after(async () => { await jobs.release(); await db.terminate(); });

  const start = async (...numbers: string[]) => {
    const documentIds: string[] = [];
    for (const number of numbers) {
      const id = `${number}_${tag}`;
      const now = new Date().toISOString();
      const bytes = Buffer.from(`%PDF-1.4\n${id}\n%%EOF\n`);
      await db.doc(`documents/${id}`).create({ id, workspaceId: ws, uid: owner, name: `${number}.pdf`, fileUrl: `data:application/pdf;base64,${bytes.toString('base64')}`, mimeType: 'application/pdf',
        sizeBytes: bytes.length, tags: ['inbox', 'gmail'], source: 'gmail', metadata: { ocrText: `Vendor: Pause Co\nInvoice #${number}\nDate: 2026-12-10\nTotal: $${10 + documentIds.length}.00` }, createdAt: now, updatedAt: now });
      documentIds.push(id);
    }
    return (await startEvidenceIntakeRun(db, { workspaceId: ws, actorUser: { uid: owner, email: `${owner}@example.test` } as never, documentIds, idempotencyKey: crypto.randomUUID(), now: new Date(START) })).run.id;
  };
  /** One worker pass, at a time when every lease and retry of the pass before is over. */
  const work = (minutes: number, maxDocumentsPerJob?: number) => drainBackgroundJobs(db, { workspaceId: ws, now: () => new Date(START + minutes * 60_000), ...(maxDocumentsPerJob ? { maxDocumentsPerJob, maxJobs: 1 } : {}) });
  const pause = (runId: string, paused: boolean, workspaceId = ws) => setAgentRunPaused(db, { workspaceId, runId, paused, now: new Date(START) });
  const rowOf = async (runId: string) => (await db.doc(`agentRuns/${runId}`).get()).data() as AgentRunRecord;
  const jobOf = async (runId: string) => (await db.doc(`backgroundJobs/${(await rowOf(runId)).jobId}`).get()).data()!;
  const bills = async (number: string) => (await db.collection('bills').where('workspaceId', '==', ws).where('number', '==', number).get()).docs.map(row => row.id);

  it('a job row that names no run fails alone, and the work behind it is still done', async () => {
    const broken = await enqueueBackgroundJob(db, { workspaceId: ws, kind: EVIDENCE_INTAKE_JOB_KIND, idempotencyKey: `norun_${tag}`, payload: { documentIds: [] }, actorUid: owner, now: new Date(START) });
    const good = await start('NR-1');
    await work(0);
    assert.notEqual((await db.doc(`backgroundJobs/${broken.job.id}`).get()).data()?.status, 'running');
    assert.equal((await getAgentRun(db, ws, good))?.status, 'succeeded');
    await db.doc(`backgroundJobs/${broken.job.id}`).delete();
  });

  it('stops between files, stays stopped, and continues where it was', async () => {
    const run = await start('PA-1', 'PA-2', 'PA-3');
    await work(0, 1);
    const paused = await pause(run, true);
    assert.ok(paused?.pausedAt);
    assert.equal((await jobOf(run)).attempt, 0, 'the pause used no try');
    const later = await work(60 * 24 * 365);
    assert.equal(later.claimed, 0, 'no worker takes a paused run, not even a year later');
    assert.deepEqual([(await bills('PA-1')).length, (await bills('PA-2')).length], [1, 0]);
    assert.equal((await pause(run, true))?.pausedAt, paused.pausedAt, 'pausing twice changes nothing');

    assert.equal((await pause(run, false))?.pausedAt, null);
    await work(5);
    const done = await getAgentRun(db, ws, run);
    assert.equal(done?.status, 'succeeded');
    assert.equal(done?.progress.prepared, 3);
    for (const number of ['PA-1', 'PA-2', 'PA-3']) assert.equal((await bills(number)).length, 1, number);
    await assert.rejects(pause(run, true), { status: 409, code: 'RUN_FINISHED' });
    await assert.rejects(pause(run, false), { status: 409, code: 'RUN_FINISHED' });
  });

  /** Pauses the run at the worst moment: the draft bill is saved, and the worker has not written that down yet. */
  const pausedMidway = async (number: string) => {
    const run = await start(number);
    const fn = `lf_test_pause_${number.replace('-', '')}_${tag}`.toLowerCase();
    const at = new Date().toISOString();
    await db.pool.query(`create function public."${fn}"() returns trigger language plpgsql as $$ begin
      if new.data->>'number' = '${number}' and new.workspace_id = '${ws}' then
        update public."backgroundJobs" set data = data || '{"status":"queued","nextRunAt":"9999-12-31T00:00:00.000Z","leaseToken":null,"leaseExpiresAt":null}'::jsonb where id = '${(await rowOf(run)).jobId}';
        update public."agentRuns" set data = data || '{"status":"queued","pausedAt":"${at}"}'::jsonb where id = '${run}';
      end if; return new; end $$; create trigger "${fn}" after insert on public.bills for each row execute function public."${fn}"()`);
    try { await work(0); } finally {
      await db.pool.query(`drop trigger "${fn}" on public.bills; drop function public."${fn}"()`);
    }
    assert.equal((await rowOf(run)).pausedAt, at, 'the worker did not undo the pause');
    assert.equal((await bills(number)).length, 1);
    assert.equal((await rowOf(run)).steps[0].billId, undefined);
    return run;
  };

  it('paused right after a bill was saved: continuing finds that bill and makes no second one', async () => {
    const run = await pausedMidway('PM-1');
    const [saved] = await bills('PM-1');
    await pause(run, false);
    await work(5);
    assert.deepEqual(await bills('PM-1'), [saved]);
    const [step] = (await getAgentRun(db, ws, run))!.steps;
    assert.deepEqual([step.status, step.billId, step.linked], ['prepared', saved, true]);
  });

  it('paused right after a bill was saved, then stopped: the forgotten draft is removed', async () => {
    const run = await pausedMidway('PS-1');
    assert.equal((await cancelAgentRun(db, { workspaceId: ws, runId: run, actorUid: owner }))?.status, 'cancelled');
    assert.deepEqual(await bills('PS-1'), []);
    await assert.rejects(pause(run, false), { status: 409 });
  });

  it('a bill the run did write down stays when a paused run is stopped', async () => {
    const run = await start('PK-1', 'PK-2');
    await work(0, 1);
    await pause(run, true);
    await cancelAgentRun(db, { workspaceId: ws, runId: run, actorUid: owner });
    assert.deepEqual([(await bills('PK-1')).length, (await bills('PK-2')).length], [1, 0]);
  });

  it('a failed try that is written down late does not undo the pause, and another workspace cannot pause', async () => {
    const run = await start('PL-1');
    const before = await rowOf(run);
    await pause(run, true);
    await saveRunGuarded(db, { ...before, status: 'waiting_retry' });
    assert.ok((await rowOf(run)).pausedAt);
    assert.equal(await pause(run, false, 'ws_other'), null);
    assert.ok((await rowOf(run)).pausedAt);
  });

  it('#1470 D01: a step shows evidence, proposal, record, payment and delivery as separate facts', async () => {
    const runId = await start('ST-1');
    await work(0);
    const run = (await getAgentRun(db, ws, runId))!;
    const step = run.steps[0];
    const billId = step.billId!;
    assert.equal(run.status, 'succeeded');
    assert.equal(step.stages?.evidence.state, 'linked');
    assert.equal(step.stages?.evidence.documentId, `ST-1_${tag}`);
    assert.ok(step.stages?.evidence.sourceVersion);
    assert.equal(step.stages?.proposal.state, 'draft_created');
    assert.equal(step.stages?.record.state, 'draft', 'a draft is never shown as posted');
    assert.deepEqual(step.stages?.payment, { state: 'unpaid', amountPaidCents: 0, totalCents: 1000 });
    assert.ok(step.stages!.delivery.events >= 1);
    assert.ok(['pending', 'delivered'].includes(step.stages!.delivery.state));

    for (const status of ['pending', 'approved', 'unpaid', 'overdue'] as const) {
      await db.doc(`bills/${billId}`).update({ status, amountPaidCents: 0 });
      const posted = (await getAgentRun(db, ws, runId))!.steps[0];
      assert.equal(posted.stages?.record.state, 'posted', `${status} is a posted bill`);
      assert.equal(posted.stages?.payment.state, 'unpaid');
    }
    await db.doc(`bills/${billId}`).update({ status: 'paid', amountPaidCents: 1000 });
    const paid = (await getAgentRun(db, ws, runId))!.steps[0];
    assert.equal(paid.stages?.record.state, 'paid');
    assert.deepEqual(paid.stages?.payment, { state: 'paid', amountPaidCents: 1000, totalCents: 1000 });
    await db.doc(`bills/${billId}`).update({ status: 'cancelled', amountPaidCents: 1000 });
    const cancelled = (await getAgentRun(db, ws, runId))!.steps[0];
    assert.equal(cancelled.stages?.record.state, 'void', 'a cancelled bill is never shown as paid');
    assert.equal(cancelled.stages?.payment.state, 'none');
    await db.doc(`bills/${billId}`).update({ status: 'draft', amountPaidCents: 0 });

    const eventId = `evt_stage_${tag}`;
    await db.doc(`outboxEvents/${eventId}`).create({
      id: eventId, workspaceId: ws, type: 'bill.created', status: 'pending', attempts: 0, maxAttempts: 5,
      nextAttemptAt: new Date().toISOString(), completedSubscribers: [], lastError: null,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      envelope: { id: eventId, workspaceId: ws, type: 'bill.created', entityType: 'bill', entityId: billId },
    });
    const pending = (await getAgentRun(db, ws, runId))!.steps[0];
    assert.equal(pending.stages?.delivery.state, 'pending');
    const before = pending.stages!.delivery.events;
    await db.doc(`outboxEvents/${eventId}`).update({ status: 'delivered', deliveredAt: new Date().toISOString() });
    const delivered = (await getAgentRun(db, ws, runId))!.steps[0];
    assert.equal(delivered.stages?.delivery.state, 'delivered');
    assert.equal(delivered.stages?.delivery.events, before);
  });

  it('#1470 D01: a failed bill read is unavailable, not deleted, and delivery reads every outbox page', async () => {
    const step = { documentId: 'doc_p', canonicalDocumentId: 'doc_p', sourceVersion: 'v1', contentHash: 'h', name: 'p.pdf', status: 'prepared', billId: 'bill_p' };
    const run = { workspaceId: ws, steps: [step] };
    const rows = (count: number, status: string) => Array.from({ length: count }, () => ({ data: () => ({ status, envelope: { entityId: 'bill_p' } }) }));
    let page = 0;
    const outbox = {
      where() { return this; }, limit() { return this; }, offset() { return this; },
      async get() { page++; return { docs: page === 1 ? rows(500, 'delivered') : rows(1, 'pending') }; },
    };
    const withBill = {
      collection(name: string) {
        if (name === 'bills') return { doc: () => ({ get: async () => ({ exists: true, data: () => ({ id: 'bill_p', workspaceId: ws, status: 'pending', amountCents: 100, amountPaidCents: 0 }) }) }) };
        if (name === 'outboxEvents') return outbox;
        throw new Error(`unexpected collection ${name}`);
      },
    };
    const stages = await buildRunStepStages(withBill as never, run as never);
    assert.deepEqual(stages.doc_p.delivery, { state: 'pending', events: 501 }, 'the pending event after the first page decides delivery');
    assert.equal(stages.doc_p.record.state, 'posted');
    const failedRead = {
      collection(name: string) {
        if (name === 'bills') return { doc: () => ({ get: async () => { throw new Error('read failed'); } }) };
        if (name === 'outboxEvents') return outbox;
        throw new Error(`unexpected collection ${name}`);
      },
    };
    const unavailable = await buildRunStepStages(failedRead as never, run as never);
    assert.equal(unavailable.doc_p.record.state, 'unavailable');
    assert.equal(unavailable.doc_p.payment.state, 'unknown');
  });

  it('#1470 D01: the run list reads all bills in one batch and queries outbox once', async () => {
    const run = (id: string, billId: string) => ({
      id, workspaceId: ws, status: 'succeeded', phase: 'done',
      progress: { phase: 'done', total: 1, processed: 1, prepared: 1, skippedDuplicates: 0, failed: 0, percent: 100 },
      steps: [{ documentId: `doc_${id}`, canonicalDocumentId: `doc_${id}`, sourceVersion: 'v1', contentHash: 'h', name: `${id}.pdf`, status: 'prepared', billId }],
      error: null, createdAt: `2026-12-22T00:0${id === 'a' ? '1' : '2'}:00.000Z`, updatedAt: '', startedAt: null, completedAt: null, pausedAt: null,
    });
    const runs = [run('a', 'bill_a'), run('b', 'bill_b')];
    let getAllCalls = 0;
    let billGets = 0;
    let outboxQueries = 0;
    const fake = {
      collection(name: string) {
        if (name === 'agentRuns') return { where() { return this; }, orderBy() { return this; }, limit() { return this; }, async get() { return { docs: runs.map(data => ({ data: () => data })) }; } };
        if (name === 'bills') return { doc(id: string) { return { id, async get() { billGets++; throw new Error('list must not read bills one by one'); } }; } };
        if (name === 'outboxEvents') return { where() { return this; }, limit() { return this; }, offset() { return this; }, async get() { outboxQueries++; return { docs: [] }; } };
        throw new Error(`unexpected collection ${name}`);
      },
      async getAll(...refs: Array<{ id: string }>) {
        getAllCalls++;
        return refs.map(ref => ({ id: ref.id, exists: true, data: () => ({ id: ref.id, workspaceId: ws, status: 'paid', amountCents: 100, amountPaidCents: 100 }) }));
      },
    };
    const listed = await listAgentRuns(fake as never, ws, 20);
    assert.equal(listed.length, 2);
    assert.equal(getAllCalls, 1);
    assert.equal(billGets, 0);
    assert.equal(outboxQueries, 1);
    assert.deepEqual(listed.map(item => item.steps[0].stages?.record.state), ['paid', 'paid']);
  });

  it('#1470 D09: all default retry attempts finish inside one serverless drain, without the daily job', async () => {
    const runId = await start('RL-9');
    const docId = `RL-9_${tag}`;
    const fn = `lf_test_retry_${tag}`;
    await db.pool.query(`create sequence public."${fn}_seq"`);
    await db.pool.query(`create function public."${fn}"() returns trigger language plpgsql as $$ begin
      if new.id = '${docId}' then
        if new.data->>'linkedCollection' = 'bills' then
          if nextval('public."${fn}_seq"') <= 4 then
            raise exception 'the database is busy' using errcode = '53300';
          end if;
        end if;
      end if; return new; end $$`);
    await db.pool.query(`create trigger "${fn}" before update on public.documents for each row execute function public."${fn}"()`);
    const ctxSymbol = Symbol.for('@vercel/request-context');
    const previous = (globalThis as Record<symbol, unknown>)[ctxSymbol];
    const captured: Promise<unknown>[] = [];
    (globalThis as Record<symbol, unknown>)[ctxSymbol] = { get: () => ({ waitUntil(promise: Promise<unknown>) { captured.push(promise); } }) };
    const env = { NODE_ENV: process.env.NODE_ENV, LF_DISABLE_BACKGROUND_KICK: process.env.LF_DISABLE_BACKGROUND_KICK };
    process.env.NODE_ENV = 'production';
    delete process.env.LF_DISABLE_BACKGROUND_KICK;
    const waits: number[] = [];
    let clock = START + 200_000;
    try {
      scheduleBackgroundDrain(db, { workspaceId: ws, nowMs: () => clock, sleep: async ms => { waits.push(ms); clock += ms; } });
      await Promise.allSettled(captured);
    } finally {
      process.env.NODE_ENV = env.NODE_ENV;
      if (env.LF_DISABLE_BACKGROUND_KICK === undefined) delete process.env.LF_DISABLE_BACKGROUND_KICK;
      else process.env.LF_DISABLE_BACKGROUND_KICK = env.LF_DISABLE_BACKGROUND_KICK;
      (globalThis as Record<symbol, unknown>)[ctxSymbol] = previous;
      await db.pool.query(`drop trigger "${fn}" on public.documents; drop function public."${fn}"(); drop sequence public."${fn}_seq"`);
    }
    assert.equal(waits.length, 4, 'the first four attempts were retried inside the same drain');
    assert.ok(waits.reduce((sum, ms) => sum + ms, 0) <= 50_000, 'the default retry schedule fits in the serverless budget');
    const done = await getAgentRun(db, ws, runId);
    assert.equal(done?.status, 'succeeded');
    assert.equal(done?.steps[0].status, 'prepared');
    const job = (await db.doc(`backgroundJobs/${(await rowOf(runId)).jobId}`).get()).data()!;
    assert.equal(job.attempt, 5);
    assert.equal(job.status, 'succeeded');
  });
});
