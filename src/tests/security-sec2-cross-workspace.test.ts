/**
 * SEC-2a — wrong-object / cross-workspace matrix for the surfaces S-8 did not cover:
 * attachments (documents), bad-debt write-offs (legacy route + command), journal templates,
 * sandbox drafts/acceptance, AI memory, and direct-SQL RLS on `documents`.
 *
 * Every case has a permitted positive control, denied negative controls, and an independent
 * database read before/after. A refusal must leave the target workspace's rows, audit rows
 * and outbox events unchanged. Results are labelled NOT_REPRODUCED when the forbidden
 * operation is refused; this file does not certify the whole SEC-2 matrix (payments, bank
 * lines, journal entries and browser functions are covered by S-8/S-38/S-39 and the odoo-gap
 * suites; SEC-2 stays open for the remaining paths).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import {
  countRows, insertUser, makeAccount, makeApiKey, makeWorkspace, mintJwt,
  readDoc, refused, request, restoreEnv, saveEnv, setTestEnv, startServer, withServer,
  type CreateApp, type Db,
} from './helpers/secHarness';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

describe('SEC-2a: cross-workspace matrix for attachments, write-offs, templates, sandbox and memory', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const wsA = `ws_sec2a_${tag}`;
  const wsB = `ws_sec2b_${tag}`;
  const ownerA = crypto.randomUUID();
  const bookkeeperA = crypto.randomUUID();
  const viewerA = crypto.randomUUID();
  const ownerB = crypto.randomUUID();
  const docA = `doc_a_${tag}`;
  const docB = `doc_b_${tag}`;
  const docAOther = `doc_a_other_${tag}`;
  const tplA = `tpl_a_${tag}`;
  const tplB = `tpl_b_${tag}`;
  const invA = `inv_a_${tag}`;
  const invA2 = `inv_a2_${tag}`;
  const invB = `inv_b_${tag}`;
  const keyId = `lf_id_${wsA}_${crypto.randomBytes(8).toString('hex')}`;
  let keyA = '';
  let tokOwnerA = '';
  let tokBookkeeperA = '';
  let tokViewerA = '';
  let tokOwnerB = '';
  let server: Server | undefined;
  let createApp: CreateApp | undefined;
  let savedEnv: Record<string, string | undefined> = {};
  let db: Db;
  const rows = () => countRows(db);
  const read = () => readDoc(db);

  before(async () => {
    savedEnv = saveEnv();
    setTestEnv('sec2a');
    const { getDb } = await import('../server/db/firestore');
    const appModule = await import('../../server');
    const { API_KEY_SCOPE_IDS } = await import('../lib/apiScopes');
    db = getDb();
    const now = new Date().toISOString();

    for (const [uid, local] of [[ownerA, 'ownerA'], [bookkeeperA, 'bkA'], [viewerA, 'viewerA'], [ownerB, 'ownerB']] as const) {
      await insertUser(db, uid, `${local}_${tag}@sec2a.test`);
    }
    await makeWorkspace(db, wsA, 'Alpha SEC2A', ownerA,
      { [ownerA]: 'owner', [bookkeeperA]: 'bookkeeper', [viewerA]: 'viewer' },
      { defaultAccountMappings: { ar: `${wsA}_ar` } });
    await makeWorkspace(db, wsB, 'Bravo SEC2A Confidential', ownerB, { [ownerB]: 'owner' });
    for (const [id, ws, code, name, type, category] of [
      [`${wsA}_cash`, wsA, '1000', 'Alpha Cash', 'Asset', 'Current Asset'],
      [`${wsA}_ar`, wsA, '1100', 'Alpha AR', 'Asset', 'Current Asset'],
      [`${wsA}_baddebt`, wsA, '5300', 'Alpha Bad Debt', 'Expense', 'Operating Expense'],
      [`${wsB}_cash`, wsB, '1000', 'Bravo Cash', 'Asset', 'Current Asset'],
      [`${wsB}_ar`, wsB, '1100', 'Bravo AR', 'Asset', 'Current Asset'],
      [`${wsB}_baddebt`, wsB, '5300', 'Bravo Bad Debt', 'Expense', 'Operating Expense'],
    ] as const) {
      await makeAccount(db, id, ws, code, name, type, category);
    }
    const invoice = (id: string, ws: string, number: string) => ({
      id, workspaceId: ws, invoiceNumber: number, customerId: `${ws}_cust`, customerName: 'Client', arAccountId: `${ws}_ar`,
      issueDate: '2026-06-15', dueDate: '2026-07-15', status: 'sent', currency: 'USD',
      subtotalCents: 100000, taxAmountCents: 0, totalAmountCents: 100000, amountCents: 100000, amountPaidCents: 0,
      lines: [{ description: 'Work', quantity: 1, unitPriceCents: 100000, amountCents: 100000 }], createdAt: now,
    });
    await db.collection('invoices').doc(invA).set(invoice(invA, wsA, 'INV-A-1'));
    await db.collection('invoices').doc(invA2).set(invoice(invA2, wsA, 'INV-A-2'));
    await db.collection('invoices').doc(invB).set(invoice(invB, wsB, 'INV-B-1'));
    await db.collection('customers').doc(`cust_b_${tag}`).set({
      id: `cust_b_${tag}`, workspaceId: wsB, name: 'Bravo Client Ltd', email: 'billing@bravo.test', createdAt: now,
    });
    const file = (id: string, ws: string, uid: string, name: string) => ({
      id, workspaceId: ws, uid, name, fileUrl: 'data:image/png;base64,iVBORw0KGgo=',
      mimeType: 'image/png', sizeBytes: 12, createdAt: now, updatedAt: now,
    });
    await db.collection('documents').doc(docA).set(file(docA, wsA, ownerA, 'Alpha receipt.png'));
    await db.collection('documents').doc(docAOther).set(file(docAOther, wsA, bookkeeperA, 'Alpha bookkeeper file.png'));
    await db.collection('documents').doc(docB).set(file(docB, wsB, ownerB, 'Bravo secret contract.png'));
    await db.collection('documents').doc(tplA).set({ ...file(tplA, wsA, ownerA, 'Alpha template'), kind: 'journalTemplate', lines: [] });
    await db.collection('documents').doc(tplB).set({ ...file(tplB, wsB, ownerB, 'Bravo secret template'), kind: 'journalTemplate', lines: [] });
    await db.pool.query(
      `INSERT INTO assistant."conversationMessages" (workspace_id, user_id, seq, role, content) VALUES ($1, $2, 1, 'user', $3)`,
      [wsB, ownerB, `BRAVO-SECRET-MEMORY-${tag}`],
    );

    keyA = await makeApiKey(db, keyId, wsA, ownerA, [...API_KEY_SCOPE_IDS]);
    tokOwnerA = await mintJwt(ownerA, `ownerA_${tag}@sec2a.test`);
    tokBookkeeperA = await mintJwt(bookkeeperA, `bkA_${tag}@sec2a.test`);
    tokViewerA = await mintJwt(viewerA, `viewerA_${tag}@sec2a.test`);
    tokOwnerB = await mintJwt(ownerB, `ownerB_${tag}@sec2a.test`);

    createApp = appModule.createApp;
    ({ server } = await startServer(createApp));
  });

  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    restoreEnv(savedEnv);
  });

  it('attachments: cross-workspace delete is refused on the legacy route, the command and the API key', async () => {
    await withServer(createApp!, async fresh => {
      const call = (m: string, p: string, a?: string, b?: unknown) => request(fresh, m, p, a, b);
      assert.equal((await read()('documents', docB))?.name, 'Bravo secret contract.png');

      let res = await call('DELETE', `/api/v1/workspaces/${wsA}/attachments/${docB}`, tokOwnerA);
      assert.ok(refused(res.status), `expected refusal, got ${res.status} (${res.text.slice(0, 200)})`);
      res = await call('DELETE', `/api/v1/workspaces/${wsB}/attachments/${docB}`, tokOwnerA);
      assert.ok(refused(res.status), `expected refusal, got ${res.status}`);
      res = await call('POST', '/api/v1/commands/document.remove', tokOwnerA, { workspaceId: wsA, input: { id: docB } });
      assert.ok(refused(res.status), `expected refusal, got ${res.status} (${res.text.slice(0, 200)})`);
      res = await call('POST', '/api/v1/commands/document.remove', keyA, { workspaceId: wsA, input: { id: docA } });
      assert.ok(refused(res.status), `API key must not remove attachments, got ${res.status}`);
      res = await call('DELETE', `/api/v1/workspaces/${wsA}/attachments/${docAOther}`, tokViewerA);
      assert.equal(res.status, 403, `viewer must not remove another member's file, got ${res.status}`);

      res = await call('DELETE', `/api/v1/workspaces/${wsA}/attachments/${docA}`, tokOwnerA);
      assert.equal(res.status, 200, `owner removing own file should succeed, got ${res.status} (${res.text.slice(0, 200)})`);

      assert.equal((await read()('documents', docB))?.name, 'Bravo secret contract.png');
      assert.equal(await read()('documents', docA), undefined);
      assert.equal((await read()('documents', docAOther))?.name, 'Alpha bookkeeper file.png');
    });
  });

  it('bad-debt write-off: B invoice cannot be written off from A (legacy route and command), with zero ledger/audit/outbox change in B', async () => {
    await withServer(createApp!, async fresh => {
      const call = (m: string, p: string, a?: string, b?: unknown) => request(fresh, m, p, a, b);
      const before = { tx: await rows()('transactions', wsB), audit: await rows()('auditLogs', wsB), outbox: await rows()('outboxEvents', wsB) };
      const invBefore = await read()('invoices', invB);

      let res = await call('POST', `/api/v1/workspaces/${wsA}/invoices/${invB}/write-off`, tokOwnerA, { date: '2026-06-30', reason: 'probe' });
      assert.ok(refused(res.status), `legacy write-off must refuse, got ${res.status} (${res.text.slice(0, 200)})`);
      res = await call('POST', '/api/v1/commands/invoice.writeoff', tokOwnerA, { workspaceId: wsA, input: { invoiceId: invB, date: '2026-06-30' } });
      assert.ok(refused(res.status), `command write-off must refuse, got ${res.status} (${res.text.slice(0, 200)})`);
      res = await call('POST', '/api/v1/commands/invoice.writeoff', tokBookkeeperA, { workspaceId: wsA, input: { invoiceId: invA, date: '2026-06-30' } });
      assert.equal(res.status, 403, `bookkeeper must not write off, got ${res.status}`);

      assert.deepEqual(await read()('invoices', invB), invBefore);
      assert.equal(await rows()('transactions', wsB), before.tx);
      assert.equal(await rows()('auditLogs', wsB), before.audit);
      assert.equal(await rows()('outboxEvents', wsB), before.outbox);

      res = await call('POST', '/api/v1/commands/invoice.writeoff', tokOwnerA, { workspaceId: wsA, input: { invoiceId: invA2, date: '2026-06-30', badDebtAccountId: `${wsA}_baddebt` } });
      assert.equal(res.status, 200, `owner writing off own invoice should succeed, got ${res.status} (${res.text.slice(0, 300)})`);
      assert.equal((await read()('invoices', invA2))?.amountPaidCents, 100000);
    });
  });

  it('journal templates: B template cannot be listed or deleted from A', async () => {
    await withServer(createApp!, async fresh => {
      const call = (m: string, p: string, a?: string, b?: unknown) => request(fresh, m, p, a, b);
      let res = await call('GET', `/api/v1/workspaces/${wsA}/journal-templates`, tokOwnerA);
      assert.equal(res.status, 200);
      assert.equal(res.text.includes('Bravo secret template'), false, 'A list must not contain B template');
      res = await call('GET', `/api/v1/workspaces/${wsB}/journal-templates`, tokOwnerA);
      assert.ok(refused(res.status), `non-member list must refuse, got ${res.status}`);
      res = await call('DELETE', `/api/v1/workspaces/${wsA}/journal-templates/${tplB}`, tokOwnerA);
      assert.ok(refused(res.status), `cross-workspace delete must refuse, got ${res.status} (${res.text.slice(0, 200)})`);
      res = await call('DELETE', `/api/v1/workspaces/${wsB}/journal-templates/${tplB}`, tokOwnerA);
      assert.ok(refused(res.status), `non-member delete must refuse, got ${res.status}`);
      assert.equal((await read()('documents', tplB))?.name, 'Bravo secret template');

      res = await call('DELETE', `/api/v1/workspaces/${wsA}/journal-templates/${tplA}`, tokOwnerA);
      assert.equal(res.status, 200, `owner deleting own template should succeed, got ${res.status} (${res.text.slice(0, 200)})`);
      assert.equal(await read()('documents', tplA), undefined);
    });
  });

  it('sandbox: B draft cannot be read, accepted or rejected from A; assistant tokens are bound to their sandbox', async () => {
    await withServer(createApp!, async fresh => {
      const call = (m: string, p: string, a?: string, b?: unknown) => request(fresh, m, p, a, b);
      let res = await call('POST', `/api/v1/workspaces/${wsB}/sandboxes/`, tokOwnerB, {});
      assert.equal(res.status, 201, `B owner opening sandbox should succeed, got ${res.status} (${res.text.slice(0, 200)})`);
      const sandboxB = (res.json as { sandbox: { id: string } }).sandbox.id;
      res = await call('POST', `/api/v1/workspaces/${wsA}/sandboxes/`, tokOwnerA, {});
      assert.equal(res.status, 201, `A owner opening sandbox should succeed, got ${res.status} (${res.text.slice(0, 200)})`);
      const sandboxA = (res.json as { sandbox: { id: string } }).sandbox.id;
      const assistantA = (res.json as { assistant: { token: string } }).assistant.token;

      // Independent reads bracketing every denied operation: full sandbox rows, B audit and outbox.
      const sandboxRow = async (id: string) => (await db.pool.query('SELECT * FROM sandbox.sandboxes WHERE id = $1', [id])).rows[0];
      const sbBBefore = await sandboxRow(sandboxB);
      const sbABefore = await sandboxRow(sandboxA);
      const bAuditBefore = await rows()('auditLogs', wsB);
      const bOutboxBefore = await rows()('outboxEvents', wsB);

      res = await call('GET', `/api/v1/workspaces/${wsA}/sandboxes/${sandboxB}`, tokOwnerA);
      assert.ok(refused(res.status), `cross-workspace read must refuse, got ${res.status} (${res.text.slice(0, 200)})`);
      res = await call('GET', `/api/v1/workspaces/${wsB}/sandboxes/${sandboxB}`, tokOwnerA);
      assert.ok(refused(res.status), `non-member read must refuse, got ${res.status}`);
      res = await call('POST', `/api/v1/workspaces/${wsA}/sandboxes/${sandboxB}/accept`, tokOwnerA, { revision: 'x' });
      assert.ok(refused(res.status), `cross-workspace accept must refuse, got ${res.status} (${res.text.slice(0, 200)})`);
      res = await call('POST', `/api/v1/workspaces/${wsB}/sandboxes/${sandboxB}/accept`, tokOwnerA, { revision: 'x' });
      assert.ok(refused(res.status), `non-member accept must refuse, got ${res.status}`);
      res = await call('GET', `/api/v1/workspaces/${wsA}/sandboxes/`, keyA);
      assert.equal(res.status, 403, `API key must not list sandboxes, got ${res.status}`);
      res = await call('GET', `/api/v1/sandboxes/${sandboxB}`, assistantA);
      assert.equal(res.status, 403, `assistant token must not read another sandbox, got ${res.status}`);
      assert.equal(res.text.includes('ASSISTANT_SANDBOX_MISMATCH'), true);

      assert.deepEqual(await sandboxRow(sandboxB), sbBBefore, 'refusals must leave B sandbox row unchanged');
      assert.deepEqual(await sandboxRow(sandboxA), sbABefore, 'denials must not touch A sandbox row');
      assert.equal(await rows()('auditLogs', wsB), bAuditBefore, 'refusals must not append audit rows in B');
      assert.equal(await rows()('outboxEvents', wsB), bOutboxBefore, 'refusals must not enqueue outbox events in B');

      res = await call('GET', `/api/v1/sandboxes/${sandboxA}`, assistantA);
      assert.equal(res.status, 200, `assistant token should read its own sandbox, got ${res.status} (${res.text.slice(0, 200)})`);

      res = await call('GET', `/api/v1/workspaces/${wsB}/sandboxes/${sandboxB}`, tokOwnerB);
      assert.equal(res.status, 200, `B owner reading own sandbox should succeed, got ${res.status}`);
    });
  });

  it('AI memory: B memory cannot be read, exported or commanded from A; API keys are refused', async () => {
    await withServer(createApp!, async fresh => {
      const call = (m: string, p: string, a?: string, b?: unknown) => request(fresh, m, p, a, b);
      const settings = { enabled: true, compressAfterDays: 30, budgetTokens: 8000 as const };
      const bMessages = async () => (await db.pool.query('SELECT seq, role, content FROM assistant."conversationMessages" WHERE workspace_id = $1 ORDER BY seq', [wsB])).rows;
      const bSettings = async () => (await db.pool.query('SELECT * FROM assistant."memorySettings" WHERE workspace_id = $1 AND user_id = $2', [wsB, ownerB])).rows;
      const messagesBefore = await bMessages();
      assert.ok(messagesBefore.length >= 1, 'B fixture should hold at least one memory message');
      const settingsBefore = await bSettings();
      const bMessagesBefore = messagesBefore.length;

      let res = await call('GET', `/api/v1/workspaces/${wsB}/sandboxes/memory/export`, tokOwnerA);
      assert.ok(refused(res.status), `cross-workspace export must refuse, got ${res.status}`);
      assert.equal(res.text.includes(`BRAVO-SECRET-MEMORY-${tag}`), false, 'B memory must not leak');
      res = await call('GET', `/api/v1/workspaces/${wsB}/sandboxes/memory`, tokOwnerA);
      assert.ok(refused(res.status), `cross-workspace memory read must refuse, got ${res.status}`);
      res = await call('GET', `/api/v1/workspaces/${wsA}/sandboxes/memory`, keyA);
      assert.equal(res.status, 403, `API key must not read memory, got ${res.status}`);
      res = await call('POST', '/api/v1/commands/assistant.setmemory', tokOwnerA, { workspaceId: wsB, input: settings });
      assert.ok(refused(res.status), `A must not write memory settings into B via command envelope, got ${res.status} (${res.text.slice(0, 200)})`);
      res = await call('POST', '/api/v1/commands/assistant.setmemory', keyA, { workspaceId: wsA, input: settings });
      assert.equal(res.status, 403, `API key must not set memory via command, got ${res.status}`);
      res = await call('POST', '/api/v1/commands/assistant.forgetmemory', tokOwnerB, { workspaceId: wsA, input: {} });
      assert.ok(refused(res.status), `B must not clear A memory via command envelope, got ${res.status}`);

      res = await call('POST', '/api/v1/commands/assistant.setmemory', tokOwnerA, { workspaceId: wsA, input: settings });
      assert.equal(res.status, 200, `owner setting own memory should succeed, got ${res.status} (${res.text.slice(0, 200)})`);
      const saved = (await db.pool.query('SELECT enabled, compress_after_days, budget_tokens FROM assistant."memorySettings" WHERE workspace_id = $1 AND user_id = $2', [wsA, ownerA])).rows[0];
      assert.deepEqual(saved, { enabled: true, compress_after_days: 30, budget_tokens: 8000 });
      res = await call('GET', `/api/v1/workspaces/${wsA}/sandboxes/memory/export`, tokOwnerA);
      assert.equal(res.status, 200, `owner exporting own memory should succeed, got ${res.status} (${res.text.slice(0, 200)})`);

      assert.deepEqual(await bMessages(), messagesBefore, 'refusals must not change B message rows or contents');
      assert.deepEqual(await bSettings(), settingsBefore, 'refusals must not change B memory settings');

      res = await call('POST', '/api/v1/commands/assistant.forgetmemory', tokOwnerB, { workspaceId: wsB, input: {} });
      assert.equal(res.status, 200, `B owner clearing own memory should succeed, got ${res.status} (${res.text.slice(0, 200)})`);
      assert.deepEqual((res.json as { data?: { deleted?: number } }).data?.deleted, bMessagesBefore);
      assert.equal((await db.pool.query('SELECT count(*)::int AS c FROM assistant."conversationMessages" WHERE workspace_id = $1', [wsB])).rows[0].c, 0);
    });
  });

  it('RLS: direct SQL as the browser role sees no B documents and cannot insert into B', async () => {
    const client = await db.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE authenticated');
      await client.query(
        `SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true)`,
        [ownerA, JSON.stringify({ sub: ownerA, role: 'authenticated', email: `ownerA_${tag}@sec2a.test` })],
      );
      const sel = await client.query('SELECT count(*)::int AS c FROM public.documents WHERE workspace_id = $1', [wsB]);
      assert.equal(sel.rows[0].c, 0, 'RLS leaked Tenant B documents');
      const own = await client.query('SELECT count(*)::int AS c FROM public.documents WHERE workspace_id = $1', [wsA]);
      assert.ok(own.rows[0].c >= 1, 'A should see its own documents');
      await client.query('SAVEPOINT sec2a_insert');
      await assert.rejects(
        client.query(
          `INSERT INTO public.documents (id, data) VALUES ($1, $2::jsonb)`,
          [`sec2a_forged_${tag}`, JSON.stringify({ id: `sec2a_forged_${tag}`, workspaceId: wsB, name: 'Intruder' })],
        ),
        (err: { code?: string }) => err.code === '42501',
      );
      await client.query('ROLLBACK TO SAVEPOINT sec2a_insert');
      await client.query('ROLLBACK');
    } finally {
      try { await client.query('ROLLBACK'); } finally { client.release(); }
    }
  });
});
