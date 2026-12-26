/**
 * H04 (#1470): independent workspace rollout controls.
 *
 * Each kind of work starts off, an owner turns each on or off independently, only an owner can
 * change one, and the server refusal names the kind without blocking reads or always-ask work.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ROLLOUT_CONTROLS,
  ROLLOUT_ALL_ON,
  rolloutOffCode,
  rolloutOffMessage,
  rolloutOn,
  type RolloutControls,
} from '../areas/platform/domain/rolloutControls';
import { rolloutBlock, RolloutSettingError, setRolloutControl } from '../areas/platform/server/rolloutControls';
import { workspaceRolloutControlCommand } from '../areas/platform/commands/rolloutControls';
import type { Firestore } from '../server/db/firestore';
import { startEvidenceIntakeRun } from '../server/services/agentRuns';
import { consentAgentGrant } from '../server/auth/agentGrant';
import { createConnectionKey } from '../server/auth/connectionKey';
import { ingestExternalRecordViaCommand } from '../server/integrations/commandIngestion';
import { normalizeEvidenceSource } from '../server/integrations/evidenceIntake';
import { syncOneBank } from '../server/routes/plaidRoutes';
import { MemoryDb } from './helpers/commandTestUtils';

const asDb = (db: MemoryDb): Firestore => db as unknown as Firestore;

const ws = 'ws-rollout-test';

function seedRolloutWorkspace(db: MemoryDb, fields: Record<string, unknown> = {}): void {
  db.seed(`workspaces/${ws}`, {
    id: ws, uid: 'owner-1', members: ['owner-1', 'book-1'],
    roles: { 'owner-1': 'owner', 'book-1': 'bookkeeper' }, currency: 'USD', ...fields,
  });
}

test('every rollout control defaults to off when the map or switch is missing', () => {
  for (const control of ROLLOUT_CONTROLS) {
    assert.equal(rolloutOn(undefined, control), false, control);
    assert.equal(rolloutOn({}, control), false, control);
    assert.equal(rolloutOn({ rolloutControls: {} }, control), false, control);
    assert.equal(rolloutOn({ rolloutControls: { [control]: { enabled: false } } } as Record<string, unknown>, control), false, control);
    assert.equal(rolloutOn({ rolloutControls: ROLLOUT_ALL_ON }, control), true, control);
  }
});

test('an owner turns each control on and off independently', async () => {
  const db = new MemoryDb();
  seedRolloutWorkspace(db);
  const enabled: RolloutControls = {};
  for (const control of ROLLOUT_CONTROLS) {
    const result = await setRolloutControl(asDb(db), { workspaceId: ws, uid: 'owner-1', control, on: true });
    assert.equal(result.on, true);
    assert.equal(result.previous, false, `${control} started off`);
    assert.deepEqual(result.rolloutControls[control], { enabled: true, byUid: 'owner-1', at: result.rolloutControls[control]!.at });
    enabled[control] = { enabled: true };
    const stored = db.read(`workspaces/${ws}`) as Record<string, unknown>;
    for (const other of ROLLOUT_CONTROLS) {
      assert.equal(rolloutOn(stored, other), other in enabled, `${control} changed only itself (${other})`);
    }
  }
  const off = await setRolloutControl(asDb(db), { workspaceId: ws, uid: 'owner-1', control: 'review', on: false });
  assert.equal(off.previous, true);
  const stored = db.read(`workspaces/${ws}`) as Record<string, unknown>;
  assert.equal(rolloutOn(stored, 'review'), false);
  assert.equal(rolloutOn(stored, 'ingestion'), true, 'other controls stay on');
});

test('only an owner can change a rollout control and bad input is refused', async () => {
  const db = new MemoryDb();
  seedRolloutWorkspace(db);
  await assert.rejects(
    () => setRolloutControl(asDb(db), { workspaceId: ws, uid: 'book-1', control: 'review', on: true }),
    (err: unknown) => err instanceof RolloutSettingError && err.status === 403,
  );
  await assert.rejects(
    () => setRolloutControl(asDb(db), { workspaceId: ws, uid: 'owner-1', control: 'payroll', on: true }),
    (err: unknown) => err instanceof RolloutSettingError && err.status === 400,
  );
  await assert.rejects(
    () => setRolloutControl(asDb(db), { workspaceId: ws, uid: 'owner-1', control: 'review', on: 'yes' }),
    (err: unknown) => err instanceof RolloutSettingError && err.status === 400,
  );
  const stored = db.read(`workspaces/${ws}`) as Record<string, unknown>;
  assert.equal(rolloutOn(stored, 'review'), false, 'refused changes wrote nothing');
});

test('each switch refuses only its own kind of work with a clear message when off', async () => {
  const db = new MemoryDb();
  seedRolloutWorkspace(db, { rolloutControls: {} });
  for (const control of ROLLOUT_CONTROLS) {
    const block = await rolloutBlock(asDb(db), ws, control);
    assert.ok(block, control);
    assert.equal(block.status, 409);
    assert.equal(block.code, rolloutOffCode(control));
    assert.equal(block.message, rolloutOffMessage(control));
    assert.match(block.message, /turned off|off for this workspace/);
    const result = await setRolloutControl(asDb(db), { workspaceId: ws, uid: 'owner-1', control, on: true });
    assert.equal(result.on, true);
    assert.equal(await rolloutBlock(asDb(db), ws, control), null, `${control} work is allowed once on`);
    for (const other of ROLLOUT_CONTROLS.filter(c => c !== control)) {
      assert.ok(await rolloutBlock(asDb(db), ws, other), `${control} on leaves ${other} off`);
    }
    await setRolloutControl(asDb(db), { workspaceId: ws, uid: 'owner-1', control, on: false });
  }
});

test('each off switch refuses its real server entry point with its own code', async () => {
  const db = new MemoryDb();
  seedRolloutWorkspace(db, { rolloutControls: {} });
  const conn = { uid: 'owner-1', email: 'owner@example.test' };

  await assert.rejects(
    () => startEvidenceIntakeRun(asDb(db), { workspaceId: ws, actorUser: conn as never, documentIds: ['doc-1'] }),
    (err: { code?: string }) => err.code === 'JOBS_OFF',
  );
  await assert.rejects(
    () => consentAgentGrant(asDb(db), ws, conn, { clientId: 'app', clientName: 'App', purpose: 'test' } as never),
    (err: { code?: string }) => err.code === 'EXTERNAL_CLIENT_OFF',
  );
  await assert.rejects(
    () => createConnectionKey(asDb(db), ws, conn, { name: 'Key' } as never),
    (err: { code?: string }) => err.code === 'EXTERNAL_CLIENT_OFF',
  );
  await assert.rejects(
    () => ingestExternalRecordViaCommand({ db: asDb(db), workspaceId: ws, actorUser: conn as never, connectionId: 'c', provider: 'shopify', entityType: 'customer', externalId: 'e', commandName: 'customer.create', input: {} }),
    (err: { code?: string }) => err.code === 'INGESTION_OFF',
  );
  await assert.rejects(
    () => normalizeEvidenceSource(asDb(db), { workspaceId: ws, doc: { id: 'g1', workspaceId: ws, name: 'bill.pdf', fileUrl: `data:application/pdf;base64,${Buffer.from('%PDF-1.4\n%%EOF\n').toString('base64')}`, mimeType: 'application/pdf', sizeBytes: 20, tags: ['gmail'], source: 'gmail' } }),
    (err: { code?: string }) => err.code === 'INGESTION_OFF',
  );
  await assert.rejects(
    () => syncOneBank(asDb(db), { id: 'bank-1', ref: { id: 'bank-1', update: async () => undefined }, data: () => ({ institutionName: 'Bank' }) }, { workspaceId: ws, uid: 'owner-1', workspaceCurrency: 'USD' }),
    (err: { code?: string }) => err.code === 'INGESTION_OFF',
  );
});

test('the workspace.rollout command refuses API keys, developer tokens, Flo sandboxes and outside agents', async () => {
  for (const flag of ['usedApiKeyId', 'developerWorkspaceId', 'assistantSandboxId', 'agentGrantId']) {
    await assert.rejects(
      () => workspaceRolloutControlCommand.handler(
        { db: {} as Firestore, workspaceId: ws, actor: 'owner-1', email: 'owner@example.test', role: 'owner', workspace: {}, user: { uid: 'owner-1', [flag]: 'caller-1' } } as never,
        {} as never,
        { control: 'review', on: true },
      ),
      (err: { code?: string; status?: number }) => err.code === 'PERSON_ONLY' && err.status === 403,
      flag,
    );
  }
});

test('the five rollout controls never include an always-ask kind of work', () => {
  assert.deepEqual([...ROLLOUT_CONTROLS], ['review', 'ingestion', 'jobs', 'externalClient', 'bulkApproval']);
  for (const alwaysAsk of ['paying', 'payroll', 'refunds', 'sending', 'filing', 'deleting', 'bankDetails', 'access', 'closedMonths']) {
    assert.equal((ROLLOUT_CONTROLS as readonly string[]).includes(alwaysAsk), false, alwaysAsk);
  }
  for (const control of ROLLOUT_CONTROLS) assert.notEqual(rolloutOffCode(control), 'ALWAYS_ASK_OFF');
});
