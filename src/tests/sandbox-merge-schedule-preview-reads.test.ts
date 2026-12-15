import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test, type TestContext } from 'node:test';
import { Firestore } from '../server/db/firestore';
import { quoteIdent } from '../server/db/pg/sql';

const url = process.env.LF_TEST_DATABASE_URL;
const tables = ['chartAccounts', 'customers', 'invoices', 'bills', 'payments', 'transactions', 'documents', 'notifications'];

/**
 * FLO-15: the two read-only previews that are exposed as assistant read tools (not admitted as draft
 * steps) — account.mergepreview and reportschedule.preview. These tests pin: the tool answers from the
 * sandbox handle, the account-merge preview changes nothing in the live books, the merge preview refuses
 * a non-owner/accountant (the service's CLOSE_ROLES check), invalid input is refused at the door, and the
 * schedule preview returns only the bounded period/subject/attachments (no rendered body, nothing sent).
 */
describe('FLO-15 merge/schedule preview read tools (PostgreSQL)', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore;
  let base = '';
  let server: ReturnType<import('express').Express['listen']>;

  before(async () => {
    process.env.SESSION_SECRET ||= 'test-session-secret-for-assistant-tokens-0002';
    live = new Firestore({ connectionString: url, max: 4 });
    const express = (await import('express')).default;
    const { createSandboxAssistantRouter, createSandboxPersonRouter } = await import('../server/routes/sandboxRoutes');
    const app = express();
    app.use(express.json());
    app.use('/api/v1/workspaces/:workspaceId/sandboxes', (req, _res, next) => {
      const uid = req.header('x-test-uid');
      if (uid) Object.assign(req, { user: { uid, email: `${uid}@example.test`, aal: 'aal2' } });
      next();
    }, createSandboxPersonRouter(live));
    app.use('/api/v1/sandboxes', createSandboxAssistantRouter(live));
    app.use((_req, res) => res.status(404).json({ status: 'error', code: 'NOT_FOUND' }));
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await live.terminate();
  });

  async function call(method: string, path: string, auth: { uid?: string; token?: string }, body?: unknown) {
    const headers: Record<string, string> = {};
    if (auth.uid) headers['x-test-uid'] = auth.uid;
    if (auth.token) headers.authorization = `Bearer ${auth.token}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json: Record<string, unknown>;
    try { json = JSON.parse(text); } catch { json = { raw: text }; }
    return { status: res.status, json };
  }

  async function setup(t: TestContext, opts: { withBookkeeper?: boolean } = {}) {
    const workspaceId = `flo15-preview-${randomUUID()}`;
    const id = (name: string) => `${workspaceId}-${name}`;
    const owner = id('owner');
    const bookkeeper = opts.withBookkeeper ? id('bookkeeper') : owner;
    t.after(async () => {
      await live.pool.query('delete from sandbox.sandboxes where workspace_id = $1', [workspaceId]);
      for (const table of tables) await live.pool.query(`delete from public.${quoteIdent(table)} where workspace_id = $1`, [workspaceId]);
      await live.doc(`users/${bookkeeper}`).delete().catch(() => undefined);
      await live.doc(`workspaces/${workspaceId}`).delete();
    });
    await live.doc(`workspaces/${workspaceId}`).create({
      uid: owner, name: 'Preview test', members: [owner, ...(opts.withBookkeeper ? [bookkeeper] : [])],
      roles: opts.withBookkeeper ? { [bookkeeper]: 'bookkeeper' } : {},
      currency: 'USD', timezone: 'UTC', fiscalYearStartMonth: 1,
    });
    if (opts.withBookkeeper) await live.doc(`users/${bookkeeper}`).create({ uid: bookkeeper, email: 'bookkeeper@example.test' });
    // Two same-kind chart accounts so the merge is valid (the service refuses differing kind/currency).
    for (const [key, name] of [['from', 'Old account'], ['into', 'Kept account']] as const) {
      await live.doc(`chartAccounts/${id(key)}`).create({ id: id(key), workspaceId, name, type: 'asset', category: 'Cash' });
    }
    // A transaction that names the `from` account, so the preview counts it as a row the merge would move.
    await live.doc(`transactions/${id('tx')}`).create({
      workspaceId, date: '2026-03-01', status: 'completed',
      lines: [{ accountId: id('from'), amountCents: 1000 }, { accountId: id('into'), amountCents: -1000 }],
    });
    // The bookkeeper has write access (so it can open a sandbox) but is not in CLOSE_ROLES, so the
    // merge preview refuses it — exercising the full dispatch + refusal path.
    const opened = await call('POST', `/api/v1/workspaces/${workspaceId}/sandboxes`, { uid: opts.withBookkeeper ? bookkeeper : owner });
    assert.equal(opened.status, 201, JSON.stringify(opened.json));
    const sandbox = opened.json.sandbox as { id: string; revision: string };
    const token = (opened.json.assistant as { token: string }).token;
    const tool = (name: string, input: unknown) => call('POST', `/api/v1/sandboxes/${sandbox.id}/tools/${name}`, { token }, input);
    const listTools = () => call('GET', `/api/v1/sandboxes/${sandbox.id}/tools`, { token });
    const fingerprint = async () => Promise.all(tables.map(async table => (await live.pool.query(
      `select count(*)::int as n, sandbox.content_version(jsonb_agg(data order by id)) as version
       from public.${quoteIdent(table)} where workspace_id = $1`, [workspaceId])).rows[0]));
    return { workspaceId, id, owner, bookkeeper, sandbox, tool, listTools, fingerprint };
  }

  test('account_mergepreview answers from the sandbox and changes nothing in the live books', { timeout: 30_000 }, async t => {
    const f = await setup(t);
    const before = await f.fingerprint();
    const res = await f.tool('account_mergepreview', { fromId: f.id('from'), intoId: f.id('into') });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const preview = res.json as { from: string; into: string; changes: Record<string, number>; total: number };
    assert.equal(preview.from, 'Old account');
    assert.equal(preview.into, 'Kept account');
    assert.ok((preview.changes.transactions ?? 0) >= 1, `transactions should be counted: ${JSON.stringify(preview)}`);
    assert.ok(preview.total >= 1, `total should count the moved rows: ${JSON.stringify(preview)}`);
    // The preview is read-only: the live books are byte-for-byte unchanged.
    assert.deepEqual(await f.fingerprint(), before, 'the merge preview must not write to the live books');
  });

  test('account_mergepreview refuses a bookkeeper (the service CLOSE_ROLES check)', { timeout: 30_000 }, async t => {
    const f = await setup(t, { withBookkeeper: true });
    const res = await f.tool('account_mergepreview', { fromId: f.id('from'), intoId: f.id('into') });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal((res.json as { code?: string }).code, 'ACCOUNT_MERGE_PREVIEW_REFUSED');
  });

  test('account_mergepreview refuses invalid input at the door', { timeout: 30_000 }, async t => {
    const f = await setup(t);
    const res = await f.tool('account_mergepreview', { fromId: f.id('from') });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal((res.json as { code?: string }).code, 'INVALID_INPUT');
  });

  test('reportschedule_preview returns the bounded period, subject and attachments (nothing sent)', { timeout: 30_000 }, async t => {
    const f = await setup(t);
    const before = await f.fingerprint();
    const res = await f.tool('reportschedule_preview', { report: 'profit-and-loss', frequency: 'monthly' });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const preview = res.json as { period: unknown; subject: string; attachments: string[] };
    assert.ok(preview.period && typeof preview.period === 'object', `period is returned: ${JSON.stringify(preview)}`);
    assert.equal(typeof preview.subject, 'string');
    assert.ok(Array.isArray(preview.attachments));
    // No rendered email body is returned, and nothing is written to the books.
    assert.equal(Object.prototype.hasOwnProperty.call(res.json, 'html'), false, 'the rendered body is not exposed');
    assert.deepEqual(await f.fingerprint(), before, 'the schedule preview must not write to the books');
  });

  test('reportschedule_preview refuses an invalid report at the door', { timeout: 30_000 }, async t => {
    const f = await setup(t);
    const res = await f.tool('reportschedule_preview', { report: 'not-a-report', frequency: 'monthly' });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal((res.json as { code?: string }).code, 'INVALID_INPUT');
  });

  test('both read tools are advertised in the assistant tool list', { timeout: 30_000 }, async t => {
    const f = await setup(t);
    const res = await f.listTools();
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const tools = (res.json.tools as Array<{ functionDeclarations?: Array<{ name: string }> }>)[0]?.functionDeclarations ?? [];
    const names = tools.map(tool => tool.name);
    assert.ok(names.includes('account_mergepreview'), `account_mergepreview is offered: ${names.join(', ')}`);
    assert.ok(names.includes('reportschedule_preview'), `reportschedule_preview is offered: ${names.join(', ')}`);
  });
});
