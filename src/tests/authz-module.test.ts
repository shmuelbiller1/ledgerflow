import { after, before, describe, test } from 'node:test';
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
import { door, doorHandler, findUndeclaredRoutes, installAuthzGate } from '../areas/platform/server/authz/door';
import { withRouteEffects, guardEffectsDb, effectExceededReason } from '../areas/platform/server/authz/effects';
import { loadRouteTarget } from '../areas/platform/server/authz/routeTarget';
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
import type { Firestore, Transaction } from '../server/db/firestore';
import { MemoryDb } from './helpers/commandTestUtils';
import { handleWorkspaceExport } from '../server/routes/workspaceApiRoutes';
import { brandingRouter } from '../server/routes/brandingRoutes';
import { paymentRouter } from '../server/routes/paymentRoutes';
import { setStripeForTest } from '../server/services/stripeService';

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

/** Express app whose requests carry an authz principal, workspace and database. */
function authzApp(db: FakeAuthzDb, principal: Principal = owner()): express.Express {
  const runtime = createFakeRuntime({ now: NOW });
  const app = express();
  app.use((req, _res, next) => {
    const carrier = req as express.Request & Record<string, unknown>;
    carrier.authzPrincipal = principal;
    carrier.authzWorkspaceId = 'ws_a';
    carrier.authzDb = db.asFirestore();
    carrier.authzRuntime = runtime;
    carrier.authzNow = NOW;
    next();
  });
  return app;
}

/** Run one request path against an ephemeral server. */
async function withServer<T>(app: express.Express, run: (base: string) => Promise<T>): Promise<T> {
  const server = app.listen(0);
  try {
    await new Promise<void>(resolve => server.once('listening', () => resolve()));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    return await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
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
    assert.equal(authzMode('routes', { AUTHZ_MODE_ROUTES: 'off' }), 'off');
    assert.equal(authzMode('routes', { AUTHZ_MODE_ROUTES: 'warn' }), 'warn');
    assert.equal(isEnforcing('ROUTES', { AUTHZ_MODE_ROUTES: 'enforce' }), true);
    assert.throws(() => authzMode('ADMIN', { AUTHZ_MODE_ADMIN: 'on' }), /off.*warn.*shadow.*enforce/);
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
  let previousRoutesMode: string | undefined;
  before(() => {
    previousRoutesMode = process.env.AUTHZ_MODE_ROUTES;
    process.env.AUTHZ_MODE_ROUTES = 'enforce';
  });
  after(() => {
    if (previousRoutesMode === undefined) delete process.env.AUTHZ_MODE_ROUTES;
    else process.env.AUTHZ_MODE_ROUTES = previousRoutesMode;
  });

  test('door() runs the decision before the action; the gate refuses an undeclared route', async () => {
    const db = seededDb();
    const app = authzApp(db);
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

    await withServer(app, async (base) => {
      const allowed = await fetch(`${base}/api/vendors/v_a`);
      assert.equal(allowed.status, 200);
      const publicRoute = await fetch(`${base}/api/health`);
      assert.equal(publicRoute.status, 200);
      const undeclared = await fetch(`${base}/api/plain`);
      assert.equal(undeclared.status, 403);
      assert.equal((await undeclared.json() as { code: string }).code, 'ACTION_UNDECLARED');
    });
  });

  test('door() refuses with an authz code before calling the handler', async () => {
    const db = seededDb();
    const app = authzApp(db, { ...owner(), id: 'u_outsider', credentialId: 'session_x' });
    const router = express.Router();
    let handlerCalled = false;
    door(router, 'get', '/vendors/:id', {
      action: 'vendor.update',
      target: (req) => ({ table: 'vendors', id: String(req.params.id), workspaceId: 'ws_a' }),
    }, (_req, res) => { handlerCalled = true; res.json({ ok: true }); });
    app.use('/api', router);
    await withServer(app, async (base) => {
      const response = await fetch(`${base}/api/vendors/v_a`);
      assert.equal(response.status, 403);
      assert.equal((await response.json() as { code: string }).code, 'NOT_A_MEMBER');
      assert.equal(handlerCalled, false);
    });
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

    const app = authzApp(db);
    app.get('/api/vendor', authzMiddleware('vendor.update', {
      target: () => ({ table: 'vendors', id: 'v_a', workspaceId: 'ws_a' }),
    }), (_req, res) => { res.json({ ok: true }); });
    await withServer(app, async (base) => {
      const response = await fetch(`${base}/api/vendor`);
      assert.equal(response.status, 200);
    });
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

describe('phase 2: declared effects and route target loaders', () => {
  test('an undeclared read is refused with effects-exceeded in enforce and written to the authority log', async () => {
    const db = seededDb();
    db.seed('bills', 'bill_a', { workspaceId: 'ws_a' });
    const declaration = (await import('../areas/platform/server/authz/declarations')).getDeclaredAction('vendor.update')!;
    const previous = process.env.AUTHZ_MODE_ROUTES;
    try {
      delete process.env.AUTHZ_MODE_ROUTES;
      const shadowResult = await withRouteEffects(declaration, {
        action: 'vendor.update', door: 'route:GET /shadow', workspaceId: 'ws_a', principalId: 'u_owner', db: db.asFirestore(), now: NOW,
      }, async () => {
        const shadowDb = guardEffectsDb(db.asFirestore());
        const snap = await shadowDb.collection('bills').doc('bill_a').get();
        return snap.exists;
      });
      assert.equal(shadowResult, true, 'shadow records but does not refuse');
      const decisions = db.added.filter(entry => entry.collection === 'authzDecisions');
      assert.ok(decisions.some(entry => entry.data.code === 'EFFECT_UNDECLARED' && (entry.data.touch as { target?: string }).target === 'bills'));
      assert.ok(db.added.some(entry => entry.collection === 'authorityEvents' && entry.data.kind === 'effects_exceeded'));

      process.env.AUTHZ_MODE_ROUTES = 'enforce';
      await assert.rejects(
        () => withRouteEffects(declaration, {
          action: 'vendor.update', door: 'route:GET /enforce', workspaceId: 'ws_a', principalId: 'u_owner', db: db.asFirestore(), now: NOW,
        }, async () => {
          const enforceDb = guardEffectsDb(db.asFirestore());
          await enforceDb.collection('bills').doc('bill_a').get();
        }),
        (error: unknown) => error instanceof AuthzRefusal && error.code === 'effects-exceeded' && error.status === 500,
      );
      assert.ok(db.added.some(entry => entry.collection === 'authorityEvents' && entry.data.door === 'route:GET /enforce'));
      assert.match(effectExceededReason(declaration, { kind: 'read', target: 'bills' }) ?? '', /effects-exceeded|not declared/);
      assert.equal(effectExceededReason(declaration, { kind: 'read', target: 'vendors' }), undefined);
    } finally {
      if (previous === undefined) delete process.env.AUTHZ_MODE_ROUTES;
      else process.env.AUTHZ_MODE_ROUTES = previous;
    }
  });

  test('route target loader returns the RecordId only for the allowed workspace and refuses a foreign id', async () => {
    const db = seededDb();
    db.seed('vendors', 'v_b', { workspaceId: 'ws_b' });
    const loaded = await loadRouteTarget(db.asFirestore(), 'ws_a', 'vendors', 'v_a', 'vendor.update');
    assert.equal(loaded.id, 'v_a');
    assert.equal(loaded.workspaceId, 'ws_a');
    assert.equal(loaded.table, 'vendors');
    await assert.rejects(
      () => loadRouteTarget(db.asFirestore(), 'ws_a', 'vendors', 'v_b', 'vendor.update'),
      (error: unknown) => error instanceof AuthzRefusal && error.code === 'TARGET_NOT_FOUND' && error.status === 404,
    );
    await assert.rejects(
      () => loadRouteTarget(db.asFirestore(), 'ws_a', 'vendors', 'missing', 'vendor.update'),
      (error: unknown) => error instanceof AuthzRefusal && error.code === 'TARGET_NOT_FOUND',
    );
  });

  test('door targetRecords checks every record of a multi-target route', async () => {
    const db = seededDb();
    db.seed('bills', 'b_a', { workspaceId: 'ws_a' });
    db.seed('bills', 'b_a2', { workspaceId: 'ws_a' });
    db.seed('bills', 'b_b', { workspaceId: 'ws_b' });
    const app = authzApp(db);
    app.use(express.json());
    const router = express.Router();
    door(router, 'post', '/payout-run', {
      action: 'payments.payout.run',
      targetRecords: { table: 'bills', ids: req => ((req.body as { ids?: string[] }).ids ?? []) },
    }, (_req, res) => { res.json({ ok: true }); });
    app.use('/api', router);
    const previous = process.env.AUTHZ_MODE_ROUTES;
    process.env.AUTHZ_MODE_ROUTES = 'enforce';
    try {
      await withServer(app, async (base) => {
        const allowed = await fetch(`${base}/api/payout-run`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: ['b_a', 'b_a2'] }),
        });
        assert.equal(allowed.status, 200);
        const foreign = await fetch(`${base}/api/payout-run`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: ['b_a', 'b_b'] }),
        });
        assert.equal(foreign.status, 404);
        assert.equal((await foreign.json() as { code: string }).code, 'TARGET_NOT_FOUND');
      });
    } finally {
      if (previous === undefined) delete process.env.AUTHZ_MODE_ROUTES;
      else process.env.AUTHZ_MODE_ROUTES = previous;
    }
  });

  test('money route refuses an undeclared touch before the first write and records only after it', async () => {
    const db = seededDb();
    db.seed('bills', 'bill_a', { workspaceId: 'ws_a' });
    const declaration = (await import('../areas/platform/server/authz/declarations')).getDeclaredAction('payments.payout.run')!;
    const previous = process.env.AUTHZ_MODE_ROUTES;
    process.env.AUTHZ_MODE_ROUTES = 'enforce';
    try {
      await assert.rejects(
        () => withRouteEffects(declaration, {
          action: 'payments.payout.run', door: 'route:POST /early', workspaceId: 'ws_a', principalId: 'u_owner', db: db.asFirestore(), now: NOW,
        }, async () => {
          const guarded = guardEffectsDb(db.asFirestore());
          await guarded.collection('secrets').add({ workspaceId: 'ws_a' });
        }),
        (error: unknown) => error instanceof AuthzRefusal && error.code === 'effects-exceeded',
      );
      assert.equal(db.docs.get('secrets')?.size ?? 0, 0, 'refused before the first write');

      const result = await withRouteEffects(declaration, {
        action: 'payments.payout.run', door: 'route:POST /late', workspaceId: 'ws_a', principalId: 'u_owner', db: db.asFirestore(), now: NOW,
      }, async () => {
        const guarded = guardEffectsDb(db.asFirestore());
        await guarded.collection('bills').doc('bill_a').set({ workspaceId: 'ws_a', status: 'paid' });
        await guarded.collection('secrets').add({ workspaceId: 'ws_a' });
        return 'finished';
      });
      assert.equal(result, 'finished', 'an undeclared touch after the first write does not stop the run');
      assert.ok(db.added.some(entry => entry.collection === 'authorityEvents' && entry.data.kind === 'effects_exceeded'));
    } finally {
      if (previous === undefined) delete process.env.AUTHZ_MODE_ROUTES;
      else process.env.AUTHZ_MODE_ROUTES = previous;
    }
  });

  test('door targetRecord refuses a foreign-workspace id through the authz error path', async () => {
    const db = seededDb();
    db.seed('vendors', 'v_b', { workspaceId: 'ws_b' });
    const app = authzApp(db);
    const router = express.Router();
    let handlerCalled = false;
    door(router, 'get', '/vendors/:id', {
      action: 'vendor.update',
      targetRecord: { table: 'vendors', id: req => String(req.params.id) },
    }, (_req, res) => { handlerCalled = true; res.json({ ok: true }); });
    app.use('/api', router);
    const previous = process.env.AUTHZ_MODE_ROUTES;
    process.env.AUTHZ_MODE_ROUTES = 'enforce';
    try {
      await withServer(app, async (base) => {
        const response = await fetch(`${base}/api/vendors/v_b`);
        assert.equal(response.status, 404);
        assert.equal((await response.json() as { code: string }).code, 'TARGET_NOT_FOUND');
        assert.equal(handlerCalled, false);
      });
    } finally {
      if (previous === undefined) delete process.env.AUTHZ_MODE_ROUTES;
      else process.env.AUTHZ_MODE_ROUTES = previous;
    }
  });
});

async function inRoutesMode<T>(mode: string, run: () => Promise<T>): Promise<T> {
  const previous = process.env.AUTHZ_MODE_ROUTES;
  process.env.AUTHZ_MODE_ROUTES = mode;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.AUTHZ_MODE_ROUTES;
    else process.env.AUTHZ_MODE_ROUTES = previous;
  }
}

/** Express app with an owner request, a request-scoped fake database and the authz carrier. */
function routeTestApp(db: MemoryDb, register: (app: express.Express) => void): express.Express {
  const runtime = createFakeRuntime({ now: NOW });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const carrier = req as express.Request & Record<string, unknown>;
    carrier.user = { uid: 'u_owner', email: 'owner@example.test', aal: 'aal2', auth_time: Math.floor(NOW / 1000) - 10 };
    carrier.authzPrincipal = owner();
    carrier.authzWorkspaceId = 'ws_a';
    carrier.authzDb = db as unknown as Firestore;
    carrier.authzRuntime = runtime;
    carrier.authzNow = NOW;
    next();
  });
  register(app);
  return app;
}

function seedRouteBooks(db: MemoryDb): void {
  db.seed('workspaces/ws_a', {
    id: 'ws_a', name: 'Route Books', uid: 'u_owner', currency: 'USD', baseCurrency: 'USD',
    members: ['u_owner'], roles: { u_owner: 'owner' }, plan: 'enterprise', bypassBilling: true,
  });
  db.seed('users/u_owner', { accountStatus: 'active', email: 'owner@example.test' });
}

describe('phase 2: wired routes keep their result with the effects guard in shadow', () => {
  test('export route returns the same backup in shadow and off', async () => {
    const run = (mode: string) => {
      const db = new MemoryDb();
      seedRouteBooks(db);
      db.seed('transactions/tx_1', {
        id: 'tx_1', workspaceId: 'ws_a', date: '2026-12-01', description: 'Consulting income',
        totalAmountCents: 125000, currency: 'USD', status: 'posted', type: 'actual',
        lines: [{ accountId: 'ws_a_cash', debit: 125000, credit: 0 }, { accountId: 'ws_a_sales', credit: 125000 }],
      });
      const app = routeTestApp(db, (a) => {
        a.get('/api/v1/workspaces/:workspaceId/export', doorHandler({ action: 'workspace.backup.export' }, handleWorkspaceExport));
      });
      return inRoutesMode(mode, () => withServer(app, async (base) => {
        const res = await fetch(`${base}/api/v1/workspaces/ws_a/export`);
        const body = await res.json() as { workspace?: { id?: string }; metadata?: { counts?: Record<string, number>; transactionCount?: number }; transactions?: unknown[] };
        return {
          status: res.status,
          contentType: res.headers.get('content-type'),
          workspaceId: body.workspace?.id,
          transactionCount: body.metadata?.transactionCount,
          transactionRows: body.transactions?.length,
        };
      }));
    };
    const off = await run('off');
    const shadow = await run('shadow');
    assert.deepEqual(shadow, off);
    assert.equal(off.status, 200);
    assert.equal(off.transactionCount, 1);
  });

  test('branding save route returns the same answer in shadow and off', async () => {
    const run = (mode: string) => {
      const db = new MemoryDb();
      seedRouteBooks(db);
      const app = routeTestApp(db, (a) => {
        a.use('/api/v1/workspaces/:workspaceId/branding', brandingRouter);
      });
      return inRoutesMode(mode, () => withServer(app, async (base) => {
        const res = await fetch(`${base}/api/v1/workspaces/ws_a/branding`, {
          method: 'PUT', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ branding: { color: '#1d4ed8', footer: 'Thank you' } }),
        });
        const body = await res.json() as { status?: string; branding?: { color?: string; footer?: string } };
        const stored = db.read('workspaces/ws_a')?.branding as { color?: string; footer?: string } | undefined;
        return {
          status: res.status,
          bodyStatus: body.status,
          branding: { color: body.branding?.color, footer: body.branding?.footer },
          stored: { color: stored?.color, footer: stored?.footer },
        };
      }));
    };
    const off = await run('off');
    const shadow = await run('shadow');
    assert.deepEqual(shadow, off);
    assert.equal(off.status, 200);
    assert.equal(off.stored.color, '#1D4ED8');
  });

  test('payout route pays every bill in the run in shadow and off', async () => {
    const run = (mode: string) => {
      const db = new MemoryDb();
      seedRouteBooks(db);
      db.seed('chartAccounts/ws_a_cash', {
        id: 'ws_a_cash', workspaceId: 'ws_a', name: 'Operating Bank', type: 'asset', category: 'Cash',
        code: '1010', currency: 'USD', status: 'active', isActive: true, createdAt: '2026-11-15T10:00:00.000Z',
      });
      db.seed('chartAccounts/ws_a_ap', {
        id: 'ws_a_ap', workspaceId: 'ws_a', name: 'Accounts Payable', type: 'liability', category: 'Payables',
        code: '2010', currency: 'USD', status: 'active', isActive: true, createdAt: '2026-11-15T10:00:00.000Z',
      });
      db.seed('vendors/v_a', {
        id: 'v_a', workspaceId: 'ws_a', name: 'Acme Industrial Ltd', stripeConnectAccountId: 'acct_test_connect',
        createdAt: '2026-11-15T10:00:00.000Z',
      });
      db.seed('integrationConnections/ws_a_stripe', {
        id: 'ws_a_stripe', workspaceId: 'ws_a', provider: 'stripe', displayName: 'Stripe',
        externalAccountId: 'acct_test_platform', status: 'connected', scopes: [], credentialsEncrypted: null,
        credentialLastFour: null, tokenExpiresAt: null, syncCursor: null, lastSyncedAt: null, lastError: null,
        metadata: {}, createdBy: 'u_owner', createdAt: '2026-11-15T10:00:00.000Z', updatedAt: '2026-11-15T10:00:00.000Z',
      });
      for (const bill of [{ id: 'b_1', amountCents: 12500 }, { id: 'b_2', amountCents: 4800 }]) {
        db.seed(`bills/${bill.id}`, {
          id: bill.id, workspaceId: 'ws_a', vendorId: 'v_a', vendorName: 'Acme Industrial Ltd',
          number: `BIL-${bill.id}`, date: '2026-11-01', dueDate: '2026-12-01', status: 'open',
          amountCents: bill.amountCents, totalAmountCents: bill.amountCents, amountPaidCents: 0,
          currency: 'USD', createdAt: '2026-11-15T10:00:00.000Z',
        });
      }
      const transfers: Array<Record<string, unknown>> = [];
      const stripe = { transfers: { create: async (params: Record<string, unknown>) => { transfers.push(params); return { id: `tr_${transfers.length}` }; } } };
      const app = routeTestApp(db, (a) => { a.use('/api/v1/payments', paymentRouter); });
      return inRoutesMode(mode, async () => {
        setStripeForTest(stripe as never);
        try {
          return await withServer(app, async (base) => {
            const res = await fetch(`${base}/api/v1/payments/payout-run`, {
              method: 'POST', headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                workspaceId: 'ws_a', cashAccountId: 'ws_a_cash', paymentDate: '2026-11-20',
                payouts: [
                  { vendorId: 'v_a', vendorName: 'Acme Industrial Ltd', amountCents: 12500, operationId: 'op_one', allocations: [{ documentId: 'b_1', documentType: 'bill', amountCents: 12500 }] },
                  { vendorId: 'v_a', vendorName: 'Acme Industrial Ltd', amountCents: 4800, operationId: 'op_two', allocations: [{ documentId: 'b_2', documentType: 'bill', amountCents: 4800 }] },
                ],
              }),
            });
            const body = await res.json() as { status?: string; completed?: Array<{ vendorId?: string; amountCents?: number; payoutReference?: string }>; failed?: unknown[]; totalDisbursedCents?: number };
            return {
              status: res.status,
              bodyStatus: body.status,
              completed: (body.completed ?? []).map(item => ({ vendorId: item.vendorId, amountCents: item.amountCents, payoutReference: item.payoutReference })),
              failed: body.failed?.length ?? 0,
              totalDisbursedCents: body.totalDisbursedCents,
              transfers: transfers.map(params => ({ amount: params.amount, destination: params.destination })),
            };
          });
        } finally {
          setStripeForTest(null);
        }
      });
    };
    const off = await run('off');
    const shadow = await run('shadow');
    assert.deepEqual(shadow, off);
    assert.equal(off.status, 200);
    assert.equal(off.completed.length, 2);
    assert.equal(off.totalDisbursedCents, 17300);
    const enforce = await run('enforce');
    assert.deepEqual(enforce, off, 'enforce does not stop a payout run halfway');
  });

  test('payout door loads every bill in the run and refuses a foreign second bill before any write', async () => {
    const db = new MemoryDb();
    seedRouteBooks(db);
    db.seed('workspaces/ws_b', { id: 'ws_b', uid: 'u_other', members: ['u_other'], roles: { u_other: 'owner' }, currency: 'USD' });
    db.seed('bills/b_a', { id: 'b_a', workspaceId: 'ws_a', vendorId: 'v_a', status: 'open', amountCents: 100, currency: 'USD' });
    db.seed('bills/b_b', { id: 'b_b', workspaceId: 'ws_b', vendorId: 'v_b', status: 'open', amountCents: 100, currency: 'USD' });
    let transfers = 0;
    setStripeForTest({ transfers: { create: async () => { transfers += 1; return { id: 'tr_x' }; } } } as never);
    try {
      const app = routeTestApp(db, (a) => { a.use('/api/v1/payments', paymentRouter); });
      const response = await inRoutesMode('enforce', () => withServer(app, async (base) => {
        const res = await fetch(`${base}/api/v1/payments/payout-run`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            workspaceId: 'ws_a', cashAccountId: 'ws_a_cash', paymentDate: '2026-11-20',
            payouts: [
              { vendorId: 'v_a', vendorName: 'Acme Industrial Ltd', amountCents: 100, operationId: 'op_one', allocations: [{ documentId: 'b_a', documentType: 'bill', amountCents: 100 }] },
              { vendorId: 'v_a', vendorName: 'Acme Industrial Ltd', amountCents: 100, operationId: 'op_two', allocations: [{ documentId: 'b_b', documentType: 'bill', amountCents: 100 }] },
            ],
          }),
        });
        return { status: res.status, body: await res.json() as { code?: string } };
      }));
      assert.equal(response.status, 404);
      assert.equal(response.body.code, 'TARGET_NOT_FOUND');
      assert.equal(transfers, 0, 'no transfer on a refused run');
      assert.equal(db.entries('payments').length, 0, 'no payment written on a refused run');
    } finally {
      setStripeForTest(null);
    }
  });
});

void decide;
void NOW;
void (null as unknown as Transaction);
