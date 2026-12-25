/**
 * #1470 D02 and H03: outside-assistant evidence shares the intake document identity and supports
 * more than one bill per document; an older partner client and its outstanding drafts survive an
 * upgrade. Runs only when LF_TEST_DATABASE_URL is set (CI provides it).
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import {
  insertUser, makeAccount, makeWorkspace, mintJwt, restoreEnv, saveEnv, setTestEnv, startServer,
  type CreateApp, type Db,
} from './helpers/secHarness';
import { evidenceBillId } from '../server/integrations/evidenceIntake';
import { externalEntityLinkDocId, type ExternalEntityKey } from '../server/integrations/externalLinks';
import { canonicalJson } from '../server/services/assistantReadCache';
import { refuseSecondBillFromFile } from '../server/services/billSourceGuard';
import { partnerApi as api, partnerErrorCode as errorCode, partnerPkce as pkce } from './helpers/partnerApi';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);
const ALL_OPERATIONS = ['capabilities.read', 'reports.read', 'evidence.submit', 'bills.propose', 'status.read'];

describe('Section H upgrade compatibility and D02 outside evidence identity', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_h03_${tag}`;
  const owner = crypto.randomUUID();
  let server: Server | undefined;
  let createApp: CreateApp | undefined;
  let savedEnv: Record<string, string | undefined> = {};
  let db: Db;
  let base = '';
  let ownerToken = '';

  before(async () => {
    savedEnv = saveEnv();
    const savedRate = process.env.LF_AGENT_RATE_LIMIT_PER_MIN;
    setTestEnv('sectionh03');
    process.env.SESSION_SECRET = 'test-section-h03-session-secret-00000000000001';
    process.env.LF_AGENT_RATE_LIMIT_PER_MIN = '1000';
    savedEnv = { ...savedEnv, LF_AGENT_RATE_LIMIT_PER_MIN: savedRate };
    const { getDb } = await import('../server/db/firestore');
    const appModule = await import('../../server');
    db = getDb();
    await insertUser(db, owner, `owner_${tag}@sectionh03.test`);
    await makeWorkspace(db, ws, 'Section H Books', owner, { [owner]: 'owner' });
    await makeAccount(db, `${ws}_exp`, ws, '6000', 'Operating Expense', 'expense', 'Expense');
    await makeAccount(db, `${ws}_ap`, ws, '2000', 'Accounts Payable', 'liability', 'Payables');
    await makeAccount(db, `${ws}_cash`, ws, '1000', 'Cash', 'asset', 'Cash');
    ownerToken = await mintJwt(owner, `owner_${tag}@sectionh03.test`);
    createApp = appModule.createApp;
    ({ server } = await startServer(createApp));
    base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
  });

  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    restoreEnv(savedEnv);
    if (!db) return;
    for (const table of ['agentEvidence', 'agentGrants', 'agentClients', 'externalEntityLinks', 'chartAccounts', 'documents', 'bills', 'sandboxSteps', 'sandboxes', 'auditLogs', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]).catch(() => {});
    }
    await db.pool.query(`delete from sandbox."sandboxSteps" where sandbox_id in (select id from sandbox.sandboxes where workspace_id = $1)`, [ws]).catch(() => {});
    await db.pool.query(`delete from sandbox.sandboxes where workspace_id = $1`, [ws]).catch(() => {});
    await db.terminate().catch(() => {});
  });

  async function restartServer(): Promise<void> {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    ({ server } = await startServer(createApp!));
    base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
  }

  async function consent(clientId: string, clientVersion: string) {
    const { verifier, challenge } = pkce();
    const res = await api(base, 'POST', `/api/v1/workspaces/${ws}/connected-apps`, ownerToken, {
      clientId, clientName: `${clientId} app`, clientVersion, purpose: 'Accounts payable assistant',
      fields: ['totals'], sources: ['partner-upload'], expiresInDays: 30,
      codeChallenge: challenge, codeChallengeMethod: 'S256', operations: ALL_OPERATIONS,
    });
    assert.equal(res.status, 201, res.text);
    const body = res.json as { grant: { id: string }; authorizationCode: string };
    const tokenRes = await fetch(`${base}/api/v1/agent/v1/oauth/token`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ grant_type: 'authorization_code', grant_id: body.grant.id, client_id: clientId, code: body.authorizationCode, code_verifier: verifier }),
    });
    const tokenBody = await tokenRes.json() as { access_token: string };
    assert.equal(tokenRes.status, 200, JSON.stringify(tokenBody));
    return { grantId: body.grant.id, token: tokenBody.access_token };
  }

  test('H03: an older client keeps working and its outstanding draft survives the upgrade', async () => {
    const { grantId, token } = await consent('legacy-partner', '0.9.0');
    const legacyHeaders = { 'X-Agent-Contract-Version': '1.0' };
    const caps = await api(base, 'GET', '/api/v1/agent/v1/capabilities', token, undefined, legacyHeaders);
    assert.equal(caps.status, 200, caps.text);
    assert.ok(caps.headers.get('x-correlation-id'));
    const report = await api(base, 'GET', '/api/v1/agent/v1/reports/profit-and-loss', token, undefined, legacyHeaders);
    assert.equal(report.status, 200, report.text);

    // An older client sends only the original evidence fields: no subdocumentId, no contentHash, no version.
    const legacyEvidence = {
      source: 'partner-upload', sourceRef: { externalId: 'legacy-inv-1' }, vendorName: 'Legacy Vendor',
      invoiceNumber: 'L-1', date: '2026-04-01', dueDate: '2026-04-30', amountCents: 4200, currency: 'USD',
    };
    const submitted = await api(base, 'POST', '/api/v1/agent/v1/evidence', token, legacyEvidence, { ...legacyHeaders, 'Idempotency-Key': 'legacy-evidence-key-1' });
    assert.equal(submitted.status, 201, submitted.text);
    const evidenceId = String((submitted.json as { evidenceId: string }).evidenceId);

    // The payload digest keeps the pre-upgrade format when no subdocument is sent.
    const legacyHash = crypto.createHash('sha256').update(canonicalJson({
      source: 'partner-upload', externalId: 'legacy-inv-1', version: null, sourceContentHash: null,
      vendorName: 'Legacy Vendor', invoiceNumber: 'L-1', date: '2026-04-01', dueDate: '2026-04-30',
      amountCents: 4200, currency: 'USD',
    })).digest('hex');
    const stored = (await db.collection('agentEvidence').doc(evidenceId).get()).data() as { contentHash: string };
    assert.equal(stored.contentHash, legacyHash, 'legacy payload digest is unchanged');
    const sameLegacy = await api(base, 'POST', '/api/v1/agent/v1/evidence', token, legacyEvidence, { ...legacyHeaders, 'Idempotency-Key': 'legacy-evidence-key-2' });
    assert.equal(sameLegacy.status, 200, sameLegacy.text);
    assert.equal((sameLegacy.json as { duplicateStatus: string }).duplicateStatus, 'duplicate');

    // Stored before the upgrade: the record has none of the new identity fields; the proposal must still work.
    await db.pool.query(`update public."agentEvidence" set data = data - 'sourceVersion' - 'documentContentHash' - 'canonicalDocumentId' - 'externalLinkId' where id = $1`, [evidenceId]);

    const proposed = await api(base, 'POST', '/api/v1/agent/v1/proposals/bill', token, { evidenceId, accountId: `${ws}_exp` }, { ...legacyHeaders, 'Idempotency-Key': 'legacy-proposal-key-1' });
    assert.equal(proposed.status, 201, proposed.text);
    const proposal = proposed.json as { sandboxId: string; stepId: string };
    assert.ok(proposal.sandboxId && proposal.stepId);
    assert.equal(proposed.text.includes('accept'), false);

    // Upgrade/restart: the old token, old contract version and waiting draft all keep working.
    await restartServer();
    const status = await api(base, 'GET', `/api/v1/agent/v1/status/${evidenceId}`, token, undefined, legacyHeaders);
    assert.equal(status.status, 200, status.text);
    assert.equal((status.json as { status: string }).status, 'awaiting_person_review');
    const review = await api(base, 'GET', `/api/v1/workspaces/${ws}/sandboxes/${proposal.sandboxId}`, ownerToken);
    assert.equal(review.status, 200, review.text);
    const reviewBody = review.json as { revision: string; steps: Array<{ id: string; state: string; command: string }> };
    const draft = reviewBody.steps.find(step => step.id === proposal.stepId);
    assert.ok(draft, 'the draft made by the older client is still in the sandbox');
    assert.equal(draft!.state, 'pending');
    const accepted = await api(base, 'POST', `/api/v1/workspaces/${ws}/sandboxes/${proposal.sandboxId}/accept`, ownerToken, {
      revision: reviewBody.revision, stepIds: [proposal.stepId],
    });
    assert.equal(accepted.status, 200, accepted.text);
    const bill = (await db.collection('bills').where('workspaceId', '==', ws).get()).docs.map(doc => doc.data()!)
      .find(row => (row.metadata as { evidenceId?: string } | undefined)?.evidenceId === evidenceId);
    assert.ok(bill, 'accepting the older draft creates its draft bill');
    assert.equal(bill!.status, 'draft');
    assert.equal(bill!.amountCents, 4200);
    const grant = (await db.collection('agentGrants').doc(grantId).get()).data();
    assert.equal(grant?.status, 'active');
  });

  test('D02: outside evidence shares the intake document identity and supports more than one bill per document', async () => {
    const { token } = await consent('identity-partner', '1.1.0');
    const digest = crypto.createHash('sha256').update('one-file-three-bills').digest('hex');
    const inAppDocumentId = `doc_inapp_${tag}`;
    await db.collection('documents').doc(inAppDocumentId).set({
      id: inAppDocumentId, workspaceId: ws, name: 'one-file.pdf', mimeType: 'application/pdf', sizeBytes: 100,
      fileUrl: `data:application/pdf;base64,${Buffer.from('one-file-three-bills').toString('base64')}`,
    });
    // An in-app Vault/connector identity already exists for this content digest.
    const inAppLink: ExternalEntityKey = {
      workspaceId: ws, provider: 'vault', connectionId: 'vault:upload', entityType: 'document',
      externalId: `vault:${inAppDocumentId}:${digest.slice(0, 16)}`,
    };
    await db.collection('externalEntityLinks').doc(externalEntityLinkDocId(inAppLink)).set({
      id: externalEntityLinkDocId(inAppLink), ...inAppLink, internalId: inAppDocumentId,
      externalVersion: digest.slice(0, 16), contentHash: digest, syncRevision: 1,
      syncedAt: new Date().toISOString(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });

    const submit = async (sourceRef: Record<string, unknown>, invoiceNumber: string, amountCents: number) => {
      const result = await api(base, 'POST', '/api/v1/agent/v1/evidence', token, {
        source: 'partner-upload', sourceRef: { contentHash: digest, ...sourceRef }, vendorName: 'Multi File Vendor',
        invoiceNumber, date: '2026-05-01', dueDate: '2026-05-31', amountCents, currency: 'USD',
      }, { 'Idempotency-Key': `identity-evidence-${invoiceNumber}` });
      assert.equal(result.status, 201, result.text);
      return String((result.json as { evidenceId: string }).evidenceId);
    };

    const invoiceEvidence = await submit({ externalId: 'file-1', version: '1', subdocumentId: 'invoice' }, 'M-1', 5100);
    const creditEvidence = await submit({ externalId: 'file-1', version: '1', subdocumentId: 'credit' }, 'M-2', 5100);
    const mainEvidence = await submit({ externalId: 'file-main', version: '1' }, 'M-3', 6800);

    const rows = (await db.collection('agentEvidence').where('workspaceId', '==', ws).get()).docs
      .map(doc => doc.data() as Record<string, unknown>)
      .filter(row => [invoiceEvidence, creditEvidence, mainEvidence].includes(String(row.id)));
    assert.equal(rows.length, 3, 'three subdocuments of one file are separate evidence records, not duplicates');
    for (const row of rows) {
      assert.equal(row.documentContentHash, digest);
      assert.equal(row.sourceVersion, digest.slice(0, 16), 'same source version helper as intake');
      assert.equal(row.canonicalDocumentId, inAppDocumentId, 'same canonical document as the in-app link');
    }
    const partnerLink = (await db.collection('externalEntityLinks').doc(externalEntityLinkDocId({
      workspaceId: ws, provider: 'partner', connectionId: 'agent:identity-partner', entityType: 'document',
      externalId: 'partner-upload:file-1#invoice',
    })).get()).data();
    assert.equal(partnerLink?.internalId, inAppDocumentId);

    const propose = async (evidenceId: string) => {
      const result = await api(base, 'POST', '/api/v1/agent/v1/proposals/bill', token, { evidenceId, accountId: `${ws}_exp` }, {
        'Idempotency-Key': `identity-proposal-${evidenceId}`,
      });
      assert.equal(result.status, 201, result.text);
      return result.json as { sandboxId: string; stepId: string };
    };
    const proposals = [await propose(invoiceEvidence), await propose(creditEvidence), await propose(mainEvidence)];
    const sandboxId = proposals[0].sandboxId;
    assert.ok(proposals.every(proposal => proposal.sandboxId === sandboxId), 'all three share one review sandbox');

    const review = await api(base, 'GET', `/api/v1/workspaces/${ws}/sandboxes/${sandboxId}`, ownerToken);
    assert.equal(review.status, 200, review.text);
    const reviewBody = review.json as { revision: string; steps: Array<{ id: string; command: string; input: { bill: { id: string; metadata: { evidenceDocumentId: string } } } }> };
    const ids = proposals.map(proposal => proposal.stepId);
    const accepted = await api(base, 'POST', `/api/v1/workspaces/${ws}/sandboxes/${sandboxId}/accept`, ownerToken, {
      revision: reviewBody.revision, stepIds: ids,
    });
    assert.equal(accepted.status, 200, accepted.text);

    const evidenceIds = new Set([invoiceEvidence, creditEvidence, mainEvidence]);
    const bills = (await db.collection('bills').where('workspaceId', '==', ws).get()).docs.map(doc => doc.data() as Record<string, unknown>)
      .filter(bill => evidenceIds.has(String((bill.metadata as { evidenceId?: string } | undefined)?.evidenceId ?? '')));
    const expectedInvoice = evidenceBillId(ws, digest, 'invoice');
    const expectedCredit = evidenceBillId(ws, digest, 'credit');
    const expectedMain = evidenceBillId(ws, digest);
    assert.deepEqual(new Set(bills.map(bill => bill.id)), new Set([expectedInvoice, expectedCredit, expectedMain]));
    assert.equal(expectedMain, evidenceBillId(ws, digest), 'the first bill uses the same deterministic id as the in-app path');
    for (const bill of bills) {
      assert.equal(bill.status, 'draft');
      assert.equal((bill.metadata as { evidenceDocumentId?: string }).evidenceDocumentId, inAppDocumentId);
    }
    // Submitting the same subdocument again is still one evidence record.
    const duplicate = await api(base, 'POST', '/api/v1/agent/v1/evidence', token, {
      source: 'partner-upload', sourceRef: { externalId: 'file-1', version: '1', contentHash: digest, subdocumentId: 'invoice' },
      vendorName: 'Multi File Vendor', invoiceNumber: 'M-1', date: '2026-05-01', dueDate: '2026-05-31', amountCents: 5100, currency: 'USD',
    }, { 'Idempotency-Key': 'identity-evidence-duplicate' });
    assert.equal(duplicate.status, 200, duplicate.text);
    assert.equal(errorCode(duplicate), '');
    assert.equal((duplicate.json as { duplicateStatus: string }).duplicateStatus, 'duplicate');
    assert.equal((duplicate.json as { evidenceId: string }).evidenceId, invoiceEvidence);
    // A corrected version of the same file must not be dropped as a silent duplicate with the old figures.
    const corrected = await api(base, 'POST', '/api/v1/agent/v1/evidence', token, {
      source: 'partner-upload', sourceRef: { externalId: 'file-1', version: '2', contentHash: digest, subdocumentId: 'invoice' },
      vendorName: 'Multi File Vendor', invoiceNumber: 'M-1', date: '2026-05-01', dueDate: '2026-05-31', amountCents: 5200, currency: 'USD',
    }, { 'Idempotency-Key': 'identity-evidence-corrected' });
    assert.equal(corrected.status, 409, corrected.text);
    assert.equal(errorCode(corrected), 'EVIDENCE_CONFLICT');
    assert.equal((corrected.json as { details?: { existingEvidenceId?: string } }).details?.existingEvidenceId, invoiceEvidence);

    // D04 guard: distinct subdocuments with the same amount can both be issued, while the same subdocument cannot.
    const creditBill: Record<string, unknown> = bills.find(bill => bill.id === expectedCredit) ?? {};
    await db.collection('bills').doc(expectedInvoice).update({ status: 'issued' });
    await db.collection('bills').doc(expectedCredit).update({ status: 'issued' });
    const workspace = (await db.collection('workspaces').doc(ws).get()).data();
    const issuedCredit: Record<string, unknown> = { ...creditBill, status: 'issued' };
    await db.runTransaction(async tx => {
      await refuseSecondBillFromFile(db, tx, issuedCredit, workspace);
    });
    const creditMeta = creditBill.metadata && typeof creditBill.metadata === 'object' ? creditBill.metadata as Record<string, unknown> : {};
    const sameSubdoc: Record<string, unknown> = { ...issuedCredit, metadata: { ...creditMeta, evidenceSubdocumentId: 'invoice' } };
    await assert.rejects(
      () => db.runTransaction(async tx => { await refuseSecondBillFromFile(db, tx, sameSubdoc, workspace); }),
      (err: unknown) => (err as { status?: number }).status === 409,
      'the same subdocument cannot be issued twice',
    );
  });

  test('D02: cross-grant duplicate is usable, and an existing bill is never overwritten', async () => {
    const first = await consent('overwrite-partner-a', '1.1.0');
    const second = await consent('overwrite-partner-b', '1.1.0');
    const third = await consent('overwrite-partner-c', '1.1.0');
    const digest = crypto.createHash('sha256').update('shared-across-grants').digest('hex');
    const body = (externalId: string) => ({
      source: 'partner-upload', sourceRef: { externalId, contentHash: digest }, vendorName: 'Shared Vendor',
      invoiceNumber: 'SH-1', date: '2026-06-01', dueDate: '2026-06-30', amountCents: 3900, currency: 'USD',
    });
    const a = await api(base, 'POST', '/api/v1/agent/v1/evidence', first.token, body('shared-a'), { 'Idempotency-Key': 'shared-a-key' });
    assert.equal(a.status, 201, a.text);
    const aId = String((a.json as { evidenceId: string }).evidenceId);
    const b = await api(base, 'POST', '/api/v1/agent/v1/evidence', second.token, { ...body('shared-b'), memo: 'A note of its own' }, { 'Idempotency-Key': 'shared-b-key' });
    assert.equal(b.status, 200, b.text);
    const bId = String((b.json as { evidenceId: string }).evidenceId);
    assert.notEqual(bId, aId, 'the second grant gets its own usable evidence id');
    assert.equal((b.json as { duplicateStatus: string }).duplicateStatus, 'duplicate');
    // other figures are refused, without telling this app about the other app's record
    const other = await api(base, 'POST', '/api/v1/agent/v1/evidence', third.token, { ...body('shared-c'), amountCents: 4000 }, { 'Idempotency-Key': 'shared-c-other-figures' });
    assert.equal(other.status, 409, other.text);
    assert.equal(errorCode(other), 'EVIDENCE_CONFLICT');
    assert.ok(!other.text.includes(aId), other.text);
    const bRecord = (await db.collection('agentEvidence').doc(bId).get()).data() as { grantId: string; duplicateOfId: string; canonicalDocumentId: string };
    assert.equal(bRecord.grantId, second.grantId);
    assert.equal(bRecord.duplicateOfId, aId);
    const aRecord = (await db.collection('agentEvidence').doc(aId).get()).data() as { canonicalDocumentId: string };
    assert.equal(bRecord.canonicalDocumentId, aRecord.canonicalDocumentId);

    await db.pool.query(`delete from sandbox."sandboxSteps" where sandbox_id in (select id from sandbox.sandboxes where workspace_id = $1)`, [ws]).catch(() => {});
    await db.pool.query(`delete from sandbox.sandboxes where workspace_id = $1`, [ws]).catch(() => {});
    const propose = async (token: string, evidenceId: string, key: string) => api(base, 'POST', '/api/v1/agent/v1/proposals/bill', token, { evidenceId, accountId: `${ws}_exp` }, { 'Idempotency-Key': key });
    const proposalA = await propose(first.token, aId, 'shared-prop-a');
    assert.equal(proposalA.status, 201, proposalA.text);
    const proposalB = await propose(second.token, bId, 'shared-prop-b');
    assert.equal(proposalB.status, 201, proposalB.text);
    const billId = evidenceBillId(ws, digest);
    const stepA = proposalA.json as { sandboxId: string; stepId: string };
    const stepB = proposalB.json as { sandboxId: string; stepId: string };

    const reviewA = await api(base, 'GET', `/api/v1/workspaces/${ws}/sandboxes/${stepA.sandboxId}`, ownerToken);
    assert.equal(reviewA.status, 200, reviewA.text);
    const acceptedA = await api(base, 'POST', `/api/v1/workspaces/${ws}/sandboxes/${stepA.sandboxId}/accept`, ownerToken, {
      revision: (reviewA.json as { revision: string }).revision, stepIds: [stepA.stepId],
    });
    assert.equal(acceptedA.status, 200, acceptedA.text);
    const live = (await db.collection('bills').doc(billId).get()).data() as Record<string, unknown>;
    assert.equal(live.amountCents, 3900);

    // A second acceptance targeting the same existing bill is refused and does not rewrite it.
    const reviewB = await api(base, 'GET', `/api/v1/workspaces/${ws}/sandboxes/${stepB.sandboxId}`, ownerToken);
    assert.equal(reviewB.status, 200, reviewB.text);
    const acceptedB = await api(base, 'POST', `/api/v1/workspaces/${ws}/sandboxes/${stepB.sandboxId}/accept`, ownerToken, {
      revision: (reviewB.json as { revision: string }).revision, stepIds: [stepB.stepId], confirmRechecked: [stepB.stepId],
    });
    assert.equal(acceptedB.status, 409, acceptedB.text);
    assert.ok(['EVIDENCE_ALREADY_PROPOSED', 'SANDBOX_RECHECK_REQUIRED', 'SANDBOX_POSTING_CHANGED', 'DUPLICATE_RECORD'].includes(errorCode(acceptedB)), acceptedB.text);
    const unchanged = (await db.collection('bills').doc(billId).get()).data() as Record<string, unknown>;
    assert.equal(unchanged.amountCents, 3900);
    assert.equal(unchanged.vendorName, 'Shared Vendor');

    // A fresh proposal from another grant finds the existing bill before drafting and refuses without a new step.
    const c = await api(base, 'POST', '/api/v1/agent/v1/evidence', third.token, body('shared-c'), { 'Idempotency-Key': 'shared-c-key' });
    assert.equal(c.status, 200, c.text);
    const cId = String((c.json as { evidenceId: string }).evidenceId);
    const proposalC = await propose(third.token, cId, 'shared-prop-c');
    assert.equal(proposalC.status, 409, proposalC.text);
    assert.equal(errorCode(proposalC), 'EVIDENCE_ALREADY_PROPOSED');
    assert.equal((proposalC.json as { details?: { existingBillId?: string } }).details?.existingBillId, billId);
    assert.equal(((await db.collection('bills').doc(billId).get()).data() as Record<string, unknown>).amountCents, 3900);
  });

  test('D02: several files of one bill are one bill, and a page may belong to two bills', async () => {
    const { token } = await consent('pages-partner', '1.2.0'), other = await consent('pages-partner-b', '1.2.0');
    const hash = (name: string) => crypto.createHash('sha256').update(name).digest('hex');
    let asked = 0;
    const send = (body: Record<string, unknown>, as = token) => api(base, 'POST', '/api/v1/agent/v1/evidence', as, {
      source: 'partner-upload', vendorName: 'Two Page Paper', date: '2026-07-01', dueDate: '2026-07-31', currency: 'USD', ...body,
    }, { 'Idempotency-Key': `pages-evidence-${++asked}` });
    const first = { sourceRef: { externalId: 'scan-1', contentHash: hash('scan-1') }, invoiceNumber: 'P-1', amountCents: 8_000 };
    const page = (name: string) => ({ externalId: name, contentHash: hash(name) }), pages = [page('scan-2')];

    const sent = await send({ ...first, moreFiles: pages });
    assert.equal(sent.status, 201, sent.text);
    const evidenceId = String((sent.json as { evidenceId: string }).evidenceId);
    // the second page as a bill of its own, the pages the other way round, and the page from another app: always the bill that is there
    const pageAlone = await send({ ...first, sourceRef: page('scan-2') });
    const turned = await send({ ...first, sourceRef: page('scan-3'), moreFiles: [page('scan-1')] });
    const fromOther = await send({ ...first, sourceRef: { ...page('scan-2'), externalId: 'their-name' } }, other.token);
    for (const again of [pageAlone, turned, fromOther]) {
      assert.equal(again.status, 409, again.text);
      assert.equal(errorCode(again), 'EVIDENCE_CONFLICT');
    }
    assert.equal((pageAlone.json as { details?: { existingEvidenceId?: string } }).details?.existingEvidenceId, evidenceId);
    assert.ok(!fromOther.text.includes(evidenceId), 'another app is not told about this one');

    // a page that came later joins the bill, once
    const kept = async () => ((await db.collection('agentEvidence').doc(evidenceId).get()).data() as { moreFiles: Array<{ externalId: string; canonicalDocumentId: string }> }).moreFiles;
    for (let i = 0; i < 2; i += 1) {
      const later = await send({ ...first, moreFiles: [page('scan-2'), page('note-1')] });
      assert.equal(later.status, 200, later.text);
      assert.equal((later.json as { evidenceId: string }).evidenceId, evidenceId);
    }
    assert.deepEqual((await kept()).map(file => file.externalId), ['scan-2', 'note-1']);

    // the delivery note was for two bills
    const second = await send({ sourceRef: page('scan-9'), invoiceNumber: 'P-2', amountCents: 8_000, moreFiles: [page('note-1')] });
    assert.equal(second.status, 201, second.text);

    const propose = (id: string) => api(base, 'POST', '/api/v1/agent/v1/proposals/bill', token, { evidenceId: id, accountId: `${ws}_exp` }, { 'Idempotency-Key': `pages-proposal-${id}` });
    const steps: Array<{ sandboxId: string; stepId: string }> = [];
    for (const id of [evidenceId, String((second.json as { evidenceId: string }).evidenceId)]) {
      const proposed = await propose(id);
      assert.equal(proposed.status, 201, proposed.text);
      steps.push(proposed.json as { sandboxId: string; stepId: string });
    }
    const tooLate = await send({ ...first, moreFiles: [page('scan-7')] });
    assert.equal(tooLate.status, 409, tooLate.text);
    assert.match(tooLate.text, /already prepared/);

    const review = await api(base, 'GET', `/api/v1/workspaces/${ws}/sandboxes/${steps[0].sandboxId}`, ownerToken);
    const accepted = await api(base, 'POST', `/api/v1/workspaces/${ws}/sandboxes/${steps[0].sandboxId}/accept`, ownerToken, { revision: (review.json as { revision: string }).revision, stepIds: steps.map(step => step.stepId) });
    assert.equal(accepted.status, 200, accepted.text);
    const bills = (await db.collection('bills').where('workspaceId', '==', ws).where('vendorName', '==', 'Two Page Paper').get()).docs.map(doc => doc.data() as Record<string, unknown>);
    assert.deepEqual(bills.map(bill => bill.number).sort(), ['P-1', 'P-2']);
    const [one, two] = ['P-1', 'P-2'].map(number => bills.find(bill => bill.number === number)!);
    const more = (bill: Record<string, unknown>) => (bill.metadata as { evidenceMoreDocumentIds: string[] }).evidenceMoreDocumentIds;
    assert.deepEqual(more(one), (await kept()).map(file => file.canonicalDocumentId));
    assert.equal(more(one)[1], more(two)[0], 'the note is one document of both bills');

    // both can be issued; a third bill made by hand from the second page cannot
    const workspace = (await db.collection('workspaces').doc(ws).get()).data();
    const issue = (bill: Record<string, unknown>) => db.runTransaction(tx => refuseSecondBillFromFile(db, tx, { ...bill, status: 'issued' }, workspace));
    await issue(one);
    await db.collection('bills').doc(String(one.id)).update({ status: 'issued' });
    await issue(two);
    const byHand = { id: `${ws}_by_hand`, workspaceId: ws, currency: 'USD', amountCents: 8_000, metadata: { evidenceDocumentId: more(one)[0] } };
    await assert.rejects(issue(byHand), (err: unknown) => (err as { status?: number }).status === 409);
    await assert.rejects(issue({ ...byHand, number: 'p-1', amountCents: 7_900 }), (err: unknown) => (err as { status?: number }).status === 409);
    await issue({ ...byHand, number: 'P-3' });
    // and the bill with the pages is refused when the one from a page was issued first
    await db.collection('bills').doc(String(one.id)).update({ status: 'draft' });
    await db.collection('bills').doc(byHand.id).set({ ...byHand, number: 'P-1', status: 'issued' });
    await assert.rejects(issue(one), (err: unknown) => (err as { status?: number }).status === 409);
  });
});
