/**
 * #1470 E19 (docs/PLAN.md §21): the owner chooses which kinds of work a connected app may record alone.
 * On real PostgreSQL and the real routes: the owner reads and saves kinds, a non-owner is refused, an unknown
 * kind is refused, an empty list means nothing is allowed, and the saved kinds change what the rules module allows.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { after, before, describe, test } from 'node:test';
import { insertUser, makeAccount, makeWorkspace, mintJwt, request, restoreEnv, saveEnv, setTestEnv, startServer, type CreateApp, type Db } from './helpers/secHarness';
import { consentAgentGrant, type AgentGrantRecord } from '../server/auth/agentGrant';
import { partnerChartAccounts, partnerRecordingGroups, stepMayRecordAlone } from '../server/services/partnerRecording';
import { DEFAULT_RECORDING_GROUPS, RECORDING_GROUPS, type RecordingGroup } from '../lib/recordingRules';
import type { StoredStep } from '../server/db/pg/sandboxReviewStore';
import { PARTNER_OPERATION_NAMES } from '../lib/agentPartnerContract';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

describe('The owner chooses the kinds a connected app may record alone (PostgreSQL)', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_rg_${tag}`;
  const owner = crypto.randomUUID(); const viewer = crypto.randomUUID();
  const mail = (name: string) => `${name}_${tag}@recordinggroups.test`;
  let db: Db; let server: Server | undefined; let base = ''; let ownerToken = ''; let viewerToken = '';
  let savedEnv: Record<string, string | undefined> = {};

  const groupsOf = (answer: { json: unknown }) => (answer.json as { groups?: RecordingGroup[] }).groups;
  const getGroups = (grantId: string, token = ownerToken) =>
    request(base, 'GET', `/api/v1/workspaces/${ws}/connected-apps/${grantId}/recording-groups`, token);
  const saveGroups = (grantId: string, body: unknown, token = ownerToken) =>
    request(base, 'PATCH', `/api/v1/workspaces/${ws}/connected-apps/${grantId}/recording-groups`, token, body);
  const grantRecord = async (grantId: string) =>
    (await db.collection('agentGrants').doc(grantId).get()).data() as AgentGrantRecord;
  const connect = async (clientId: string) => {
    const made = await consentAgentGrant(db, ws, { uid: owner, email: mail('owner') },
      { clientId, clientName: `App ${clientId}`, purpose: 'Keeping the books', operations: PARTNER_OPERATION_NAMES } as unknown as Parameters<typeof consentAgentGrant>[3]);
    return made.grant.id;
  };
  const journalStep = (): StoredStep => ({
    id: `step-${tag}`, position: 0, command: 'journal.create',
    input: { transaction: { date: '2026-03-20', description: 'Paper and pens', lines: [
      { accountId: `${ws}_exp`, amountCents: 2000 }, { accountId: `${ws}_cash`, amountCents: -2000 },
    ] } },
    recordIds: [], dependencies: [], preview: { title: 'Journal entry', lines: [], effectiveDate: '2026-03-20',
      accounts: [{ accountId: `${ws}_exp`, amountCents: 2000 }, { accountId: `${ws}_cash`, amountCents: -2000 }] } as never,
    state: 'pending', failureReason: null, inverse: null,
  });
  const limit = { enabled: true, byUid: owner, at: '2026-12-01T00:00:00.000Z', askAboveCents: 5000, currency: 'USD' };
  const mayRecord = async (grantId: string) => {
    const grant = await grantRecord(grantId);
    return stepMayRecordAlone(db, ws, 'USD', journalStep(), limit, await partnerChartAccounts(db, ws), { groups: partnerRecordingGroups(grant) });
  };

  before(async () => {
    savedEnv = { ...saveEnv(), LF_AGENT_RATE_LIMIT_PER_MIN: process.env.LF_AGENT_RATE_LIMIT_PER_MIN, APP_URL: process.env.APP_URL };
    setTestEnv('recordinggroups');
    process.env.SESSION_SECRET = 'test-recording-groups-session-secret-00000000000001';
    process.env.LF_AGENT_RATE_LIMIT_PER_MIN = '1000';
    const { getDb } = await import('../server/db/firestore');
    const { createApp } = await import('../../server') as { createApp: CreateApp };
    db = getDb();
    await insertUser(db, owner, mail('owner')); await insertUser(db, viewer, mail('viewer'));
    ownerToken = await mintJwt(owner, mail('owner')); viewerToken = await mintJwt(viewer, mail('viewer'));
    await makeWorkspace(db, ws, `Books ${tag}`, owner, { [owner]: 'owner', [viewer]: 'viewer' }, { currency: 'USD', baseCurrency: 'USD' });
    await makeAccount(db, `${ws}_exp`, ws, '6000', 'Office Supplies', 'expense', 'Expense');
    await makeAccount(db, `${ws}_cash`, ws, '1000', 'Cash', 'asset', 'Cash');
    ({ server } = await startServer(createApp));
    base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    process.env.APP_URL = base;
  });

  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    restoreEnv(savedEnv);
    if (!db) return;
    for (const table of ['agentGrants', 'agentClients', 'chartAccounts', 'auditLogs', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]).catch(() => {});
    }
    await db.terminate().catch(() => {});
  });

  test('the owner reads and saves the kinds; a non-owner and an unknown kind are refused', async () => {
    const grantId = await connect('kinds-app');
    const initial = await getGroups(grantId);
    assert.equal(initial.status, 200, initial.text);
    assert.deepEqual(groupsOf(initial), [...DEFAULT_RECORDING_GROUPS], 'missing means the default everyday kinds');

    const saved = await saveGroups(grantId, { groups: ['payments', 'sales'] });
    assert.equal(saved.status, 200, saved.text);
    assert.deepEqual(groupsOf(saved), ['sales', 'payments'], 'saved in the shared group order');
    assert.deepEqual(groupsOf(await getGroups(grantId)), ['sales', 'payments']);
    assert.deepEqual((await grantRecord(grantId)).recordingGroups, ['sales', 'payments']);
    const audit = await db.collection('auditLogs').where('workspaceId', '==', ws).get();
    assert.ok(audit.docs.some(doc => doc.data().action === 'AGENT_RECORDING_GROUPS_CHANGED'), 'the change is audited');

    assert.equal((await getGroups(grantId, viewerToken)).status, 403);
    assert.equal((await saveGroups(grantId, { groups: ['sales'] }, viewerToken)).status, 403);
    assert.deepEqual((await grantRecord(grantId)).recordingGroups, ['sales', 'payments'], 'a refused change saves nothing');

    const unknown = await saveGroups(grantId, { groups: ['sales', 'made-up'] });
    assert.equal(unknown.status, 400, unknown.text);
    assert.equal((unknown.json as { code?: string }).code, 'INVALID_INPUT');
    assert.deepEqual((await grantRecord(grantId)).recordingGroups, ['sales', 'payments']);
    assert.equal((await saveGroups(grantId, { groups: ['sales', 'sales'] })).status, 400);
    assert.equal((await saveGroups(grantId, { groups: [...RECORDING_GROUPS], extra: true })).status, 400);
  });

  test('the saved kinds change what the rules module allows; an empty list allows nothing', async () => {
    const grantId = await connect('rules-kinds-app');
    assert.equal((await mayRecord(grantId)).ok, true, 'default groups allow a journal entry inside the limit');

    assert.equal((await saveGroups(grantId, { groups: ['sales'] })).status, 200);
    const refused = await mayRecord(grantId);
    assert.equal(refused.ok, false);
    assert.equal(refused.reason, 'This group of work waits for a person');

    assert.equal((await saveGroups(grantId, { groups: ['bankEntries'] })).status, 200);
    assert.equal((await mayRecord(grantId)).ok, true, 'the group it was turned on for is allowed again');

    const empty = await saveGroups(grantId, { groups: [] });
    assert.equal(empty.status, 200, empty.text);
    assert.deepEqual(groupsOf(empty), []);
    assert.deepEqual((await grantRecord(grantId)).recordingGroups, [], 'an empty list is saved, not treated as missing');
    assert.deepEqual(partnerRecordingGroups(await grantRecord(grantId)), []);
    assert.equal((await mayRecord(grantId)).ok, false, 'nothing is allowed when the list is empty');
  });
});
