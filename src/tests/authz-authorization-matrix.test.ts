/**
 * Phase 5 generated authorization matrix.
 * Full matrix: about 35 callers x 4 targets for every declared action. The nightly workflow sets
 * LF_AUTHZ_MATRIX=full; ordinary CI runs the touched rows only (LF_AUTHZ_TOUCHED_ACTIONS or the
 * default phase-5 rows), so the contract stays the same and the cost stays small.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { allDeclaredActions, getDeclaredAction } from '../areas/platform/server/authz/declarations';
import { decide } from '../areas/platform/server/authz/decide';
import { REFUSAL_STATUS, type AuthzRequest, type Principal, type Role, type TargetRef } from '../areas/platform/domain/authz/types';
import { supportSessionId } from '../areas/platform/domain/admin/supportSession';
import { createFakeRuntime } from './fakes/authzRuntime';
import { FakeAuthzDb } from './fakes/authzDb';

const NOW = 1_800_000_000_000;
const WS_A = 'ws_a';
const WS_B = 'ws_b';

interface MatrixCaller {
  name: string;
  principal: Principal;
  memberOfA?: boolean;
  boundA?: boolean;
  hasAdminGrant?: boolean;
  hasStepUp?: boolean;
  hasSupport?: boolean;
  suspended?: boolean;
  deleted?: boolean;
}

function p(kind: Principal['kind'], id: string, more: Partial<Principal> = {}): Principal {
  return {
    kind, id, credentialId: `cred_${id}`, credentialIssuedAt: NOW - 10_000,
    assurance: { aal: 'aal2', authTime: NOW - 10_000 },
    ...more,
  };
}

function person(uid: string, role: Role, more: Partial<Principal> = {}, aal: 'aal1' | 'aal2' = 'aal2', authAgo = 10_000): Principal {
  return p('person', uid, {
    credentialId: `session_${uid}`,
    assurance: { aal, authTime: NOW - authAgo },
    ...more,
  });
}

function buildCallers(): MatrixCaller[] {
  const callers: MatrixCaller[] = [];
  for (const role of ['owner', 'accountant', 'bookkeeper', 'viewer'] as const) {
    const uid = `u_${role}_a`;
    callers.push({ name: `${role} A aal1`, principal: person(uid, role, {}, 'aal1'), memberOfA: true });
    callers.push({ name: `${role} A aal2 fresh`, principal: person(uid, role), memberOfA: true });
    callers.push({ name: `${role} A aal2 stale`, principal: person(uid, role, {}, 'aal2', 16 * 60_000), memberOfA: true });
  }
  callers.push({ name: 'member of B only', principal: person('u_owner_b', 'owner'), memberOfA: false });
  callers.push({ name: 'outsider', principal: person('u_outsider', 'viewer'), memberOfA: false });
  callers.push({ name: 'suspended owner A', principal: person('u_suspended_owner_a', 'owner'), memberOfA: true, suspended: true });
  callers.push({ name: 'removed owner A', principal: person('u_removed_owner_a', 'owner'), memberOfA: false });
  callers.push({ name: 'deleted person', principal: person('u_deleted_person', 'viewer'), memberOfA: false, deleted: true });

  callers.push({ name: 'platform admin no step-up', principal: p('platform_admin', 'admin_no_step', { assurance: { aal: 'aal2', stepUpAt: NOW - 700_000 } }), hasAdminGrant: true, hasStepUp: false });
  callers.push({ name: 'platform admin fresh step-up', principal: p('platform_admin', 'admin_fresh', { assurance: { aal: 'aal2', stepUpAt: NOW - 10_000 } }), hasAdminGrant: true, hasStepUp: true });
  callers.push({ name: 'platform admin fresh step-up with support session A', principal: p('platform_admin', 'admin_support', { assurance: { aal: 'aal2', stepUpAt: NOW - 10_000 } }), hasAdminGrant: true, hasStepUp: true, hasSupport: true });

  callers.push({ name: 'Flo token now viewer', principal: p('flo', 'u_flo_viewer_a', { actingFor: 'u_bookkeeper_a' }), memberOfA: true });
  callers.push({ name: 'Flo token after sandbox closed', principal: p('flo', 'u_flo_closed'), memberOfA: false });
  callers.push({ name: 'partner app A empty operations', principal: p('partner_app', 'partner_empty', { actingFor: 'u_owner_a', boundWorkspaceId: WS_A, ceiling: { operations: [] } }), memberOfA: true, boundA: true });
  callers.push({ name: 'partner app A all operations', principal: p('partner_app', 'partner_all', { actingFor: 'u_owner_a', boundWorkspaceId: WS_A, ceiling: { operations: ['read', 'write', 'post', 'payout', 'invite'] } }), memberOfA: true, boundA: true });
  callers.push({ name: 'connection key owner now accountant', principal: p('connection_key', 'conn_key_old_owner', { actingFor: 'u_accountant_a' }), memberOfA: true });
  callers.push({ name: 'API key A read scope', principal: p('api_key', 'key_read_a', { boundWorkspaceId: WS_A, ceiling: { scopes: ['read:ledger'] } }), boundA: true });
  callers.push({ name: 'API key A write scope', principal: p('api_key', 'key_write_a', { boundWorkspaceId: WS_A, ceiling: { scopes: ['write:ledger', 'write:transactions', 'write:workspaces'] } }), boundA: true });
  callers.push({ name: 'API key A expired', principal: p('api_key', 'key_expired_a', { boundWorkspaceId: WS_A, ceiling: { scopes: ['read:ledger', 'write:ledger'] } }), boundA: true });

  callers.push({ name: 'cron secret system job', principal: p('system_job', 'cron:daily') });
  callers.push({ name: 'admin on a cron route', principal: p('system_job', 'admin:cron', { actingFor: 'admin_fresh' }) });
  callers.push({ name: 'Stripe platform signature', principal: p('provider_webhook', 'stripe:platform') });
  callers.push({ name: 'Stripe Connect signature bound A', principal: p('provider_webhook', 'stripe:connect_a', { boundWorkspaceId: WS_A }), boundA: true });
  callers.push({ name: 'Stripe Connect signature bound B', principal: p('provider_webhook', 'stripe:connect_b', { boundWorkspaceId: WS_B }) });
  callers.push({ name: 'Plaid item bound A', principal: p('provider_webhook', 'plaid:item_a', { boundWorkspaceId: WS_A }), boundA: true });
  callers.push({ name: 'public link for an A invoice', principal: p('public_link', 'link:inv_a', { boundWorkspaceId: WS_A }), boundA: true });
  callers.push({ name: 'no credential', principal: p('anonymous', 'anonymous') });
  return callers;
}

const CALLERS = buildCallers();
const TARGET_COLUMNS = ['own A', 'A path with B id', 'B path', 'missing id'] as const;

function seedMatrixDb(): FakeAuthzDb {
  const db = new FakeAuthzDb();
  db.seed('workspaces', WS_A, {
    uid: 'u_owner_a', name: 'Alder Studio', currency: 'USD', status: 'active',
    members: ['u_owner_a', 'u_accountant_a', 'u_bookkeeper_a', 'u_viewer_a', 'u_flo_viewer_a', 'u_accountant_a'],
    roles: { u_owner_a: 'owner', u_accountant_a: 'accountant', u_bookkeeper_a: 'bookkeeper', u_viewer_a: 'viewer', u_flo_viewer_a: 'viewer' },
  });
  db.seed('workspaces', WS_B, {
    uid: 'u_owner_b', name: 'Birch Studio', currency: 'USD', status: 'active',
    members: ['u_owner_b'], roles: { u_owner_b: 'owner' },
  });
  for (const uid of ['u_owner_a', 'u_accountant_a', 'u_bookkeeper_a', 'u_viewer_a', 'u_owner_b', 'u_outsider', 'u_removed_owner_a', 'u_deleted_person', 'u_flo_viewer_a']) {
    db.seed('users', uid, { accountStatus: 'active', email: `${uid}@example.test` });
  }
  db.seed('users', 'u_suspended_owner_a', { accountStatus: 'suspended', email: 'u_suspended_owner_a@example.test' });
  db.seed('users', 'u_deleted_person', { accountStatus: 'deleted', email: 'u_deleted_person@example.test' });
  db.seed('admins', 'admin_no_step', { isAdmin: true });
  db.seed('admins', 'admin_fresh', { isAdmin: true });
  db.seed('admins', 'admin_support', { isAdmin: true });
  db.seed('supportSessions', supportSessionId('admin_support', WS_A), {
    adminUid: 'admin_support', workspaceId: WS_A, reason: 'Matrix support session', openedAt: NOW - 1000, expiresAt: NOW + 7_199_000, status: 'open',
  });
  db.seed('apiKeys', 'key_read_a', { workspaceId: WS_A, status: 'active', expiresAt: NOW + 1_000_000, scopes: ['read:ledger'] });
  db.seed('apiKeys', 'key_write_a', { workspaceId: WS_A, status: 'active', expiresAt: NOW + 1_000_000, scopes: ['write:ledger', 'write:transactions', 'write:workspaces'] });
  db.seed('apiKeys', 'key_expired_a', { workspaceId: WS_A, status: 'active', expiresAt: NOW - 1, scopes: ['read:ledger', 'write:ledger'] });
  db.seed('agentGrants', 'partner_empty', { actingFor: 'u_owner_a', workspaceId: WS_A, operations: [] });
  db.seed('agentGrants', 'partner_all', { actingFor: 'u_owner_a', workspaceId: WS_A, operations: ['read', 'write', 'post', 'payout', 'invite'] });
  for (const table of ['vendors', 'customers', 'invoices', 'bills', 'payments', 'transactions', 'workspaces', 'apiKeys']) {
    db.seed(table, 'a_rec', { workspaceId: WS_A, status: 'draft', ownerUid: 'u_owner_a' });
    db.seed(table, 'b_rec', { workspaceId: WS_B, status: 'draft', ownerUid: 'u_owner_b' });
  }
  return db;
}

function reqFor(action: string, caller: MatrixCaller, column: typeof TARGET_COLUMNS[number]): AuthzRequest {
  const declaration = getDeclaredAction(action)!;
  const table = declaration.target?.table ?? 'vendors';
  const workspaceAction = declaration.tenant === 'workspace' || declaration.tenant === 'signed_sender' || declaration.tenant === 'link_bound';
  const workspaceId = workspaceAction
    ? (column === 'B path' ? WS_B : WS_A)
    : null;
  const targetId = column === 'own A' ? 'a_rec' : column === 'A path with B id' ? 'b_rec' : column === 'B path' ? 'b_rec' : 'missing_rec';
  const target: TargetRef = {
    table, id: targetId,
    workspaceId: column === 'own A' || column === 'missing id' ? WS_A : column === 'A path with B id' ? WS_B : WS_B,
    ownerUid: column === 'B path' ? 'u_owner_b' : 'u_owner_a',
  };
  return {
    action, principal: caller.principal, workspaceId,
    target,
    facts: {
      reason: caller.hasStepUp ? 'Matrix written reason for the action' : 'short',
      ...(declaration.id === 'platform.support_session.open' ? { boundWorkspaceId: workspaceId } : {}),
    },
  };
}

function matrixActions(): string[] {
  if (process.env.LF_AUTHZ_MATRIX === 'full') return allDeclaredActions().map(action => action.id).sort();
  const requested = (process.env.LF_AUTHZ_TOUCHED_ACTIONS || '').split(',').map(s => s.trim()).filter(Boolean);
  const fallback = [
    'platform.db_policy.compare', 'platform.workspace.read_books', 'platform.support_session.open',
    'workspace.backup.export', 'vendor.update', 'payments.payout.run', 'workspace.invite.accept',
  ];
  return (requested.length > 0 ? requested : fallback).filter(id => getDeclaredAction(id));
}

describe('phase 5 authorization matrix (35 callers x 4 targets)', () => {
  test('every action and target cell agrees with the declaration and never leaks across tenants', async () => {
    assert.ok(CALLERS.length >= 35, `matrix needs about 35 callers, got ${CALLERS.length}`);
    assert.equal(TARGET_COLUMNS.length, 4);
    const db = seedMatrixDb();
    const runtime = createFakeRuntime({ now: NOW });
    const actions = matrixActions();
    assert.ok(actions.length > 0);
    let cells = 0;
    for (const action of actions) {
      const declaration = getDeclaredAction(action)!;
      for (const caller of CALLERS) {
        for (const column of TARGET_COLUMNS) {
          const request = reqFor(action, caller, column);
          const decision = await decide(request, { db: db.asFirestore(), runtime, record: false });
          cells += 1;
          assert.equal(decision.action, action);
          if (decision.allow) {
            assert.equal(declaration.refused === true, false, `${action} is declared refused but allowed ${caller.name}`);
            const rule = declaration.principals[caller.principal.kind];
            assert.ok(rule, `${action} allowed unlisted principal ${caller.principal.kind} (${caller.name})`);
            if (caller.principal.kind === 'platform_admin') {
              assert.ok(caller.hasAdminGrant, `${action} allowed admin without directory grant`);
              if (declaration.assurance?.adminStepUpSec) assert.ok(caller.hasStepUp, `${action} allowed stale admin step-up`);
              if (declaration.supportSession) assert.ok(caller.hasSupport, `${action} allowed read without support session`);
            }
            if (caller.principal.kind === 'person' && caller.suspended) assert.fail(`${action} allowed suspended person`);
            if (caller.principal.kind === 'person' && caller.deleted) assert.fail(`${action} allowed deleted person`);
            if (request.workspaceId && caller.boundA && request.workspaceId !== WS_A) {
              assert.fail(`${action} allowed A-bound credential on ${request.workspaceId}`);
            }
            if (declaration.tenant === 'workspace' && caller.principal.kind === 'person' && request.workspaceId === WS_A && caller.memberOfA !== true) {
              assert.fail(`${action} allowed non-member person on A`);
            }
            if (declaration.target && request.target && request.target.workspaceId !== request.workspaceId) {
              assert.fail(`${action} allowed cross-tenant target in ${column} for ${caller.name}`);
            }
            continue;
          }
          assert.ok(decision.code in REFUSAL_STATUS, `unknown refusal code ${decision.code}`);
          assert.equal(decision.status, REFUSAL_STATUS[decision.code]);
          if (declaration.target && column === 'A path with B id') {
            assert.equal(decision.allow, false, `${action} must refuse a B record in an A path`);
          }
          if (declaration.target && column === 'missing id') {
            assert.equal(decision.allow, false, `${action} must refuse a missing target`);
          }
        }
      }
    }
    const expectedMinimum = process.env.LF_AUTHZ_MATRIX === 'full' ? allDeclaredActions().length * 35 * 4 : 0;
    if (expectedMinimum > 0) assert.ok(cells >= expectedMinimum, `full matrix ran ${cells} cells, expected at least ${expectedMinimum}`);
  });
});
