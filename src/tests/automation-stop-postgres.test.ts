/**
 * The owner's stop for everything that works by itself (#1470 H04, H06), on real PostgreSQL and the real routes: pressed
 * before, during and between two saves. What was recorded stays and can be read, nothing new is saved without a person,
 * what waited goes on after the stop, and what was taken away during the stop does not come back with it.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { after, before, beforeEach, describe, test } from 'node:test';
import { insertUser, makeAccount, makeWorkspace, mintJwt, readDoc, request, restoreEnv, saveEnv, setTestEnv, startServer, type CreateApp, type Db } from './helpers/secHarness';
import { holdBackgroundJobs, type BackgroundJobLock } from './helpers/backgroundJobLock';
import { consentAgentGrant, exchangeAgentGrantCode, resolveAgentGrantContext, revokeAgentGrant, verifyAgentAccessToken } from '../server/auth/agentGrant';
import { drainBackgroundJobs } from '../server/services/agentRuns';
import { runDuePartnerWorkRequests } from '../server/services/agentWorkRequests';
import { partnerPrepareDrafts } from '../server/services/agentPrepare';
import { recordClearMatches } from '../server/services/matchRecordingService';
import { startScheduledBillPreparation } from '../server/services/scheduledBillPreparation';
import { floRecordingOn } from '../lib/floRecording';
import { PARTNER_OPERATION_NAMES } from '../lib/agentPartnerContract';
import type { ScheduledWorkflows } from '../lib/scheduledWork';

/** Other tests run the daily job for every workspace in this database. Three years ahead, none of them reaches these runs. */
const START = Date.now() + 3 * 365 * 86_400_000;
type Json = Record<string, unknown> & { code?: string; draftId?: string; recorded?: boolean; steps?: Array<{ stepId: string; status: string }> };

describe('an owner stops everything that works by itself', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_stop_${tag}`;
  const [owner, bookkeeper] = [crypto.randomUUID(), crypto.randomUUID()];
  const mail = (uid: string) => `${uid === owner ? 'owner' : 'bookkeeper'}_${tag}@stop.test`;
  const savedEnv = { ...saveEnv(), LF_AGENT_RATE_LIMIT_PER_MIN: process.env.LF_AGENT_RATE_LIMIT_PER_MIN };
  const tokens = new Map<string, string>();
  let db: Db; let jobs: BackgroundJobLock; let server: Server | undefined; let base = '';

  const command = async (uid: string, name: string, input: unknown) => {
    const answer = await request(base, 'POST', `/api/v1/commands/${name}`, tokens.get(uid), { workspaceId: ws, input });
    return answer.status < 300 ? 'ok' : `${answer.status} ${(answer.json as Json).code}`;
  };
  const stop = (stopped: boolean, uid = owner) => command(uid, 'workspace.automationstop', { stopped });
  const books = async () => (await readDoc(db)('workspaces', ws)) as Record<string, unknown> & { scheduledWorkflows?: ScheduledWorkflows };
  const app = async (path: string, token: string, body?: unknown, key: string = crypto.randomUUID()) => {
    const response = await fetch(`${base}/api/v1/agent/v1${path}`, {
      method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-LedgerFlow-Request': '1', 'Idempotency-Key': key },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, json: await response.json() as Json };
  };
  const consent = (clientId: string) => consentAgentGrant(db, ws, { uid: owner, email: mail(owner) },
    { clientId, clientName: `App ${clientId}`, purpose: 'Keeping the books', operations: PARTNER_OPERATION_NAMES } as unknown as Parameters<typeof consentAgentGrant>[3]);
  const connect = async (clientId: string) => {
    const made = await consent(clientId);
    const token = (await exchangeAgentGrantCode(db, { grantId: made.grant.id, code: made.authorizationCode })).access_token;
    const answer = await request(base, 'PATCH', `/api/v1/workspaces/${ws}/connected-apps/${made.grant.id}/recording`, tokens.get(owner), { mode: 'record_alone', enabled: true, askAboveCents: 5_000 });
    assert.equal(answer.status, 200, JSON.stringify(answer.json));
    return { id: made.grant.id, token };
  };
  const paper = (amountCents: number, description: string) => ({ steps: [{ action: 'journal.create', input: { transaction: {
    date: '2026-03-20', description, lines: [{ accountId: `${ws}_exp`, amountCents }, { accountId: `${ws}_cash`, amountCents: -amountCents }],
  } } }] });
  const entries = async () => (await db.collection('transactions').where('workspaceId', '==', ws).get()).docs.map(doc => String(doc.data().description)).sort();

  before(async () => {
    jobs = await holdBackgroundJobs();
    setTestEnv('automation-stop');
    process.env.LF_AGENT_RATE_LIMIT_PER_MIN = '1000';
    const { getDb } = await import('../server/db/firestore');
    const { createApp } = await import('../../server') as { createApp: CreateApp };
    db = getDb();
    for (const uid of [owner, bookkeeper]) { await insertUser(db, uid, mail(uid)); tokens.set(uid, await mintJwt(uid, mail(uid))); }
    await makeWorkspace(db, ws, 'Lantern Repair Books', owner, { [owner]: 'owner', [bookkeeper]: 'bookkeeper' }, { currency: 'USD', baseCurrency: 'USD' });
    await makeAccount(db, `${ws}_exp`, ws, '6000', 'Office Supplies', 'expense', 'Expense');
    await makeAccount(db, `${ws}_cash`, ws, '1000', 'Cash', 'asset', 'Cash');
    await makeAccount(db, `${ws}_ap`, ws, '2000', 'Accounts Payable', 'liability', 'Payables');
    await makeAccount(db, `${ws}_ar`, ws, '1200', 'Accounts Receivable', 'asset', 'Receivables');
    await makeAccount(db, `${ws}_sales`, ws, '4000', 'Repair Income', 'revenue', 'Income');
    ({ server, base } = await startServer(createApp));
  });
  beforeEach(async () => { assert.equal(await stop(false), 'ok'); });
  after(async () => {
    await jobs?.release();
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    restoreEnv(savedEnv);
    if (!db) return;
    await db.pool.query('delete from sandbox.sandboxes where workspace_id = $1', [ws]);
    for (const table of ['agentGrants', 'agentClients', 'documents', 'bills', 'bankLines', 'invoices', 'customers', 'agentRuns', 'backgroundJobs', 'chartAccounts', 'payments', 'transactions', 'notifications', 'auditLogs']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1`, [ws]);
    }
    await db.pool.query('delete from public.workspaces where id = $1', [ws]);
    await db.terminate();
  });

  test('only an owner presses it, and pressing it again changes nothing', async () => {
    assert.equal(await stop(true, bookkeeper), '403 ROLE_REQUIRED');
    assert.equal((await books()).scheduledWorkflows, undefined, 'pressing go on when nothing is stopped saves nothing');
    assert.equal(await stop(true), 'ok');
    const first = (await books()).scheduledWorkflows!.allStopped!;
    assert.deepEqual([first.enabled, first.byUid], [true, owner]);
    assert.equal(await stop(true), 'ok');
    assert.deepEqual((await books()).scheduledWorkflows!.allStopped, first, 'who stopped it first, and when, stays');
    assert.equal(await stop(false), 'ok');
  });

  test('a connected app can only read; no app connects; a person goes on; afterwards the app works as before', async () => {
    const one = await connect('one');
    assert.equal((await app('/drafts', one.token, paper(1_200, 'Before the stop'))).json.recorded, true);
    const waiting = await app('/drafts', one.token, paper(9_000, 'Above the limit'), 'above-limit-01');
    assert.deepEqual(waiting.json.steps!.map(step => step.status), ['awaiting_person_review']);
    assert.equal(await stop(true), 'ok');

    for (const [path, body] of [['/drafts', paper(1_300, 'During the stop')], ['/evidence', { sourceRef: { provider: 'manual', externalId: 'x-1' } }], ['/work-requests', { kind: 'review_evidence', evidenceId: 'x' }]] as const) {
      const refused = await app(path, one.token, body);
      assert.deepEqual([refused.status, refused.json.code], [403, 'AUTOMATION_STOPPED'], path);
    }
    // the same request as before the stop, sent again because its answer was lost: refused too, but where it stands can be read
    assert.equal((await app('/drafts', one.token, paper(9_000, 'Above the limit'), 'above-limit-01')).json.code, 'AUTOMATION_STOPPED');
    const status = await app(`/status/${waiting.json.draftId}`, one.token);
    assert.equal(status.status, 200, JSON.stringify(status.json));
    assert.match(JSON.stringify(status.json), /awaiting_person_review/);
    const can = (await app('/capabilities', one.token)).json as { operations?: unknown };
    assert.ok(!JSON.stringify(can.operations).includes('drafts.prepare'), 'it is told what is left to do');
    await assert.rejects(consent('two'), { code: 'AUTOMATION_STOPPED' });
    const key = await request(base, 'POST', `/api/v1/workspaces/${ws}/connected-apps`, tokens.get(owner), { connectionKey: { name: 'Key app' } });
    assert.deepEqual([key.status, (key.json as Json).code], [403, 'AUTOMATION_STOPPED']);
    assert.equal(await command(bookkeeper, 'journal.create', { transaction: { workspaceId: ws, date: '2026-03-21', description: 'By a person', lines: [
      { accountId: `${ws}_exp`, amountCents: 700 }, { accountId: `${ws}_cash`, amountCents: -700 }] } }), 'ok');
    assert.deepEqual(await entries(), ['Before the stop', 'By a person']);

    assert.equal(await stop(false), 'ok');
    assert.equal((await app('/drafts', one.token, paper(1_300, 'After the stop'))).json.recorded, true, 'its own switch was never touched');
    assert.deepEqual(await entries(), ['After the stop', 'Before the stop', 'By a person']);
  });

  test('a request that began before the stop saves nothing after it', async () => {
    const late = await connect('late');
    const begun = await resolveAgentGrantContext(db, verifyAgentAccessToken(late.token)!);
    const count = (await entries()).length;
    assert.equal(await stop(true), 'ok');
    const answer = await partnerPrepareDrafts(db, begun, paper(1_000, 'Too late'), 'begun-before-01') as unknown as Json;
    assert.equal(answer.recorded, false);
    assert.deepEqual(answer.steps!.map(step => step.status), ['awaiting_person_review'], 'it waits for a person');
    assert.equal((await entries()).length, count);
    assert.equal(await stop(false), 'ok');
  });

  test('stop and many recordings at the same moment: each entry is whole, and none comes after the stop', async () => {
    const busy = await connect('busy');
    const sending = Array.from({ length: 8 }, (_, i) => app('/drafts', busy.token, paper(100 + i, `Busy ${i}`)));
    assert.equal(await stop(true), 'ok');
    const answers = await Promise.all(sending);
    assert.ok(answers.every(({ status }) => status === 201 || status === 403), answers.map(({ status }) => status).join());
    const recorded = answers.filter(({ json }) => json.recorded).length;
    assert.equal((await entries()).filter(text => text.startsWith('Busy')).length, recorded, 'what the app was told is what the books hold');
    const { rows } = await db.pool.query<{ off: string }>(`select count(*) off from public."transactions" t where workspace_id = $1 and (select sum((line->>'amountCents')::bigint) from jsonb_array_elements(data->'lines') line) <> 0`, [ws]);
    assert.equal(rows[0].off, '0');
    assert.equal((await app('/drafts', busy.token, paper(99, 'Busy last'))).json.code, 'AUTOMATION_STOPPED');
    assert.equal(await stop(false), 'ok');
  });

  test('an app taken away during the stop does not come back when it ends', async () => {
    const gone = await connect('gone');
    assert.equal(await stop(true), 'ok');
    await revokeAgentGrant(db, ws, gone.id, { uid: owner, email: mail(owner) });
    assert.equal(await stop(false), 'ok');
    assert.equal((await app('/capabilities', gone.token)).json.code, 'AGENT_GRANT_REVOKED');
    assert.equal((await app('/drafts', gone.token, paper(100, 'Never'))).status, 401);
    assert.ok((await entries()).includes('Before the stop'), 'what apps recorded stays, with its mark');
  });

  test('the nightly preparation waits between two files, uses up no attempt and goes on after the stop', async () => {
    const drain = (minute: number, maxDocumentsPerJob?: number) => drainBackgroundJobs(db, { workspaceId: ws, now: () => new Date(START + minute * 60_000), ...(maxDocumentsPerJob ? { maxDocumentsPerJob } : {}) });
    const bills = async () => (await db.collection('bills').where('workspaceId', '==', ws).get()).docs.map(doc => String(doc.data().number)).sort();
    const job = async () => (await db.collection('backgroundJobs').where('workspaceId', '==', ws).get()).docs.map(doc => doc.data())[0];
    assert.equal(await command(owner, 'workspace.scheduledwork', { work: 'prepareBills', on: true }), 'ok');
    for (const name of ['N-1', 'N-2']) {
      const createdAt = new Date(START).toISOString();
      await db.doc(`documents/${name}_${tag}`).create({ id: `${name}_${tag}`, workspaceId: ws, uid: owner, name: `${name}.pdf`, tags: ['General'], source: 'vault', mimeType: 'application/pdf', sizeBytes: 9,
        fileUrl: `data:application/pdf;base64,${Buffer.from(`%PDF-1.4\n${name}\n%%EOF\n`).toString('base64')}`,
        metadata: { ocrText: `Vendor: Fern Parts Co\nInvoice #${name}\nDate: 2026-12-21\nTotal: $12.00` }, createdAt, updatedAt: createdAt });
    }
    await startScheduledBillPreparation(db, new Date(START));
    await drain(3, 1); // one file, then its time was up: the job is still running until its lease ends
    assert.equal((await bills()).length, 1);

    assert.equal(await stop(true), 'ok');
    assert.equal((await drain(10)).claimed, 0, 'nobody picks it up');
    // a worker that had picked it up just before the stop
    const { rows } = await db.pool.query<{ data: Record<string, unknown> }>('select data from public."backgroundJobs" where workspace_id = $1', [ws]);
    assert.equal(rows.length, 1);
    assert.equal(await stop(false), 'ok');
    const { claimBackgroundJobs } = await import('../server/jobs/backgroundJobs');
    const { pausedByOwner } = await import('../server/services/agentRunWorkerSupport');
    const [claimed] = await claimBackgroundJobs(db, { workerId: 'mid', workspaceId: ws, now: new Date(START + 20 * 60_000) });
    assert.equal(await stop(true), 'ok');
    const run = (await db.collection('agentRuns').where('workspaceId', '==', ws).get()).docs[0].data() as never;
    assert.equal(await pausedByOwner(db, claimed, run, new Date(START + 21 * 60_000)), true);
    const waiting = await job();
    assert.deepEqual([waiting.status, waiting.attempt, waiting.leaseToken], ['queued', claimed.attempt - 1, null]);
    assert.equal((await bills()).length, 1);

    assert.equal(await stop(false), 'ok');
    await drain(30);
    assert.deepEqual(await bills(), ['N-1', 'N-2'], 'each file once');
    assert.equal((await job()).status, 'succeeded');
  });

  test('clear bank matches, Flo and an app’s own schedule wait too, and none of them is lost', async () => {
    const at = '2026-12-01T00:00:00.000Z';
    const on = { enabled: true, byUid: owner, at, askAboveCents: 100_000, currency: 'USD' };
    await db.doc(`workspaces/${ws}`).set({ ...(await books()), scheduledWorkflows: { ...(await books()).scheduledWorkflows, recordMatches: on, floRecording: { ...on } } });
    await db.doc(`customers/${ws}_c`).set({ id: `${ws}_c`, workspaceId: ws, name: 'Blue Heron Catering' });
    await db.doc(`invoices/${ws}_i`).set({ id: `${ws}_i`, workspaceId: ws, status: 'sent', number: 'INV-1', customerId: `${ws}_c`, currency: 'USD', amountCents: 45_125, date: '2026-12-01', issueDate: '2026-12-01', dueDate: '2026-12-31' });
    await db.doc(`bankLines/${ws}_l`).set({ id: `${ws}_l`, workspaceId: ws, date: '2026-12-10', description: 'ACH BLUE HERON CATERING', status: 'pending', amountCents: 45_125, accountId: `${ws}_cash`, source: 'plaid' });
    const later = await connect('later');
    const now = Date.now();
    await db.pool.query(`update public."agentGrants" set data = jsonb_set(data, '{schedules}', $2::jsonb) where id = $1`, [later.id, JSON.stringify([{ id: 'sched-1', workRequestId: 'none', frequency: 'daily', timeUtc: '06:00', enabled: true, nextRunAt: new Date(now - 60_000).toISOString(), createdAt: at, updatedAt: at }])]);
    const schedule = async () => ((await readDoc(db)('agentGrants', later.id)) as { schedules: Array<{ nextRunAt: string }> }).schedules[0].nextRunAt;
    const due = await schedule();
    const line = async () => (await readDoc(db)('bankLines', `${ws}_l`))!.status;

    assert.ok(floRecordingOn(await books()));
    assert.equal(await stop(true), 'ok');
    assert.equal(floRecordingOn(await books()), null);
    await recordClearMatches(db); await runDuePartnerWorkRequests(db, now);
    assert.deepEqual([await line(), await schedule()], ['pending', due]);

    assert.equal(await stop(false), 'ok');
    assert.ok(floRecordingOn(await books()));
    await recordClearMatches(db); await runDuePartnerWorkRequests(db, now);
    assert.equal(await line(), 'matched');
    assert.notEqual(await schedule(), due);
  });
});
