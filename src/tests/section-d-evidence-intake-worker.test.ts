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
  agentRunIdForJob, cancelAgentRun, drainBackgroundJobs, EVIDENCE_INTAKE_JOB_KIND, scheduleBackgroundDrain,
} from '../server/services/agentRuns';
import { externalEntityLinkDocId } from '../server/integrations/externalLinks';
import { agentRunRouter } from '../server/routes/agentRunRoutes';
import { evidenceContentHash, proposeEvidenceBill } from '../server/integrations/evidenceIntake';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

describe('Section D: evidence proposal parsing', () => {
  function propose(ocrText: string) {
    return proposeEvidenceBill(
      { name: 'scan.pdf', contentHash: 'a'.repeat(64) },
      { id: 'doc_parse', fileUrl: 'data:application/pdf;base64,AA==', metadata: { ocrText } },
      new Date('2026-12-22T00:00:00Z'),
    );
  }

  it('reads the final total, not the subtotal', () => {
    const proposal = propose('Subtotal 100.00 → Tax 20.00 → Total 120.00');
    assert.equal(proposal.amountCents, 12000);
  });

  it('keeps a decimal comma and the stated currency', () => {
    const proposal = propose('Total 12,50 EUR');
    assert.equal(proposal.amountCents, 1250);
    assert.equal(proposal.currency, 'EUR');
  });

  it('does not read a due date as an amount', () => {
    const proposal = propose('Due 2026-12-31 → Total 45.00');
    assert.equal(proposal.amountCents, 4500);
    assert.equal(proposal.dueDate, '2026-12-31');
  });

  it('keeps ILS when the currency is written as a code', () => {
    const proposal = propose('Amount 230.00 ILS');
    assert.equal(proposal.amountCents, 23000);
    assert.equal(proposal.currency, 'ILS');
  });

  it('reads the invoice number and does not use the word date', () => {
    const proposal = propose('Invoice date 2026-11-08 → Invoice No 5334');
    assert.equal(proposal.date, '2026-11-08');
    assert.equal(proposal.number, '5334');
  });

  it('reads complete amounts with thousands separators and no separator at all', () => {
    assert.equal(propose('Total 1250.00 USD').amountCents, 125000);
    assert.equal(propose('Total: $12500').amountCents, 1250000);
  });

  it('reads space, dot and comma thousands groups with the currency next to the amount', () => {
    const spaced = propose('Total 1 250,00 EUR');
    assert.equal(spaced.currency, 'EUR');
    assert.equal(spaced.amountCents, 125000);
    const dotted = propose('Total 1.250 EUR');
    assert.equal(dotted.currency, 'EUR');
    assert.equal(dotted.amountCents, 125000);
    const kwd = propose('Total 12.345 KWD');
    assert.equal(kwd.currency, 'KWD');
    assert.equal(kwd.amountCents, 12345);
  });

  it('keeps CAD and CHF next to the amount instead of using USD', () => {
    const cad = propose('Total 120.00 CAD');
    assert.equal(cad.currency, 'CAD');
    assert.equal(cad.amountCents, 12000);
    const chf = propose('Total CHF 99.50');
    assert.equal(chf.currency, 'CHF');
    assert.equal(chf.amountCents, 9950);
  });

  it('uses the currency next to the total and not an earlier currency word', () => {
    const proposal = propose('Price in ILS or USD, then Total USD 80.00');
    assert.equal(proposal.currency, 'USD');
    assert.equal(proposal.amountCents, 8000);
  });

  it('marks a negative, date-like or unknown-currency amount for review instead of guessing', () => {
    const negative = propose('Total -50.00');
    assert.equal(negative.amountCents, 0);
    assert.ok(negative.needsReview.includes('amount'));
    const slashDate = propose('Total 01/12/2026');
    assert.equal(slashDate.amountCents, 0);
    assert.ok(slashDate.needsReview.includes('amount'));
    const isoDate = propose('Amount 2026-11-08');
    assert.equal(isoDate.amountCents, 0);
    assert.ok(isoDate.needsReview.includes('amount'));
    const unknown = propose('Total 100.00 XYZ');
    assert.equal(unknown.currency, '');
    assert.ok(unknown.needsReview.includes('currency'));
  });

  it('marks text with no amount, a Hebrew total or ambiguous ALL for review', () => {
    const none = propose('Vendor: Foo Co\nInvoice #NA-1\nThank you for your business');
    assert.equal(none.amountCents, 0);
    assert.ok(none.needsReview.includes('amount'));
    const hebrew = propose('סה״כ 120.00 ₪');
    assert.equal(hebrew.amountCents, 0);
    assert.ok(hebrew.needsReview.includes('amount'));
    const all = propose('Total 45.00 ALL TAXES');
    assert.equal(all.currency, '');
    assert.ok(all.needsReview.includes('currency'));
  });
});

describe('Section D: trusted file identity', () => {
  it('hashes an https file by its trusted digest, not by rotating URL text', () => {
    const trusted = 'b'.repeat(64);
    assert.equal(evidenceContentHash({ fileUrl: 'https://files.example/a.pdf' }, trusted), trusted);
    assert.equal(evidenceContentHash({ fileUrl: 'https://files.example/rotated/a.pdf?sig=2' }, trusted), trusted);
    assert.equal(evidenceContentHash({ fileUrl: 'https://files.example/a.pdf' }, 'c'.repeat(64)), 'c'.repeat(64));
    assert.throws(
      () => evidenceContentHash({ fileUrl: 'https://files.example/a.pdf' }),
      (err: { code?: string }) => err.code === 'SOURCE_VERSION_UNVERIFIED',
    );
  });
});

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
    const first = await drainBackgroundJobs(db, { workerId: 'worker-closed-browser', now: () => new Date(Date.now() + 1000) });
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
    await drainBackgroundJobs(db, { workerId: 'worker-dedupe', now: () => new Date(Date.now() + 2000) });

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
    const partial = await drainBackgroundJobs(db, {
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
    const second = await drainBackgroundJobs(db, { workerId: 'worker-replacement', now: () => new Date(t1) });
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

  it('cancellation stops the run and releases its usage reservation', async () => {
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
    assert.equal((await claimBackgroundJobs(db, { workerId: 'worker-after-cancel', now: new Date(Date.now() + 20 * 60_000) })).some(entry => entry.id === job?.id), false);
    const drained = await drainBackgroundJobs(db, { workerId: 'worker-after-cancel-2', now: () => new Date(Date.now() + 30 * 60_000) });
    assert.equal(drained.claimed, 0);

    const trace = await db.pool.query(
      `select data from public."billingLedgerTraces" where workspace_id = $1 and data->>'algorithmName' = 'ASSISTANT_TURN'
        and data->'assistantTurn'->>'reserved' is distinct from 'true' order by data->>'timestamp' desc limit 1`,
      [ws],
    );
    assert.ok(trace.rows.length > 0, 'the reservation was settled as a released turn');
    assert.equal(trace.rows[0].data.aiCredits, undefined, 'a cancelled run holds no AI credits');
    assert.equal(trace.rows[0].data.assistantTurn.ok, false);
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
    const result = await drainBackgroundJobs(db, { workerId: 'worker-direct', now: () => new Date(Date.now() + 40 * 60_000) });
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
    await drainBackgroundJobs(db, { workerId: 'worker-repeat-1', now: () => new Date(Date.now() + 70_000) });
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
    await drainBackgroundJobs(db, { workerId: 'worker-repeat-2', now: () => new Date(Date.now() + 80_000) });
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
    await drainBackgroundJobs(db, { workerId: 'worker-repeat-3', now: () => new Date(Date.now() + 90_000) });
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
    await drainBackgroundJobs(db, { workerId: 'worker-linked', now: () => new Date(Date.now() + 100_000) });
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
    await drainBackgroundJobs(db, { workerId: 'worker-no-ocr', now: () => new Date(Date.now() + 110_000) });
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
    await drainBackgroundJobs(db, { workerId: 'worker-ambiguous', now: () => new Date(Date.now() + 115_000) });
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
    await drainBackgroundJobs(db, { workerId: 'worker-bad-file', now: () => new Date(Date.now() + 120_000) });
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

  it('finding 5: the job and run write together, and a failed start releases its reservation', async () => {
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
    assert.equal(await reservedCount(), beforeReserved, 'the start failure released its reservation');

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
    await drainBackgroundJobs(db, { workerId: 'worker-missing-reservation', now: () => new Date(Date.now() + 130_000) });
    const trace = (await db.collection('billingLedgerTraces').doc(traceId).get()).data() as Record<string, unknown>;
    assert.notEqual((trace.assistantTurn as { reserved?: boolean }).reserved, true);
    assert.equal(trace.aiCredits, undefined, 'the dead-lettered job released its hold');
  });

  it('cancellation after the worker heartbeat stops the rest and releases the reservation', async () => {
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
    const partial = await drainBackgroundJobs(db, {
      workerId: 'worker-before-cancel', maxDocumentsPerJob: 1, now: () => new Date(t0),
    });
    assert.equal(partial.stopped, 1, JSON.stringify(partial));
    const job = await findBackgroundJobByKey(db, { workspaceId: ws, kind: EVIDENCE_INTAKE_JOB_KIND, idempotencyKey: `cancel-heartbeat-${tag}` });
    const reservationId = String(job?.payload.reservationId || '');
    const readTrace = async () => ((await db.collection('billingLedgerTraces').doc(reservationId).get()).data() as Record<string, unknown> | undefined);
    assert.equal((await readTrace())?.assistantTurn && ((await readTrace())!.assistantTurn as { reserved?: boolean }).reserved, true,
      'the running job still holds its reservation');
    const cancel = await request(base, 'POST', `/api/v1/workspaces/${ws}/agent-runs/${runId}/cancel`, ownerToken);
    assert.equal(cancel.status, 200, cancel.text);
    assert.equal((cancel.json as { run: { status: string } }).run.status, 'cancelled');
    const cancelledTrace = await readTrace();
    assert.notEqual((cancelledTrace?.assistantTurn as { reserved?: boolean } | undefined)?.reserved, true,
      'cancel released the reservation after the heartbeat');
    assert.equal(cancelledTrace?.aiCredits, undefined);
    const drained = await drainBackgroundJobs(db, { workerId: 'worker-after-cancel-heartbeat', now: () => new Date(t0 + 20 * 60_000) });
    assert.equal(drained.claimed, 0);
    const result = await readRun(base, runId);
    assert.equal(result.run.status, 'cancelled');
    const secondBills = (await db.collection('bills').where('workspaceId', '==', ws).get()).docs
      .map(doc => doc.data()).filter(bill => bill.metadata?.evidenceContentHash === secondFile.hash);
    assert.equal(secondBills.length, 0, 'the cancelled run did not prepare the second file');
  });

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
    const t0 = Date.now();
    const first = await drainBackgroundJobs(flaky as never, { workerId: 'worker-transient-1', now: () => new Date(t0) });
    assert.equal(first.retried, 1, JSON.stringify(first));
    const waiting = await readRun(base, runId);
    assert.equal(waiting.run.status, 'waiting_retry');
    assert.notEqual(waiting.run.steps[0]?.status, 'failed');
    const second = await drainBackgroundJobs(db, { workerId: 'worker-transient-2', now: () => new Date(t0 + 20 * 60_000) });
    assert.equal(second.completed, 1, JSON.stringify(second));
    const done = await readRun(base, runId);
    assert.equal(done.run.status, 'succeeded');
    assert.equal(done.run.steps[0].status, 'prepared');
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
    await drainBackgroundJobs(db, { workerId: 'worker-all-failed', now: () => new Date(Date.now() + 140_000) });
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
    await drainBackgroundJobs(db, { workerId: 'worker-delete-1', now: () => new Date(Date.now() + 150_000) });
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
    await drainBackgroundJobs(db, { workerId: 'worker-delete-2', now: () => new Date(Date.now() + 160_000) });
    const second = await readRun(base, secondRunId);
    assert.equal(second.run.status, 'succeeded');
    assert.equal(second.run.steps[0].status, 'prepared');
    assert.equal(second.run.steps[0].billId, billId);
    assert.equal((await db.collection('bills').doc(billId).get()).exists, true);
  });
});
