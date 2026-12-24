/**
 * SEC-2j: the wrong-object and cross-workspace matrix for the doors added after SEC-2i (background runs, connected
 * outside apps, frozen approvals, saved assistant answers). Two sets of books, B being the target. Every refused call
 * is a valid request with B's real ids, B's rows are compared in full before and after, and B's owner does the same
 * things successfully, so a refusal is never just a broken request.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import {
  insertUser, makeAccount, makeWorkspace, mintJwt, request, restoreEnv, saveEnv, setTestEnv, startServer,
  type ApiResult, type Db,
} from './helpers/secHarness';
import { holdBackgroundJobs, type BackgroundJobLock } from './helpers/backgroundJobLock';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);
const PRIVATE_TABLES = ['agentRuns', 'backgroundJobs', 'agentGrants', 'agentClients', 'agentEvidence', 'reviewManifests', 'publicLinkCodes'];
const WATCHED = ['agentRuns', 'backgroundJobs', 'agentGrants', 'agentEvidence', 'reviewManifests', 'documents', 'bills', 'auditLogs'];

describe('SEC-2j: newer doors between two sets of books', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const a = `ws_sec2j_a_${tag}`;
  const b = `ws_sec2j_b_${tag}`;
  const [ownerA, ownerB, mixed] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  const token: Record<'ownerA' | 'ownerB' | 'mixed', string> = { ownerA: '', ownerB: '', mixed: '' };
  const turnId = crypto.randomUUID();
  const fileB = `file_b_${tag}`;
  let db: Db;
  let jobs: BackgroundJobLock;
  let base = '';
  let server: Server | undefined;
  let savedEnv: Record<string, string | undefined> = {};
  let runB = '';
  let grantB = '';
  let evidenceB = '';
  let appA = '';
  let sandboxA = '';
  let sandboxB = '';
  let manifestB = '';
  let groupB = '';

  const path = (ws: string, rest: string) => `/api/v1/workspaces/${ws}/${rest}`;
  const call = (who: keyof typeof token, method: string, url: string, body?: unknown) => request(base, method, url, token[who], body);

  async function app(url: string, bearer: string | undefined, body?: unknown, key?: string): Promise<ApiResult> {
    const res = await fetch(`${base}/api/v1/agent/v1${url}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}), 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, text, json: JSON.parse(text) as unknown };
  }

  /** The owner of `ws` connects an app; returns the grant, its one-time code and its access token. */
  async function connect(who: 'ownerA' | 'ownerB', ws: string) {
    const verifier = crypto.randomBytes(32).toString('base64url');
    const consent = await call(who, 'POST', path(ws, 'connected-apps'), {
      clientId: 'sample-app', clientName: 'Sample app', clientVersion: '1.0.0', purpose: 'Send documents', fields: ['totals'], sources: ['partner-upload'],
      expiresInDays: 30, operations: ['capabilities.read', 'reports.read', 'evidence.submit', 'bills.propose', 'status.read'],
      codeChallenge: crypto.createHash('sha256').update(verifier).digest('base64url'), codeChallengeMethod: 'S256',
    });
    assert.equal(consent.status, 201, consent.text);
    const { grant, authorizationCode: code } = consent.json as { grant: { id: string }; authorizationCode: string };
    const tokens = await app('/oauth/token', undefined, { grant_type: 'authorization_code', grant_id: grant.id, client_id: 'sample-app', code, code_verifier: verifier });
    assert.equal(tokens.status, 200, tokens.text);
    return { grantId: grant.id, access: (tokens.json as { access_token: string }).access_token };
  }

  const evidence = (n: string) => ({
    source: 'partner-upload', sourceRef: { externalId: n, version: '1', contentHash: crypto.createHash('sha256').update(n).digest('hex') },
    vendorName: 'Harbor Paper', invoiceNumber: n, date: '2026-03-15', dueDate: '2026-04-15', amountCents: 12500, currency: 'USD',
  });

  /** Everything B has in the tables these doors write, and its open draft. */
  async function booksB(): Promise<string> {
    const all: Record<string, unknown> = {};
    for (const table of WATCHED) all[table] = (await db.pool.query(`select id, data from public."${table}" where workspace_id = $1 order by id`, [b])).rows;
    all.sandbox = (await db.pool.query('select * from sandbox.sandboxes where workspace_id = $1 order by id', [b])).rows;
    return JSON.stringify(all);
  }

  /** Each call is refused in the way that fits, says nothing about B, and leaves B exactly as it was. */
  async function allRefused(calls: Array<[string, () => Promise<ApiResult>, number[]]>) {
    const before = await booksB();
    for (const [what, run, allowed] of calls) {
      const res = await run();
      assert.ok(allowed.includes(res.status), `${what}: ${res.status} ${res.text}`);
      assert.doesNotMatch(res.text, /Bravo Confidential|Harbor Paper|secret-b\.pdf/, what);
      assert.equal(await booksB(), before, `${what} changed the other books`);
    }
  }

  before(async () => {
    jobs = await holdBackgroundJobs();
    savedEnv = saveEnv();
    setTestEnv('sec2j');
    db = (await import('../server/db/firestore')).getDb();
    for (const [uid, name] of [[ownerA, 'a'], [ownerB, 'b'], [mixed, 'mixed']] as const) await insertUser(db, uid, `${name}_${tag}@sec2j.test`);
    await makeWorkspace(db, a, 'Alpha Books', ownerA, { [ownerA]: 'owner', [mixed]: 'owner' });
    // the person who owns A and may only look at B: a role from one set of books must not count in the other
    await makeWorkspace(db, b, 'Bravo Confidential', ownerB, { [ownerB]: 'owner', [mixed]: 'viewer' });
    for (const ws of [a, b]) {
      await makeAccount(db, `${ws}_ap`, ws, '2000', 'Accounts Payable', 'liability', 'Payables');
      await makeAccount(db, `${ws}_exp`, ws, '6000', 'Operating Expense', 'expense', 'Expense');
    }
    token.ownerA = await mintJwt(ownerA, `a_${tag}@sec2j.test`);
    token.ownerB = await mintJwt(ownerB, `b_${tag}@sec2j.test`);
    token.mixed = await mintJwt(mixed, `mixed_${tag}@sec2j.test`);
    ({ server, base } = await startServer((await import('../../server')).createApp));

    const now = new Date().toISOString();
    await db.collection('documents').doc(fileB).set({
      id: fileB, workspaceId: b, uid: ownerB, name: 'secret-b.pdf', fileUrl: `data:application/pdf;base64,${Buffer.from('%PDF-1.4\n%%EOF\n').toString('base64')}`,
      mimeType: 'application/pdf', sizeBytes: 15, source: 'upload', metadata: { ocrText: 'unclear scan' }, createdAt: now, updatedAt: now,
    });
    const run = await call('ownerB', 'POST', path(b, 'agent-runs'), { documentIds: [fileB], idempotencyKey: `run-${tag}` });
    assert.equal(run.status, 202, run.text);
    runB = (run.json as { run: { id: string } }).run.id;
    // finished before anything is compared, so no later change is the worker's
    const { drainBackgroundJobs } = await import('../server/services/agentRuns');
    await drainBackgroundJobs(db, { workspaceId: b, maxJobs: 5 });
    const done = await db.pool.query(`select data->>'status' as status from public."agentRuns" where id = $1`, [runB]);
    assert.ok(['succeeded', 'failed'].includes(done.rows[0].status), done.rows[0].status);

    const connectedB = await connect('ownerB', b);
    grantB = connectedB.grantId;
    const sent = await app('/evidence', connectedB.access, evidence('B-1'), `ev-b-${tag}`);
    assert.equal(sent.status, 201, sent.text);
    evidenceB = (sent.json as { evidenceId: string }).evidenceId;
    appA = (await connect('ownerA', a)).access;

    const open = async (who: 'ownerA' | 'ownerB', ws: string) => {
      const res = await call(who, 'POST', path(ws, 'sandboxes'), {});
      assert.equal(res.status, 201, res.text);
      return (res.json as { sandbox: { id: string } }).sandbox.id;
    };
    sandboxA = await open('ownerA', a);
    sandboxB = await open('ownerB', b);
    const steps = await call('ownerB', 'POST', path(b, `sandboxes/${sandboxB}/steps`), { command: 'tasks.create', input: { task: { title: 'Call the printer', assignee: ownerB } } });
    assert.equal(steps.status, 201, steps.text);
    const review = await call('ownerB', 'GET', path(b, `sandboxes/${sandboxB}`));
    const frozen = await call('ownerB', 'POST', path(b, `sandboxes/${sandboxB}/manifests`), { stepIds: (review.json as { plan: { readyStepIds: string[] } }).plan.readyStepIds, reviewerUid: ownerB });
    assert.equal(frozen.status, 201, frozen.text);
    const manifest = frozen.json as { id: string; groups: Array<{ groupId: string }> };
    manifestB = manifest.id;
    groupB = manifest.groups[0].groupId;
    await db.pool.query(`insert into assistant."turnResults" (workspace_id, user_id, turn_id, reply) values ($1, $2, $3, $4)`, [b, ownerB, turnId, JSON.stringify({ text: 'Bravo Confidential answer' })]);
  });

  after(async () => {
    await jobs?.release();
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    if (db) {
      await db.pool.query('delete from sandbox.sandboxes where workspace_id = any($1)', [[a, b]]).catch(() => {});
      await db.pool.query('delete from assistant."turnResults" where workspace_id = any($1)', [[a, b]]).catch(() => {});
      for (const table of [...WATCHED, 'agentClients', 'chartAccounts', 'workspaces']) await db.pool.query(`delete from public."${table}" where workspace_id = any($1) or id = any($1)`, [[a, b]]).catch(() => {});
    }
    restoreEnv(savedEnv);
  });

  it('background runs: neither another set of books nor its files can be reached, and a role does not travel', async () => {
    const list = await call('ownerA', 'GET', path(a, 'agent-runs'));
    assert.deepEqual((list.json as { runs: unknown[] }).runs, []);
    await allRefused([
      ['read by a stranger', () => call('ownerA', 'GET', path(b, `agent-runs/${runB}`)), [403]],
      ['list by a stranger', () => call('ownerA', 'GET', path(b, 'agent-runs')), [403]],
      ['read under own books', () => call('ownerA', 'GET', path(a, `agent-runs/${runB}`)), [404]],
      ...(['cancel', 'pause', 'resume'] as const).flatMap((action): Array<[string, () => Promise<ApiResult>, number[]]> => [
        [`${action} by a stranger`, () => call('ownerA', 'POST', path(b, `agent-runs/${runB}/${action}`), {}), [403]],
        [`${action} under own books`, () => call('ownerA', 'POST', path(a, `agent-runs/${runB}/${action}`), {}), [404]],
        [`${action} by a viewer who owns other books`, () => call('mixed', 'POST', path(b, `agent-runs/${runB}/${action}`), {}), [403]],
      ]),
      ['another set of books\' file under own books', () => call('ownerA', 'POST', path(a, 'agent-runs'), { documentIds: [fileB], idempotencyKey: `steal-${tag}` }), [400, 403, 404, 409]],
      ['start by a viewer who owns other books', () => call('mixed', 'POST', path(b, 'agent-runs'), { documentIds: [fileB], idempotencyKey: `mixed-${tag}` }), [403]],
    ]);
    const runsA = await db.pool.query('select count(*)::int as n from public."agentRuns" where workspace_id = $1', [a]);
    assert.equal(runsA.rows[0].n, 0, 'a refused start leaves nothing behind');
    assert.equal((await call('ownerB', 'GET', path(b, `agent-runs/${runB}`))).status, 200);
  });

  it('connected apps: an app reaches only the books it was connected to, and only their owner can disconnect it', async () => {
    const mine = await call('ownerA', 'GET', path(a, 'connected-apps'));
    assert.ok(!mine.text.includes(grantB));
    await allRefused([
      ['list by a stranger', () => call('ownerA', 'GET', path(b, 'connected-apps')), [403]],
      ['list by a viewer who owns other books', () => call('mixed', 'GET', path(b, 'connected-apps')), [403]],
      ['disconnect by a stranger', () => call('ownerA', 'DELETE', path(b, `connected-apps/${grantB}`)), [403]],
      ['disconnect under own books', () => call('ownerA', 'DELETE', path(a, `connected-apps/${grantB}`)), [404]],
      ['disconnect by a viewer who owns other books', () => call('mixed', 'DELETE', path(b, `connected-apps/${grantB}`)), [403]],
      ['status of the other app\'s document', () => app(`/status/${evidenceB}`, appA), [404]],
      ['a bill from the other app\'s document', () => app('/proposals/bill', appA, { evidenceId: evidenceB }, `steal-bill-${tag}`), [400, 403, 404]],
      ['naming the other books in a document', () => app('/evidence', appA, { ...evidence('A-1'), workspaceId: b }, `name-b-${tag}`), [400]],
      ['a person\'s sign-in used as an app', () => app('/status', token.ownerB), [401, 403]],
      ['an app used as a person', () => request(base, 'GET', path(b, 'agent-runs'), appA), [401, 403]],
    ]);
    const own = await app('/evidence', appA, evidence('A-2'), `ev-a-${tag}`);
    assert.equal(own.status, 201, own.text);
    const listed = await app('/status', appA);
    assert.equal(listed.status, 200, listed.text);
    assert.ok(!listed.text.includes(evidenceB));
  });

  it('frozen approvals: one cannot be read or approved from another set of books or another draft', async () => {
    const approve = `manifests/${manifestB}/groups/${groupB}/approve`;
    await allRefused([
      ['read by a stranger', () => call('ownerA', 'GET', path(b, `sandboxes/${sandboxB}/manifests/${manifestB}`)), [403, 404]],
      ['read through own draft', () => call('ownerA', 'GET', path(a, `sandboxes/${sandboxA}/manifests/${manifestB}`)), [404]],
      ['the other draft under own books', () => call('ownerA', 'GET', path(a, `sandboxes/${sandboxB}/manifests/${manifestB}`)), [403, 404]],
      ['approve by a stranger', () => call('ownerA', 'POST', path(b, `sandboxes/${sandboxB}/${approve}`), {}), [403, 404]],
      ['approve through own draft', () => call('ownerA', 'POST', path(a, `sandboxes/${sandboxA}/${approve}`), {}), [404]],
      ['approve by a viewer who owns other books', () => call('mixed', 'POST', path(b, `sandboxes/${sandboxB}/${approve}`), {}), [403, 404]],
    ]);
    const approved = await call('ownerB', 'POST', path(b, `sandboxes/${sandboxB}/${approve}`), {});
    assert.equal(approved.status, 200, approved.text);
  });

  it('saved assistant answers belong to one person in one set of books', async () => {
    const answer = (ws: string) => path(ws, `sandboxes/assistant/turn/${turnId}`);
    await allRefused([
      ['read by a stranger', () => call('ownerA', 'GET', answer(b)), [403]],
      ['read under own books', () => call('ownerA', 'GET', answer(a)), [404]],
      ['read by another member', () => call('mixed', 'GET', answer(b)), [403, 404]],
    ]);
    assert.match((await call('ownerB', 'GET', answer(b))).text, /Bravo Confidential answer/);
  });

  it('a browser can read none of the private tables, not even for its own books', async () => {
    const client = await db.pool.connect();
    try {
      for (const role of ['authenticated', 'anon']) for (const table of PRIVATE_TABLES) {
        await client.query('begin');
        await client.query(`set local role ${role}`);
        await client.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: ownerB, role, email: `b_${tag}@sec2j.test`, aal: 'aal2' })]);
        await assert.rejects(client.query(`select id from public."${table}" limit 1`), (err: { code?: string }) => err.code === '42501', `${role} reads ${table}`);
        await client.query('rollback');
      }
    } finally { client.release(); }
  });
});
