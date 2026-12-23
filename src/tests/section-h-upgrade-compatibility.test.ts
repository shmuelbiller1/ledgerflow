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

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);
const ALL_OPERATIONS = ['capabilities.read', 'reports.read', 'evidence.submit', 'bills.propose', 'status.read'];

interface ApiResult { status: number; headers: Headers; text: string; json: Record<string, unknown> }

async function api(base: string, method: string, path: string, token?: string, body?: unknown, headers: Record<string, string> = {}): Promise<ApiResult> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      'X-LedgerFlow-Request': '1',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  let json: unknown = {};
  try { json = text ? JSON.parse(text) : {}; } catch { /* keep the refusal */ }
  return { status: response.status, headers: response.headers, text, json: (json && typeof json === 'object' ? json : {}) as Record<string, unknown> };
}

function pkce(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(48).toString('base64url');
  return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') };
}

function errorCode(result: ApiResult): string {
  return String((result.json as { code?: string }).code || '');
}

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
    const creditEvidence = await submit({ externalId: 'file-1', version: '1', subdocumentId: 'credit' }, 'M-2', 2700);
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
  });
});
