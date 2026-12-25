/**
 * #1470 H05: the staff operational overview reports queue, evidence work, partner evidence,
 * review steps, usage and cost as counts, and never exposes record text.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { restoreEnv, saveEnv, setTestEnv } from './helpers/secHarness';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

describe('H05 operational monitoring on PostgreSQL', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_h05_${tag}`;
  const ids = {
    jobOpen: `job_open_${tag}`, jobDead: `job_dead_${tag}`, jobRunning: `job_running_${tag}`,
    runWaiting: `run_waiting_${tag}`, runFailed: `run_failed_${tag}`,
    ev1: `ev_submitted_${tag}`, ev2: `ev_proposed_${tag}`, ev3: `ev_review_${tag}`,
    trace1: `trace_priced_${tag}`, trace2: `trace_unpriced_${tag}`, trace3: `trace_setup_${tag}`,
    sandbox: crypto.randomUUID(), stepRecheck: crypto.randomUUID(), stepFailed: crypto.randomUUID(),
  };
  const secret = `SECRET_H05_${tag}_DO_NOT_EXPOSE`;
  let savedEnv: Record<string, string | undefined> = {};
  let db: Awaited<ReturnType<(typeof import('../server/db/firestore'))['getDb']>>;

  let before30: Record<string, { value: number | null }> = {};
  before(async () => {
    savedEnv = saveEnv();
    setTestEnv('sectionh');
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
    const now = new Date();
    const nowIso = now.toISOString();
    const old = new Date(now.getTime() - 20 * 60_000).toISOString();
    const job = (id: string, status: string, createdAt: string, extra: Record<string, unknown> = {}) => ({
      id, workspaceId: ws, kind: 'evidence.prepare_bills', status, attempt: 0, maxAttempts: 5,
      idempotencyKey: id, payloadHash: id, createdAt, updatedAt: nowIso, nextRunAt: nowIso,
      lastError: secret, leaseToken: null, leaseExpiresAt: null, ...extra,
    });
    await db.collection('backgroundJobs').doc(ids.jobOpen).set(job(ids.jobOpen, 'queued', old));
    await db.collection('backgroundJobs').doc(ids.jobDead).set(job(ids.jobDead, 'dead_letter', old, { lastError: secret }));
    await db.collection('backgroundJobs').doc(ids.jobRunning).set(job(ids.jobRunning, 'running', old, { leaseExpiresAt: new Date(now.getTime() + 60_000).toISOString() }));
    await db.collection('agentRuns').doc(ids.runWaiting).set({
      id: ids.runWaiting, workspaceId: ws, jobId: ids.jobOpen, kind: 'evidence.prepare_bills', status: 'waiting_retry',
      phase: 'prepare', documentIds: ['s1', 's2', 's3'], progress: {}, steps: [
        { documentId: 's1', status: 'prepared' }, { documentId: 's2', status: 'skipped_duplicate' }, { documentId: 's3', status: 'needs_reading' },
      ], lastError: secret, createdAt: nowIso, updatedAt: nowIso, completedAt: null,
    });
    await db.collection('agentRuns').doc(ids.runFailed).set({
      id: ids.runFailed, workspaceId: ws, jobId: ids.jobDead, kind: 'evidence.prepare_bills', status: 'failed',
      phase: 'done', documentIds: [], progress: {}, steps: [], lastError: secret, createdAt: nowIso, updatedAt: nowIso, completedAt: nowIso,
    });
    const evidence = (id: string, status: string) => ({
      id, workspaceId: ws, grantId: `grant_${tag}`, clientId: `client_${tag}`, status, idempotencyKey: id,
      contentHash: `hash_${id}`, canonicalSourceId: `src_${id}`, note: secret, createdAt: nowIso, updatedAt: nowIso,
    });
    await db.collection('agentEvidence').doc(ids.ev1).set(evidence(ids.ev1, 'submitted'));
    await db.collection('agentEvidence').doc(ids.ev2).set(evidence(ids.ev2, 'proposed'));
    await db.collection('agentEvidence').doc(ids.ev3).set(evidence(ids.ev3, 'needs_review'));
    await db.collection('billingLedgerTraces').doc(ids.trace1).set({
      id: ids.trace1, workspaceId: ws, algorithmName: 'ASSISTANT_TURN', timestamp: nowIso,
      assistantTurn: { modelCalls: 1, costCents: 12, ok: true, inputTokens: 10, outputTokens: 5 },
    });
    await db.collection('billingLedgerTraces').doc(ids.trace3).set({ // a failed setup costs the person nothing, and still costs us
      id: ids.trace3, workspaceId: ws, algorithmName: 'BUSINESS_SETUP', timestamp: nowIso, aiCredits: 0, assistantTurn: { modelCalls: 1, costCents: 7_000_000, ok: false },
    });
    await db.collection('billingLedgerTraces').doc(ids.trace2).set({
      id: ids.trace2, workspaceId: ws, algorithmName: 'ASSISTANT_TURN', timestamp: nowIso,
      assistantTurn: { modelCalls: 1, costCents: null, ok: true },
    });
    await db.pool.query(
      `insert into sandbox.sandboxes (id, workspace_id, person_id) values ($1::uuid, $2, $3)`,
      [ids.sandbox, ws, `person_${tag}`],
    );
    const addStep = (id: string, position: number, state: string, preview: Record<string, unknown> = {}) => db.pool.query(
      `insert into sandbox."sandboxSteps" (sandbox_id, id, position, command_name, input, preview, state)
       values ($1::uuid, $2::uuid, $3, 'bill.create', '{}'::jsonb, $5::jsonb, $4)`,
      [ids.sandbox, id, position, state, JSON.stringify(preview)],
    );
    await addStep(ids.stepRecheck, 1, 'needs-recheck');
    await addStep(ids.stepFailed, 2, 'failed');
    const { buildOperationalOverview } = await import('../server/services/adminOperationsService');
    before30 = (await buildOperationalOverview(db)).metrics;
    await addStep(crypto.randomUUID(), 3, 'accepted');
    await addStep(crypto.randomUUID(), 4, 'accepted', { beforePerson: [] });
    await addStep(crypto.randomUUID(), 5, 'rejected');
    for (const [n, via, status] of [[1, 'app_record', 'void'], [2, 'flo_record', 'draft'], [3, 'person', 'void']] as const) {
      await db.collection('transactions').doc(`${ws}_tx${n}`).set({ id: `${ws}_tx${n}`, workspaceId: ws, status, date: '2026-01-05', lines: [] });
      await db.collection('auditLogs').doc(`${ws}_log${n}`).set({
        id: `${ws}_log${n}`, workspaceId: ws, timestamp: nowIso, action: 'TRANSACTION_CREATED', entityType: 'transaction', entityId: `${ws}_tx${n}`, details: { entryOrigin: { via } },
      });
    }
  });

  after(async () => {
    if (db) {
      for (const table of ['backgroundJobs', 'agentRuns', 'agentEvidence', 'billingLedgerTraces', 'transactions', 'auditLogs']) {
        await db.pool.query(`delete from public."${table}" where workspace_id = $1`, [ws]);
      }
      await db.pool.query(`delete from sandbox.sandboxes where id = $1::uuid`, [ids.sandbox]);
    }
    restoreEnv(savedEnv);
  });

  test('reports new queue, evidence, review, usage and cost metrics without record text', async () => {
    const { buildOperationalOverview } = await import('../server/services/adminOperationsService');
    const overview = await buildOperationalOverview(db);
    assert.deepEqual(overview.unavailable, [], 'all metrics answered on the real test database');
    const value = (name: string) => {
      const metric = overview.metrics[name];
      assert.ok(metric && typeof metric.value === 'number', `${name} is reported as a number`);
      return metric.value as number;
    };
    assert.ok(value('backgroundJobsOpen') >= 1);
    assert.ok(value('backgroundJobsRunning') >= 1);
    assert.ok(value('backgroundJobsDeadLetter') >= 1);
    assert.ok(value('oldestOpenJobAgeSeconds') >= 600, 'the 20 minute old queued job is measured');
    assert.ok(value('agentRunsOpen') >= 1);
    assert.ok(value('agentRunsWaitingRetry') >= 1);
    assert.ok(value('agentRunsFailedLastDay') >= 1);
    assert.ok(value('agentRunSteps_prepared') >= 1);
    assert.ok(value('agentRunSteps_skipped_duplicate') >= 1);
    assert.ok(value('agentRunSteps_needs_reading') >= 1);
    assert.ok(value('agentEvidenceSubmitted') >= 1);
    assert.ok(value('agentEvidenceProposed') >= 1);
    assert.ok(value('agentEvidenceNeedsReview') >= 1);
    assert.ok(value('reviewStepsNeedsRecheck') >= 1);
    assert.ok(value('reviewStepsFailed') >= 1);
    // other files share this database, so what these rows add is what counts
    for (const [name, more] of [['agentStepsAcceptedLast30Days', 2], ['agentStepsCorrectedLast30Days', 1], ['agentStepsRefusedLast30Days', 1],
      ['agentRecordedAloneLast30Days', 2], ['agentRecordedAloneUndoneLast30Days', 1]] as const) {
      assert.ok(value(name) >= Number(before30[name].value) + more, `${name}: ${before30[name].value} then ${value(name)}`);
    }
    assert.ok(value('assistantTurnsLastDay') >= 1);
    assert.ok(value('assistantModelTurnsLastDay') >= 1);
    assert.ok(value('assistantCostCentsLastDay') >= 7_000_012, 'questions and setups');
    assert.ok(value('assistantUnpricedTurnsLastDay') >= 1);
    assert.equal(JSON.stringify(overview).includes(secret), false, 'record errors and notes are not exposed');
  });
});
