import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { evaluateAction, type EvaluationFacts } from '../areas/platform/domain/authz/evaluate';
import {
  getDeclaredAction, loadSensitiveFieldRegistry, resetSensitiveFieldRegistryCacheForTests,
} from '../areas/platform/server/authz/declarations';
import { decide, recheckInTransaction } from '../areas/platform/server/authz/decide';
import { checkCommandAuthz } from '../areas/platform/server/authz/commandAuthz';
import { authzCounters, resetAuthzCounters } from '../areas/platform/server/authz/audit';
import { AuthzRefusal } from '../areas/platform/server/authz/errors';
import type {
  AuthzRequest, Decision, Principal, PrincipalKind, Role,
} from '../areas/platform/domain/authz/types';
import { createFakeRuntime } from './fakes/authzRuntime';
import { supportSessionId } from '../areas/platform/domain/admin/supportSession';
import { FakeAuthzDb, fakeTransaction } from './fakes/authzDb';

const NOW = 1_800_000_000_000;

function principal(kind: PrincipalKind, id: string, overrides: Partial<Principal> = {}): Principal {
  return {
    kind,
    id,
    credentialId: id,
    credentialIssuedAt: NOW - 60_000,
    assurance: { aal: 'aal2', authTime: NOW - 60_000, stepUpAt: NOW - 60_000 },
    ...overrides,
  };
}

function person(uid: string, role: Role, overrides: Partial<Principal> = {}): Principal {
  return principal('person', uid, { ...overrides, credentialId: `session_${uid}` });
}

function seedWorkspace(db: FakeAuthzDb, workspaceId: string, roles: Record<string, Role>): void {
  db.seed('workspaces', workspaceId, {
    uid: 'u_creator',
    members: Object.keys(roles),
    roles,
    admins: {},
    status: 'active',
  });
  for (const uid of Object.keys(roles)) db.seed('users', uid, { accountStatus: 'active' });
}

function seedEnvironment(): FakeAuthzDb {
  const db = new FakeAuthzDb();
  seedWorkspace(db, 'ws_a', { u_owner: 'owner', u_acc: 'accountant', u_bk: 'bookkeeper', u_view: 'viewer' });
  seedWorkspace(db, 'ws_b', { u_other: 'owner' });
  db.seed('vendors', 'v_a', { workspaceId: 'ws_a', name: 'Northwind Supply' });
  db.seed('vendors', 'v_b', { workspaceId: 'ws_b', name: 'Foreign Vendor' });
  db.seed('bills', 'bill_a', { workspaceId: 'ws_a', status: 'approved' });
  db.seed('invoices', 'inv_a', { workspaceId: 'ws_a', status: 'open' });
  return db;
}

function req(action: string, who: Principal, workspaceId: string | null, extra: Partial<AuthzRequest> = {}): AuthzRequest {
  return { action, principal: who, workspaceId, ...extra };
}

function ctx(db: FakeAuthzDb, extra: { tx?: ReturnType<typeof fakeTransaction>; record?: boolean } = {}) {
  return {
    db: db.asFirestore(),
    runtime: createFakeRuntime({ now: NOW }),
    ...(extra.tx ? { tx: extra.tx } : {}),
    ...(extra.record !== undefined ? { record: extra.record } : {}),
  };
}

describe('decide()', () => {
  beforeEach(() => resetAuthzCounters());

  test('allows an owner vendor edit and writes no authzDecisions row on an ordinary allow', async () => {
    const db = seedEnvironment();
    const decision = await decide(
      req('vendor.update', person('u_owner', 'owner'), 'ws_a', { target: { table: 'vendors', id: 'v_a', workspaceId: 'ws_a' } }),
      ctx(db),
    );
    assert.equal(decision.allow, true);
    if (!decision.allow) return;
    assert.equal(decision.role, 'owner');
    assert.equal(decision.facts.workspaceId, 'ws_a');
    assert.equal(documentRows(db).length, 0);
    assert.equal(authzCounters.ordinaryAllows, 1);
    assert.equal(authzCounters.allowRows, 0);
    assert.equal(authzCounters.refusals, 0);
  });

  test('refuses an undeclared action before any database read and logs one refusal row', async () => {
    const db = seedEnvironment();
    const decision = await decide(req('vendor.nope.update', person('u_owner', 'owner'), 'ws_a'), ctx(db));
    assert.equal(decision.allow, false);
    if (decision.allow) return;
    assert.equal(decision.code, 'ACTION_UNDECLARED');
    assert.equal(decision.status, 403);
    assert.equal(db.reads.length, 0);
    const rows = documentRows(db);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].code, 'ACTION_UNDECLARED');
    assert.equal(rows[0].expiresAt, NOW + 90 * 24 * 60 * 60 * 1000);
    assert.equal(authzCounters.refusals, 1);
  });

  test('refuses a principal kind that is not listed, with PERSON_ONLY for a person-only action', async () => {
    const db = seedEnvironment();
    const decision = await decide(
      req('vendor.bank_details.set', principal('api_key', 'key_1', { actingFor: 'u_owner', boundWorkspaceId: 'ws_a' }), 'ws_a',
        { target: { table: 'vendors', id: 'v_a', workspaceId: 'ws_a' } }),
      ctx(db),
    );
    assert.equal(decision.allow, false);
    if (decision.allow) return;
    assert.equal(decision.code, 'PERSON_ONLY');
  });

  test('checks membership before role: an outsider is NOT_A_MEMBER, never a viewer allow', async () => {
    const db = seedEnvironment();
    const decision = await decide(
      req('vendor.update', person('u_outsider', 'viewer'), 'ws_a', { target: { table: 'vendors', id: 'v_a', workspaceId: 'ws_a' } }),
      ctx(db),
    );
    assert.equal(decision.allow, false);
    if (decision.allow) return;
    assert.equal(decision.code, 'NOT_A_MEMBER');
  });

  test('refuses a viewer or bookkeeper on a role-gated action', async () => {
    const db = seedEnvironment();
    const viewer = await decide(
      req('vendor.update', person('u_view', 'viewer'), 'ws_a', { target: { table: 'vendors', id: 'v_a', workspaceId: 'ws_a' } }),
      ctx(db),
    );
    assert.equal(viewer.allow, false);
    if (!viewer.allow) assert.equal(viewer.code, 'ROLE_REQUIRED');
    const bookkeeper = await decide(
      req('vendor.bank_details.set', person('u_bk', 'bookkeeper'), 'ws_a', { target: { table: 'vendors', id: 'v_a', workspaceId: 'ws_a' } }),
      ctx(db),
    );
    assert.equal(bookkeeper.allow, false);
    if (!bookkeeper.allow) assert.equal(bookkeeper.code, 'ROLE_REQUIRED');
  });

  test('enforces the credential ceiling: a Flo token issued as bookkeeper stays bookkeeper now that the person is owner', async () => {
    const db = seedEnvironment();
    const flo = principal('flo', 'flo_1', {
      actingFor: 'u_owner', boundWorkspaceId: 'ws_a', ceiling: { role: 'bookkeeper' },
    });
    const decision = await decide(
      req('vendor.update', flo, 'ws_a', { target: { table: 'vendors', id: 'v_a', workspaceId: 'ws_a' } }),
      ctx(db),
    );
    assert.equal(decision.allow, true);
    if (decision.allow) assert.equal(decision.role, 'bookkeeper');
  });

  test('refuses a suspended person', async () => {
    const db = seedEnvironment();
    db.seed('users', 'u_owner', { accountStatus: 'suspended' });
    const decision = await decide(
      req('vendor.update', person('u_owner', 'owner'), 'ws_a', { target: { table: 'vendors', id: 'v_a', workspaceId: 'ws_a' } }),
      ctx(db),
    );
    assert.equal(decision.allow, false);
    if (!decision.allow) assert.equal(decision.code, 'ACCOUNT_SUSPENDED');
  });

  test('refuses a revoked or expired API key and allows a live one with the declared scope', async () => {
    const db = seedEnvironment();
    db.seed('apiKeys', 'key_live', { status: 'active', expiresAt: NOW + 100_000 });
    const scoped = principal('api_key', 'key_live', {
      actingFor: 'u_owner', boundWorkspaceId: 'ws_a', ceiling: { scopes: ['read:transactions'] },
    });
    const allowed = await decide(req('workspace.transactions.export', scoped, 'ws_a'), ctx(db));
    assert.equal(allowed.allow, true);

    db.seed('apiKeys', 'key_revoked', { status: 'revoked' });
    const revoked = await decide(
      req('workspace.transactions.export', principal('api_key', 'key_revoked', {
        actingFor: 'u_owner', boundWorkspaceId: 'ws_a', ceiling: { scopes: ['read:transactions'] },
      }), 'ws_a'),
      ctx(db),
    );
    assert.equal(revoked.allow, false);
    if (!revoked.allow) assert.equal(revoked.code, 'CREDENTIAL_REVOKED');

    db.seed('apiKeys', 'key_old', { status: 'active', expiresAt: NOW - 1 });
    const expired = await decide(
      req('workspace.transactions.export', principal('api_key', 'key_old', {
        actingFor: 'u_owner', boundWorkspaceId: 'ws_a', ceiling: { scopes: ['read:transactions'] },
      }), 'ws_a'),
      ctx(db),
    );
    assert.equal(expired.allow, false);
    if (!expired.allow) assert.equal(expired.code, 'CREDENTIAL_EXPIRED');

    db.seed('apiKeys', 'key_noscope', { status: 'active' });
    const noScope = await decide(
      req('workspace.transactions.export', principal('api_key', 'key_noscope', {
        actingFor: 'u_owner', boundWorkspaceId: 'ws_a', ceiling: { scopes: ['write:transactions'] },
      }), 'ws_a'),
      ctx(db),
    );
    assert.equal(noScope.allow, false);
    if (!noScope.allow) assert.equal(noScope.code, 'SCOPE_REQUIRED');
  });

  test('checkCommandAuthz reads API key scopes through the passed transaction (PG_POOL_MAX=1)', async () => {
    const docs = new Map<string, Record<string, unknown>>([
      ['workspaces/ws_a', { uid: 'u_owner', members: ['u_owner'], roles: { u_owner: 'owner' }, status: 'active' }],
      ['users/u_owner', { accountStatus: 'active' }],
      ['apiKeys/key_1', { status: 'active', scopes: ['read:transactions'] }],
    ]);
    let failOutsideKeyRead = true;
    const snapshot = (path: string) => {
      const data = docs.get(path);
      return { exists: data !== undefined, id: path.split('/').at(-1) ?? '', data: () => data };
    };
    const db = {
      collection: (name: string) => ({
        doc: (id: string) => ({
          id, path: `${name}/${id}`, parent: { id: name },
          get: async () => {
            if (name === 'apiKeys' && failOutsideKeyRead) throw new Error('connection pool exhausted');
            return snapshot(`${name}/${id}`);
          },
        }),
      }),
    };
    const tx = {
      get: async (ref: { path?: string }) => {
        const path = String(ref.path ?? '');
        return snapshot(path);
      },
    };
    const user = { uid: 'u_owner', usedApiKeyId: 'key_1', developerWorkspaceId: 'ws_a' };
    const previous = process.env.AUTHZ_MODE_COMMANDS;
    process.env.AUTHZ_MODE_COMMANDS = 'enforce';
    try {
      const viaTx = await checkCommandAuthz({ name: 'workspace.transactions.export' }, user, {
        db: db as never, tx: tx as never, workspaceId: 'ws_a', role: 'owner', now: NOW,
      });
      assert.equal(viaTx.decisions.length, 1);
      assert.equal(viaTx.decisions[0].allow, true, JSON.stringify(viaTx.decisions[0]));
      assert.equal(failOutsideKeyRead, true, 'the key scope read did not use the pool');

      failOutsideKeyRead = false;
      const withoutTx = await checkCommandAuthz({ name: 'workspace.transactions.export' }, user, {
        db: db as never, workspaceId: 'ws_a', role: 'owner', now: NOW,
      });
      assert.equal(withoutTx.decisions[0].allow, true, 'the non-transaction path still reads the key');
    } finally {
      if (previous === undefined) delete process.env.AUTHZ_MODE_COMMANDS;
      else process.env.AUTHZ_MODE_COMMANDS = previous;
    }
  });

  test('refuses a workspace-bound credential on another workspace and a missing workspace', async () => {
    const db = seedEnvironment();
    db.seed('apiKeys', 'key_1', { status: 'active' });
    const wrong = await decide(
      req('workspace.transactions.export', principal('api_key', 'key_1', {
        actingFor: 'u_owner', boundWorkspaceId: 'ws_b', ceiling: { scopes: ['read:transactions'] },
      }), 'ws_a'),
      ctx(db),
    );
    assert.equal(wrong.allow, false);
    if (!wrong.allow) assert.equal(wrong.code, 'WORKSPACE_SCOPE');

    const missing = await decide(
      req('vendor.update', person('u_owner', 'owner'), 'ws_missing'),
      ctx(db),
    );
    assert.equal(missing.allow, false);
    if (!missing.allow) assert.equal(missing.code, 'WORKSPACE_NOT_FOUND');
  });

  test('field actions: a bank field needs its own field action and the refusal names the group, never the value', async () => {
    const db = seedEnvironment();
    const target = { table: 'vendors', id: 'v_a', workspaceId: 'ws_a' };
    const aal1 = await decide(
      req('vendor.update', person('u_owner', 'owner', { assurance: { aal: 'aal1', authTime: NOW - 1000 } }), 'ws_a', {
        target, fields: ['bankDetails.accountNumber'],
      }),
      ctx(db),
    );
    assert.equal(aal1.allow, false);
    if (!aal1.allow) {
      assert.equal(aal1.code, 'FIELD_NOT_ALLOWED');
      assert.match(aal1.reason, /vendor_bank/);
      assert.doesNotMatch(aal1.reason, /bankDetails\.accountNumber/);
    }
    const aal2 = await decide(
      req('vendor.update', person('u_owner', 'owner', { assurance: { aal: 'aal2', authTime: NOW - 1000 } }), 'ws_a', {
        target, fields: ['bankDetails.accountNumber'],
      }),
      ctx(db),
    );
    assert.equal(aal2.allow, true);
    if (aal2.allow) assert.deepEqual(aal2.facts.fieldGroups, ['vendor_bank']);
  });

  test('field actions: replacing or removing a parent object needs the permissions of its sensitive descendants', async () => {
    const db = seedEnvironment();
    const target = { table: 'vendors', id: 'v_a', workspaceId: 'ws_a' };
    const aal1Owner = person('u_owner', 'owner', { assurance: { aal: 'aal1', authTime: NOW - 1000 } });
    const replaced = await decide(
      req('vendor.update', aal1Owner, 'ws_a', { target, fields: ['bankDetails'] }),
      ctx(db),
    );
    assert.equal(replaced.allow, false);
    if (!replaced.allow) {
      assert.equal(replaced.code, 'FIELD_NOT_ALLOWED');
      assert.match(replaced.reason, /vendor_bank/);
    }
    const removed = await decide(
      req('vendor.update', aal1Owner, 'ws_a', { target, fields: ['vendors.bankDetails'] }),
      ctx(db),
    );
    assert.equal(removed.allow, false);
    if (!removed.allow) {
      assert.equal(removed.code, 'FIELD_NOT_ALLOWED');
      assert.match(removed.reason, /vendor_bank/);
    }
    const allowed = await decide(
      req('vendor.update', person('u_owner', 'owner'), 'ws_a', { target, fields: ['bankDetails'] }),
      ctx(db),
    );
    assert.equal(allowed.allow, true);
    if (allowed.allow) assert.deepEqual(allowed.facts.fieldGroups, ['vendor_bank']);
  });

  test('refuses a target in another workspace with TARGET_NOT_FOUND and 404', async () => {
    const db = seedEnvironment();
    const decision = await decide(
      req('vendor.update', person('u_owner', 'owner'), 'ws_a', { target: { table: 'vendors', id: 'v_b', workspaceId: 'ws_b' } }),
      ctx(db),
    );
    assert.equal(decision.allow, false);
    if (!decision.allow) {
      assert.equal(decision.code, 'TARGET_NOT_FOUND');
      assert.equal(decision.status, 404);
    }
  });

  test('checks assurance: two-step and recent sign-in', async () => {
    const db = seedEnvironment();
    const target = { table: 'vendors', id: 'v_a', workspaceId: 'ws_a' };
    const noTwoStep = await decide(
      req('vendor.bank_details.set', person('u_owner', 'owner', { assurance: { aal: 'aal1', authTime: NOW - 1000 } }), 'ws_a', { target }),
      ctx(db),
    );
    assert.equal(noTwoStep.allow, false);
    if (!noTwoStep.allow) assert.equal(noTwoStep.code, 'TWO_STEP_REQUIRED');

    const oldSignIn = await decide(
      req('vendor.bank_details.set', person('u_owner', 'owner', { assurance: { aal: 'aal2', authTime: NOW - 20 * 60 * 1000 } }), 'ws_a', { target }),
      ctx(db),
    );
    assert.equal(oldSignIn.allow, false);
    if (!oldSignIn.allow) assert.equal(oldSignIn.code, 'RECENT_SIGN_IN_REQUIRED');

    const fresh = await decide(
      req('vendor.bank_details.set', person('u_owner', 'owner', { assurance: { aal: 'aal2', authTime: NOW - 1000 } }), 'ws_a', { target }),
      ctx(db),
    );
    assert.equal(fresh.allow, true);
    if (fresh.allow) {
      const rows = documentRows(db);
      assert.equal(rows.length, 3); // two refusals and the listed ownerNotice allow
      assert.equal(rows[2].allowed, true);
    }
  });

  test('checks admin step-up and support session, and writes an allow row for admin actions', async () => {
    const db = seedEnvironment();
    db.seed('admins', 'admin_1', { uid: 'admin_1', isAdmin: true });
    db.seed('supportSessions', supportSessionId('admin_1', 'ws_a'), {
      adminUid: 'admin_1', workspaceId: 'ws_a', status: 'open',
      openedAt: NOW - 1000, expiresAt: NOW + 1000, reason: 'Investigate a reported posting problem',
    });
    const reason = { facts: { reason: 'Investigate a reported posting problem' } };
    const stale = await decide(
      req('platform.workspace.read_books', principal('platform_admin', 'admin_1', { assurance: { aal: 'aal2', stepUpAt: NOW - 700_000 } }), 'ws_a', reason),
      ctx(db),
    );
    assert.equal(stale.allow, false);
    if (!stale.allow) assert.equal(stale.code, 'ADMIN_STEP_UP_REQUIRED');

    const fresh = await decide(
      req('platform.workspace.read_books', principal('platform_admin', 'admin_1', { assurance: { aal: 'aal2', stepUpAt: NOW - 10_000 } }), 'ws_a', reason),
      ctx(db),
    );
    assert.equal(fresh.allow, true);
    assert.equal(documentRows(db).length, 2);
    assert.equal(documentRows(db)[1].allowed, true);
    assert.equal(documentRows(db)[1].reason, 'Investigate a reported posting problem');

    const noSession = seedEnvironment();
    noSession.seed('admins', 'admin_1', { uid: 'admin_1', isAdmin: true });
    const refused = await decide(
      req('platform.workspace.read_books', principal('platform_admin', 'admin_1', { assurance: { aal: 'aal2', stepUpAt: NOW - 10_000 } }), 'ws_a', reason),
      ctx(noSession),
    );
    assert.equal(refused.allow, false);
    if (!refused.allow) assert.equal(refused.code, 'PRINCIPAL_NOT_ALLOWED');
  });

  test('checks limits: frozen workspace and automation stop', async () => {
    const db = seedEnvironment();
    const target = { table: 'bills', id: 'bill_a', workspaceId: 'ws_a' };
    const who = person('u_owner', 'owner', { assurance: { aal: 'aal2', authTime: NOW - 1000 } });
    db.seed('workspaces', 'ws_a', {
      uid: 'u_creator', members: ['u_owner'], roles: { u_owner: 'owner' }, status: 'frozen',
    });
    const frozen = await decide(req('payments.payout.run', who, 'ws_a', { target }), ctx(db));
    assert.equal(frozen.allow, false);
    if (!frozen.allow) {
      assert.equal(frozen.code, 'WORKSPACE_FROZEN');
      assert.equal(frozen.status, 403);
    }
    db.seed('workspaces', 'ws_a', {
      uid: 'u_creator', members: ['u_owner'], roles: { u_owner: 'owner' }, status: 'active', automationStop: true,
    });
    const stopped = await decide(req('payments.payout.run', who, 'ws_a', { target }), ctx(db));
    assert.equal(stopped.allow, false);
    if (!stopped.allow) {
      assert.equal(stopped.code, 'AUTOMATION_STOPPED');
      assert.equal(stopped.status, 409);
    }
  });

  test('tenant rules: signed sender binding and link-bound invite accept', async () => {
    const db = seedEnvironment();
    const unbound = await decide(
      req('payments.stripe_payment.record', principal('provider_webhook', 'stripe:platform'), null, {
        target: { table: 'invoices', id: 'inv_a', workspaceId: 'ws_a' },
      }),
      ctx(db),
    );
    assert.equal(unbound.allow, false);
    if (!unbound.allow) {
      assert.equal(unbound.code, 'SENDER_NOT_BOUND');
      assert.equal(unbound.status, 400);
    }
    const bound = await decide(
      req('payments.stripe_payment.record', principal('provider_webhook', 'stripe:acct_1', { boundWorkspaceId: 'ws_a' }), null, {
        target: { table: 'invoices', id: 'inv_a', workspaceId: 'ws_a' },
      }),
      ctx(db),
    );
    assert.equal(bound.allow, true);
    const invite = await decide(
      req('workspace.invite.accept', principal('person', 'u_invitee', { boundWorkspaceId: 'ws_a' }), null),
      ctx(db),
    );
    assert.equal(invite.allow, true);
    const inviteMismatch = await decide(
      req('workspace.invite.accept', principal('person', 'u_invitee', { boundWorkspaceId: 'ws_b' }), 'ws_a'),
      ctx(db),
    );
    assert.equal(inviteMismatch.allow, false);
    if (!inviteMismatch.allow) assert.equal(inviteMismatch.code, 'WORKSPACE_SCOPE');
  });

  test('a failed fact read returns AUTHZ_UNAVAILABLE (503), never an allow', async () => {
    const db = seedEnvironment();
    db.hooks.failReadsFor = 'workspaces';
    const decision = await decide(
      req('vendor.update', person('u_owner', 'owner'), 'ws_a', { target: { table: 'vendors', id: 'v_a', workspaceId: 'ws_a' } }),
      ctx(db),
    );
    assert.equal(decision.allow, false);
    if (!decision.allow) {
      assert.equal(decision.code, 'AUTHZ_UNAVAILABLE');
      assert.equal(decision.status, 503);
    }
    assert.equal(documentRows(db)[0].code, 'AUTHZ_UNAVAILABLE');
  });

  test('a broken sensitive-field registry is a programming error and throws, not AUTHZ_UNAVAILABLE (AI #1 review)', async () => {
    const db = seedEnvironment();
    const original = process.cwd();
    const empty = mkdtempSync(join(tmpdir(), 'lf-authz-registry-'));
    resetSensitiveFieldRegistryCacheForTests();
    try {
      process.chdir(empty);
      await assert.rejects(
        () => decide(
          req('vendor.update', person('u_owner', 'owner'), 'ws_a', {
            target: { table: 'vendors', id: 'v_a', workspaceId: 'ws_a' },
            fields: ['bankDetails.accountNumber'],
          }),
          ctx(db),
        ),
        (error: unknown) => error instanceof Error && /sensitive-fields\.json/.test(error.message),
      );
      assert.equal(documentRows(db).length, 0, 'no AUTHZ_UNAVAILABLE row is written for a programming error');
    } finally {
      process.chdir(original);
      resetSensitiveFieldRegistryCacheForTests();
      rmSync(empty, { recursive: true, force: true });
      loadSensitiveFieldRegistry();
    }
  });

  test('recheckInTransaction passes while authority holds and refuses after a role is lowered', async () => {
    const db = seedEnvironment();
    const request = req('vendor.update', person('u_owner', 'owner'), 'ws_a', { target: { table: 'vendors', id: 'v_a', workspaceId: 'ws_a' } });
    const decision = await decide(request, ctx(db));
    assert.equal(decision.allow, true);
    const tx = fakeTransaction(db);
    await recheckInTransaction(decision, tx);

    db.seed('workspaces', 'ws_a', { uid: 'u_creator', members: ['u_owner'], roles: { u_owner: 'viewer' } });
    await assert.rejects(
      () => recheckInTransaction(decision, fakeTransaction(db)),
      (error: unknown) => error instanceof AuthzRefusal && error.code === 'ROLE_REQUIRED',
    );
  });

  test('recheckInTransaction refuses a removal that lands between admission and commit', async () => {
    const db = seedEnvironment();
    const request = req('vendor.update', person('u_owner', 'owner'), 'ws_a', { target: { table: 'vendors', id: 'v_a', workspaceId: 'ws_a' } });
    const decision = await decide(request, ctx(db));
    assert.equal(decision.allow, true);
    db.seed('workspaces', 'ws_a', { uid: 'u_creator', members: [], roles: {} });
    await assert.rejects(
      () => recheckInTransaction(decision, fakeTransaction(db)),
      (error: unknown) => error instanceof AuthzRefusal && error.code === 'NOT_A_MEMBER',
    );
  });

  test('a target record with no workspace is refused even when the caller names one (AI #1 review)', async () => {
    const db = seedEnvironment();
    db.seed('vendors', 'v_nows', { name: 'No workspace vendor' });
    const decision = await decide(
      req('vendor.update', person('u_owner', 'owner'), 'ws_a', { target: { table: 'vendors', id: 'v_nows', workspaceId: 'ws_a' } }),
      ctx(db),
    );
    assert.equal(decision.allow, false);
    if (!decision.allow) assert.equal(decision.code, 'TARGET_NOT_FOUND');
  });

  test('an action target outside a workspace tenant needs the owner stated on the record (AI #1 review)', () => {
    const declaration = {
      id: 'note.read', summary: 'Read a personal note.', effect: 'read', sensitivity: 'normal',
      principals: { person: {} }, tenant: 'person', target: { table: 'notes', mustMatchWorkspace: true, loadedBy: 'caller' },
      recheckInTransaction: false, audit: { event: 'note.read' }, status: 'approved',
    } as never;
    const facts = { now: NOW } as EvaluationFacts;
    const ownerReq = req('note.read', person('u_owner', 'owner'), null, {
      target: { table: 'notes', id: 'n1', workspaceId: null, ownerUid: 'u_owner' },
    });
    assert.equal(evaluateAction(declaration, ownerReq, facts).allow, true);
    const otherReq = req('note.read', person('u_other', 'owner'), null, {
      target: { table: 'notes', id: 'n1', workspaceId: null, ownerUid: 'u_owner' },
    });
    const refused = evaluateAction(declaration, otherReq, facts);
    assert.equal(refused.allow, false);
    if (!refused.allow) assert.equal(refused.code, 'TARGET_NOT_FOUND');
    const noOwnerReq = req('note.read', person('u_owner', 'owner'), null, {
      target: { table: 'notes', id: 'n1', workspaceId: null },
    });
    const noOwner = evaluateAction(declaration, noOwnerReq, facts);
    assert.equal(noOwner.allow, false, 'a target outside a workspace must state its owner');
    if (!noOwner.allow) assert.equal(noOwner.code, 'TARGET_NOT_FOUND');
  });

  test('decide() with its facts in hand has p99 under 1 ms', () => {
    const declaration = getDeclaredAction('vendor.update')!;
    const request = req('vendor.update', person('u_owner', 'owner'), 'ws_a', { target: { table: 'vendors', id: 'v_a', workspaceId: 'ws_a' } });
    const facts: EvaluationFacts = {
      now: NOW,
      workspace: { exists: true, member: true, role: 'owner', active: true, automationStop: false },
      target: { exists: true, workspaceId: 'ws_a' },
      person: { suspended: false, deleted: false },
    };
    for (let i = 0; i < 200; i += 1) evaluateAction(declaration, request, facts);
    const samples: number[] = [];
    for (let i = 0; i < 3000; i += 1) {
      const start = performance.now();
      const decision: Decision = evaluateAction(declaration, request, facts);
      const elapsed = performance.now() - start;
      assert.equal(decision.allow, true);
      samples.push(elapsed);
    }
    samples.sort((a, b) => a - b);
    const p99 = samples[Math.floor(samples.length * 0.99)];
    assert.ok(p99 < 1, `p99 was ${p99.toFixed(4)} ms`);
  });
});

function documentRows(db: FakeAuthzDb): Array<Record<string, unknown>> {
  return db.decisionRows() as Array<Record<string, unknown>>;
}

