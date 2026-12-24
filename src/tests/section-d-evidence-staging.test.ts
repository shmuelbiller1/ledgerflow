/**
 * #1470 D05 and D12: a prepared bill can be held staged with no live bill row, never leaks into
 * reports or totals, and is materialized into a human-owned review sandbox with a step link on the
 * run view. Expired sandboxes and occupied slots keep the staged work. Real PostgreSQL when
 * LF_TEST_DATABASE_URL is set (CI provides it).
 */
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import type { Request } from 'express';
import {
  insertUser, makeAccount, makeWorkspace, mintJwt, request, restoreEnv, saveEnv, setTestEnv, startServer,
  type CreateApp, type Db,
} from './helpers/secHarness';
import { claimBackgroundJobs, enqueueBackgroundJob, getBackgroundJob } from '../server/jobs/backgroundJobs';
import { drainBackgroundJobs, EVIDENCE_INTAKE_JOB_KIND } from '../server/services/agentRuns';
import { openSandbox } from '../server/commands/sandboxReview';
import { evidenceBillId } from '../server/integrations/evidenceIntake';
import { holdBackgroundJobs, type BackgroundJobLock } from './helpers/backgroundJobLock';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

function pdfDataUrl(label: string): { fileUrl: string; bytes: Buffer; hash: string } {
  const bytes = Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Title (${label}) >>\nendobj\ntrailer\n<<>>\n%%EOF\n`, 'utf8');
  return { fileUrl: `data:application/pdf;base64,${bytes.toString('base64')}`, bytes, hash: crypto.createHash('sha256').update(bytes).digest('hex') };
}

describe('Section D evidence staging and sandbox materialization', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_sdstage_${tag}`;
  const owner = crypto.randomUUID();
  const viewer = crypto.randomUUID();
  let server: Server | undefined;
  let createApp: CreateApp | undefined;
  let savedEnv: Record<string, string | undefined> = {};
  let db: Db;
  let jobs: BackgroundJobLock;
  let base = '';
  let ownerToken = '';
  let viewerToken = '';

  async function addDoc(id: string, label: string) {
    const pdf = pdfDataUrl(label);
    const now = new Date().toISOString();
    await db.collection('documents').doc(id).set({
      id, workspaceId: ws, uid: owner, name: `${id}.pdf`, fileUrl: pdf.fileUrl, mimeType: 'application/pdf', sizeBytes: pdf.bytes.length,
      tags: ['inbox', 'gmail'], source: 'gmail', metadata: { ocrText: `Vendor: ${label} Supply\nInvoice #${id}\nDate: 2026-12-01\nTotal: $120.50` },
      createdAt: now, updatedAt: now,
    });
    return pdf.hash;
  }

  async function clearSandboxes() {
    await db.pool.query(`delete from sandbox."sandboxSteps" where sandbox_id in (select id from sandbox.sandboxes where workspace_id = $1)`, [ws]).catch(() => {});
    await db.pool.query(`delete from sandbox.sandboxes where workspace_id = $1`, [ws]).catch(() => {});
  }

  async function startStaged(docId: string, key: string): Promise<{ status: number; runId: string; text: string }> {
    const started = await request(base, 'POST', `/api/v1/workspaces/${ws}/agent-runs`, ownerToken, {
      documentIds: [docId], idempotencyKey: key, staging: true,
    });
    assert.ok(started.status === 202 || started.status === 200, started.text);
    const runId = (started.json as { run: { id: string } }).run.id;
    // Another test's daily job works through every workspace and may take this run first; the result is the same.
    const deadline = Date.now() + 20_000;
    let read;
    do {
      await drainBackgroundJobs(db, { workspaceId: ws, workerId: `stage-worker-${tag}`, now: () => new Date(Date.now() + 1000) });
      read = await request(base, 'GET', `/api/v1/workspaces/${ws}/agent-runs/${runId}`, ownerToken);
      assert.equal(read.status, 200, read.text);
      if (!['queued', 'running'].includes((read.json as { run: { status: string } }).run.status)) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    } while (Date.now() < deadline);
    return { status: read.status, runId, text: read.text };
  }

  before(async () => {
    jobs = await holdBackgroundJobs();
    savedEnv = saveEnv();
    setTestEnv('sectiondstage');
    const { getDb } = await import('../server/db/firestore');
    const appModule = await import('../../server');
    db = getDb();
    for (const [uid, local] of [[owner, 'owner'], [viewer, 'viewer']] as const) {
      await insertUser(db, uid, `${local}_${tag}@sectiondstage.test`);
    }
    await makeWorkspace(db, ws, 'Section D Staging Books', owner, { [owner]: 'owner', [viewer]: 'viewer' });
    await makeAccount(db, `${ws}_ap`, ws, '2000', 'Accounts Payable', 'liability', 'Payables');
    await makeAccount(db, `${ws}_exp`, ws, '6000', 'Operating Expense', 'expense', 'Expense');
    await makeAccount(db, `${ws}_cash`, ws, '1000', 'Cash', 'asset', 'Cash');
    ownerToken = await mintJwt(owner, `owner_${tag}@sectiondstage.test`);
    viewerToken = await mintJwt(viewer, `viewer_${tag}@sectiondstage.test`);
    createApp = appModule.createApp;
    ({ server } = await startServer(createApp));
    base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
  });

  beforeEach(async () => {
    await clearSandboxes();
  });

  after(async () => {
    await jobs?.release();
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    restoreEnv(savedEnv);
    if (!db) return;
    await clearSandboxes();
    for (const table of ['agentRuns', 'documents', 'bills', 'transactions', 'chartAccounts', 'auditLogs', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]).catch(() => {});
    }
    await db.terminate().catch(() => {});
  });

  test('D05/D12: staged bill has no live row, no report leak, and links a sandbox step from the run view', async () => {
    const docId = `doc_stage_${tag}`;
    const hash = await addDoc(docId, 'Staged Vendor');
    const read = await startStaged(docId, `stage-run-${tag}`);
    const run = (read as unknown as { code?: string; status: string }) && JSON.parse(read.text).run as {
      status: string; progress: { prepared: number };
      steps: Array<{ documentId: string; status: string; staged?: boolean; billId?: string; sandboxId?: string; sandboxStepId?: string; sandboxUrl?: string; note?: string }>;
    };
    assert.equal(run.status, 'succeeded');
    assert.equal(run.progress.prepared, 1);
    const step = run.steps.find(row => row.documentId === docId)!;
    assert.equal(step.status, 'staged');
    assert.equal(step.staged, true);
    assert.equal(step.billId, undefined, 'no live bill id while staged');
    assert.ok(step.sandboxId && step.sandboxStepId, 'run view links the materialized sandbox step');
    assert.match(String(step.sandboxUrl), new RegExp(`sandboxId=${step.sandboxId}`));
    assert.match(String(step.sandboxUrl), /#sandbox-review/);

    // No live bill row, no journal entry, no report or total leak while staged.
    const billsBefore = await db.collection('bills').where('workspaceId', '==', ws).get();
    assert.equal(billsBefore.docs.length, 0, 'staged bill is not a live bills row');
    const entries = await db.pool.query(`select count(*)::int as n from public."transactions" where workspace_id = $1`, [ws]);
    assert.equal(entries.rows[0].n, 0);
    const pnl = await request(base, 'GET', `/api/v1/reports/profit-and-loss?workspaceId=${ws}`, ownerToken);
    assert.equal(pnl.status, 200, pnl.text);
    assert.equal((pnl.json as { netIncome: number }).netIncome, 0);
    assert.doesNotMatch(pnl.text, /12050|120\.50|Staged Vendor/, 'staged bill never appears in report totals');
    const sqlBills = await db.pool.query(`select count(*)::int as n from public."bills" where workspace_id = $1`, [ws]);
    assert.equal(sqlBills.rows[0].n, 0);

    // A lost run checkpoint still finds the committed step in the open sandbox, and concurrent retries add no duplicate.
    const rawRun = (await db.collection('agentRuns').doc(read.runId).get()).data() as { steps: Array<Record<string, unknown>> };
    await db.collection('agentRuns').doc(read.runId).update({
      steps: rawRun.steps.map(row => ({ ...row, sandboxId: undefined, sandboxStepId: undefined })),
    });
    const retriedConcurrent = await Promise.all([
      request(base, 'POST', `/api/v1/workspaces/${ws}/agent-runs/${read.runId}/materialize`, ownerToken, {}),
      request(base, 'POST', `/api/v1/workspaces/${ws}/agent-runs/${read.runId}/materialize`, ownerToken, {}),
    ]);
    assert.deepEqual(retriedConcurrent.map(result => result.status), [200, 200], retriedConcurrent.map(result => result.text).join(' | '));
    const recoveredSteps = await db.pool.query<{ n: number }>(
      `select count(*)::int as n from sandbox."sandboxSteps" where sandbox_id = $1 and command_name = 'bill.create'`, [step.sandboxId]);
    assert.equal(recoveredSteps.rows[0].n, 1, 'recovery and concurrent retries never add a second staged bill step');

    // The sandbox step is pending for a person to accept; acceptance creates the only live draft.
    const review = await request(base, 'GET', `/api/v1/workspaces/${ws}/sandboxes/${step.sandboxId}`, ownerToken);
    assert.equal(review.status, 200, review.text);
    const reviewBody = review.json as {
      revision: string;
      steps: Array<{ id: string; command: string; state: string; input: { bill: { id: string; status: string; metadata: { evidenceDocumentId: string } } } }>;
    };
    const sandboxStep = reviewBody.steps.find(row => row.id === step.sandboxStepId)!;
    assert.ok(sandboxStep);
    assert.equal(sandboxStep.command, 'bill.create');
    assert.equal(sandboxStep.state, 'pending');
    assert.equal(sandboxStep.input.bill.id, evidenceBillId(ws, hash));
    assert.equal(sandboxStep.input.bill.status, 'draft');
    assert.equal(sandboxStep.input.bill.metadata.evidenceDocumentId, docId);
    const linkStep = reviewBody.steps.find(row => row.command === 'document.save')!;
    assert.ok(linkStep, 'the reviewed workflow includes the evidence attachment link');
    const accepted = await request(base, 'POST', `/api/v1/workspaces/${ws}/sandboxes/${step.sandboxId}/accept`, ownerToken, {
      revision: reviewBody.revision, stepIds: [step.sandboxStepId, linkStep.id],
    });
    assert.equal(accepted.status, 200, accepted.text);
    const linkedDoc = (await db.collection('documents').doc(docId).get()).data() as Record<string, unknown>;
    assert.equal(linkedDoc.linkedCollection, 'bills');
    assert.equal(linkedDoc.linkedId, evidenceBillId(ws, hash), 'accepting the staged draft links the source file to the bill');
    const liveBills = await db.collection('bills').where('workspaceId', '==', ws).get();
    assert.equal(liveBills.docs.length, 1);
    assert.equal(liveBills.docs[0].data()!.status, 'draft');
    assert.equal(liveBills.docs[0].data()!.amountCents, 12050);
    assert.equal(liveBills.docs[0].data()!.id, evidenceBillId(ws, hash));

    // Calling materialize again after acceptance recognizes the live bill and never drafts a second one.
    const retried = await request(base, 'POST', `/api/v1/workspaces/${ws}/agent-runs/${read.runId}/materialize`, ownerToken, {});
    assert.equal(retried.status, 200, retried.text);
    const retriedRun = (retried.json as { run: { steps: Array<{ documentId: string; status: string; billId?: string }> } }).run;
    assert.equal(retriedRun.steps.find(row => row.documentId === docId)?.status, 'prepared');
    assert.equal(retriedRun.steps.find(row => row.documentId === docId)?.billId, evidenceBillId(ws, hash));
    assert.equal((await db.collection('bills').where('workspaceId', '==', ws).get()).docs.length, 1);
  });

  test('expired sandbox draft is rematerialized into a fresh sandbox without losing the staged bill', async () => {
    const docId = `doc_expire_${tag}`;
    const hash = await addDoc(docId, 'Expired Vendor');
    const read = await startStaged(docId, `stage-expire-${tag}`);
    const beforeRun = JSON.parse(read.text).run as { steps: Array<{ documentId: string; sandboxId?: string; sandboxStepId?: string }> };
    const oldSandbox = beforeRun.steps.find(row => row.documentId === docId)!.sandboxId!;
    assert.ok(oldSandbox);
    await db.pool.query(`update sandbox.sandboxes set expires_at = now() - interval '1 day' where id = $1`, [oldSandbox]);
    const staleView = await request(base, 'GET', `/api/v1/workspaces/${ws}/agent-runs/${read.runId}`, ownerToken);
    assert.equal(staleView.status, 200, staleView.text);
    const staleStep = (staleView.json as { run: { steps: Array<{ documentId: string; sandboxUrl?: string }> } }).run.steps
      .find(row => row.documentId === docId)!;
    assert.equal(staleStep.sandboxUrl, undefined, 'an expired sandbox URL is left out of the run view');

    const retried = await request(base, 'POST', `/api/v1/workspaces/${ws}/agent-runs/${read.runId}/materialize`, ownerToken, {});
    assert.equal(retried.status, 200, retried.text);
    const retriedBody = retried.json as {
      materialized: boolean;
      run: { steps: Array<{ documentId: string; status: string; sandboxId?: string; sandboxStepId?: string }> };
    };
    assert.equal(retriedBody.materialized, true);
    const fresh = retriedBody.run.steps.find(row => row.documentId === docId)!;
    assert.notEqual(fresh.sandboxId, oldSandbox, 'a fresh sandbox replaces the expired one');
    assert.ok(fresh.sandboxId && fresh.sandboxStepId);
    assert.equal(fresh.status, 'staged');
    const review = await request(base, 'GET', `/api/v1/workspaces/${ws}/sandboxes/${fresh.sandboxId}`, ownerToken);
    assert.equal(review.status, 200, review.text);
    const reviewBody = review.json as { steps: Array<{ id: string; command: string; state: string; input: { bill: { id: string } } }> };
    const step = reviewBody.steps.find(row => row.id === fresh.sandboxStepId)!;
    assert.equal(step.state, 'pending');
    assert.equal(step.input.bill.id, evidenceBillId(ws, hash));
    const docBills = (await db.collection('bills').where('workspaceId', '==', ws).get()).docs
      .filter(row => (row.data()!.metadata as { evidenceDocumentId?: string } | undefined)?.evidenceDocumentId === docId);
    assert.equal(docBills.length, 0, 'still no live bill before acceptance');
  });

  test('a rejected staged draft can be materialized again as one new open step', async () => {
    const docId = `doc_reject_${tag}`;
    const hash = await addDoc(docId, 'Rejected Vendor');
    const read = await startStaged(docId, `stage-reject-${tag}`);
    const beforeRun = JSON.parse(read.text).run as { steps: Array<{ documentId: string; sandboxId: string; sandboxStepId: string }> };
    const before = beforeRun.steps.find(row => row.documentId === docId)!;
    const review = await request(base, 'GET', `/api/v1/workspaces/${ws}/sandboxes/${before.sandboxId}`, ownerToken);
    assert.equal(review.status, 200, review.text);
    const reviewJson = review.json as { revision: string; steps: Array<{ id: string; command: string }> };
    const rejected = await request(base, 'POST', `/api/v1/workspaces/${ws}/sandboxes/${before.sandboxId}/reject`, ownerToken, {
      revision: reviewJson.revision,
      stepIds: reviewJson.steps.map(row => row.id),
    });
    assert.equal(rejected.status, 200, rejected.text);
    const rejectedRun = await request(base, 'GET', `/api/v1/workspaces/${ws}/agent-runs/${read.runId}`, ownerToken);
    assert.equal(rejectedRun.status, 200, rejectedRun.text);
    const rejectedStep = (rejectedRun.json as { run: { steps: Array<{ documentId: string; sandboxUrl?: string }> } }).run.steps
      .find(row => row.documentId === docId)!;
    assert.equal(rejectedStep.sandboxUrl, undefined, 'a rejected step in an open sandbox gets no review link');

    const retried = await request(base, 'POST', `/api/v1/workspaces/${ws}/agent-runs/${read.runId}/materialize`, ownerToken, {});
    assert.equal(retried.status, 200, retried.text);
    const retriedBody = retried.json as {
      materialized: boolean;
      run: { steps: Array<{ documentId: string; status: string; sandboxId?: string; sandboxStepId?: string }> };
    };
    assert.equal(retriedBody.materialized, true);
    const after = retriedBody.run.steps.find(row => row.documentId === docId)!;
    assert.equal(after.status, 'staged');
    assert.ok(after.sandboxId && after.sandboxStepId && after.sandboxStepId !== before.sandboxStepId, 'a rejected step is replaced by a new open step');
    const billId = evidenceBillId(ws, hash);
    const counts = await db.pool.query<{ state: string; n: number }>(
      `select state, count(*)::int as n from sandbox."sandboxSteps"
        where sandbox_id in (select id from sandbox.sandboxes where workspace_id = $1)
          and command_name = 'bill.create' and input->'bill'->>'id' = $2
        group by state order by state`, [ws, billId]);
    assert.deepEqual(counts.rows, [{ state: 'pending', n: 1 }, { state: 'rejected', n: 1 }], 'one rejected draft and one new open draft');
    const nextReview = await request(base, 'GET', `/api/v1/workspaces/${ws}/sandboxes/${after.sandboxId}`, ownerToken);
    const nextStep = (nextReview.json as { steps: Array<{ id: string; state: string; input: { bill: { id: string } } }> }).steps
      .find(row => row.id === after.sandboxStepId)!;
    assert.equal(nextStep.state, 'pending');
    assert.equal(nextStep.input.bill.id, billId);
  });

  test('occupied sandboxes keep the staged bill, and fresh access is required to materialize it later', async () => {
    // Fill all three open sandboxes to the pending-step limit.
    const ownerReq = { user: { uid: owner }, headers: {} } as unknown as Request;
    const sandboxIds: string[] = [];
    for (let i = 0; i < 3; i++) sandboxIds.push((await openSandbox(ownerReq, ws, db)).id);
    for (const sandboxId of sandboxIds) {
      await db.pool.query(`insert into sandbox."sandboxSteps"
        (sandbox_id, id, position, command_name, input, record_ids, dependencies, preview, state, failure_reason, inverse, attempt_id)
        select $1::uuid, md5($2::text || g)::uuid, g, 'bill.create', '{}'::jsonb, '[]'::jsonb, '[]'::jsonb,
          '{"title":"filler","lines":[],"effects":[],"allocatedIds":{}}'::jsonb, 'pending', null, null, null
        from generate_series(1, 200) g`, [sandboxId, sandboxId]);
    }

    const docId = `doc_busy_${tag}`;
    await addDoc(docId, 'Busy Vendor');
    const read = await startStaged(docId, `stage-busy-${tag}`);
    const busyRun = JSON.parse(read.text).run as { status: string; steps: Array<{ documentId: string; status: string; staged?: boolean; sandboxId?: string; note?: string }> };
    assert.equal(busyRun.status, 'succeeded');
    const busyStep = busyRun.steps.find(row => row.documentId === docId)!;
    assert.equal(busyStep.status, 'staged');
    assert.equal(busyStep.sandboxId, undefined, 'no sandbox link while all slots are occupied');
    assert.match(String(busyStep.note), /stays staged|occupied/i);
    const noDocBill = async () => (await db.collection('bills').where('workspaceId', '==', ws).get()).docs
      .filter(row => (row.data()!.metadata as { evidenceDocumentId?: string } | undefined)?.evidenceDocumentId === docId).length;
    assert.equal(await noDocBill(), 0);

    const stillBusy = await request(base, 'POST', `/api/v1/workspaces/${ws}/agent-runs/${read.runId}/materialize`, ownerToken, {});
    assert.equal(stillBusy.status, 200, stillBusy.text);
    assert.equal((stillBusy.json as { materialized: boolean }).materialized, false);
    assert.equal(await noDocBill(), 0, 'work is kept staged while occupied');

    // Free one sandbox, but remove the owner role: fresh access refuses and keeps the staged work.
    await db.pool.query(`delete from sandbox."sandboxSteps" where sandbox_id = $1`, [sandboxIds[0]]);
    await db.collection('workspaces').doc(ws).update({ roles: { [owner]: 'viewer', [viewer]: 'viewer' } });
    const viewerRetry = await request(base, 'POST', `/api/v1/workspaces/${ws}/agent-runs/${read.runId}/materialize`, viewerToken, {});
    assert.equal(viewerRetry.status, 403, viewerRetry.text);
    assert.equal(await noDocBill(), 0);
    await db.collection('workspaces').doc(ws).update({ roles: { [owner]: 'owner', [viewer]: 'viewer' } });

    const freed = await request(base, 'POST', `/api/v1/workspaces/${ws}/agent-runs/${read.runId}/materialize`, ownerToken, {});
    assert.equal(freed.status, 200, freed.text);
    assert.equal((freed.json as { materialized: boolean }).materialized, true);
    const freedStep = (freed.json as { run: { steps: Array<{ documentId: string; sandboxId?: string; sandboxStepId?: string }> } }).run.steps
      .find(row => row.documentId === docId)!;
    assert.equal(freedStep.sandboxId, sandboxIds[0], 'the freed sandbox is reused');
    assert.ok(freedStep.sandboxStepId);
    assert.equal(await noDocBill(), 0);
  });

  test('a worker for one company leaves the expired jobs of another company alone', async () => {
    const { job } = await enqueueBackgroundJob(db, {
      workspaceId: ws, kind: EVIDENCE_INTAKE_JOB_KIND, idempotencyKey: `other-company-${tag}`, payload: { runId: 'none' }, actorUid: owner, maxAttempts: 1,
    });
    const [claimed] = await claimBackgroundJobs(db, { workspaceId: ws, workerId: 'worker-gone', now: new Date(Date.now() + 1000) });
    assert.equal(claimed?.id, job.id);
    const later = () => new Date(Date.now() + 40 * 60_000);
    await drainBackgroundJobs(db, { workspaceId: `${ws}_other`, workerId: 'worker-other-company', now: later });
    assert.equal((await getBackgroundJob(db, job.id))?.status, 'running');
    await drainBackgroundJobs(db, { workspaceId: ws, workerId: 'worker-own-company', now: later });
    assert.equal((await getBackgroundJob(db, job.id))?.status, 'dead_letter');
  });
});
