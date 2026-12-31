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
import { dayRateSource } from '../server/services/dayRateService';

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
    maxUsd: `ws_corr_max_usd_${tag}`, maxJpy: `ws_corr_max_jpy_${tag}`, maxKwd: `ws_corr_max_kwd_${tag}`, change: `ws_corr_change_${tag}`,
  };
  const readRate = dayRateSource.read;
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
  const seedEntry = async (workspaceId: string, id: string, entryOrigin: Record<string, unknown>, description: string,
    money: { currency?: string; totalAmountCents?: number; exchangeRate?: number } = {}) => {
    const now = new Date().toISOString();
    const currency = money.currency ?? 'USD';
    const total = money.totalAmountCents ?? 2500;
    const exchangeRate = money.exchangeRate ?? 1;
    await db.collection('transactions').doc(id).set({
      id, workspaceId, uid: owner, date: '2026-03-20', description, status: 'completed', type: 'actual',
      currency, exchangeRate, totalAmountCents: total, amountCents: total,
      lines: [
        { accountId: `${workspaceId}_exp`, accountName: 'Office Supplies', amountCents: total, debitCents: total, creditCents: 0, description },
        { accountId: `${workspaceId}_cash`, accountName: 'Cash', amountCents: -total, debitCents: 0, creditCents: total, description },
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
    dayRateSource.read = async (currency, home) =>
      currency === 'USD' && home === 'JPY' ? 150 : currency === 'USD' && home === 'KWD' ? 0.306 : currency === 'JPY' && home === 'USD' ? 0.0067 : undefined;
    const { getDb } = await import('../server/db/firestore');
    const { createApp } = await import('../../server') as { createApp: CreateApp };
    db = getDb();
    await insertUser(db, owner, mail('owner'));
    ownerToken = await mintJwt(owner, mail('owner'));
    for (const id of Object.values(books)) {
      const currency = id === books.maxJpy ? 'JPY' : id === books.maxKwd ? 'KWD' : 'USD';
      await makeWorkspace(db, id, `Books ${id}`, owner, { [owner]: 'owner' }, { currency, baseCurrency: currency });
      await makeAccount(db, `${id}_exp`, id, '6000', 'Office Supplies', 'expense', 'Expense');
      await makeAccount(db, `${id}_cash`, id, '1000', 'Cash', 'asset', 'Cash');
    }
    ({ server } = await startServer(createApp));
    base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    process.env.APP_URL = base;
  });

  after(async () => {
    dayRateSource.read = readRate;
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    restoreEnv(savedEnv);
    if (!db) return;
    await db.terminate();
  });

  test('a correction of the app’s own entry records and keeps the connection’s origin', async () => {
    const ws = books.own;
    const app = await connect('own-work', ws);
    assert.equal((await setRecording(ws, app.id, { mode: 'record_alone', enabled: true, askAboveCents: 100_000, groups: ['bankEntries', 'corrections'] })).status, 200);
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
    assert.equal((await setRecording(ws, app.id, { mode: 'through_app', enabled: true, askAboveCents: 100_000, groups: ['bankEntries', 'corrections'] })).status, 200);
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
    assert.equal((await setRecording(ws, app.id, { mode: 'through_app', enabled: true, askAboveCents: 100_000, groups: ['bankEntries', 'corrections'] })).status, 200);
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
    assert.equal((await setRecording(ws, app.id, { mode: 'record_alone', enabled: true, askAboveCents: 100_000, groups: ['bankEntries', 'corrections'] })).status, 200);
    // also allow recording an approved draft through the app, so /record reaches the own-work check
    assert.equal((await setRecording(ws, app.id, { mode: 'through_app', enabled: true, askAboveCents: 100_000, groups: ['bankEntries', 'corrections'] })).status, 200);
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
    assert.equal((await setRecording(ws, app.id, { mode: 'through_app', enabled: true, askAboveCents: 100_000, groups: ['projects', 'corrections'] })).status, 200);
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

  test('a correction edit counts the larger of the stored entry and the change in USD, JPY and KWD books', async () => {
    const cases = [
      { ws: books.maxUsd, currency: 'USD' },
      { ws: books.maxJpy, currency: 'JPY' },
      { ws: books.maxKwd, currency: 'KWD' },
    ];
    for (const row of cases) {
      const app = await connect(`max-${row.currency}`, row.ws);
      for (const mode of ['record_alone', 'through_app'] as const) {
        assert.equal((await setRecording(row.ws, app.id, { mode, enabled: true, askAboveCents: 10000, groups: ['corrections'] })).status, 200);
      }
      const own = { via: 'app_record', app: `App max-${row.currency}`, appId: app.id, through: `App max-${row.currency}`, switchedOnBy: owner };
      const edit = (id: string, cents: number, currency = row.currency, exchangeRate = 1) => ({
        action: 'journal.edit', input: { id, transaction: {
          workspaceId: row.ws, id, date: '2026-03-20', description: 'Changed by the app', currency, exchangeRate,
          lines: [{ accountId: `${row.ws}_exp`, amountCents: cents }, { accountId: `${row.ws}_cash`, amountCents: -cents }],
        } },
      });
      // 5,000.00 to 10.00 waits: the stored entry is still above the 100.00 limit
      const bigId = `${row.ws}_big`;
      await seedEntry(row.ws, bigId, own, 'Big entry', { currency: row.currency, totalAmountCents: 500000 });
      const down = await prepare(app.token, row.ws, [edit(bigId, 1000)], `max-down-${row.currency}`);
      assert.equal(down.status, 201, down.text);
      assert.equal(down.json.recorded, false, `${row.currency}: 5,000 to 10 waits: ${down.text}`);
      const downRecord = await record(app.token, down.json.draftId, { revision: down.json.revision });
      assert.equal(downRecord.status, 409, downRecord.text);
      assert.equal(downRecord.json.code, 'OUTSIDE_LIMITS');
      // 10.00 to 5,000.00 waits: the change is above the limit
      const smallId = `${row.ws}_small`;
      await seedEntry(row.ws, smallId, own, 'Small entry', { currency: row.currency, totalAmountCents: 1000 });
      const up = await prepare(app.token, row.ws, [edit(smallId, 500000)], `max-up-${row.currency}`);
      assert.equal(up.status, 201, up.text);
      assert.equal(up.json.recorded, false, `${row.currency}: 10 to 5,000 waits: ${up.text}`);
      const upRecord = await record(app.token, up.json.draftId, { revision: up.json.revision });
      assert.equal(upRecord.status, 409, upRecord.text);
      assert.equal(upRecord.json.code, 'OUTSIDE_LIMITS');
      // 10.00 to 12.00 records
      const okId = `${row.ws}_ok`;
      await seedEntry(row.ws, okId, own, 'Small entry two', { currency: row.currency, totalAmountCents: 1000 });
      const ok = await prepare(app.token, row.ws, [edit(okId, 1200)], `max-ok-${row.currency}`);
      assert.equal(ok.status, 201, ok.text);
      assert.equal(ok.json.recorded, true, `${row.currency}: 10 to 12 records: ${ok.text}`);
      assert.equal((await entryOf(row.ws, okId))?.description, 'Changed by the app');
    }
  });

  test('a correction that changes the currency converts the stored entry and the change each in its own currency', async () => {
    const ws = books.change;
    const app = await connect('currency-change', ws);
    for (const mode of ['record_alone', 'through_app'] as const) {
      assert.equal((await setRecording(ws, app.id, { mode, enabled: true, askAboveCents: 5000, groups: ['corrections'] })).status, 200);
    }
    const own = { via: 'app_record', app: 'App currency-change', appId: app.id, through: 'App currency-change', switchedOnBy: owner };
    const editToJpy = (id: string, yen: number) => ({
      action: 'journal.edit', input: { id, transaction: {
        workspaceId: ws, id, date: '2026-03-20', description: 'Changed by the app', currency: 'JPY', exchangeRate: 0.0067,
        lines: [{ accountId: `${ws}_exp`, amountCents: yen }, { accountId: `${ws}_cash`, amountCents: -yen }],
      } },
    });
    // USD 100 stored -> JPY 1,500 (USD 10.05): the stored USD 100 is the larger side and is above the USD 50 limit
    const bigId = `${ws}_big`;
    await seedEntry(ws, bigId, own, 'Hundred dollars', { currency: 'USD', totalAmountCents: 10000 });
    const changedDown = await prepare(app.token, ws, [editToJpy(bigId, 1500)], 'change-down');
    assert.equal(changedDown.status, 201, changedDown.text);
    assert.equal(changedDown.json.recorded, false, changedDown.text);
    const changedDownRecord = await record(app.token, changedDown.json.draftId, { revision: changedDown.json.revision });
    assert.equal(changedDownRecord.status, 409, changedDownRecord.text);
    assert.equal(changedDownRecord.json.code, 'OUTSIDE_LIMITS');
    assert.equal((await entryOf(ws, bigId))?.currency, 'USD');
    // USD 5 stored -> JPY 15,000 (USD 100.50): the new JPY amount converts once and is above the limit
    const smallId = `${ws}_small`;
    await seedEntry(ws, smallId, own, 'Five dollars', { currency: 'USD', totalAmountCents: 500 });
    const changedUp = await prepare(app.token, ws, [editToJpy(smallId, 15000)], 'change-up');
    assert.equal(changedUp.status, 201, changedUp.text);
    assert.equal(changedUp.json.recorded, false, changedUp.text);
    const changedUpRecord = await record(app.token, changedUp.json.draftId, { revision: changedUp.json.revision });
    assert.equal(changedUpRecord.status, 409, changedUpRecord.text);
    assert.equal((await entryOf(ws, smallId))?.currency, 'USD');
  });

  test('the own-work check runs inside the saving transaction, so a change between reading and saving is caught', async () => {
    const ws = books.tx;
    const app = await connect('transaction-check', ws);
    assert.equal((await setRecording(ws, app.id, { mode: 'through_app', enabled: true, askAboveCents: 100_000, groups: ['bankEntries', 'corrections'] })).status, 200);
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
