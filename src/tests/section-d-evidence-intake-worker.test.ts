/**
 * Section D exit tests: one action prepares draft bills from Gmail Vault files, and the run survives a
 * closed browser, a lost enqueue response, a changed document, the same bytes through another
 * connector, and a stopped worker that is replaced by a new one. No live financial change is made:
 * zero journal entries, draft bills only, and the outbox notice carries no file bytes or names.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import {
  insertUser, makeAccount, makeWorkspace, mintJwt, request, restoreEnv, saveEnv, setTestEnv, startServer,
  type CreateApp, type Db,
} from './helpers/secHarness';
import {
  backgroundJobDocId, cancelBackgroundJob, claimBackgroundJobs, enqueueBackgroundJob, findBackgroundJobByKey, getBackgroundJob,
} from '../server/jobs/backgroundJobs';
import {
  agentRunIdForJob, drainBackgroundJobs, EVIDENCE_INTAKE_JOB_KIND, scheduleBackgroundDrain,
} from '../server/services/agentRuns';
import { cancelAgentRun } from '../server/services/agentRunControl';
import { externalEntityLinkDocId } from '../server/integrations/externalLinks';
import { agentRunRouter } from '../server/routes/agentRunRoutes';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

function pdfDataUrl(label: string): { fileUrl: string; bytes: Buffer; hash: string } {
  const bytes = Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Title (${label}) >>\nendobj\ntrailer\n<<>>\n%%EOF\n`, 'utf8');
  return {
    fileUrl: `data:application/pdf;base64,${bytes.toString('base64')}`,
    bytes,
    hash: crypto.createHash('sha256').update(bytes).digest('hex'),
  };
}

describe('Section D: evidence intake and recoverable worker', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_sd_${tag}`;
  const owner = crypto.randomUUID();
  const viewer = crypto.randomUUID();
  const otherOwner = crypto.randomUUID();
  const wsOther = `ws_sd_other_${tag}`;
  let server: Server | undefined;
  let createApp: CreateApp | undefined;
  let savedEnv: Record<string, string | undefined> = {};
  let db: Db;
  let ownerToken = '';
  let viewerToken = '';
  let otherToken = '';

  async function addGmailDoc(id: string, name: string, fileUrl: string, sizeBytes: number, metadata: Record<string, unknown> = {}) {
    const now = new Date().toISOString();
    await db.collection('documents').doc(id).set({
      id, workspaceId: ws, uid: owner, name, fileUrl, mimeType: 'application/pdf', sizeBytes,
      tags: ['inbox', 'gmail'], source: 'gmail', metadata, createdAt: now, updatedAt: now,
    });
  }

  async function startRun(base: string, docIds: string[], key: string) {
    return request(base, 'POST', `/api/v1/workspaces/${ws}/agent-runs`, ownerToken, { documentIds: docIds, idempotencyKey: key });
  }

  async function readRun(base: string, runId: string) {
    const response = await request(base, 'GET', `/api/v1/workspaces/${ws}/agent-runs/${runId}`, ownerToken);
    assert.equal(response.status, 200, response.text);
    return response.json as { run: {
      id: string; status: string;
      progress: { total: number; processed: number; prepared: number; skippedDuplicates: number; failed: number };
      steps: Array<{ documentId: string; status: string; billId?: string; linked?: boolean; note?: string; error?: string }>;
    } };
  }

  async function reservedCount(): Promise<number> {
    const res = await db.pool.query(
      `select count(*)::int as n from public."billingLedgerTraces" where workspace_id = $1 and data->'assistantTurn'->>'reserved' = 'true'`,
      [ws],
    );
    return Number(res.rows[0].n);
  }

  async function assistantTraceCount(): Promise<number> {
    const res = await db.pool.query(
      `select count(*)::int as n from public."billingLedgerTraces" where workspace_id = $1 and data->>'algorithmName' = 'ASSISTANT_TURN'`,
      [ws],
    );
    return Number(res.rows[0].n);
  }

  before(async () => {
    savedEnv = saveEnv();
    setTestEnv('sectiond');
    const { getDb } = await import('../server/db/firestore');
    const appModule = await import('../../server');
    db = getDb();
    for (const [uid, local] of [[owner, 'owner'], [viewer, 'viewer'], [otherOwner, 'other']] as const) {
      await insertUser(db, uid, `${local}_${tag}@sectiond.test`);
    }
    await makeWorkspace(db, ws, 'Section D Books', owner, { [owner]: 'owner', [viewer]: 'viewer' });
    await makeWorkspace(db, wsOther, 'Other Section D Books', otherOwner, { [otherOwner]: 'owner' });

    await makeAccount(db, `${ws}_ap`, ws, '2000', 'Accounts Payable', 'liability', 'Payables');
    await makeAccount(db, `${ws}_exp`, ws, '6000', 'Operating Expense', 'expense', 'Expense');
    await makeAccount(db, `${ws}_cash`, ws, '1000', 'Cash', 'asset', 'Cash');

    ownerToken = await mintJwt(owner, `owner_${tag}@sectiond.test`);
    viewerToken = await mintJwt(viewer, `viewer_${tag}@sectiond.test`);
    otherToken = await mintJwt(otherOwner, `other_${tag}@sectiond.test`);
    createApp = appModule.createApp;
    ({ server } = await startServer(createApp));
  });

  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    restoreEnv(savedEnv);
  });

  it('prepares draft bills from one action, survives a closed browser and makes no live financial change', async () => {
    assert.equal(typeof agentRunRouter, 'function');
    const a = pdfDataUrl('invoice A');
    const b = pdfDataUrl('invoice B');
    await addGmailDoc(`docA_${tag}`, 'invoice-a.pdf', a.fileUrl, a.bytes.length, {
      ocrText: 'Vendor: Acme Supply\nInvoice #A-100\nDate: 2026-12-01\nTotal: $120.50',
    });
    await addGmailDoc(`docB_${tag}`, 'invoice-b.pdf', b.fileUrl, b.bytes.length, {
      ocrText: 'Vendor: Beta Tools\nInvoice #B-200\nDate: 2026-12-02\nTotal: $45.00',
    });

    // Viewer cannot start the action; another workspace cannot read the run.
    const base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    const viewerStart = await request(base, 'POST',
      `/api/v1/workspaces/${ws}/agent-runs`, viewerToken, { documentIds: [`docA_${tag}`], idempotencyKey: `viewer-${tag}` });
    assert.equal(viewerStart.status, 403);
    const started = await startRun(base, [`docA_${tag}`, `docB_${tag}`], `run-a-${tag}`);
    assert.ok(started.status === 202 || started.status === 200, started.text);
    const runId = (started.json as { run: { id: string; status: string; reservationId?: string } }).run.id;
    assert.equal((started.json as { run: { status: string } }).run.status, 'queued');

    // Browser closes: no status polling is needed for the durable worker to make progress.
    const beforeDrain = await db.pool.query(`select count(*)::int as n from public."transactions" where workspace_id = $1`, [ws]);
    const first = await drainBackgroundJobs(db, { workspaceId: ws, workerId: 'worker-closed-browser', now: () => new Date(Date.now() + 1000) });
    assert.equal(first.completed, 1, JSON.stringify(first));

    const status = await request(base, 'GET', `/api/v1/workspaces/${ws}/agent-runs/${runId}`, ownerToken);
    assert.equal(status.status, 200);
    const run = (status.json as { run: { status: string; progress: { prepared: number; total: number }; steps: Array<{ billId?: string; linked?: boolean }> } }).run;
    assert.equal(run.status, 'succeeded');
    assert.equal(run.progress.prepared, 2);
    assert.equal(run.progress.total, 2);
    assert.ok(run.steps.every(step => step.billId && step.linked));

    // A run's status is not readable in another workspace.
    const foreign = await request(base, 'GET', `/api/v1/workspaces/${wsOther}/agent-runs/${runId}`, otherToken);
    assert.equal(foreign.status, 404);

    // No journal entry was created, and every prepared bill is a non-posting draft.
    const bills = await db.collection('bills').where('workspaceId', '==', ws).get();
    const wsBills = bills.docs.map(doc => doc.data()).filter(bill => bill.workspaceId === ws);
    assert.equal(wsBills.length, 2);
    assert.ok(wsBills.every(bill => bill.status === 'draft'));
    const afterTx = await db.pool.query(`select count(*)::int as n from public."transactions" where workspace_id = $1`, [ws]);
    assert.equal(afterTx.rows[0].n, beforeDrain.rows[0].n, 'no live journal entry was written');
    const posted = await db.collection('outboxEvents').where('workspaceId', '==', ws).get();
    const notices = posted.docs.map(doc => doc.data()).filter(event => event.workspaceId === ws && event.envelope?.commandName === 'agent.run');
    assert.ok(notices.length >= 1, 'run-state notice was staged through the outbox');
    const noticeText = JSON.stringify(notices);
    assert.doesNotMatch(noticeText, /invoice-a\.pdf|data:application\/pdf|Acme Supply/);

    // The existing Gmail Vault rows were linked in place, not copied into new document rows.
    const docA = (await db.collection('documents').doc(`docA_${tag}`).get()).data() as Record<string, unknown>;
    assert.equal(docA.linkedCollection, 'bills');
    assert.equal(docA.linkedId, run.steps.find(step => step.billId)?.billId ?? docA.linkedId);
    assert.ok(docA.fileUrl, 'the original file stays on the original row');
  });

  it('a lost enqueue response returns the same run and writes one queue row', async () => {
    const c = pdfDataUrl('invoice C');
    await addGmailDoc(`docC_${tag}`, 'invoice-c.pdf', c.fileUrl, c.bytes.length);
    const base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    const key = `lost-response-${tag}`;
    const first = await startRun(base, [`docC_${tag}`], key);
    const second = await startRun(base, [`docC_${tag}`], key);
    assert.ok(first.status === 202 || first.status === 200, first.text);
    assert.equal(second.status, 200, second.text);
    const firstRun = (first.json as { run: { id: string } }).run;
    const secondRun = (second.json as { run: { id: string } }).run;
    assert.equal(firstRun.id, secondRun.id);
    const job = await findBackgroundJobByKey(db, { workspaceId: ws, kind: EVIDENCE_INTAKE_JOB_KIND, idempotencyKey: key });
    assert.ok(job);
    const jobs = await db.pool.query(`select count(*)::int as n from public."backgroundJobs" where workspace_id = $1 and idempotency_key = $2`, [ws, key]);
    assert.equal(jobs.rows[0].n, 1);
    await cancelBackgroundJob(db, { jobId: job!.id, workspaceId: ws });
  });

  it('same document through another connector keeps one link and does not copy the file twice', async () => {
    const shared = pdfDataUrl('shared connector file');
    const contentHash = shared.hash;
    await addGmailDoc(`docD1_${tag}`, 'shared-1.pdf', shared.fileUrl, shared.bytes.length, {
      ocrText: 'Vendor: Shared Co\nInvoice #SD-1\nDate: 2026-12-04\nTotal: $22.00',
    });
    // Simulate this exact bytes already linked from another connector to docD1.
    const otherIdentity = {
      workspaceId: ws, provider: 'quickbooks' as const, connectionId: `qbo_conn_${tag}`,
      entityType: 'document' as const, externalId: `qbo_doc_${tag}`,
    };
    const otherLinkId = externalEntityLinkDocId(otherIdentity);
    const now = new Date().toISOString();
    await db.collection('externalEntityLinks').doc(otherLinkId).set({
      id: otherLinkId, ...otherIdentity, internalId: `docD1_${tag}`,
      externalVersion: contentHash.slice(0, 16), contentHash, syncRevision: 1,
      syncedAt: now, createdAt: now, updatedAt: now,
    });
    // A second Gmail Vault row with the same bytes is selected; matching must reuse docD1.
    await addGmailDoc(`docD2_${tag}`, 'shared-2.pdf', shared.fileUrl, shared.bytes.length, {
      ocrText: 'Vendor: Shared Co\nInvoice #SD-2\nDate: 2026-12-04\nTotal: $22.00',
    });

    const base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    const started = await startRun(base, [`docD1_${tag}`, `docD2_${tag}`], `same-doc-${tag}`);
    assert.ok(started.status === 202 || started.status === 200, started.text);
    const runId = (started.json as { run: { id: string } }).run.id;
    await drainBackgroundJobs(db, { workspaceId: ws, workerId: 'worker-dedupe', now: () => new Date(Date.now() + 2000) });

    const status = await request(base, 'GET', `/api/v1/workspaces/${ws}/agent-runs/${runId}`, ownerToken);
    const run = (status.json as { run: { status: string; steps: Array<{ documentId: string; canonicalDocumentId: string; status: string; billId?: string }>; progress: { prepared: number; skippedDuplicates: number } } }).run;
    assert.equal(run.status, 'succeeded');
    assert.equal(run.progress.prepared, 1);
    assert.equal(run.progress.skippedDuplicates, 1);
    const prepared = run.steps.find(step => step.status === 'prepared')!;
    const duplicate = run.steps.find(step => step.status === 'skipped_duplicate')!;
    assert.equal(prepared.canonicalDocumentId, `docD1_${tag}`);
    assert.equal(duplicate.canonicalDocumentId, `docD1_${tag}`);
    assert.equal(duplicate.billId, undefined);

    const docs = await db.collection('documents').where('workspaceId', '==', ws).get();
    const sharedDocs = docs.docs.map(doc => doc.data()).filter(doc => doc.name === 'shared-1.pdf' || doc.name === 'shared-2.pdf');
    assert.equal(sharedDocs.length, 2, 'no third copy of the file bytes was stored');
    const linked = sharedDocs.filter(doc => doc.linkedCollection === 'bills');
    assert.equal(linked.length, 1, 'only one document row carries the bill link');
    assert.equal(linked[0].id, `docD1_${tag}`);
    const bills = (await db.collection('bills').where('workspaceId', '==', ws).get()).docs.map(doc => doc.data())
      .filter(bill => bill.metadata?.evidenceContentHash === contentHash);
    assert.equal(bills.length, 1, 'one proposed document produced one draft bill');

    // The same bytes under a Gmail identity now resolve to the existing document, not a new one.
    const linkRows = await db.collection('externalEntityLinks').where('workspaceId', '==', ws).where('contentHash', '==', contentHash).get();
    assert.ok(linkRows.docs.some(doc => doc.data().provider === 'gmail' && doc.data().internalId === `docD1_${tag}`));
  });

  it('a changed document and a stopped worker both keep progress when the next worker takes over', async () => {
    const a = pdfDataUrl('resume A');
    const before = pdfDataUrl('resume B before');
    const afterChange = pdfDataUrl('resume B after edit');
    await addGmailDoc(`docE1_${tag}`, 'resume-a.pdf', a.fileUrl, a.bytes.length, {
      ocrText: 'Vendor: Resume Co\nInvoice #RS-1\nDate: 2026-12-04\nTotal: $18.00',
    });
    await addGmailDoc(`docE2_${tag}`, 'resume-b.pdf', before.fileUrl, before.bytes.length, {
      ocrText: 'Vendor: Resume Co\nInvoice #RS-2\nDate: 2026-12-04\nTotal: $19.00',
    });

    const base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    const started = await startRun(base, [`docE1_${tag}`, `docE2_${tag}`], `resume-${tag}`);
    assert.ok(started.status === 202 || started.status === 200, started.text);
    const runId = (started.json as { run: { id: string } }).run.id;

    // Worker 1 checkpoints one file and stops (lease left running, as if the process went away).
    const t0 = Date.now();
    const partial = await drainBackgroundJobs(db, { workspaceId: ws,
      workerId: 'worker-stopped', limit: 1, maxJobs: 1, maxDocumentsPerJob: 1,
      now: () => new Date(t0),
    });
    assert.equal(partial.stopped, 1, JSON.stringify(partial));
    const afterPartial = await request(base, 'GET', `/api/v1/workspaces/${ws}/agent-runs/${runId}`, ownerToken);
    const partialRun = (afterPartial.json as { run: { status: string; progress: { prepared: number }; steps: Array<{ documentId: string; status: string; billId?: string; sourceVersion: string }> } }).run;
    assert.equal(partialRun.status, 'running');
    assert.equal(partialRun.progress.prepared, 1);
    const firstBillId = partialRun.steps.find(step => step.documentId === `docE1_${tag}`)!.billId;
    assert.ok(firstBillId);

    // The second file changes while the first worker is gone.
    const editedDate = new Date().toISOString();
    await db.collection('documents').doc(`docE2_${tag}`).update({
      fileUrl: afterChange.fileUrl, sizeBytes: afterChange.bytes.length, updatedAt: editedDate,
    });

    // After the lease expires, a new worker claims the same job and finishes only what is left.
    const t1 = t0 + 10 * 60_000;
    const second = await drainBackgroundJobs(db, { workspaceId: ws, workerId: 'worker-replacement', now: () => new Date(t1) });
    assert.equal(second.completed, 1, JSON.stringify(second));
    const done = await request(base, 'GET', `/api/v1/workspaces/${ws}/agent-runs/${runId}`, ownerToken);
    const finalRun = (done.json as { run: { status: string; progress: { prepared: number; total: number }; steps: Array<{ documentId: string; status: string; billId?: string; sourceVersion: string; note?: string }> } }).run;
    assert.equal(finalRun.status, 'succeeded');
    assert.equal(finalRun.progress.prepared, 2);
    assert.equal(finalRun.steps.find(step => step.documentId === `docE1_${tag}`)!.billId, firstBillId, 'completed step kept its bill');
    const secondStep = finalRun.steps.find(step => step.documentId === `docE2_${tag}`)!;
    assert.equal(secondStep.status, 'prepared');
    assert.equal(secondStep.sourceVersion, afterChange.hash.slice(0, 16), 'changed document was re-read at the new source version');
    assert.ok(secondStep.note?.includes('changed') || secondStep.note === undefined);

    const jobs = await db.collection('backgroundJobs').where('workspaceId', '==', ws).get();
    const runJob = jobs.docs.map(doc => doc.data()).find(job => job.payload?.runId === runId)!;
    assert.equal(runJob.status, 'succeeded');
    assert.equal(runJob.attempt, 2, 'the replacement worker claimed the expired lease as a second attempt');
  });

  it('cancellation stops the run and reserves no model turn', async () => {
    const tracesBefore = await assistantTraceCount();
    const f = pdfDataUrl('cancel F');
    await addGmailDoc(`docF_${tag}`, 'cancel-f.pdf', f.fileUrl, f.bytes.length);
    const base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    const started = await startRun(base, [`docF_${tag}`], `cancel-${tag}`);
    assert.ok(started.status === 202 || started.status === 200, started.text);
    const runId = (started.json as { run: { id: string } }).run.id;

    const cancel = await request(base, 'POST', `/api/v1/workspaces/${ws}/agent-runs/${runId}/cancel`, ownerToken);
    assert.equal(cancel.status, 200, cancel.text);
    const cancelled = (cancel.json as { run: { status: string } }).run;
    assert.equal(cancelled.status, 'cancelled');

    const job = await findBackgroundJobByKey(db, { workspaceId: ws, kind: EVIDENCE_INTAKE_JOB_KIND, idempotencyKey: `cancel-${tag}` });
    assert.equal(job?.status, 'cancelled');
    assert.equal(job?.payload.reservationId, undefined);
    assert.equal((await claimBackgroundJobs(db, { workerId: 'worker-after-cancel', now: new Date(Date.now() + 20 * 60_000) })).some(entry => entry.id === job?.id), false);
    const drained = await drainBackgroundJobs(db, { workspaceId: ws, workerId: 'worker-after-cancel-2', now: () => new Date(Date.now() + 30 * 60_000) });
    assert.equal(drained.claimed, 0);
    assert.equal(await assistantTraceCount(), tracesBefore, 'the cancelled run wrote no model turn');
  });

  it('queue key conflict is refused and no browser can read the private tables directly', async () => {
    const base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    const g = pdfDataUrl('conflict G');
    await addGmailDoc(`docG_${tag}`, 'conflict-g.pdf', g.fileUrl, g.bytes.length);
    const key = `conflict-${tag}`;
    const first = await startRun(base, [`docG_${tag}`], key);
    assert.ok(first.status === 202 || first.status === 200, first.text);
    const conflict = await startRun(base, [`docA_${tag}`], key);
    assert.equal(conflict.status, 409);
    assert.equal((conflict.json as { code: string }).code, 'IDEMPOTENCY_CONFLICT');

    // Browser role has no grants or permissive policies on the private tables.
    const client = await db.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE authenticated');
      for (const table of ['backgroundJobs', 'agentRuns']) {
        await client.query('SAVEPOINT browser_select');
        await assert.rejects(
          client.query(`select count(*) from public."${table}"`),
          (err: { code?: string }) => err.code === '42501',
          `${table} must not be readable by the browser role`,
        );
        await client.query('ROLLBACK TO SAVEPOINT browser_select');
      }
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
    const job = await findBackgroundJobByKey(db, { workspaceId: ws, kind: EVIDENCE_INTAKE_JOB_KIND, idempotencyKey: key });
    assert.ok(job);
    assert.ok(await getBackgroundJob(db, job!.id));
    await cancelBackgroundJob(db, { jobId: job!.id, workspaceId: ws });
  });

  it('a run can be enqueued directly and recovered after its worker lease expires without a worker id', async () => {
    const h = pdfDataUrl('direct H');
    await addGmailDoc(`docH_${tag}`, 'direct-h.pdf', h.fileUrl, h.bytes.length);
    const jobKey = `direct-${tag}`;
    // Direct queue-level recovery proof: a queued job with no run still drains safely and dead-letters an unknown run.
    const enqueued = await enqueueBackgroundJob(db, {
      workspaceId: ws, kind: EVIDENCE_INTAKE_JOB_KIND, idempotencyKey: jobKey,
      payload: { runId: `missing_${tag}`, documentIds: [`docH_${tag}`] }, actorUid: owner,
    });
    assert.equal(enqueued.created, true);
    const result = await drainBackgroundJobs(db, { workspaceId: ws, workerId: 'worker-direct', now: () => new Date(Date.now() + 40 * 60_000) });
    assert.ok(result.deadLettered >= 1);
    const failedJob = await findBackgroundJobByKey(db, { workspaceId: ws, kind: EVIDENCE_INTAKE_JOB_KIND, idempotencyKey: jobKey });
    assert.equal(failedJob?.status, 'dead_letter');
    assert.ok(failedJob?.lastError);
    assert.doesNotMatch(String(failedJob?.lastError), /data:application|invoice-/);
    // The scheduled kick is disabled in tests; in production enqueue schedules it.
    scheduleBackgroundDrain(db);
    const jobs = await db.pool.query(`select count(*)::int as n from public."backgroundJobs" where workspace_id = $1`, [ws]);
    assert.ok(jobs.rows[0].n >= 1);
  });

  it('finding 1: a second run leaves a corrected draft and an issued bill alone', async () => {
    const base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    const file = pdfDataUrl('repeatable one');
    const docId = `docRepeat_${tag}`;
    await addGmailDoc(docId, 'repeat-one.pdf', file.fileUrl, file.bytes.length, {
      ocrText: 'Vendor: Repeat Co\nInvoice #R-1\nDate: 2026-12-03\nTotal: $5.00',
    });
    const started = await startRun(base, [docId], `repeat-${tag}`);
    assert.ok(started.status === 202 || started.status === 200, started.text);
    const firstRunId = (started.json as { run: { id: string } }).run.id;
    await drainBackgroundJobs(db, { workspaceId: ws, workerId: 'worker-repeat-1', now: () => new Date(Date.now() + 70_000) });
    const first = await readRun(base, firstRunId);
    const billId = first.run.steps[0].billId!;
    assert.ok(billId);

    // A person corrects the draft through the app command.
    const edit = await request(base, 'POST', '/api/v1/commands/bill.update', ownerToken, {
      workspaceId: ws,
      input: { id: billId, data: { amountCents: 99900, vendorName: 'Corrected Vendor' } },
    });
    assert.equal(edit.status, 200, edit.text);
    const edited = (await db.collection('bills').doc(billId).get()).data() as Record<string, unknown>;
    assert.equal(edited.amountCents, 99900);

    const secondStart = await startRun(base, [docId], `repeat-${tag}-2`);
    assert.ok(secondStart.status === 202 || secondStart.status === 200, secondStart.text);
    const secondRunId = (secondStart.json as { run: { id: string } }).run.id;
    await drainBackgroundJobs(db, { workspaceId: ws, workerId: 'worker-repeat-2', now: () => new Date(Date.now() + 80_000) });
    const second = await readRun(base, secondRunId);
    assert.equal(second.run.steps[0].status, 'skipped_duplicate');
    assert.equal(second.run.steps[0].billId, billId);
    assert.match(second.run.steps[0].note || '', /existing bill/i);
    const afterSecond = (await db.collection('bills').doc(billId).get()).data() as Record<string, unknown>;
    assert.equal(afterSecond.amountCents, 99900, 'the corrected amount stays');
    assert.equal(afterSecond.vendorName, 'Corrected Vendor', 'the corrected vendor stays');
    assert.equal(afterSecond.status, 'draft');

    // Issue the bill through the app command, with a line so it can post.
    const issue = await request(base, 'POST', '/api/v1/commands/bill.update', ownerToken, {
      workspaceId: ws,
      input: {
        id: billId,
        data: {
          status: 'pending',
          splits: [{ description: 'Repair', amountCents: 99900, accountId: `${ws}_exp` }],
        },
      },
    });
    assert.equal(issue.status, 200, issue.text);
    const issued = (await db.collection('bills').doc(billId).get()).data() as Record<string, unknown>;
    assert.equal(issued.status, 'pending', 'the bill was issued before the third run');

    const thirdStart = await startRun(base, [docId], `repeat-${tag}-3`);
    assert.ok(thirdStart.status === 202 || thirdStart.status === 200, thirdStart.text);
    const thirdRunId = (thirdStart.json as { run: { id: string } }).run.id;
    await drainBackgroundJobs(db, { workspaceId: ws, workerId: 'worker-repeat-3', now: () => new Date(Date.now() + 90_000) });
    const third = await readRun(base, thirdRunId);
    assert.equal(third.run.steps[0].status, 'skipped_duplicate');
    assert.equal(third.run.steps[0].billId, billId);
    const afterThird = (await db.collection('bills').doc(billId).get()).data() as Record<string, unknown>;
    assert.equal(afterThird.status, 'pending', 'the issued bill stays issued');
    assert.equal(afterThird.amountCents, 99900, 'the issued amount stays');
  });

  it('finding 2: an existing Vault link is kept and no second bill is made', async () => {
    const base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    const file = pdfDataUrl('already linked');
    const docId = `docLinked_${tag}`;
    const oldBillId = `old_bill_${tag}`;
    const now = new Date().toISOString();
    await db.collection('bills').doc(oldBillId).set({
      id: oldBillId, workspaceId: ws, uid: owner, vendorId: 'vendor_old', vendorName: 'Old Vendor',
      number: 'OLD-1', amountCents: 1000, currency: 'USD', date: '2026-12-01', dueDate: '2026-12-15',
      status: 'draft', createdAt: now, updatedAt: now,
    });
    await addGmailDoc(docId, 'already-linked.pdf', file.fileUrl, file.bytes.length, {
      ocrText: 'Vendor: New Vendor\nInvoice #N-1\nDate: 2026-12-04\nTotal: $25.00',
    });
    await db.collection('documents').doc(docId).update({ linkedCollection: 'bills', linkedId: oldBillId, linkedLabel: 'Bill OLD-1' });

    const started = await startRun(base, [docId], `linked-${tag}`);
    assert.ok(started.status === 202 || started.status === 200, started.text);
    const runId = (started.json as { run: { id: string } }).run.id;
    await drainBackgroundJobs(db, { workspaceId: ws, workerId: 'worker-linked', now: () => new Date(Date.now() + 100_000) });
    const result = await readRun(base, runId);
    assert.equal(result.run.steps[0].status, 'skipped_duplicate');
    assert.equal(result.run.steps[0].billId, oldBillId);
    assert.equal(result.run.steps[0].linked, true);
    const linkedDoc = (await db.collection('documents').doc(docId).get()).data() as Record<string, unknown>;
    assert.equal(linkedDoc.linkedId, oldBillId, 'the first Vault link stays');
    const newBills = (await db.collection('bills').where('workspaceId', '==', ws).get()).docs
      .map(doc => doc.data()).filter(bill => bill.metadata?.evidenceContentHash === file.hash);
    assert.equal(newBills.length, 0, 'no second draft bill was made for the linked file');
  });

  it('finding 3: a file with no OCR text needs reading and creates no 0.00 bill', async () => {
    const base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    const file = pdfDataUrl('no ocr');
    const docId = `docNoOcr_${tag}`;
    await addGmailDoc(docId, 'scan0001.pdf', file.fileUrl, file.bytes.length);
    const started = await startRun(base, [docId], `no-ocr-${tag}`);
    assert.ok(started.status === 202 || started.status === 200, started.text);
    const runId = (started.json as { run: { id: string } }).run.id;
    await drainBackgroundJobs(db, { workspaceId: ws, workerId: 'worker-no-ocr', now: () => new Date(Date.now() + 110_000) });
    const result = await readRun(base, runId);
    assert.equal(result.run.status, 'succeeded');
    assert.equal(result.run.steps[0].status, 'needs_reading');
    assert.equal(result.run.steps[0].billId, undefined);
    assert.equal(result.run.progress.prepared, 0);
    assert.equal(result.run.progress.processed, 1);
    const bills = (await db.collection('bills').where('workspaceId', '==', ws).get()).docs
      .map(doc => doc.data()).filter(bill => bill.metadata?.evidenceContentHash === file.hash);
    assert.equal(bills.length, 0, 'no 0.00 draft bill was written');
  });

  it('an unclear amount is marked needs reading and creates no bill', async () => {
    const base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    const file = pdfDataUrl('negative total');
    const docId = `docAmbig_${tag}`;
    await addGmailDoc(docId, 'negative.pdf', file.fileUrl, file.bytes.length, {
      ocrText: 'Vendor: Ambig Co\nInvoice #AMB-1\nDate: 2026-12-04\nTotal -50.00',
    });
    const started = await startRun(base, [docId], `ambiguous-${tag}`);
    assert.ok(started.status === 202 || started.status === 200, started.text);
    const runId = (started.json as { run: { id: string } }).run.id;
    await drainBackgroundJobs(db, { workspaceId: ws, workerId: 'worker-ambiguous', now: () => new Date(Date.now() + 115_000) });
    const result = await readRun(base, runId);
    assert.equal(result.run.status, 'succeeded');
    assert.equal(result.run.steps[0].status, 'needs_reading');
    assert.equal(result.run.steps[0].billId, undefined);
    assert.match(result.run.steps[0].note || '', /read/i);
    assert.equal(result.run.progress.prepared, 0);
    const bills = (await db.collection('bills').where('workspaceId', '==', ws).get()).docs
      .map(doc => doc.data()).filter(bill => bill.metadata?.evidenceContentHash === file.hash);
    assert.equal(bills.length, 0, 'no guessed draft bill was written');
  });

  it('finding 4: one missing file fails only its own step and the rest finishes', async () => {
    const base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    const badFile = pdfDataUrl('bad file');
    const goodFile = pdfDataUrl('good file');
    const badId = `docBad_${tag}`;
    const goodId = `docGood_${tag}`;
    await addGmailDoc(badId, 'bad.pdf', badFile.fileUrl, badFile.bytes.length, {
      ocrText: 'Vendor: Bad Co\nInvoice #BAD-1\nDate: 2026-12-05\nTotal: $10.00',
    });
    await addGmailDoc(goodId, 'good.pdf', goodFile.fileUrl, goodFile.bytes.length, {
      ocrText: 'Vendor: Good Co\nInvoice #GOOD-1\nDate: 2026-12-06\nTotal: $30.00',
    });
    const started = await startRun(base, [badId, goodId], `bad-file-${tag}`);
    assert.ok(started.status === 202 || started.status === 200, started.text);
    const runId = (started.json as { run: { id: string } }).run.id;
    await db.collection('documents').doc(badId).delete();
    await drainBackgroundJobs(db, { workspaceId: ws, workerId: 'worker-bad-file', now: () => new Date(Date.now() + 120_000) });
    const result = await readRun(base, runId);
    assert.equal(result.run.status, 'succeeded');
    const badStep = result.run.steps.find(step => step.documentId === badId)!;
    const goodStep = result.run.steps.find(step => step.documentId === goodId)!;
    assert.equal(badStep.status, 'failed');
    assert.ok(badStep.error);
    assert.equal(goodStep.status, 'prepared');
    assert.ok(goodStep.billId);
    assert.equal(result.run.progress.failed, 1);
    assert.equal(result.run.progress.prepared, 1);
  });

  it('finding 5: the job and run write together, and a failed start reserves no model turn', async () => {
    const tracesBefore = await assistantTraceCount();
    const base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    const key = `atomic-${tag}`;
    const file = pdfDataUrl('atomic write');
    const docId = `docAtomic_${tag}`;
    await addGmailDoc(docId, 'atomic.pdf', file.fileUrl, file.bytes.length, {
      ocrText: 'Vendor: Atomic Co\nInvoice #AT-1\nDate: 2026-12-07\nTotal: $12.00',
    });
    const jobId = backgroundJobDocId(ws, EVIDENCE_INTAKE_JOB_KIND, key);
    const runId = agentRunIdForJob(ws, jobId);
    // A foreign run with the same id makes the run write fail after the job insert was attempted.
    await db.collection('agentRuns').doc(runId).set({ id: runId, workspaceId: wsOther, status: 'queued' });
    const beforeReserved = await reservedCount();
    const failedStart = await startRun(base, [docId], key);
    assert.ok(failedStart.status >= 400, failedStart.text);
    assert.equal(await findBackgroundJobByKey(db, { workspaceId: ws, kind: EVIDENCE_INTAKE_JOB_KIND, idempotencyKey: key }), null,
      'the job row rolled back with the failed run write');
    const foreignRun = (await db.collection('agentRuns').doc(runId).get()).data() as Record<string, unknown>;
    assert.equal(foreignRun.workspaceId, wsOther, 'the foreign run row was not replaced');
    assert.equal(await reservedCount(), beforeReserved, 'the start failure reserved no model turn');
    assert.equal(await assistantTraceCount(), tracesBefore, 'the start failure wrote no model turn');

    // A job without a run also releases the reservation it carries when it dead-letters.
    const traceId = `trace-missing-${tag}`;
    await db.collection('billingLedgerTraces').doc(traceId).set({
      id: traceId, workspaceId: ws, uid: owner, algorithmName: 'ASSISTANT_TURN',
      timestamp: new Date().toISOString(), calls: [],
      assistantTurn: { reserved: true, path: 'model', modelCalls: 1, inputTokens: 0, outputTokens: 0, costCents: 0, ok: false },
      aiCredits: 1,
    });
    const missingKey = `missing-reservation-${tag}`;
    await enqueueBackgroundJob(db, {
      workspaceId: ws, kind: EVIDENCE_INTAKE_JOB_KIND, idempotencyKey: missingKey,
      payload: { runId: `missing_run_${tag}`, documentIds: [], reservationId: traceId }, actorUid: owner,
    });
    await drainBackgroundJobs(db, { workspaceId: ws, workerId: 'worker-missing-reservation', now: () => new Date(Date.now() + 130_000) });
    const trace = (await db.collection('billingLedgerTraces').doc(traceId).get()).data() as Record<string, unknown>;
    assert.notEqual((trace.assistantTurn as { reserved?: boolean }).reserved, true);
    assert.equal(trace.aiCredits, undefined, 'the dead-lettered job released its hold');
  });

  it('cancellation after the worker heartbeat stops the rest and reserves no model turn', async () => {
    const tracesBefore = await assistantTraceCount();
    const base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    const firstFile = pdfDataUrl('cancel heartbeat one');
    const secondFile = pdfDataUrl('cancel heartbeat two');
    const firstId = `docCH1_${tag}`;
    const secondId = `docCH2_${tag}`;
    await addGmailDoc(firstId, 'cancel-heartbeat-1.pdf', firstFile.fileUrl, firstFile.bytes.length, {
      ocrText: 'Vendor: Heartbeat Co\nInvoice #CH-1\nDate: 2026-12-08\nTotal: $15.00',
    });
    await addGmailDoc(secondId, 'cancel-heartbeat-2.pdf', secondFile.fileUrl, secondFile.bytes.length, {
      ocrText: 'Vendor: Heartbeat Co\nInvoice #CH-2\nDate: 2026-12-08\nTotal: $16.00',
    });
    const started = await startRun(base, [firstId, secondId], `cancel-heartbeat-${tag}`);
    assert.ok(started.status === 202 || started.status === 200, started.text);
    const runId = (started.json as { run: { id: string } }).run.id;
    const t0 = Date.now();
    const partial = await drainBackgroundJobs(db, { workspaceId: ws,
      workerId: 'worker-before-cancel', maxDocumentsPerJob: 1, now: () => new Date(t0),
    });
    assert.equal(partial.stopped, 1, JSON.stringify(partial));
    const job = await findBackgroundJobByKey(db, { workspaceId: ws, kind: EVIDENCE_INTAKE_JOB_KIND, idempotencyKey: `cancel-heartbeat-${tag}` });
    assert.equal(job?.payload.reservationId, undefined, 'the running job has no model reservation');
    const cancel = await request(base, 'POST', `/api/v1/workspaces/${ws}/agent-runs/${runId}/cancel`, ownerToken);
    assert.equal(cancel.status, 200, cancel.text);
    assert.equal((cancel.json as { run: { status: string } }).run.status, 'cancelled');
    assert.equal(await assistantTraceCount(), tracesBefore, 'cancel wrote no model turn');
    const drained = await drainBackgroundJobs(db, { workspaceId: ws, workerId: 'worker-after-cancel-heartbeat', now: () => new Date(t0 + 20 * 60_000) });
    assert.equal(drained.claimed, 0);
    const result = await readRun(base, runId);
    assert.equal(result.run.status, 'cancelled');
    const secondBills = (await db.collection('bills').where('workspaceId', '==', ws).get()).docs
      .map(doc => doc.data()).filter(bill => bill.metadata?.evidenceContentHash === secondFile.hash);
    assert.equal(secondBills.length, 0, 'the cancelled run did not prepare the second file');
  });

  /** The kick is off under NODE_ENV=test. Runs `work` with it on, then waits for every drain it started. */
  async function withKick(work: () => Promise<void> | void) {
    const ctxSymbol = Symbol.for('@vercel/request-context');
    const previousContext = (globalThis as Record<symbol, unknown>)[ctxSymbol];
    const captured: Promise<unknown>[] = [];
    (globalThis as Record<symbol, unknown>)[ctxSymbol] = { get: () => ({ waitUntil(promise: Promise<unknown>) { captured.push(promise); } }) };
    const env = { NODE_ENV: process.env.NODE_ENV, LF_DISABLE_BACKGROUND_KICK: process.env.LF_DISABLE_BACKGROUND_KICK };
    process.env.NODE_ENV = 'production';
    delete process.env.LF_DISABLE_BACKGROUND_KICK;
    try { await work(); await Promise.allSettled(captured); } finally {
      restoreEnv(env);
      (globalThis as Record<symbol, unknown>)[ctxSymbol] = previousContext;
    }
  }

  it('review 2: a temporary database read error keeps the step pending and retries', async () => {
    const base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    const file = pdfDataUrl('transient read');
    const docId = `docTransient_${tag}`;
    await addGmailDoc(docId, 'transient.pdf', file.fileUrl, file.bytes.length, {
      ocrText: 'Vendor: Retry Co\nInvoice #RT-1\nDate: 2026-12-09\nTotal: $31.00',
    });
    const started = await startRun(base, [docId], `transient-${tag}`);
    assert.ok(started.status === 202 || started.status === 200, started.text);
    const runId = (started.json as { run: { id: string } }).run.id;
    let failNext = true;
    const flaky = new Proxy(db, {
      get(target, key) {
        if (key !== 'collection') {
          const value = Reflect.get(target, key, target);
          return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        }
        return (name: string) => {
          const col = target.collection(name);
          if (name !== 'documents') return col;
          return new Proxy(col, {
            get(c, k) {
              if (k !== 'doc') {
                const value = Reflect.get(c, k, c);
                return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(c) : value;
              }
              return (id: string) => {
                const ref = c.doc(id);
                if (id !== docId) return ref;
                return new Proxy(ref, {
                  get(r, p) {
                    if (p === 'get' && failNext) {
                      return async () => { failNext = false; throw new Error('connection terminated unexpectedly'); };
                    }
                    const value = Reflect.get(r, p, r);
                    return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(r) : value;
                  },
                });
              };
            },
          });
        };
      },
    });
    const retryStarted = Date.now();
    await withKick(() => scheduleBackgroundDrain(flaky as never));
    assert.ok(Date.now() - retryStarted >= 3000, 'the retry waited for its nextRunAt');
    const done = await readRun(base, runId);
    assert.equal(done.run.status, 'succeeded');
    assert.equal(done.run.steps[0].status, 'prepared');
    const job = await findBackgroundJobByKey(db, { workspaceId: ws, kind: EVIDENCE_INTAKE_JOB_KIND, idempotencyKey: `transient-${tag}` });
    assert.equal(job?.attempt, 2, 'the scheduled drain picked the retry up');
  });

  /** The database, with the first `times` saves of this file's link refused as a lost connection would. */
  async function failLinks(docId: string, times: number): Promise<() => Promise<void>> {
    const fn = `lf_test_fail_link_${tag}_${times}`;
    await db.pool.query(`create sequence public."${fn}_seq"`);
    await db.pool.query(`create function public."${fn}"() returns trigger language plpgsql as $$ begin
      if new.id = '${docId}' and new.data->>'linkedCollection' = 'bills' and nextval('public."${fn}_seq"') <= ${times} then
        raise exception 'the database is busy' using errcode = '53300';
      end if; return new; end $$`);
    await db.pool.query(`create trigger "${fn}" before update on public.documents for each row execute function public."${fn}"()`);
    return async () => {
      await db.pool.query(`drop trigger "${fn}" on public.documents; drop function public."${fn}"(); drop sequence public."${fn}_seq"`);
    };
  }

  it('when linking the file fails for a moment, the next try makes the bill again and links it (#1470 D05)', async () => {
    const base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    const file = pdfDataUrl('link fails once');
    const docId = `docLinkFails_${tag}`;
    await addGmailDoc(docId, 'link-fails.pdf', file.fileUrl, file.bytes.length, { ocrText: 'Vendor: Link Co\nInvoice #LK-1\nDate: 2026-12-10\nTotal: $44.00' });
    const started = await startRun(base, [docId], `link-fails-${tag}`);
    const runId = (started.json as { run: { id: string } }).run.id;
    const bills = async () => (await db.collection('bills').where('workspaceId', '==', ws).where('number', '==', 'LK-1').get()).docs;
    const restore = await failLinks(docId, 1);
    try {
      const first = await drainBackgroundJobs(db, { workspaceId: ws, workerId: 'worker-link-1', maxJobs: 1, now: () => new Date(Date.now() + 150_000) });
      assert.equal(first.retried, 1, JSON.stringify(first));
      assert.equal((await bills()).length, 0, 'no unlinked draft is left behind');
      await drainBackgroundJobs(db, { workspaceId: ws, workerId: 'worker-link-2', now: () => new Date(Date.now() + 400_000) });
    } finally { await restore(); }
    const done = await readRun(base, runId);
    assert.equal(done.run.steps[0].status, 'prepared', JSON.stringify(done.run));
    assert.deepEqual((await bills()).map(row => row.id), [done.run.steps[0].billId]);
    const doc = (await db.collection('documents').doc(docId).get()).data() as Record<string, unknown>;
    assert.equal(doc.linkedId, done.run.steps[0].billId);
  });

  it('a run added while another waits for its retry starts at once, and the retry still runs (#1470 D09)', async () => {
    const base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    const ids = ['docWaits', 'docNew'].map(name => `${name}_${tag}`);
    for (const [index, id] of ids.entries()) {
      const file = pdfDataUrl(id);
      await addGmailDoc(id, `${id}.pdf`, file.fileUrl, file.bytes.length, { ocrText: `Vendor: Queue Co\nInvoice #QU-${index}\nDate: 2026-12-10\nTotal: $12.00` });
    }
    const runOf = async (id: string) => ((await startRun(base, [id], `wake-${id}`)).json as { run: { id: string } }).run.id;
    const restore = await failLinks(ids[0], 1);
    try {
      const waiting = await runOf(ids[0]);
      const fresh = await runOf(ids[1]);
      // hold the second run back until the first one waits
      const held = (await db.collection('backgroundJobs').where('workspaceId', '==', ws).get()).docs.find(row => (row.data().payload as { runId?: string }).runId === fresh)!;
      await held.ref.update({ nextRunAt: new Date(Date.now() + 3_600_000).toISOString() });
      await withKick(async () => {
        scheduleBackgroundDrain(db);
        while ((await readRun(base, waiting)).run.status !== 'waiting_retry') await new Promise(resolve => setTimeout(resolve, 50));
        await held.ref.update({ nextRunAt: new Date().toISOString() });
        scheduleBackgroundDrain(db);
        while ((await readRun(base, fresh)).run.status !== 'succeeded') await new Promise(resolve => setTimeout(resolve, 50));
        assert.equal((await readRun(base, waiting)).run.status, 'waiting_retry', 'the new run did not wait for the retry');
      });
      assert.equal((await readRun(base, waiting)).run.steps[0].status, 'prepared');
    } finally { await restore(); }
  });

  it('opening a run whose retry is due starts it, without waiting for the daily job (#1470 D09)', async () => {
    const base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    const file = pdfDataUrl('late retry');
    const docId = `docLate_${tag}`;
    await addGmailDoc(docId, 'late.pdf', file.fileUrl, file.bytes.length, { ocrText: 'Vendor: Late Co\nInvoice #LT-1\nDate: 2026-12-10\nTotal: $9.00' });
    const runId = ((await startRun(base, [docId], `late-${tag}`)).json as { run: { id: string } }).run.id;
    await db.collection('agentRuns').doc(runId).update({ status: 'waiting_retry', updatedAt: new Date(Date.now() - 60_000).toISOString() });
    await withKick(async () => { await readRun(base, runId); });
    assert.equal((await readRun(base, runId)).run.status, 'succeeded');
  });

  it('review 3: a run where every file failed is reported as failed', async () => {
    const base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    const file = pdfDataUrl('all failed');
    const docId = `docAllFailed_${tag}`;
    await addGmailDoc(docId, 'all-failed.pdf', file.fileUrl, file.bytes.length, {
      ocrText: 'Vendor: Gone Co\nInvoice #GF-1\nDate: 2026-12-09\nTotal: $41.00',
    });
    const started = await startRun(base, [docId], `all-failed-${tag}`);
    assert.ok(started.status === 202 || started.status === 200, started.text);
    const runId = (started.json as { run: { id: string } }).run.id;
    await db.collection('documents').doc(docId).delete();
    await drainBackgroundJobs(db, { workspaceId: ws, workerId: 'worker-all-failed', now: () => new Date(Date.now() + 140_000) });
    const result = await readRun(base, runId);
    assert.equal(result.run.status, 'failed');
    assert.equal(result.run.steps[0].status, 'failed');
    assert.equal(result.run.progress.prepared, 0);
    assert.equal(result.run.progress.failed, 1);
  });

  it('review 4: cancellation after the link removes the live draft', async () => {
    const base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    const file = pdfDataUrl('cancel after link');
    const docId = `docCancelLink_${tag}`;
    await addGmailDoc(docId, 'cancel-link.pdf', file.fileUrl, file.bytes.length, {
      ocrText: 'Vendor: Link Cancel Co\nInvoice #LC-1\nDate: 2026-12-09\nTotal: $51.00',
    });
    const started = await startRun(base, [docId], `cancel-link-${tag}`);
    assert.ok(started.status === 202 || started.status === 200, started.text);
    const runId = (started.json as { run: { id: string } }).run.id;
    let cancelledAfterLink = false;
    const cancelDb = new Proxy(db, {
      get(target, key) {
        if (key !== 'runTransaction') {
          const value = Reflect.get(target, key, target);
          return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        }
        return async (fn: (tx: unknown) => Promise<unknown>) => {
          const output = await target.runTransaction(fn as never);
          if (!cancelledAfterLink) {
            const linked = (await target.collection('documents').doc(docId).get()).data() as Record<string, unknown> | undefined;
            if (linked?.linkedCollection === 'bills' && typeof linked.linkedId === 'string' && linked.linkedId) {
              cancelledAfterLink = true;
              await cancelAgentRun(target, { workspaceId: ws, runId, actorUid: owner, now: new Date() });
            }
          }
          return output;
        };
      },
    });
    await drainBackgroundJobs(cancelDb as never, { workerId: 'worker-cancel-link', now: () => new Date(Date.now() + 145_000) });
    assert.equal(cancelledAfterLink, true, 'the run was cancelled after the link was written');
    const result = await readRun(base, runId);
    assert.equal(result.run.status, 'cancelled');
    const linked = (await db.collection('documents').doc(docId).get()).data() as Record<string, unknown>;
    const billId = String(linked.linkedId || '');
    assert.ok(billId);
    assert.equal((await db.collection('bills').doc(billId).get()).exists, false, 'no live draft remains after cancel');
  });

  it('review 5: after a draft bill is deleted the file can be prepared again', async () => {
    const base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    const file = pdfDataUrl('delete and retry');
    const docId = `docDeleteRetry_${tag}`;
    await addGmailDoc(docId, 'delete-retry.pdf', file.fileUrl, file.bytes.length, {
      ocrText: 'Vendor: Delete Co\nInvoice #DR-1\nDate: 2026-12-09\nTotal: $61.00',
    });
    const firstStart = await startRun(base, [docId], `delete-retry-${tag}-1`);
    assert.ok(firstStart.status === 202 || firstStart.status === 200, firstStart.text);
    const firstRunId = (firstStart.json as { run: { id: string } }).run.id;
    await drainBackgroundJobs(db, { workspaceId: ws, workerId: 'worker-delete-1', now: () => new Date(Date.now() + 150_000) });
    const first = await readRun(base, firstRunId);
    assert.equal(first.run.steps[0].status, 'prepared');
    const billId = first.run.steps[0].billId!;
    const remove = await request(base, 'POST', '/api/v1/commands/bill.delete', ownerToken, {
      workspaceId: ws, input: { id: billId },
    });
    assert.equal(remove.status, 200, remove.text);
    assert.equal((await db.collection('bills').doc(billId).get()).exists, false);
    const secondStart = await startRun(base, [docId], `delete-retry-${tag}-2`);
    assert.ok(secondStart.status === 202 || secondStart.status === 200, secondStart.text);
    const secondRunId = (secondStart.json as { run: { id: string } }).run.id;
    await drainBackgroundJobs(db, { workspaceId: ws, workerId: 'worker-delete-2', now: () => new Date(Date.now() + 160_000) });
    const second = await readRun(base, secondRunId);
    assert.equal(second.run.status, 'succeeded');
    assert.equal(second.run.steps[0].status, 'prepared');
    assert.equal(second.run.steps[0].billId, billId);
    assert.equal((await db.collection('bills').doc(billId).get()).exists, true);
  });

  it('item 7: a no-model evidence run reserves no turn, and a model run still reserves one turn', async () => {
    const base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    await db.collection('workspaces').doc(ws).update({ maxAssistantModelTurns: 1 });
    const { reserveAssistantModelTurn } = await import('../server/middleware/planCapacity');
    const workspace = (await db.collection('workspaces').doc(ws).get()).data() as Record<string, unknown>;
    const tracesBefore = await assistantTraceCount();
    const modelTurn = await reserveAssistantModelTurn(db, ws, owner, workspace);
    assert.ok('id' in modelTurn, JSON.stringify(modelTurn));
    assert.equal(await reservedCount(), 1, 'a model run reserves one turn');
    const file = pdfDataUrl('no model turn');
    const docId = `docNoModel_${tag}`;
    await addGmailDoc(docId, 'no-model.pdf', file.fileUrl, file.bytes.length, {
      ocrText: 'Vendor: No Model Co\nInvoice #NM-1\nDate: 2026-12-09\nTotal: $71.00',
    });
    const started = await startRun(base, [docId], `no-model-${tag}`);
    assert.ok(started.status === 202 || started.status === 200, 'the evidence run is allowed with no turns left');
    const runId = (started.json as { run: { id: string } }).run.id;
    assert.equal(await reservedCount(), 1, 'the evidence run reserves no model turn');
    assert.equal(await assistantTraceCount(), tracesBefore + 1, 'the evidence run writes no assistant turn');
    const runRecord = (await db.collection('agentRuns').doc(runId).get()).data() as Record<string, unknown>;
    assert.equal(runRecord.reservationId, null);
    await drainBackgroundJobs(db, { workspaceId: ws, workerId: 'worker-no-model', now: () => new Date(Date.now() + 170_000) });
    assert.equal((await readRun(base, runId)).run.status, 'succeeded');
    assert.equal(await reservedCount(), 1, 'the evidence run still holds no turn after it finishes');
    assert.equal(await assistantTraceCount(), tracesBefore + 1);
  });

  /** Start one tagged Gmail file as a run; the slug keeps each new test's fixture unique. */
  async function startTaggedRun(base: string, slug: string, invoice: string) {
    const docId = `doc_${slug}_${tag}`;
    const file = pdfDataUrl(slug);
    await addGmailDoc(docId, `${slug}.pdf`, file.fileUrl, file.bytes.length, {
      ocrText: `Vendor: ${slug} Co\nInvoice #${invoice}\nDate: 2026-12-12\nTotal: $23.00`,
    });
    const started = await startRun(base, [docId], `${slug}-${tag}`);
    assert.ok(started.status === 202 || started.status === 200, started.text);
    return { docId, runId: (started.json as { run: { id: string } }).run.id };
  }

  it('#1470 D01: a step shows evidence, proposal, record, payment and delivery as separate facts', async () => {
    const base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    const { docId, runId } = await startTaggedRun(base, 'stages', 'ST-1');
    await drainBackgroundJobs(db, { workspaceId: ws, workerId: 'worker-stages', now: () => new Date(Date.now() + 180_000) });
    type StagesResponse = { run: { status: string; steps: Array<{ billId?: string; stages: {
      evidence: { state: string; documentId: string; sourceVersion: string };
      proposal: { state: string };
      record: { state: string };
      payment: { state: string; amountPaidCents: number; totalCents: number };
      delivery: { state: string; events: number };
    } }> } };
    const readStages = async () => {
      const response = await request(base, 'GET', `/api/v1/workspaces/${ws}/agent-runs/${runId}`, ownerToken);
      assert.equal(response.status, 200, response.text);
      return response.json as StagesResponse;
    };
    const prepared = await readStages();
    assert.equal(prepared.run.status, 'succeeded');
    const step = prepared.run.steps[0];
    const billId = step.billId!;
    assert.ok(billId);
    assert.equal(step.stages.evidence.state, 'linked');
    assert.equal(step.stages.evidence.documentId, docId);
    assert.ok(step.stages.evidence.sourceVersion);
    assert.equal(step.stages.proposal.state, 'draft_created');
    assert.equal(step.stages.record.state, 'draft', 'a draft is never shown as posted');
    assert.deepEqual(step.stages.payment, { state: 'unpaid', amountPaidCents: 0, totalCents: 2300 });
    assert.ok(step.stages.delivery.events >= 1, 'the draft bill created an outbox event, reported as delivered or pending');
    assert.ok(['pending', 'delivered'].includes(step.stages.delivery.state));

    const issue = await request(base, 'POST', '/api/v1/commands/bill.update', ownerToken, {
      workspaceId: ws,
      input: { id: billId, data: { status: 'pending', splits: [{ description: 'Stage', amountCents: 2300, accountId: `${ws}_exp` }] } },
    });
    assert.equal(issue.status, 200, issue.text);
    const posted = await readStages();
    assert.equal(posted.run.steps[0].stages.record.state, 'posted');
    assert.equal(posted.run.steps[0].stages.payment.state, 'unpaid');
    assert.equal(posted.run.steps[0].stages.proposal.state, 'draft_created');

    const eventId = `evt_stage_${tag}`;
    await db.collection('outboxEvents').doc(eventId).set({
      id: eventId, workspaceId: ws, type: 'bill.created', status: 'pending', attempts: 0, maxAttempts: 5,
      nextAttemptAt: new Date().toISOString(), completedSubscribers: [], lastError: null,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      envelope: { id: eventId, workspaceId: ws, type: 'bill.created', entityType: 'bill', entityId: billId },
    });
    const pendingDelivery = await readStages();
    assert.equal(pendingDelivery.run.steps[0].stages.delivery.state, 'pending');
    assert.ok(pendingDelivery.run.steps[0].stages.delivery.events >= 2);
    await db.collection('outboxEvents').doc(eventId).update({ status: 'delivered', deliveredAt: new Date().toISOString() });
    const delivered = await readStages();
    assert.equal(delivered.run.steps[0].stages.delivery.state, 'delivered');
    assert.ok(delivered.run.steps[0].stages.delivery.events >= 2);

    await db.collection('bills').doc(billId).update({ status: 'paid', amountPaidCents: 2300 });
    const paid = await readStages();
    assert.equal(paid.run.steps[0].stages.record.state, 'paid');
    assert.deepEqual(paid.run.steps[0].stages.payment, { state: 'paid', amountPaidCents: 2300, totalCents: 2300 });

    for (const status of ['approved', 'unpaid', 'overdue'] as const) {
      await db.collection('bills').doc(billId).update({ status, amountPaidCents: 0 });
      const postedStatus = await readStages();
      assert.equal(postedStatus.run.steps[0].stages.record.state, 'posted', `${status} is a posted bill`);
      assert.equal(postedStatus.run.steps[0].stages.payment.state, 'unpaid');
    }
  });

  it('#1470 D01: a failed bill read is unavailable, not deleted, and delivery reads every outbox page', async () => {
    const { buildRunStepStages } = await import('../server/services/agentRunStages');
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

  it('#1470 D09: all default retry attempts finish inside one serverless drain, without the daily job', async () => {
    const base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    const { docId, runId } = await startTaggedRun(base, 'retry-loop', 'RL-1');
    const restore = await failLinks(docId, 4);
    const waits: number[] = [];
    let clock = Date.now() + 200_000;
    try {
      await withKick(() => scheduleBackgroundDrain(db, {
        nowMs: () => clock,
        sleep: async ms => { waits.push(ms); clock += ms; },
      }));
    } finally { await restore(); }
    assert.equal(waits.length, 4, 'the first four attempts were retried inside the same drain');
    assert.ok(waits.reduce((sum, ms) => sum + ms, 0) <= 50_000, 'the default retry schedule fits in the serverless budget');
    const done = await readRun(base, runId);
    assert.equal(done.run.status, 'succeeded');
    assert.equal(done.run.steps[0].status, 'prepared');
    const job = await findBackgroundJobByKey(db, { workspaceId: ws, kind: EVIDENCE_INTAKE_JOB_KIND, idempotencyKey: `retry-loop-${tag}` });
    assert.equal(job?.attempt, 5, 'the fifth attempt succeeded');
    assert.equal(job?.status, 'succeeded');
  });
});
