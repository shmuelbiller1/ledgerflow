import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import {
  defineAction, canonicalDeclaration, actionNameProblem, type ActionDeclaration,
} from '../areas/platform/domain/authz/definition';
import { fieldActionFor, parseSensitiveFieldRegistry, unknownRegistryPaths } from '../areas/platform/domain/authz/sensitiveFields';
import { loadSensitiveFieldRegistry } from '../areas/platform/server/authz/declarations';
import { authzMode, authzModeKey, isEnforcing, AUTHZ_AREAS } from '../areas/platform/server/authz/modes';
import { createRuntime } from '../areas/platform/server/authz/runtime';
import { requireAction, authzMiddleware } from '../areas/platform/server/authz/refusal';
import { AuthzRefusal } from '../areas/platform/server/authz/errors';
import { door, findUndeclaredRoutes, installAuthzGate } from '../areas/platform/server/authz/door';
import { decide } from '../areas/platform/server/authz/decide';
import {
  endAuthority, registerRevoker, registeredRevokers, revokersFor, unregisterRevoker,
} from '../areas/platform/server/authz/authorityEnded';
import { authzAllowRowRequired } from '../areas/platform/server/authz/audit';
import {
  createRecordingWrapper, EffectsExceededError,
} from './fakes/recordingEffects';
import { createFakeRuntime, fakeClock } from './fakes/authzRuntime';
import { FakeAuthzDb, fakeTransaction } from './fakes/authzDb';
import { filesIn } from './helpers/repoScan';
import type { Principal } from '../areas/platform/domain/authz/types';
import type { Transaction } from '../server/db/firestore';

const NOW = 1_800_000_000_000;

function owner(): Principal {
  return {
    kind: 'person', id: 'u_owner', credentialId: 'session_u_owner', credentialIssuedAt: NOW - 1000,
    assurance: { aal: 'aal2', authTime: NOW - 1000 },
  };
}

function seededDb(): FakeAuthzDb {
  const db = new FakeAuthzDb();
  db.seed('workspaces', 'ws_a', {
    uid: 'u_owner', members: ['u_owner'], roles: { u_owner: 'owner' },
  });
  db.seed('users', 'u_owner', { accountStatus: 'active' });
  db.seed('vendors', 'v_a', { workspaceId: 'ws_a' });
  return db;
}

describe('defineAction and naming', () => {
  test('action ids are lower case dots with a closed-list verb', () => {
    assert.equal(actionNameProblem('vendor.bank_details.set'), undefined);
    assert.match(actionNameProblem('Vendor.update') ?? '', /lower case/);
    assert.match(actionNameProblem('vendor.updateall') ?? '', /closed list/);
    assert.equal(actionNameProblem('system.job.run_now'), undefined);
    assert.equal(actionNameProblem('platform.workspace.read_books'), undefined);
    assert.match(actionNameProblem('vendor') ?? '', /dots/);
  });

  test('defineAction requires recheckInTransaction for every non-read effect and freezes the result', () => {
    const base: ActionDeclaration = {
      id: 'vendor.update', summary: 'Change an ordinary vendor detail', effect: 'write', sensitivity: 'normal',
      principals: { person: { roles: ['owner'] } }, tenant: 'workspace', recheckInTransaction: false,
      audit: { event: 'VENDOR_UPDATED' }, status: 'approved',
    };
    assert.throws(() => defineAction(base), /recheckInTransaction/);
    const frozen = defineAction({ ...base, recheckInTransaction: true });
    assert.ok(Object.isFrozen(frozen));
    assert.equal(canonicalDeclaration(frozen), canonicalDeclaration({ ...frozen }));
  });
});

describe('sensitive-field registry', () => {
  test('loads the pinned registry and matches write and read field actions', () => {
    const registry = loadSensitiveFieldRegistry();
    assert.ok(registry.entries.length >= 8);
    assert.deepEqual(fieldActionFor(registry, 'bankDetails.accountNumber', 'write'), {
      group: 'vendor_bank', action: 'vendor.bank_details.set',
    });
    assert.deepEqual(fieldActionFor(registry, 'vendors.bankDetails.routingNumber', 'read'), {
      group: 'vendor_bank', action: 'vendor.bank_details.read',
    });
    assert.equal(fieldActionFor(registry, 'vendors.name', 'write'), undefined);
    assert.deepEqual(fieldActionFor(registry, 'bankDetails', 'write'), {
      group: 'vendor_bank', action: 'vendor.bank_details.set',
    });
    assert.deepEqual(fieldActionFor(registry, 'vendors.bankDetails', 'read'), {
      group: 'vendor_bank', action: 'vendor.bank_details.read',
    });
    assert.deepEqual(fieldActionFor(registry, 'employees.bankRouting', 'write'), {
      group: 'employee_bank', action: 'employee.bank_details.set',
    });
    assert.deepEqual(fieldActionFor(registry, 'employees.bankAccountType', 'read'), {
      group: 'employee_bank', action: 'employee.bank_details.read',
    });
    assert.deepEqual(fieldActionFor(registry, 'employees.hourlyRateCents', 'write'), {
      group: 'employee_pay_rate', action: 'employee.pay_rate.set',
    });
    assert.equal(fieldActionFor(registry, 'employees.routingNumber', 'write'), undefined);
    assert.equal(fieldActionFor(registry, 'employees.hourlyRate', 'write'), undefined);
    assert.deepEqual(unknownRegistryPaths(registry, ['vendors.bankDetails.*']), []);
    assert.throws(() => parseSensitiveFieldRegistry({ schemaVersion: 1, entries: [{ group: 'x', paths: [], writeAction: 'a.b.set' }] }), /field paths/);
  });
});

describe('rollout switch and runtime', () => {
  test('AUTHZ_MODE_<AREA> defaults to shadow, accepts enforce, refuses anything else', () => {
    assert.equal(authzModeKey('commands'), 'AUTHZ_MODE_COMMANDS');
    assert.equal(authzMode('COMMANDS', {}), 'shadow');
    assert.equal(authzMode('commands', { AUTHZ_MODE_COMMANDS: 'enforce' }), 'enforce');
    assert.equal(isEnforcing('ROUTES', { AUTHZ_MODE_ROUTES: 'enforce' }), true);
    assert.throws(() => authzMode('ADMIN', { AUTHZ_MODE_ADMIN: 'on' }), /shadow.*enforce/);
    assert.deepEqual([...AUTHZ_AREAS], ['COMMANDS', 'ROUTES', 'DELEGATED', 'ADMIN', 'BROWSER']);
  });

  test('runtime takes time from its clock and calls ports through fakes; a fault plan can fail the Nth call', async () => {
    const clock = fakeClock(NOW);
    const runtime = createFakeRuntime({ now: NOW, faults: { failOnCall: { port: 'email', call: 2, mode: 'fail' } } });
    assert.equal(runtime.clock.now(), NOW);
    clock.advance(5000);
    assert.equal(clock.now(), NOW + 5000);
    assert.equal((await runtime.email.send({ to: 'a@example.test', subject: 's' })).id, 'mail_fake');
    await assert.rejects(() => runtime.email.send({ to: 'b@example.test', subject: 's' }), /email failed/);
    assert.equal(runtime.calls.filter(call => call.port === 'email').length, 2);
    assert.throws(() => createRuntime({ clock: { now: () => 1 } } as never), /id generator/);
  });
});

describe('express door, gate and middleware', () => {
  test('door() runs the decision before the action; the gate refuses an undeclared route', async () => {
    const db = seededDb();
    const runtime = createFakeRuntime({ now: NOW });
    const app = express();
    app.use((req, _res, next) => {
      const carrier = req as express.Request & Record<string, unknown>;
      carrier.authzPrincipal = owner();
      carrier.authzWorkspaceId = 'ws_a';
      carrier.authzDb = db.asFirestore();
      carrier.authzRuntime = runtime;
      carrier.authzNow = NOW;
      next();
    });
    const router = express.Router();
    door(router, 'get', '/vendors/:id', {
      action: 'vendor.update',
      target: (req) => ({ table: 'vendors', id: String(req.params.id), workspaceId: 'ws_a' }),
    }, (_req, res) => { res.json({ ok: true }); });
    door(router, 'get', '/health', { public: true }, (_req, res) => { res.json({ ok: 'public' }); });
    router.get('/plain', (_req, res) => { res.json({ ok: 'plain' }); });
    app.use('/api', router);
    assert.ok(findUndeclaredRoutes(app).some(route => route.includes('/plain')));
    assert.ok(!findUndeclaredRoutes(app).some(route => route.includes('/vendors/:id')));
    installAuthzGate(app);

    const server = app.listen(0);
    try {
      await new Promise<void>(resolve => server.once('listening', () => resolve()));
      const address = server.address();
      assert.ok(address && typeof address === 'object');
      const base = `http://127.0.0.1:${address.port}`;
      const allowed = await fetch(`${base}/api/vendors/v_a`);
      assert.equal(allowed.status, 200);
      const publicRoute = await fetch(`${base}/api/health`);
      assert.equal(publicRoute.status, 200);
      const undeclared = await fetch(`${base}/api/plain`);
      assert.equal(undeclared.status, 403);
      assert.equal((await undeclared.json() as { code: string }).code, 'ACTION_UNDECLARED');
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  test('door() refuses with an authz code before calling the handler', async () => {
    const db = seededDb();
    const runtime = createFakeRuntime({ now: NOW });
    const app = express();
    app.use((req, _res, next) => {
      const carrier = req as express.Request & Record<string, unknown>;
      carrier.authzPrincipal = { ...owner(), id: 'u_outsider', credentialId: 'session_x' };
      carrier.authzWorkspaceId = 'ws_a';
      carrier.authzDb = db.asFirestore();
      carrier.authzRuntime = runtime;
      carrier.authzNow = NOW;
      next();
    });
    const router = express.Router();
    let handlerCalled = false;
    door(router, 'get', '/vendors/:id', {
      action: 'vendor.update',
      target: (req) => ({ table: 'vendors', id: String(req.params.id), workspaceId: 'ws_a' }),
    }, (_req, res) => { handlerCalled = true; res.json({ ok: true }); });
    app.use('/api', router);
    const server = app.listen(0);
    try {
      await new Promise<void>(resolve => server.once('listening', () => resolve()));
      const address = server.address();
      assert.ok(address && typeof address === 'object');
      const response = await fetch(`http://127.0.0.1:${address.port}/api/vendors/v_a`);
      assert.equal(response.status, 403);
      assert.equal((await response.json() as { code: string }).code, 'NOT_A_MEMBER');
      assert.equal(handlerCalled, false);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  test('requireAction throws AuthzRefusal and authzMiddleware answers the refusal', async () => {
    const db = seededDb();
    const runtime = createFakeRuntime({ now: NOW });
    await assert.rejects(
      () => requireAction(
        { action: 'vendor.update', principal: owner(), workspaceId: 'ws_a', target: { table: 'vendors', id: 'missing', workspaceId: 'ws_a' } },
        { db: db.asFirestore(), runtime },
      ),
      (error: unknown) => error instanceof AuthzRefusal && error.code === 'TARGET_NOT_FOUND',
    );
    const allowed = await requireAction(
      { action: 'vendor.update', principal: owner(), workspaceId: 'ws_a', target: { table: 'vendors', id: 'v_a', workspaceId: 'ws_a' } },
      { db: db.asFirestore(), runtime },
    );
    assert.equal(allowed.allow, true);

    const app = express();
    app.use((req, _res, next) => {
      const carrier = req as express.Request & Record<string, unknown>;
      carrier.authzPrincipal = owner();
      carrier.authzWorkspaceId = 'ws_a';
      carrier.authzDb = db.asFirestore();
      carrier.authzRuntime = runtime;
      carrier.authzNow = NOW;
      next();
    });
    app.get('/api/vendor', authzMiddleware('vendor.update', {
      target: () => ({ table: 'vendors', id: 'v_a', workspaceId: 'ws_a' }),
    }), (_req, res) => { res.json({ ok: true }); });
    const server = app.listen(0);
    try {
      await new Promise<void>(resolve => server.once('listening', () => resolve()));
      const address = server.address();
      assert.ok(address && typeof address === 'object');
      const response = await fetch(`http://127.0.0.1:${address.port}/api/vendor`);
      assert.equal(response.status, 200);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

describe('allowed-row policy, revokers and recording wrapper', () => {
  test('only ownerNotice and money_out, credential or admin allows require an authzDecisions row', () => {
    const db = seededDb();
    void db;
    const read = { id: 'a.b.read', ownerNotice: undefined, effect: 'read' } as unknown as ActionDeclaration;
    const notice = { id: 'a.b.set', ownerNotice: 'always', effect: 'write' } as unknown as ActionDeclaration;
    const money = { id: 'a.b.pay', effect: 'money_out' } as unknown as ActionDeclaration;
    assert.equal(authzAllowRowRequired(read), false);
    assert.equal(authzAllowRowRequired(notice), true);
    assert.equal(authzAllowRowRequired(money), true);
    assert.equal(authzAllowRowRequired(undefined), false);
  });

  test('endAuthority writes one authorityEvents row and calls every matching revoker in the same transaction', async () => {
    const db = seededDb();
    const seen: string[] = [];
    registerRevoker({
      id: 'test-revoker', handles: ['member_removed', 'role_lowered'],
      async run(_tx, change) { seen.push(change.kind); return { revoked: 2 }; },
    });
    assert.deepEqual(registeredRevokers().includes('test-revoker'), true);
    assert.deepEqual(revokersFor('member_removed'), ['test-revoker']);
    const tx = fakeTransaction(db);
    const row = await endAuthority(tx, { kind: 'member_removed', workspaceId: 'ws_a', uid: 'u_x' }, owner());
    assert.deepEqual(seen, ['member_removed']);
    assert.deepEqual(row.revokedBy, { 'test-revoker': 2 });
    const rows = db.docs.get('authorityEvents');
    assert.equal(rows?.size, 1);
    const memberRow = [...(rows?.values() ?? [])].find(entry => entry.kind === 'member_removed');
    assert.equal(memberRow?.workspaceId, 'ws_a', 'workspace-scoped events carry the top-level workspaceId');
    const personRow = await endAuthority(tx, { kind: 'person_suspended', uid: 'u_x' }, owner());
    assert.equal('workspaceId' in personRow, false, 'person-global events stay without a workspace scope');
    const personStored = [...(db.docs.get('authorityEvents')?.values() ?? [])].find(entry => entry.kind === 'person_suspended');
    assert.equal(personStored !== undefined && 'workspaceId' in personStored, false);
    assert.throws(() => registerRevoker({
      id: 'test-revoker', handles: ['member_removed'], async run() { return { revoked: 0 }; },
    }), /more than once/);
    assert.equal(unregisterRevoker('test-revoker'), true);
  });

  test('recording wrapper records touches and fails with effects-exceeded on an undeclared touch', async () => {
    const db = seededDb();
    const wrapper = createRecordingWrapper({
      db: db.asFirestore() as unknown as Parameters<typeof createRecordingWrapper>[0]['db'],
      stripe: { async createTransfer() { return { id: 'tr_1' }; } },
      fetch: async () => ({ ok: true }),
    });
    await wrapper.targets.db.collection('bills').doc('bill_a').get();
    const payout = (await import('../areas/platform/server/authz/declarations')).getDeclaredAction('payments.payout.run')!;
    wrapper.assertDeclared(payout);
    await wrapper.targets.stripe!.createTransfer!({ amount: 100 });
    wrapper.assertDeclared(payout);
    await wrapper.targets.fetch!('https://example.test');
    assert.throws(() => wrapper.assertDeclared(payout), (error: unknown) => {
      return error instanceof EffectsExceededError && error.code === 'effects-exceeded';
    });
    const other = createRecordingWrapper({
      db: db.asFirestore() as unknown as Parameters<typeof createRecordingWrapper>[0]['db'],
    });
    await other.targets.db.collection('secrets').doc('s1').get();
    assert.throws(() => other.assertDeclared(payout), /effects-exceeded/);
    const noEffects = (await import('../areas/platform/server/authz/declarations')).getDeclaredAction('vendor.bank_details.read')!;
    assert.throws(() => other.assertDeclared(noEffects), /declared effects are missing/);
  });

  test('the recording wrapper lives only in tests', () => {
    const files = [
      ...filesIn('src/areas'), ...filesIn('src/server'), ...filesIn('scripts'),
    ];
    const offenders = files.filter(file => {
      const text = fs.readFileSync(file, 'utf8');
      return /recordingEffects|createRecordingWrapper|EffectsExceededError/.test(text);
    });
    assert.deepEqual(offenders, []);
  });
});

void decide;
void NOW;
void (null as unknown as Transaction);
