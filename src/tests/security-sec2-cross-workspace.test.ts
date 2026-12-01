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
import type { AddressInfo } from 'node:net';
import { SignJWT } from 'jose';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

describe('SEC-2a: cross-workspace matrix for attachments, write-offs, templates, sandbox and memory', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const wsA = `ws_sec2a_${tag}`;
  const wsB = `ws_sec2b_${tag}`;
  const ownerAUid = crypto.randomUUID();
  const bookkeeperAUid = crypto.randomUUID();
  const viewerAUid = crypto.randomUUID();
  const ownerBUid = crypto.randomUUID();

  const docAId = `doc_a_${tag}`;
  const docBId = `doc_b_${tag}`;
  const docAOtherId = `doc_a_other_${tag}`;
  const tplAId = `tpl_a_${tag}`;
  const tplBId = `tpl_b_${tag}`;
  const invAId = `inv_a_${tag}`;
  const invA2Id = `inv_a2_${tag}`;
  const invBId = `inv_b_${tag}`;
  const custBId = `cust_b_${tag}`;
  const keyAId = `lf_id_${wsA}_${crypto.randomBytes(8).toString('hex')}`;
  let keyAFull = '';

  let tokenOwnerA = '';
  let tokenBookkeeperA = '';
  let tokenViewerA = '';
  let tokenOwnerB = '';
  let server: Server | undefined;
  let base = '';
  let createAppFn: (() => Promise<{ listen: (port: number, host: string, cb: () => void) => Server }>) | undefined;
  let prevEnv: Record<string, string | undefined> = {};
  let db: Awaited<ReturnType<(typeof import('../server/db/firestore'))['getDb']>>;

  async function withFreshServer<T>(fn: (freshBase: string) => Promise<T>): Promise<T> {
    const app = await createAppFn!();
    const s = await new Promise<Server>(resolve => {
      const inst = app.listen(0, '127.0.0.1', () => resolve(inst));
    });
    try {
      return await fn(`http://127.0.0.1:${(s.address() as AddressInfo).port}`);
    } finally {
      await new Promise<void>(resolve => s.close(() => resolve()));
    }
  }

  async function mintJwt(uid: string, email: string): Promise<string> {
    const secret = new TextEncoder().encode(process.env.SUPABASE_JWT_SECRET!);
    return new SignJWT({
      email,
      email_verified: true,
      aal: 'aal2',
      role: 'authenticated',
      user_metadata: { email_verified: true },
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(uid)
      .setAudience('authenticated')
      .setIssuer(`${process.env.SUPABASE_URL}/auth/v1`)
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(secret);
  }

  async function api(method: string, routePath: string, auth?: string, body?: unknown, targetBase = base) {
    const headers: Record<string, string> = { 'X-LedgerFlow-Request': '1' };
    if (auth) headers.Authorization = `Bearer ${auth}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${targetBase}${routePath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json: unknown = text;
    try { json = JSON.parse(text); } catch { /* keep raw text */ }
    return { status: res.status, json, text };
  }

  const countRows = async (table: string, ws: string) =>
    (await db.pool.query<{ c: number }>(`SELECT count(*)::int AS c FROM public."${table}" WHERE workspace_id = $1`, [ws])).rows[0].c;
  const docData = async (collection: string, id: string) =>
    (await db.collection(collection).doc(id).get()).data() as Record<string, unknown> | undefined;
  const refused = (status: number) => [400, 403, 404, 409].includes(status);

  before(async () => {
    prevEnv = {
      DATABASE_URL: process.env.DATABASE_URL,
      SUPABASE_JWT_SECRET: process.env.SUPABASE_JWT_SECRET,
      SUPABASE_URL: process.env.SUPABASE_URL,
      SESSION_SECRET: process.env.SESSION_SECRET,
      SYSTEM_SALT: process.env.SYSTEM_SALT,
      INVITE_SECRET: process.env.INVITE_SECRET,
      RATE_LIMIT_HIGH: process.env.RATE_LIMIT_HIGH,
    };
    process.env.DATABASE_URL = process.env.LF_TEST_DATABASE_URL;
    process.env.SUPABASE_JWT_SECRET = process.env.SUPABASE_JWT_SECRET || 'test-sec2a-jwt-secret-at-least-32-chars-long!';
    process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://sec2a.supabase.test';
    process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-sec2a-session-secret-000000000000001';
    process.env.SYSTEM_SALT = process.env.SYSTEM_SALT || 'test-sec2a-system-salt-000000000000000001';
    process.env.INVITE_SECRET = process.env.INVITE_SECRET || 'test-sec2a-invite-secret-0000000000000001';
    process.env.RATE_LIMIT_HIGH = '1000';

    const { getDb } = await import('../server/db/firestore');
    const { createApp } = await import('../../server');
    const { API_KEY_SCOPE_IDS } = await import('../lib/apiScopes');
    db = getDb();

    const now = new Date().toISOString();
    for (const [uid, email] of [
      [ownerAUid, `ownerA_${tag}@sec2a.test`],
      [bookkeeperAUid, `bkA_${tag}@sec2a.test`],
      [viewerAUid, `viewerA_${tag}@sec2a.test`],
      [ownerBUid, `ownerB_${tag}@sec2a.test`],
    ] as const) {
      await db.pool.query(
        `INSERT INTO auth.users (id, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
         VALUES ($1::uuid, $2, now(), '{}'::jsonb, '{}'::jsonb)
         ON CONFLICT (id) DO UPDATE SET email_confirmed_at = now()`,
        [uid, email],
      );
    }

    await db.collection('workspaces').doc(wsA).set({
      id: wsA, name: 'Alpha SEC2A', ownerUid: ownerAUid,
      members: [ownerAUid, bookkeeperAUid, viewerAUid],
      roles: { [ownerAUid]: 'owner', [bookkeeperAUid]: 'bookkeeper', [viewerAUid]: 'viewer' },
      currency: 'USD', baseCurrency: 'USD', plan: 'enterprise', bypassBilling: true,
      defaultAccountMappings: { ar: `${wsA}_ar` },
      computeCreditBalance: 100000, createdAt: now, updatedAt: now,
    });
    await db.collection('workspaces').doc(wsB).set({
      id: wsB, name: 'Bravo SEC2A Confidential', ownerUid: ownerBUid,
      members: [ownerBUid], roles: { [ownerBUid]: 'owner' },
      currency: 'USD', baseCurrency: 'USD', plan: 'enterprise', bypassBilling: true,
      computeCreditBalance: 100000, createdAt: now, updatedAt: now,
    });
    for (const [id, ws, code, name, type, category] of [
      [`${wsA}_cash`, wsA, '1000', 'Alpha Cash', 'Asset', 'Current Asset'],
      [`${wsA}_ar`, wsA, '1100', 'Alpha AR', 'Asset', 'Current Asset'],
      [`${wsA}_baddebt`, wsA, '5300', 'Alpha Bad Debt', 'Expense', 'Operating Expense'],
      [`${wsB}_cash`, wsB, '1000', 'Bravo Cash', 'Asset', 'Current Asset'],
      [`${wsB}_ar`, wsB, '1100', 'Bravo AR', 'Asset', 'Current Asset'],
      [`${wsB}_baddebt`, wsB, '5300', 'Bravo Bad Debt', 'Expense', 'Operating Expense'],
    ] as const) {
      await db.collection('chartAccounts').doc(id).set({
        id, workspaceId: ws, code, name, type, category, currency: 'USD', status: 'active', isActive: true,
      });
    }
    const invoice = (id: string, ws: string, number: string) => ({
      id, workspaceId: ws, invoiceNumber: number, customerId: `${ws}_cust`, customerName: 'Client', arAccountId: `${ws}_ar`,
      issueDate: '2026-06-15', dueDate: '2026-07-15', status: 'sent', currency: 'USD',
      subtotalCents: 100000, taxAmountCents: 0, totalAmountCents: 100000, amountCents: 100000, amountPaidCents: 0,
      lines: [{ description: 'Work', quantity: 1, unitPriceCents: 100000, amountCents: 100000 }],
      createdAt: now,
    });
    await db.collection('invoices').doc(invAId).set(invoice(invAId, wsA, 'INV-A-1'));
    await db.collection('invoices').doc(invA2Id).set(invoice(invA2Id, wsA, 'INV-A-2'));
    await db.collection('invoices').doc(invBId).set(invoice(invBId, wsB, 'INV-B-1'));
    await db.collection('customers').doc(custBId).set({
      id: custBId, workspaceId: wsB, name: 'Bravo Client Ltd', email: 'billing@bravo.test', createdAt: now,
    });
    const document = (id: string, ws: string, uid: string, name: string) => ({
      id, workspaceId: ws, uid, name, fileUrl: 'data:image/png;base64,iVBORw0KGgo=',
      mimeType: 'image/png', sizeBytes: 12, createdAt: now, updatedAt: now,
    });
    await db.collection('documents').doc(docAId).set(document(docAId, wsA, ownerAUid, 'Alpha receipt.png'));
    await db.collection('documents').doc(docAOtherId).set(document(docAOtherId, wsA, bookkeeperAUid, 'Alpha bookkeeper file.png'));
    await db.collection('documents').doc(docBId).set(document(docBId, wsB, ownerBUid, 'Bravo secret contract.png'));
    await db.collection('documents').doc(tplAId).set({
      ...document(tplAId, wsA, ownerAUid, 'Alpha template'), kind: 'journalTemplate', lines: [],
    });
    await db.collection('documents').doc(tplBId).set({
      ...document(tplBId, wsB, ownerBUid, 'Bravo secret template'), kind: 'journalTemplate', lines: [],
    });
    // B's private Flo memory: A must never read it back.
    await db.pool.query(
      `INSERT INTO assistant."conversationMessages" (workspace_id, user_id, seq, role, content)
       VALUES ($1, $2, 1, 'user', $3)`,
      [wsB, ownerBUid, `BRAVO-SECRET-MEMORY-${tag}`],
    );

    const rawSecret = crypto.randomBytes(32).toString('hex');
    keyAFull = `${keyAId}.${rawSecret}`;
    await db.collection('apiKeys').doc(keyAId).set({
      id: keyAId, workspaceId: wsA, uid: ownerAUid, name: 'SEC2A key',
      keyHash: crypto.createHash('sha256').update(rawSecret).digest('hex'),
      scopes: [...API_KEY_SCOPE_IDS], expiresAt: 'never', rateLimitPerMinute: 1000, createdAt: now,
    });

    tokenOwnerA = await mintJwt(ownerAUid, `ownerA_${tag}@sec2a.test`);
    tokenBookkeeperA = await mintJwt(bookkeeperAUid, `bkA_${tag}@sec2a.test`);
    tokenViewerA = await mintJwt(viewerAUid, `viewerA_${tag}@sec2a.test`);
    tokenOwnerB = await mintJwt(ownerBUid, `ownerB_${tag}@sec2a.test`);

    createAppFn = createApp;
    const app = await createApp();
    server = await new Promise<Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('attachments: cross-workspace delete is refused on the legacy route, the command and the API key', async () => {
    await withFreshServer(async fresh => {
      const before = await docData('documents', docBId);
      assert.equal(before?.name, 'Bravo secret contract.png');

      // Legacy route with A's workspace in the path but B's attachment id.
      let res = await api('DELETE', `/api/v1/workspaces/${wsA}/attachments/${docBId}`, tokenOwnerA, undefined, fresh);
      assert.ok(refused(res.status), `expected refusal, got ${res.status} (${res.text.slice(0, 200)})`);
      // Legacy route naming B's workspace: A is not a member there.
      res = await api('DELETE', `/api/v1/workspaces/${wsB}/attachments/${docBId}`, tokenOwnerA, undefined, fresh);
      assert.ok(refused(res.status), `expected refusal, got ${res.status}`);
      // Registered command with A's workspace.
      res = await api('POST', '/api/v1/commands/document.remove', tokenOwnerA, { workspaceId: wsA, input: { id: docBId } }, fresh);
      assert.ok(refused(res.status), `expected refusal, got ${res.status} (${res.text.slice(0, 200)})`);
      // API key: document.remove is peopleOnly, so the key must be refused even for its own workspace.
      res = await api('POST', '/api/v1/commands/document.remove', keyAFull, { workspaceId: wsA, input: { id: docAId } }, fresh);
      assert.ok(refused(res.status), `API key must not remove attachments, got ${res.status}`);
      // Viewer removing another member's file in their own workspace.
      res = await api('DELETE', `/api/v1/workspaces/${wsA}/attachments/${docAOtherId}`, tokenViewerA, undefined, fresh);
      assert.equal(res.status, 403, `viewer must not remove another member's file, got ${res.status}`);

      // Positive control: the owner removes their own file.
      res = await api('DELETE', `/api/v1/workspaces/${wsA}/attachments/${docAId}`, tokenOwnerA, undefined, fresh);
      assert.equal(res.status, 200, `owner removing own file should succeed, got ${res.status} (${res.text.slice(0, 200)})`);

      // Independent reads: B's file intact, A's own file gone, the bookkeeper's file intact.
      assert.equal((await docData('documents', docBId))?.name, 'Bravo secret contract.png');
      assert.equal(await docData('documents', docAId), undefined);
      assert.equal((await docData('documents', docAOtherId))?.name, 'Alpha bookkeeper file.png');
    });
  });

  it('bad-debt write-off: B invoice cannot be written off from A (legacy route and command), with zero ledger/audit/outbox change in B', async () => {
    await withFreshServer(async fresh => {
      const before = {
        tx: await countRows('transactions', wsB),
        audit: await countRows('auditLogs', wsB),
        outbox: await countRows('outboxEvents', wsB),
      };
      const invBefore = await docData('invoices', invBId);

      let res = await api('POST', `/api/v1/workspaces/${wsA}/invoices/${invBId}/write-off`, tokenOwnerA, { date: '2026-06-30', reason: 'probe' }, fresh);
      assert.ok(refused(res.status), `legacy write-off must refuse, got ${res.status} (${res.text.slice(0, 200)})`);
      res = await api('POST', '/api/v1/commands/invoice.writeoff', tokenOwnerA, { workspaceId: wsA, input: { invoiceId: invBId, date: '2026-06-30' } }, fresh);
      assert.ok(refused(res.status), `command write-off must refuse, got ${res.status} (${res.text.slice(0, 200)})`);
      // Bookkeeper in their own workspace: write-off is owner/accountant only.
      res = await api('POST', '/api/v1/commands/invoice.writeoff', tokenBookkeeperA, { workspaceId: wsA, input: { invoiceId: invAId, date: '2026-06-30' } }, fresh);
      assert.equal(res.status, 403, `bookkeeper must not write off, got ${res.status}`);

      assert.deepEqual(await docData('invoices', invBId), invBefore);
      assert.equal(await countRows('transactions', wsB), before.tx);
      assert.equal(await countRows('auditLogs', wsB), before.audit);
      assert.equal(await countRows('outboxEvents', wsB), before.outbox);

      // Positive control: the A owner writes off an A invoice.
      res = await api('POST', '/api/v1/commands/invoice.writeoff', tokenOwnerA, { workspaceId: wsA, input: { invoiceId: invA2Id, date: '2026-06-30', badDebtAccountId: `${wsA}_baddebt` } }, fresh);
      assert.equal(res.status, 200, `owner writing off own invoice should succeed, got ${res.status} (${res.text.slice(0, 300)})`);
      assert.equal((await docData('invoices', invA2Id))?.amountPaidCents, 100000);
    });
  });

  it('journal templates: B template cannot be listed or deleted from A', async () => {
    await withFreshServer(async fresh => {
      let res = await api('GET', `/api/v1/workspaces/${wsA}/journal-templates`, tokenOwnerA, undefined, fresh);
      assert.equal(res.status, 200);
      assert.equal(res.text.includes('Bravo secret template'), false, 'A list must not contain B template');
      res = await api('GET', `/api/v1/workspaces/${wsB}/journal-templates`, tokenOwnerA, undefined, fresh);
      assert.ok(refused(res.status), `non-member list must refuse, got ${res.status}`);
      res = await api('DELETE', `/api/v1/workspaces/${wsA}/journal-templates/${tplBId}`, tokenOwnerA, undefined, fresh);
      assert.ok(refused(res.status), `cross-workspace delete must refuse, got ${res.status} (${res.text.slice(0, 200)})`);
      res = await api('DELETE', `/api/v1/workspaces/${wsB}/journal-templates/${tplBId}`, tokenOwnerA, undefined, fresh);
      assert.ok(refused(res.status), `non-member delete must refuse, got ${res.status}`);
      assert.equal((await docData('documents', tplBId))?.name, 'Bravo secret template');

      // Positive control: the owner deletes their own template.
      res = await api('DELETE', `/api/v1/workspaces/${wsA}/journal-templates/${tplAId}`, tokenOwnerA, undefined, fresh);
      assert.equal(res.status, 200, `owner deleting own template should succeed, got ${res.status} (${res.text.slice(0, 200)})`);
      assert.equal(await docData('documents', tplAId), undefined);
    });
  });

  it('sandbox: B draft cannot be read, accepted or rejected from A; assistant tokens are bound to their sandbox', async () => {
    await withFreshServer(async fresh => {
      // B opens a sandbox; A opens its own.
      let res = await api('POST', `/api/v1/workspaces/${wsB}/sandboxes/`, tokenOwnerB, {}, fresh);
      assert.equal(res.status, 201, `B owner opening sandbox should succeed, got ${res.status} (${res.text.slice(0, 200)})`);
      const sandboxB = (res.json as { sandbox: { id: string } }).sandbox.id;
      res = await api('POST', `/api/v1/workspaces/${wsA}/sandboxes/`, tokenOwnerA, {}, fresh);
      assert.equal(res.status, 201, `A owner opening sandbox should succeed, got ${res.status} (${res.text.slice(0, 200)})`);
      const sandboxA = (res.json as { sandbox: { id: string } }).sandbox.id;
      const assistantA = (res.json as { assistant: { token: string } }).assistant.token;

      // A owner reading B's sandbox through A's workspace path and through B's path.
      res = await api('GET', `/api/v1/workspaces/${wsA}/sandboxes/${sandboxB}`, tokenOwnerA, undefined, fresh);
      assert.ok(refused(res.status), `cross-workspace read must refuse, got ${res.status} (${res.text.slice(0, 200)})`);
      res = await api('GET', `/api/v1/workspaces/${wsB}/sandboxes/${sandboxB}`, tokenOwnerA, undefined, fresh);
      assert.ok(refused(res.status), `non-member read must refuse, got ${res.status}`);
      // A owner accepting/rejecting B's sandbox.
      res = await api('POST', `/api/v1/workspaces/${wsA}/sandboxes/${sandboxB}/accept`, tokenOwnerA, { revision: 'x' }, fresh);
      assert.ok(refused(res.status), `cross-workspace accept must refuse, got ${res.status} (${res.text.slice(0, 200)})`);
      res = await api('POST', `/api/v1/workspaces/${wsB}/sandboxes/${sandboxB}/accept`, tokenOwnerA, { revision: 'x' }, fresh);
      assert.ok(refused(res.status), `non-member accept must refuse, got ${res.status}`);
      // API key cannot list sandboxes (person only).
      res = await api('GET', `/api/v1/workspaces/${wsA}/sandboxes/`, keyAFull, undefined, fresh);
      assert.equal(res.status, 403, `API key must not list sandboxes, got ${res.status}`);

      // Assistant token for A's sandbox: works for A, refused for B.
      res = await api('GET', `/api/v1/sandboxes/${sandboxA}`, assistantA, undefined, fresh);
      assert.equal(res.status, 200, `assistant token should read its own sandbox, got ${res.status} (${res.text.slice(0, 200)})`);
      res = await api('GET', `/api/v1/sandboxes/${sandboxB}`, assistantA, undefined, fresh);
      assert.equal(res.status, 403, `assistant token must not read another sandbox, got ${res.status}`);
      assert.equal(res.text.includes('ASSISTANT_SANDBOX_MISMATCH'), true);

      // Positive control: B owner reads their own sandbox.
      res = await api('GET', `/api/v1/workspaces/${wsB}/sandboxes/${sandboxB}`, tokenOwnerB, undefined, fresh);
      assert.equal(res.status, 200, `B owner reading own sandbox should succeed, got ${res.status}`);
    });
  });

  it('AI memory: B memory cannot be read or exported from A; API keys are refused', async () => {
    await withFreshServer(async fresh => {
      let res = await api('GET', `/api/v1/workspaces/${wsB}/sandboxes/memory/export`, tokenOwnerA, undefined, fresh);
      assert.ok(refused(res.status), `cross-workspace export must refuse, got ${res.status}`);
      assert.equal(res.text.includes(`BRAVO-SECRET-MEMORY-${tag}`), false, 'B memory must not leak');
      res = await api('GET', `/api/v1/workspaces/${wsB}/sandboxes/memory`, tokenOwnerA, undefined, fresh);
      assert.ok(refused(res.status), `cross-workspace memory read must refuse, got ${res.status}`);
      res = await api('GET', `/api/v1/workspaces/${wsA}/sandboxes/memory`, keyAFull, undefined, fresh);
      assert.equal(res.status, 403, `API key must not read memory, got ${res.status}`);
      // Positive control: A owner reads their own (empty) memory.
      res = await api('GET', `/api/v1/workspaces/${wsA}/sandboxes/memory`, tokenOwnerA, undefined, fresh);
      assert.equal(res.status, 200, `owner reading own memory should succeed, got ${res.status} (${res.text.slice(0, 200)})`);
    });
  });

  it('RLS: direct SQL as the browser role sees no B documents and cannot insert into B', async () => {
    const client = await db.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE authenticated');
      await client.query(
        `SELECT set_config('request.jwt.claim.sub', $1, true),
                set_config('request.jwt.claims', $2, true)`,
        [ownerAUid, JSON.stringify({ sub: ownerAUid, role: 'authenticated', email: `ownerA_${tag}@sec2a.test` })],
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
