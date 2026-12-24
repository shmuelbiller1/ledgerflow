/**
 * #1625 E19: corrections recorded by a connected app touch only work that same connection recorded.
 * On real PostgreSQL and the real routes: an app's own entry records; a person's entry waits; another
 * app's entry waits; and the check runs inside the saving transaction, so a change after the draft was
 * shown is refused with the own-work sentence.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { insertUser, makeAccount, makeWorkspace, mintJwt, request, restoreEnv, saveEnv, setTestEnv, startServer, type CreateApp, type Db } from './helpers/secHarness';
import { consentAgentGrant, exchangeAgentGrantCode } from '../server/auth/agentGrant';
import { reviewSandbox } from '../server/commands/sandboxReview';
import { CORRECTION_OWN_WORK_WAIT } from '../lib/recordingRules';
import { PARTNER_OPERATION_NAMES } from '../lib/agentPartnerContract';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

interface DraftAnswer {
  code?: string; message?: string; draftId: string; sandboxId: string; reviewUrl: string; created: boolean; recorded: boolean;
  recordedCount: number; revision: string;
  steps: Array<{ stepId: string; action: string; status: string; reason?: string }>;
  details?: { draft?: DraftAnswer };
}

describe('Corrections touch only the connection’s own work (PostgreSQL)', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const books = {
    own: `ws_corr_own_${tag}`, person: `ws_corr_person_${tag}`, other: `ws_corr_other_${tag}`, tx: `ws_corr_tx_${tag}`,
    edited: `ws_corr_edited_${tag}`, time: `ws_corr_time_${tag}`,
  };
  const owner = crypto.randomUUID();
  const mail = (name: string) => `${name}_${tag}@corrections.test`;
  let db: Db; let server: Server | undefined; let base = ''; let ownerToken = '';
  let savedEnv: Record<string, string | undefined> = {};

  const post = async (token: string, path: string, body: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(`${base}/api/v1/agent/v1${path}`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-LedgerFlow-Request': '1', ...headers },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, text, json: JSON.parse(text) as DraftAnswer };
  };
  const connect = async (clientId: string, workspaceId: string) => {
    const made = await consentAgentGrant(db, workspaceId, { uid: owner, email: mail('owner') },
      { clientId, clientName: `App ${clientId}`, purpose: 'Keeping the books', operations: [...PARTNER_OPERATION_NAMES] } as unknown as Parameters<typeof consentAgentGrant>[3]);
    const token = (await exchangeAgentGrantCode(db, { grantId: made.grant.id, code: made.authorizationCode })).access_token;
    return { id: made.grant.id, token };
  };
  const setRecording = (workspaceId: string, grantId: string, body: unknown) =>
    request(base, 'PATCH', `/api/v1/workspaces/${workspaceId}/connected-apps/${grantId}/recording`, ownerToken, body);
  const prepare = (token: string, workspaceId: string, steps: unknown[], key: string) =>
    post(token, '/drafts', { steps }, { 'Idempotency-Key': `${key}-${tag}` });
  const record = (token: string, draftId: string, body: unknown = {}) => post(token, `/drafts/${draftId}/record`, body);
  const asPerson = { user: { uid: owner, email: mail('owner'), admin: false }, headers: {} } as never;
  const entryOf = async (workspaceId: string, id: string) =>
    (await db.collection('transactions').doc(id).get()).data() as Record<string, unknown> | undefined;
  const seedEntry = async (workspaceId: string, id: string, entryOrigin: Record<string, unknown>, description: string) => {
    const now = new Date().toISOString();
    await db.collection('transactions').doc(id).set({
      id, workspaceId, uid: owner, date: '2026-03-20', description, status: 'completed', type: 'actual',
      currency: 'USD', exchangeRate: 1, totalAmountCents: 2500, amountCents: 2500,
      lines: [
        { accountId: `${workspaceId}_exp`, accountName: 'Office Supplies', amountCents: 2500, debitCents: 2500, creditCents: 0, description },
        { accountId: `${workspaceId}_cash`, accountName: 'Cash', amountCents: -2500, debitCents: 0, creditCents: 2500, description },
      ],
      entryOrigin, createdAt: now, updatedAt: now,
    });
  };
  const correction = (id: string, description: string) => ({
    action: 'journal.edit', input: { id, partialUpdate: { description } },
  });

  before(async () => {
    savedEnv = { ...saveEnv(), LF_AGENT_RATE_LIMIT_PER_MIN: process.env.LF_AGENT_RATE_LIMIT_PER_MIN, APP_URL: process.env.APP_URL };
    setTestEnv('corrections');
    process.env.SESSION_SECRET = 'test-corrections-session-secret-0000000000000000001';
    process.env.LF_AGENT_RATE_LIMIT_PER_MIN = '1000';
    const { getDb } = await import('../server/db/firestore');
    const { createApp } = await import('../../server') as { createApp: CreateApp };
    db = getDb();
    await insertUser(db, owner, mail('owner'));
    ownerToken = await mintJwt(owner, mail('owner'));
    for (const id of Object.values(books)) {
      await makeWorkspace(db, id, `Books ${id}`, owner, { [owner]: 'owner' }, { currency: 'USD', baseCurrency: 'USD' });
      await makeAccount(db, `${id}_exp`, id, '6000', 'Office Supplies', 'expense', 'Expense');
      await makeAccount(db, `${id}_cash`, id, '1000', 'Cash', 'asset', 'Cash');
    }
    ({ server } = await startServer(createApp));
    base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    process.env.APP_URL = base;
  });

  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    restoreEnv(savedEnv);
    if (!db) return;
    await db.terminate();
  });

  test('a correction of the app’s own entry records and keeps the connection’s origin', async () => {
    const ws = books.own;
    const app = await connect('own-work', ws);
    assert.equal((await setRecording(ws, app.id, { mode: 'record_alone', enabled: true, askAboveCents: 100_000, groups: ['bankEntries'] })).status, 200);
    const entryId = `${ws}_entry`;
    const made = await prepare(app.token, ws, [{
      action: 'journal.create', input: { transaction: { id: entryId, date: '2026-03-20', description: 'Recorded by the app', currency: 'USD',
        lines: [{ accountId: `${ws}_exp`, amountCents: 2500 }, { accountId: `${ws}_cash`, amountCents: -2500 }] } },
    }], 'own-create');
    assert.equal(made.status, 201, made.text);
    assert.equal(made.json.recorded, true, made.text);
    const created = await entryOf(ws, entryId);
    assert.equal((created?.entryOrigin as Record<string, unknown> | undefined)?.appId, app.id);

    const edited = await prepare(app.token, ws, [correction(entryId, 'Corrected by the same app')], 'own-edit');
    assert.equal(edited.status, 201, edited.text);
    assert.equal(edited.json.recorded, true, edited.text);
    const saved = await entryOf(ws, entryId);
    assert.equal(saved?.description, 'Corrected by the same app');
    const origin = saved?.entryOrigin as Record<string, unknown> | undefined;
    assert.deepEqual([origin?.via, origin?.appId], ['app_record', app.id]);
  });

  test('a correction of a person’s entry waits for a person with the own-work sentence', async () => {
    const ws = books.person;
    const app = await connect('person-entry', ws);
    assert.equal((await setRecording(ws, app.id, { mode: 'through_app', enabled: true, askAboveCents: 100_000, groups: ['bankEntries'] })).status, 200);
    const entryId = `${ws}_person_entry`;
    await seedEntry(ws, entryId, { via: 'person' }, 'Recorded by a person');
    const made = await prepare(app.token, ws, [correction(entryId, 'Changed by the app')], 'person-edit');
    assert.equal(made.status, 201, made.text);
    assert.equal(made.json.recorded, false, made.text);
    assert.equal(made.json.steps[0]?.status, 'awaiting_person_review');
    const refused = await record(app.token, made.json.draftId, { revision: made.json.revision });
    assert.equal(refused.status, 409, refused.text);
    assert.equal(refused.json.code, 'OUTSIDE_LIMITS');
    assert.equal(refused.json.message, CORRECTION_OWN_WORK_WAIT);
    assert.equal((await entryOf(ws, entryId))?.description, 'Recorded by a person');
  });

  test('a correction of another app’s entry waits for a person with the own-work sentence', async () => {
    const ws = books.other;
    const app = await connect('this-app', ws);
    const other = await connect('other-app', ws);
    assert.equal((await setRecording(ws, app.id, { mode: 'through_app', enabled: true, askAboveCents: 100_000, groups: ['bankEntries'] })).status, 200);
    const entryId = `${ws}_other_entry`;
    await seedEntry(ws, entryId, {
      via: 'app_record', app: 'App other-app', appId: other.id, through: 'App other-app', switchedOnBy: owner, command: 'journal.create',
    }, 'Recorded by another app');
    const made = await prepare(app.token, ws, [correction(entryId, 'Changed by another app')], 'other-edit');
    assert.equal(made.status, 201, made.text);
    assert.equal(made.json.recorded, false, made.text);
    const refused = await record(app.token, made.json.draftId, { revision: made.json.revision });
    assert.equal(refused.status, 409, refused.text);
    assert.equal(refused.json.code, 'OUTSIDE_LIMITS');
    assert.equal(refused.json.message, CORRECTION_OWN_WORK_WAIT);
    assert.equal((await entryOf(ws, entryId))?.description, 'Recorded by another app');
  });

  test('a correction waits after a person changes the app’s entry through the real command route', async () => {
    const ws = books.edited;
    const app = await connect('person-edit', ws);
    assert.equal((await setRecording(ws, app.id, { mode: 'record_alone', enabled: true, askAboveCents: 100_000, groups: ['bankEntries'] })).status, 200);
    // also allow recording an approved draft through the app, so /record reaches the own-work check
    assert.equal((await setRecording(ws, app.id, { mode: 'through_app', enabled: true, askAboveCents: 100_000, groups: ['bankEntries'] })).status, 200);
    const entryId = `${ws}_entry`;
    const made = await prepare(app.token, ws, [{
      action: 'journal.create', input: { transaction: { id: entryId, date: '2026-03-20', description: 'Recorded by the app', currency: 'USD',
        lines: [{ accountId: `${ws}_exp`, amountCents: 2500 }, { accountId: `${ws}_cash`, amountCents: -2500 }] } },
    }], 'person-edit-create');
    assert.equal(made.status, 201, made.text);
    assert.equal(made.json.recorded, true, made.text);
    const personEdit = await request(base, 'POST', '/api/v1/commands/journal.edit', ownerToken, {
      workspaceId: ws, input: { id: entryId, partialUpdate: { description: 'Changed by a person' } },
    });
    assert.equal(personEdit.status, 200, personEdit.text);
    const changed = await prepare(app.token, ws, [correction(entryId, 'Changed by the app')], 'person-edit-after');
    assert.equal(changed.status, 201, changed.text);
    assert.equal(changed.json.recorded, false, changed.text);
    assert.equal(changed.json.steps[0]?.status, 'awaiting_person_review');
    const refused = await record(app.token, changed.json.draftId, { revision: changed.json.revision });
    assert.equal(refused.status, 409, refused.text);
    assert.equal(refused.json.code, 'OUTSIDE_LIMITS');
    assert.equal(refused.json.message, CORRECTION_OWN_WORK_WAIT);
    assert.equal((await entryOf(ws, entryId))?.description, 'Changed by a person');
  });

  test('a correction waits after a person approves the app’s time', async () => {
    const ws = books.time;
    const app = await connect('time-approval', ws);
    assert.equal((await setRecording(ws, app.id, { mode: 'through_app', enabled: true, askAboveCents: 100_000, groups: ['projects'] })).status, 200);
    const entryId = `${ws}_time`;
    await db.collection('documents').doc(entryId).set({
      id: entryId, kind: 'timeEntry', workspaceId: ws, person: owner, date: '2026-03-20', minutes: 30,
      description: 'Planning work', billable: false, status: 'submitted', createdAt: new Date().toISOString(),
      entryOrigin: { via: 'app_record', app: 'App time-approval', appId: app.id, through: 'App time-approval', switchedOnBy: owner },
    });
    const approved = await request(base, 'POST', '/api/v1/commands/time.move', ownerToken, {
      workspaceId: ws, input: { entryIds: [entryId], to: 'approved' },
    });
    assert.equal(approved.status, 200, approved.text);
    const saved = (await db.collection('documents').doc(entryId).get()).data() as Record<string, unknown> | undefined;
    assert.equal(saved?.status, 'approved');
    assert.equal(saved?.approvedBy, owner);
    const changed = await prepare(app.token, ws, [{ action: 'time.update', input: { entryId, entry: { description: 'Changed by the app' } } }], 'time-edit');
    assert.equal(changed.status, 201, changed.text);
    assert.equal(changed.json.recorded, false, changed.text);
    const refused = await record(app.token, changed.json.draftId, { revision: changed.json.revision });
    assert.equal(refused.status, 409, refused.text);
    assert.equal(refused.json.code, 'OUTSIDE_LIMITS');
    assert.equal(refused.json.message, CORRECTION_OWN_WORK_WAIT);
    assert.equal((await db.collection('documents').doc(entryId).get()).data()?.description, 'Planning work');
  });

  test('the own-work check runs inside the saving transaction, so a change between reading and saving is caught', async () => {
    const ws = books.tx;
    const app = await connect('transaction-check', ws);
    assert.equal((await setRecording(ws, app.id, { mode: 'through_app', enabled: true, askAboveCents: 100_000, groups: ['bankEntries'] })).status, 200);
    const entryId = `${ws}_own_entry`;
    await seedEntry(ws, entryId, {
      via: 'app_record', app: 'App transaction-check', appId: app.id, through: 'App transaction-check', switchedOnBy: owner, command: 'journal.create',
    }, 'Own entry before the change');
    const made = await prepare(app.token, ws, [correction(entryId, 'Changed after showing')], 'tx-edit');
    assert.equal(made.status, 201, made.text);
    assert.equal(made.json.recorded, false, made.text);
    const stepId = made.json.steps[0]!.stepId;
    const shown = await reviewSandbox(asPerson, { workspaceId: ws, sandboxId: made.json.sandboxId }, { kind: 'review' }, db);

    // The target changes after the draft was read and before the saving transaction.
    await db.collection('transactions').doc(entryId).update({ entryOrigin: { via: 'person' } });

    await assert.rejects(
      () => reviewSandbox(asPerson, { workspaceId: ws, sandboxId: made.json.sandboxId },
        { kind: 'accept', stepIds: [stepId], revision: shown.revision }, db, undefined,
        { recording: { via: 'app_record', app: 'App transaction-check', appId: app.id, through: 'App transaction-check', switchedOnBy: owner } }),
      (error: unknown) => {
        const refusal = error as { message?: string; status?: number; code?: string };
        assert.equal(refusal.message, CORRECTION_OWN_WORK_WAIT);
        assert.equal(refusal.status, 409);
        assert.equal(refusal.code, 'OUTSIDE_LIMITS');
        return true;
      },
    );
    assert.equal((await entryOf(ws, entryId))?.description, 'Own entry before the change');
  });
});
