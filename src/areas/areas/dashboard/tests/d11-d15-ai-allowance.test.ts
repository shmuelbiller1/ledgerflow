/**
 * #1470 D11 (budget expiry), D14 (AI allowance rule) and D15 (exhausted-quota recovery).
 * The allowance charges only real API cost plus markup for the successful calls of a turn that answers.
 * Failed turns cost nothing and the 20% markup covers them; a failed call inside a turn that answers is
 * free, and our provider cost stays in the trace. A background bill preparation that makes no model call
 * uses no allowance and still finishes when it is used up.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { Firestore } from '../server/db/firestore';
import { drainBackgroundJobs, getAgentRun, startEvidenceIntakeRun } from '../server/services/agentRuns';
import { AI_BUDGET_EXPIRED, expireAgentRunBudget } from '../server/services/agentRunWorkerSupport';
import { assistantUsage, reserveAssistantModelTurn } from '../server/middleware/planCapacity';
import { recordAssistantTurn } from '../server/services/assistantTurn';
import { createAiCreditWorkspace, deleteAiCreditWorkspaces } from './helpers/aiCreditsDb';

const url = process.env.LF_TEST_DATABASE_URL;
const nextMonth = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 2, 0, 0, 0));
const heldTrace = { reserved: true, path: 'model', modelCalls: 1, inputTokens: 0, outputTokens: 0, costCents: 0, ok: false };

describe('#1470 D11/D14/D15: AI allowance, budget expiry and exhausted-quota recovery (PostgreSQL)', { skip: !url && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  let ws: string;
  const owner = `owner_${tag}`;
  let db: Firestore;

  const writeTrace = (workspaceId: string, uid: string, id: string, at: string, turn: Record<string, unknown>, aiCredits: number) =>
    db.collection('billingLedgerTraces').doc(id).set({
      id, workspaceId, uid, algorithmName: 'ASSISTANT_TURN', timestamp: at, calls: [], assistantTurn: turn, aiCredits,
    });

  const startRun = async (workspaceId: string, actor: string, documentId: string, key: string, now: Date) => {
    const bytes = Buffer.from(`%PDF-1.4\n${documentId}\n%%EOF\n`);
    await db.collection('documents').doc(documentId).set({
      id: documentId, workspaceId, uid: owner, name: `${documentId}.pdf`,
      fileUrl: `data:application/pdf;base64,${bytes.toString('base64')}`, mimeType: 'application/pdf',
      sizeBytes: bytes.length, createdAt: now.toISOString(), updatedAt: now.toISOString(),
    });
    const started = await startEvidenceIntakeRun(db, {
      workspaceId, actorUser: { uid: actor, email: `${actor}@example.test` } as never,
      documentIds: [documentId], idempotencyKey: key, now,
    });
    return started.run.id;
  };

  const drainRun = (workspaceId: string, worker: string, now: Date) =>
    drainBackgroundJobs(db, { workspaceId, workerId: worker, now: () => new Date(now.getTime() + 150_000) });

  before(async () => {
    db = new Firestore({ connectionString: url, max: 2 });
    ({ workspaceId: ws } = await createAiCreditWorkspace(db, `ws_d1115_${tag}`, { uid: owner, name: 'Allowance books', timezone: 'UTC' }));
  });

  after(async () => {
    await deleteAiCreditWorkspaces(db, [ws]);
    await db.pool.end();
  });

  it('a successful call uses its real cost plus markup, a failed paid call is free, and next month the used-up allowance recovers', async () => {
    const now = new Date();
    const workspace = (await db.collection('workspaces').doc(ws).get()).data()!;
    // A failed call reported at 21¢ by the provider costs the customer 0; our cost stays in the trace.
    await recordAssistantTurn(db, ws, owner, {
      path: 'model', modelCalls: 1, inputTokens: 10, outputTokens: 0, cachedInputTokens: 0,
      toolsOffered: 0, toolsCalled: [], toolCacheHits: 0, answerMs: 1, totalMs: 1,
      costCents: null, knownCostCents: 0, providerCostCents: 21, ok: false,
    }, undefined, 0.2, 'sandbox', [
      { model: 'm', inputTokens: 10, outputTokens: 0, ms: 1, ok: false, providerCostCents: 21 },
    ]);
    const failed = await assistantUsage(db, ws, workspace, now);
    assert.equal(failed?.credits?.used, 0, 'a failed paid call is free to the customer');
    assert.equal(failed?.providerCostCents, 21, 'the owner sees the provider cost separately even when credits charged are 0');
    const failedRows = await db.pool.query(`select data from ${db.tableSource('billingLedgerTraces')} where workspace_id = $1 and data->'assistantTurn'->>'ok' = 'false'`, [ws]);
    assert.equal(failedRows.rows[0].data.assistantTurn.providerCostCents, 21, 'the failed call keeps our provider cost in the trace');
    // 21¢ real API cost on a successful call + 20% markup = 252 credits: above the free plan's 250.
    await recordAssistantTurn(db, ws, owner, {
      path: 'model', modelCalls: 1, inputTokens: 10, outputTokens: 0, cachedInputTokens: 0,
      toolsOffered: 0, toolsCalled: [], toolCacheHits: 0, answerMs: 1, totalMs: 1,
      costCents: 21, providerCostCents: 21, ok: true,
    }, undefined, 0.2, 'sandbox', [
      { model: 'm', inputTokens: 10, outputTokens: 0, ms: 1, ok: true, costCents: 21, providerCostCents: 21 },
    ]);
    const used = await assistantUsage(db, ws, workspace, now);
    assert.equal(used?.credits?.used, 252);
    assert.equal(used?.providerCostCents, 42, 'provider cost is 21c failed + 21c succeeded, separate from the 252 credits charged');
    assert.equal(used?.credits?.left, 0);
    const refused = await reserveAssistantModelTurn(db, ws, owner, workspace, now);
    assert.ok('refusal' in refused, 'the used-up budget refuses the next model call');
    const recovered = await reserveAssistantModelTurn(db, ws, owner, workspace, nextMonth(now));
    assert.ok('id' in recovered, 'the next month allowance allows a model call again');
    const reset = await assistantUsage(db, ws, workspace, nextMonth(now));
    assert.equal(reset?.credits?.used, 15, 'the new month starts with only the new reservation hold');
    assert.equal(reset?.credits?.left, 235);
    await recordAssistantTurn(db, ws, owner, {
      path: 'model', modelCalls: 0, inputTokens: 0, outputTokens: 0, cachedInputTokens: 0,
      toolsOffered: 0, toolsCalled: [], toolCacheHits: 0, answerMs: 0, totalMs: 0, costCents: 0, ok: false,
    }, recovered.id, 0.2, 'sandbox');
    assert.equal((await assistantUsage(db, ws, workspace, nextMonth(now)))?.credits?.used, 0);
  });

  it('no-model bill preparation still finishes with the allowance used up and consumes nothing', async () => {
    const now = new Date();
    const workspace = (await db.collection('workspaces').doc(ws).get()).data()!;
    const before = await assistantUsage(db, ws, workspace, now);
    assert.equal(before?.credits?.left, 0);
    const runId = await startRun(ws, owner, `d1115_doc_${tag}`, `d1115-${tag}`, now);
    await drainRun(ws, `worker-d1115-${tag}`, now);
    const run = await getAgentRun(db, ws, runId);
    assert.equal(run?.status, 'succeeded');
    assert.equal(run?.steps[0].status, 'needs_reading');
    const after = await assistantUsage(db, ws, workspace, now);
    assert.equal(after?.credits?.used, before?.credits?.used, 'the no-model run consumes no allowance');
    const traces = await db.pool.query(`select count(*)::int as n from ${db.tableSource('billingLedgerTraces')} where workspace_id = $1 and data->'assistantTurn'->>'reserved' = 'true'`, [ws]);
    assert.equal(Number(traces.rows[0].n), 0, 'the no-model run holds no model reservation');
  });

  it('a model-budget run expires cleanly when the allowance is used up, and releases its hold', async () => {
    const now = new Date();
    const runId = await startRun(ws, owner, `d1115_expire_${tag}`, `d1115-expire-${tag}`, now);
    const traceId = `trace-d1115-${tag}`;
    await writeTrace(ws, owner, traceId, now.toISOString(), heldTrace, 15);
    const runRef = db.collection('agentRuns').doc(runId);
    await runRef.update({ reservationId: traceId, usageSettled: false });
    await drainRun(ws, `worker-d1115-expire-${tag}`, now);
    const raw = (await runRef.get()).data() as Record<string, unknown>;
    assert.equal(raw.status, 'failed');
    assert.equal(raw.lastErrorCode, AI_BUDGET_EXPIRED);
    assert.equal(raw.usageSettled, true);
    assert.match(String(raw.lastError), /AI credits|allowance/);
    const job = (await db.collection('backgroundJobs').doc(String(raw.jobId)).get()).data() as Record<string, unknown>;
    assert.equal(job.status, 'dead_letter');
    const trace = (await db.collection('billingLedgerTraces').doc(traceId).get()).data() as Record<string, unknown>;
    assert.equal(trace.assistantTurn && (trace.assistantTurn as Record<string, unknown>).reserved, undefined);
    assert.equal(trace.aiCredits, undefined, 'the expired run releases its unused hold');
  });

  it('expires a run whose own reservation hold has already lapsed instead of subtracting it from usage', async () => {
    const now = new Date();
    const staleOwner = `owner_${tag}_stale`;
    const { workspaceId: staleWs } = await createAiCreditWorkspace(db, `ws_d1115_stale_${tag}`, { uid: staleOwner, name: 'Stale hold books', timezone: 'UTC' });
    try {
      await writeTrace(staleWs, staleOwner, `trace-d1115-settled-${tag}`, now.toISOString(),
        { path: 'model', modelCalls: 1, inputTokens: 10, outputTokens: 0, costCents: 21, ok: true }, 250);
      const staleTraceId = `trace-d1115-stale-${tag}`;
      await writeTrace(staleWs, staleOwner, staleTraceId, new Date(now.getTime() - 11 * 60 * 1000).toISOString(), heldTrace, 15);
      const runId = await startRun(staleWs, staleOwner, `d1115_stale_${tag}`, `d1115-stale-${tag}`, now);
      const runRef = db.collection('agentRuns').doc(runId);
      await runRef.update({ reservationId: staleTraceId, usageSettled: false });
      await drainRun(staleWs, `worker-d1115-stale-${tag}`, now);
      const raw = (await runRef.get()).data() as Record<string, unknown>;
      assert.equal(raw.status, 'failed', 'the used-up allowance refuses the run; the lapsed hold is not subtracted again');
      assert.equal(raw.lastErrorCode, AI_BUDGET_EXPIRED);
    } finally {
      await deleteAiCreditWorkspaces(db, [staleWs]);
    }
  });

  it('a lapsed own reservation does not count against the model-turn limit of its own run', async () => {
    const now = new Date();
    const turnOwner = `owner_${tag}_turn`;
    const { workspaceId: turnWs } = await createAiCreditWorkspace(db, `ws_d1115_turn_${tag}`, {
      uid: turnOwner, name: 'Lapsed turn books', timezone: 'UTC', maxAssistantModelTurns: 1,
    });
    try {
      const staleTraceId = `trace-d1115-turn-${tag}`;
      await writeTrace(turnWs, turnOwner, staleTraceId, new Date(now.getTime() - 11 * 60 * 1000).toISOString(), heldTrace, 15);
      const runId = await startRun(turnWs, turnOwner, `d1115_turn_${tag}`, `d1115-turn-${tag}`, now);
      const runRef = db.collection('agentRuns').doc(runId);
      await runRef.update({ reservationId: staleTraceId, usageSettled: false });
      await drainRun(turnWs, `worker-d1115-turn-${tag}`, now);
      const raw = (await runRef.get()).data() as Record<string, unknown>;
      assert.notEqual(raw.status, 'failed', 'the lapsed own reservation does not use up the model-turn limit');
      assert.notEqual(raw.lastErrorCode, AI_BUDGET_EXPIRED);
      assert.equal(raw.status, 'succeeded');
    } finally {
      await deleteAiCreditWorkspaces(db, [turnWs]);
    }
  });

  it('budget expiry ignores the run own hold and model turn only while they are counted', async () => {
    const now = new Date();
    const { workspaceId: budgetWs } = await createAiCreditWorkspace(db, `ws_d1115_budget_${tag}`);
    const prevMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15)).toISOString();
    try {
      const run = (workspaceId: string, reservationId?: string, usageSettled = false) => ({ workspaceId, reservationId, usageSettled }) as never;
      assert.equal(await expireAgentRunBudget(db, run(budgetWs), now), null, 'a no-model run has no reservation');
      assert.equal(await expireAgentRunBudget(db, run(budgetWs, 'settled', true), now), null, 'a settled run is not checked');
      assert.equal(await expireAgentRunBudget(db, run(`missing-${tag}`, 'trace'), now), null, 'a missing workspace cannot refuse');
      assert.equal(await expireAgentRunBudget(db, run(budgetWs, 'missing-trace'), now), null, 'a missing own trace is not subtracted');
      const trace = (id: string, timestamp: string, assistantTurn: Record<string, unknown>, aiCredits?: number) =>
        db.collection('billingLedgerTraces').doc(id).set({ id, workspaceId: budgetWs, algorithmName: 'ASSISTANT_TURN', timestamp, assistantTurn, ...(aiCredits === undefined ? {} : { aiCredits }) });
      await trace(`settled-${tag}`, now.toISOString(), { path: 'model', modelCalls: 1, inputTokens: 10, outputTokens: 0, costCents: 0, ok: true }, 240);
      await trace(`own-${tag}`, now.toISOString(), heldTrace, 15);
      // 240 settled + own 15-credit hold = 255 over the 250 plan; leaving out the own hold gives 240, so the run may continue.
      assert.equal(await expireAgentRunBudget(db, run(budgetWs, `own-${tag}`), now), null, 'the own active hold is left out');
      await db.collection('billingLedgerTraces').doc(`settled-${tag}`).update({ aiCredits: 250 });
      assert.match(String(await expireAgentRunBudget(db, run(budgetWs, `own-${tag}`), now)), /AI credits/, 'a genuinely used-up allowance refuses the run');
      await trace(`own-${tag}`, now.toISOString(), heldTrace);
      assert.match(String(await expireAgentRunBudget(db, run(budgetWs, `own-${tag}`), now)), /AI credits/, 'a held row without credits subtracts no hold');
      await trace(`own-${tag}`, now.toISOString(), { ...heldTrace, reserved: false }, 15);
      assert.match(String(await expireAgentRunBudget(db, run(budgetWs, `own-${tag}`), now)), /AI credits/, 'an own trace that is not a reservation is not left out');
      const { workspaceId: oldWs } = await createAiCreditWorkspace(db, `ws_d1115_old_${tag}`);
      await writeTrace(oldWs, owner, `old-${tag}`, prevMonth, heldTrace, 15);
      assert.equal(await expireAgentRunBudget(db, run(oldWs, `old-${tag}`), now), null, 'an own reservation from last month is not this month usage');
      await deleteAiCreditWorkspaces(db, [oldWs]);
      const { workspaceId: turnWs } = await createAiCreditWorkspace(db, `ws_d1115_turnlimit_${tag}`, { maxAssistantModelTurns: 1 });
      try {
        await writeTrace(turnWs, owner, `stale-${tag}`, new Date(now.getTime() - 11 * 60 * 1000).toISOString(), heldTrace, 15);
        assert.equal(await expireAgentRunBudget(db, run(turnWs, `stale-${tag}`), now), null, 'the own lapsed reservation turn is left out');
      } finally {
        await deleteAiCreditWorkspaces(db, [turnWs]);
      }
    } finally {
      await deleteAiCreditWorkspaces(db, [budgetWs]);
    }
  });
});
