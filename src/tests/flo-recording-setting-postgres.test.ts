/**
 * #1470 E18 (docs/PLAN.md §21): owner control for `workspace.floRecording` on real PostgreSQL.
 * The route is owner only, refuses empty or invalid bodies without turning recording on, audits each
 * change, isolates workspaces, and the saved switch decides whether Flo records alone or waits.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import express from 'express';
import { insertUser, makeWorkspace, mintJwt, request, restoreEnv, saveEnv, setTestEnv, startServer, type CreateApp, type Db } from './helpers/secHarness';
import { sandboxFixture } from './helpers/floSandbox';
import { recordFloPreparedSteps } from '../server/services/floRecording';
import { floRecordingRouter } from '../server/routes/floRecordingRoutes';
import type { UserRequest } from '../server/auth/requestUser';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

describe('#1470 E18 Flo recording owner control (PostgreSQL)', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const [owner, keeper, stranger] = [0, 1, 2].map(() => crypto.randomUUID());
  const mail = (name: string) => `${name}_${tag}@florecording.test`;
  const tokens: Record<string, string> = {};
  const madeWorkspaces: string[] = [];
  let db: Db; let server: Server | undefined; let base = ''; let savedEnv: Record<string, string | undefined> = {};

  const books = async (name: string, ownerUid: string, roles: Record<string, string>) => {
    const id = `ws_flo_${name}_${tag}`;
    madeWorkspaces.push(id);
    await makeWorkspace(db, id, `Flo Books ${name}`, ownerUid, roles);
    return id;
  };
  const route = (workspaceId: string, method: string, auth: string, workspaceBody?: unknown) =>
    request(base, method, `/api/v1/workspaces/${workspaceId}/flo-recording`, auth, workspaceBody);
  const auditRows = async (workspaceId: string) => (await db.collection('auditLogs').where('workspaceId', '==', workspaceId).get()).docs
    .map(doc => doc.data()).filter(row => row.action === 'FLO_RECORDING_CHANGED')
    .sort((a, b) => Number(a.seq) - Number(b.seq));
  const floRecordingOf = async (workspaceId: string) => ((await db.collection('workspaces').doc(workspaceId).get()).data() as Record<string, unknown> | undefined)?.floRecording as Record<string, unknown> | undefined;

  before(async () => {
    savedEnv = { ...saveEnv(), APP_URL: process.env.APP_URL };
    process.env.SESSION_SECRET = 'test-flo-recording-session-secret-0000000000000001';
    setTestEnv('florecording');
    const { getDb } = await import('../server/db/firestore');
    const { createApp } = await import('../../server') as { createApp: CreateApp };
    db = getDb();
    for (const [name, uid] of Object.entries({ owner, keeper, stranger })) {
      await insertUser(db, uid, mail(name));
      tokens[name] = await mintJwt(uid, mail(name));
    }
    ({ server } = await startServer(createApp));
    base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    process.env.APP_URL = base;
  });

  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    restoreEnv(savedEnv);
    if (!db) return;
    for (const id of madeWorkspaces) {
      await db.pool.query('delete from sandbox.sandboxes where workspace_id = $1', [id]).catch(() => undefined);
      await db.pool.query('delete from public."auditLogs" where workspace_id = $1', [id]).catch(() => undefined);
      await db.pool.query('delete from public."workspaces" where id = $1', [id]).catch(() => undefined);
    }
    await db.terminate().catch(() => undefined);
  });

  test('owner turns Flo recording on and off, each change is audited, and empty or missing bodies never turn it on', async () => {
    const ws = await books('lifecycle', owner, { [owner]: 'owner', [keeper]: 'bookkeeper' });

    const initial = await route(ws, 'GET', tokens.owner);
    assert.equal(initial.status, 200, initial.text);
    assert.equal((initial.json as { recordAlone: unknown }).recordAlone, null);

    for (const [label, body] of [['empty body', {}], ['missing body', undefined], ['on without amount', { enabled: true }], ['zero amount', { enabled: true, askAboveCents: 0 }]] as const) {
      const refused = await route(ws, 'PATCH', tokens.owner, body);
      assert.equal(refused.status, 400, `${label}: ${refused.text}`);
      assert.equal(await floRecordingOf(ws), undefined, `${label} left recording off`);
    }
    assert.equal((await auditRows(ws)).length, 0, 'refused saves are not audited as changes');

    const on = await route(ws, 'PATCH', tokens.owner, { enabled: true, askAboveCents: 5000 });
    assert.equal(on.status, 200, on.text);
    const onBody = on.json as { recordAlone: { enabled: boolean; askAboveCents: number; currency: string; byUid: string } };
    assert.deepEqual([onBody.recordAlone.enabled, onBody.recordAlone.askAboveCents, onBody.recordAlone.currency, onBody.recordAlone.byUid], [true, 5000, 'USD', owner]);
    assert.equal((await floRecordingOf(ws))?.recordAlone && ((await floRecordingOf(ws))?.recordAlone as { enabled: boolean }).enabled, true);
    const afterOn = await route(ws, 'GET', tokens.owner);
    assert.equal((afterOn.json as { recordAlone: { enabled: boolean } }).recordAlone.enabled, true);

    let audit = await auditRows(ws);
    assert.equal(audit.length, 1);
    assert.equal(audit[0].entityType, 'workspace');
    assert.equal(audit[0].entityId, ws);
    assert.equal(audit[0].uid, owner);
    assert.equal((audit[0].details as { description?: string }).description, 'Turned on recording alone for "Flo", always asking above 5000 USD');

    const off = await route(ws, 'PATCH', tokens.owner, { enabled: false });
    assert.equal(off.status, 200, off.text);
    assert.equal((off.json as { recordAlone: { enabled: boolean } }).recordAlone.enabled, false);
    assert.equal((await floRecordingOf(ws))?.recordAlone && ((await floRecordingOf(ws))?.recordAlone as { enabled: boolean }).enabled, false);
    assert.equal(((await route(ws, 'GET', tokens.owner)).json as { recordAlone: { enabled: boolean } }).recordAlone.enabled, false);

    audit = await auditRows(ws);
    assert.equal(audit.length, 2);
    assert.equal((audit[1].details as { description?: string }).description, 'Turned off recording alone for "Flo"');
  });

  test('a non-owner is refused, and one workspace cannot change another workspace’s switch', async () => {
    const wsA = await books('isola', owner, { [owner]: 'owner', [keeper]: 'bookkeeper' });
    const wsB = await books('isolb', stranger, { [stranger]: 'owner' });

    for (const [method, body, token] of [
      ['GET', undefined, tokens.keeper], ['PATCH', { enabled: true, askAboveCents: 5000 }, tokens.keeper],
      ['GET', undefined, tokens.stranger], ['PATCH', { enabled: true, askAboveCents: 5000 }, tokens.stranger],
      ['GET', undefined, tokens.owner],
    ] as const) {
      const path = method === 'GET' ? wsA : wsA;
      const result = await request(base, method, `/api/v1/workspaces/${path}/flo-recording`, token, body);
      if (method === 'GET' && token === tokens.owner) {
        assert.equal(result.status, 200, result.text);
        continue;
      }
      assert.equal(result.status, 403, `${method} ${token === tokens.owner ? 'owner-of-other' : 'not-owner'}: ${result.text}`);
    }
    const wrongWorkspaceBody = await route(wsA, 'PATCH', tokens.owner, { workspaceId: wsB, enabled: true, askAboveCents: 5000 });
    assert.equal(wrongWorkspaceBody.status, 400, wrongWorkspaceBody.text);
    const ownerOfATouchesB = await route(wsB, 'PATCH', tokens.owner, { enabled: true, askAboveCents: 5000 });
    assert.equal(ownerOfATouchesB.status, 403, ownerOfATouchesB.text);
    assert.equal(await floRecordingOf(wsA), undefined, 'A stayed off');
    assert.equal(await floRecordingOf(wsB), undefined, 'B stayed off');
    assert.equal((await auditRows(wsA)).length, 0);
    assert.equal((await auditRows(wsB)).length, 0);
  });

  test('the router handlers work directly on a standalone app', async () => {
    const ws = await books('direct', owner, { [owner]: 'owner', [keeper]: 'bookkeeper' });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const uid = req.header('x-test-uid') ?? '';
      (req as unknown as { user: { uid: string; email: string } }).user = { uid, email: `${uid}@florecording.test` };
      next();
    });
    app.use('/api/v1/workspaces/:workspaceId/flo-recording', floRecordingRouter);
    const direct = await new Promise<Server>(resolve => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    const directBase = `http://127.0.0.1:${(direct.address() as { port: number }).port}`;
    try {
      const url = `${directBase}/api/v1/workspaces/${ws}/flo-recording`;
      const initial = await fetch(url, { headers: { 'x-test-uid': owner } });
      const initialBody = await initial.json() as { recordAlone: unknown };
      assert.equal(initial.status, 200, JSON.stringify(initialBody));
      assert.equal(initialBody.recordAlone, null);

      const empty = await fetch(url, {
        method: 'PATCH', headers: { 'content-type': 'application/json', 'x-test-uid': owner }, body: JSON.stringify({}),
      });
      assert.equal(empty.status, 400, await empty.text());

      const saved = await fetch(url, {
        method: 'PATCH', headers: { 'content-type': 'application/json', 'x-test-uid': owner },
        body: JSON.stringify({ enabled: true, askAboveCents: 5000 }),
      });
      const savedBody = await saved.json() as { recordAlone: { enabled: boolean } };
      assert.equal(saved.status, 200, JSON.stringify(savedBody));
      assert.equal(savedBody.recordAlone.enabled, true);
      const readBack = await fetch(url, { headers: { 'x-test-uid': owner } });
      assert.equal((await readBack.json() as { recordAlone: { enabled: boolean } }).recordAlone.enabled, true);

      const refused = await fetch(url, {
        method: 'PATCH', headers: { 'content-type': 'application/json', 'x-test-uid': keeper },
        body: JSON.stringify({ enabled: false }),
      });
      assert.equal(refused.status, 403, await refused.text());
    } finally {
      await new Promise<void>(resolve => direct.close(() => resolve()));
    }
  });

  test('with the switch on an allowed Flo command records alone; with it off the same work waits', async t => {
    const f = await sandboxFixture(db, t, { prefix: 'flo18route', workspace: { bypassBilling: true } });
    const fixture = await f.data(`workspaces/${f.workspaceId}`) as Record<string, unknown>;
    await db.doc(`workspaces/${f.workspaceId}`).update({
      members: [...((fixture.members as string[]) ?? []), owner], roles: { [owner]: 'owner' },
    });
    const token = tokens.owner;
    const journalInput = (cents: number, description: string) => ({
      transaction: {
        workspaceId: f.workspaceId, date: '2026-10-20', description,
        lines: [{ accountId: f.id('rent'), amountCents: cents }, { accountId: f.id('bank'), amountCents: -cents }],
      },
    });
    const person = { user: f.owner, headers: {} } as unknown as UserRequest;
    const transactionsNamed = async (description: string) => (await db.collection('transactions').where('workspaceId', '==', f.workspaceId).get()).docs
      .map(doc => doc.data()).filter(row => row.description === description);

    const turnedOn = await route(f.workspaceId, 'PATCH', token, { enabled: true, askAboveCents: 5000 });
    assert.equal(turnedOn.status, 200, turnedOn.text);
    const allowed = await f.add('journal.create', journalInput(2500, 'Flo records alone via route'));
    const allowedStep = allowed.steps.at(-1)!;
    const scope = { workspaceId: f.workspaceId, sandboxId: f.sandboxId };
    const recorded = await recordFloPreparedSteps(db, person, scope, { revision: allowed.revision }, { stepIds: [allowedStep.id] });
    assert.equal(recorded.recorded, true);
    assert.deepEqual(recorded.accepted, [allowedStep.id]);
    assert.equal((await transactionsNamed('Flo records alone via route')).length, 1);

    const turnedOff = await route(f.workspaceId, 'PATCH', token, { enabled: false });
    assert.equal(turnedOff.status, 200, turnedOff.text);
    const waits = await f.add('journal.create', journalInput(2500, 'Flo waits when off'));
    const waitsStep = waits.steps.at(-1)!;
    const waiting = await recordFloPreparedSteps(db, person, scope, { revision: waits.revision }, { stepIds: [waitsStep.id] });
    assert.equal(waiting.recorded, false);
    assert.match(waiting.reason ?? '', /off/);
    assert.equal((await transactionsNamed('Flo waits when off')).length, 0);
  });
});
