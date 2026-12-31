/**
 * #1470 H02: a backup is put back while apps, Flo's switches and the owner's stop are in use, on real PostgreSQL and the
 * real routes. The books go back to that day; what works by itself, who may do what and which app is connected stay as
 * they are now, and the other company's books are not touched.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { after, before, describe, test } from 'node:test';
import { insertUser, makeAccount, makeWorkspace, mintJwt, readDoc, request, restoreEnv, saveEnv, setTestEnv, startServer, type CreateApp, type Db } from './helpers/secHarness';
import { consentAgentGrant, exchangeAgentGrantCode, revokeAgentGrant } from '../server/auth/agentGrant';
import { PARTNER_OPERATION_NAMES } from '../lib/agentPartnerContract';
import { exportWorkspaceBackup } from '../server/services/workspaceRestoreService';

type Json = Record<string, unknown> & { code?: string; draftId?: string; recorded?: boolean; steps?: Array<{ stepId: string; status: string }> };

describe('a restore while apps are connected', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const [ws, other] = [`ws_back_${tag}`, `ws_side_${tag}`];
  const [owner, helper] = [crypto.randomUUID(), crypto.randomUUID()];
  const mail = (uid: string) => `${uid === owner ? 'owner' : 'helper'}_${tag}@back.test`;
  const savedEnv = saveEnv();
  let db: Db; let server: Server | undefined; let base = ''; let token = '';

  const app = async (path: string, bearer: string, body?: unknown, key: string = crypto.randomUUID()) => {
    const response = await fetch(`${base}/api/v1/agent/v1${path}`, {
      method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json', 'X-LedgerFlow-Request': '1', 'Idempotency-Key': key },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, json: await response.json() as Json };
  };
  const connect = async (books: string, clientId: string) => {
    const made = await consentAgentGrant(db, books, { uid: owner, email: mail(owner) }, { clientId, clientName: `App ${clientId}`, purpose: 'Keeping the books', operations: PARTNER_OPERATION_NAMES } as unknown as Parameters<typeof consentAgentGrant>[3]);
    const bearer = (await exchangeAgentGrantCode(db, { grantId: made.grant.id, code: made.authorizationCode })).access_token;
    const answer = await request(base, 'PATCH', `/api/v1/workspaces/${books}/connected-apps/${made.grant.id}/recording`, token, { mode: 'record_alone', enabled: true, askAboveCents: 5_000 });
    assert.equal(answer.status, 200, JSON.stringify(answer.json));
    return { id: made.grant.id, bearer };
  };
  const paper = (books: string, amountCents: number, description: string) => ({ steps: [{ action: 'journal.create', input: { transaction: {
    date: '2026-03-20', description, lines: [{ accountId: `${books}_exp`, amountCents }, { accountId: `${books}_cash`, amountCents: -amountCents }],
  } } }] });
  const entries = async (books = ws) => (await db.collection('transactions').where('workspaceId', '==', books).get()).docs.map(doc => String(doc.data().description)).sort();
  const run = async (name: string, input: unknown) => {
    const answer = await request(base, 'POST', `/api/v1/commands/${name}`, token, { workspaceId: ws, input });
    assert.ok(answer.status < 300, `${name}: ${JSON.stringify(answer.json)}`);
  };

  before(async () => {
    setTestEnv('restore-with-agents');
    const { getDb } = await import('../server/db/firestore');
    const { createApp } = await import('../../server') as { createApp: CreateApp };
    db = getDb();
    for (const uid of [owner, helper]) await insertUser(db, uid, mail(uid));
    token = await mintJwt(owner, mail(owner));
    for (const books of [ws, other]) {
      await makeWorkspace(db, books, 'Kite Workshop', owner, { [owner]: 'owner' }, { currency: 'USD', baseCurrency: 'USD' });
      await makeAccount(db, `${books}_exp`, books, '6000', 'Office Supplies', 'expense', 'Expense');
      await makeAccount(db, `${books}_cash`, books, '1000', 'Cash', 'asset', 'Cash');
    }
    ({ server, base } = await startServer(createApp));
  });
  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    restoreEnv(savedEnv);
    if (!db) return;
    for (const books of [ws, other]) {
      await db.pool.query('delete from sandbox.sandboxes where workspace_id = $1', [books]);
      for (const table of ['agentGrants', 'agentClients', 'chartAccounts', 'transactions', 'notifications', 'auditLogs']) await db.pool.query(`delete from public."${table}" where workspace_id = $1`, [books]);
    }
    await db.pool.query('delete from public.workspaces where id = any($1)', [[ws, other]]);
    await db.terminate();
  });

  test('switches, the stop, approvals, two-step and a disconnected app stay as they are now; the books go back', async () => {
    const [kept, gone, beside] = [await connect(ws, `kept-${tag}`), await connect(ws, `gone-${tag}`), await connect(other, `side-${tag}`)];
    assert.equal((await app('/drafts', kept.bearer, paper(ws, 1_000, 'Before the backup'))).json.recorded, true);
    assert.equal((await app('/drafts', beside.bearer, paper(other, 1_000, 'Of the other books'))).json.recorded, true);
    // that day: everything on, a helper may approve, no safeguards
    const on = { enabled: true, byUid: owner, at: '2026-03-01T00:00:00.000Z' };
    await db.collection('workspaces').doc(ws).update({
      scheduledWorkflows: { bankMatching: on, recordMatches: { ...on, askAboveCents: 90_000, currency: 'USD' }, floRecording: { ...on, askAboveCents: 90_000, currency: 'USD' }, allStopped: { ...on, enabled: false } },
      approvalDelegates: [{ uid: helper, until: '2027-12-31' }], requireTwoStep: false, twoPersonRule: false, budgetEditors: 'bookkeepers', assistantWorldScope: null,
      scheduledReports: [{ id: 'rep_1', report: 'profit-and-loss', frequency: 'monthly', recipients: [mail(helper)] }], name: 'Kite Workshop',
    });
    const backup = JSON.parse(JSON.stringify(await exportWorkspaceBackup(db, ws, mail(owner)))) as unknown;

    // since then: switched off, stopped, the helper's right ended, stricter rules, one app disconnected
    const off = { ...on, enabled: false };
    const now = {
      scheduledWorkflows: { bankMatching: off, recordMatches: { ...off, askAboveCents: 90_000, currency: 'USD' }, floRecording: { ...off, askAboveCents: 90_000, currency: 'USD' }, allStopped: off },
      approvalDelegates: [], requireTwoStep: false, twoPersonRule: true, budgetEditors: 'owners', assistantWorldScope: 'north', scheduledReports: [],
    };
    const later = await app('/drafts', kept.bearer, paper(ws, 2_000, 'After the backup'), 'after-backup-01');
    assert.equal(later.json.recorded, true);
    const waiting = await app('/drafts', kept.bearer, paper(ws, 9_000, 'Waits for a person'), 'waits-01');
    assert.deepEqual(waiting.json.steps!.map(step => step.status), ['awaiting_person_review']);
    await db.collection('workspaces').doc(ws).update({ ...now, name: 'Kite Workshop & Sons' });
    await revokeAgentGrant(db, ws, gone.id, { uid: owner, email: mail(owner) });
    await run('workspace.automationstop', { stopped: true });
    const stopped = (await readDoc(db)('workspaces', ws))!.scheduledWorkflows as { allStopped: unknown };

    await run('workspace.restorebackup', { backup });

    const books = (await readDoc(db)('workspaces', ws))!;
    assert.deepEqual(await entries(), ['Before the backup'], 'the entries are those of the backup');
    assert.equal(books.name, 'Kite Workshop', 'ordinary settings come back too');
    assert.deepEqual(books.scheduledWorkflows, { ...now.scheduledWorkflows, allStopped: stopped.allStopped });
    for (const field of ['approvalDelegates', 'twoPersonRule', 'budgetEditors', 'assistantWorldScope', 'scheduledReports'] as const) assert.deepEqual(books[field], now[field], field);

    assert.equal((await app('/capabilities', gone.bearer)).status, 401, 'a disconnected app stays disconnected');
    assert.equal((await app('/drafts', kept.bearer, paper(ws, 100, 'During the stop'))).json.code, 'AUTOMATION_STOPPED');
    await run('workspace.automationstop', { stopped: false });
    // assistantWorldScope survived the restore and continues blocking drafts/recording until cleared
    const blocked = await app('/drafts', kept.bearer, paper(ws, 300, 'Blocked by world scope'));
    assert.equal(blocked.status, 403);
    assert.equal(blocked.json.code, 'ASSISTANT_WORLD_SCOPE');
    await db.collection('workspaces').doc(ws).update({ assistantWorldScope: null });
    assert.equal((await app('/drafts', kept.bearer, paper(ws, 300, 'After the restore'))).json.recorded, true);
    // the same request once more: its entry went with the restore. It is not made a second time behind the owner's back.
    const again = await app('/drafts', kept.bearer, paper(ws, 2_000, 'After the backup'), 'after-backup-01');
    assert.equal(again.json.created, false);
    const told = async (draftId?: string) => (await app(`/status/${draftId}`, kept.bearer)).json as { decision?: string; next?: string };
    assert.match(String((await told(later.json.draftId)).next), /put back to an earlier day/, 'the app is told that its entry may be gone');
    assert.equal((await told(waiting.json.draftId)).decision, 'waiting', 'a draft that waited still waits');
    const newer = await app('/drafts', kept.bearer, paper(ws, 400, 'Newer'));
    assert.equal((await told(newer.json.draftId)).next, 'It is recorded as you sent it.');
    assert.deepEqual(await entries(), ['After the restore', 'Before the backup', 'Newer']);

    assert.deepEqual(await entries(other), ['Of the other books'], 'the other books are not touched');
    assert.equal((await app('/drafts', beside.bearer, paper(ws, 100, 'Into foreign books'))).json.recorded ?? false, false);
    assert.deepEqual(await entries(), ['After the restore', 'Before the backup', 'Newer']);
  });
});
