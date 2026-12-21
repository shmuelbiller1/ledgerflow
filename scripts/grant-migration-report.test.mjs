import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeGrantMigration } from './grant-migration-report.mjs';

const now = new Date('2026-12-20T12:00:00.000Z');

test('reports plan aliases, legacy bypasses and active grant mirror disagreements without writing', () => {
  const report = analyzeGrantMigration({
    workspaces: [
      { id: 'ws1', uid: 'u1', plan: 'sandbox', bypassBilling: true },
      { id: 'ws2', uid: 'u2', plan: 'free', bypassBillingGrantId: 'g_active' },
      { id: 'ws3', uid: 'u3', plan: 'pro', planBeforeGrant: 'free' },
    ],
    platformGrants: [
      { id: 'g_active', uid: 'u2', kind: 'complimentary', level: 'full', scope: 'all_owned_workspaces', status: 'active', expiresAt: null },
    ],
    auditLogs: [],
  }, now);
  assert.equal(report.readOnly, true);
  assert.equal(report.writesPerformed, 0);
  const by = (id, category) => report.items.find((i) => i.workspaceId === id && i.category === category);
  assert.equal(by('ws1', 'plan_alias')?.requiresOwnerDecision, false);
  assert.equal(by('ws1', 'legacy_bypass_no_grant')?.requiresOwnerDecision, true);
  assert.equal(by('ws2', 'active_grant_mirror_off')?.requiresOwnerDecision, false);
  assert.equal(by('ws3', 'stale_grant_baseline')?.requiresOwnerDecision, false);
});

test('flags uncertain legacy records and paid testers for owner review rather than guessing', () => {
  const report = analyzeGrantMigration({
    workspaces: [
      { id: 'ws1', uid: 'u1', plan: 'enterprise', bypassBillingGrantId: 'g_gone' },
      { id: 'ws2', uid: 'u2', plan: 'growth', stripeSubscriptionId: 'sub_1' },
    ],
    platformGrants: [
      { id: 'g_tester', uid: 'u2', kind: 'tester', scope: 'all_owned_workspaces', status: 'active', expiresAt: new Date('2026-12-30T00:00:00.000Z').toISOString() },
      { id: 'g_bad', uid: 'u3', kind: 'tester', scope: 'selected_workspaces', status: 'active', workspaceIds: [] },
    ],
    auditLogs: [
      { id: 'a1', action: 'ADMIN_ACCESS_GIVEN', entityId: 'u9', details: { description: 'Gave tester access to legacy@example.test: old preset' } },
    ],
  }, now);
  const find = (category) => report.items.filter((i) => i.category === category);
  assert.equal(find('grant_mirror_missing')[0]?.requiresOwnerDecision, true);
  assert.equal(find('tester_with_paid_subscription')[0]?.requiresOwnerDecision, true);
  assert.equal(find('selected_grant_without_workspaces')[0]?.requiresOwnerDecision, true);
  assert.equal(find('tester_audit_only')[0]?.workspaceId, 'u9');
  assert.ok(report.ownerDecisions.length >= 4);
});

test('co-owner grants are detected using the same owner resolution as enforcement', () => {
  const report = analyzeGrantMigration({
    workspaces: [{ id: 'ws1', uid: 'creator', roles: { creator: 'owner', coowner: 'owner' }, plan: 'free', bypassBilling: false }],
    platformGrants: [{ id: 'g_co', uid: 'coowner', kind: 'complimentary', level: 'full', scope: 'all_owned_workspaces', status: 'active', expiresAt: null }],
    auditLogs: [],
  }, now);
  assert.ok(report.items.some((i) => i.workspaceId === 'ws1' && i.category === 'active_grant_mirror_off'), 'a co-owner grant still covers the workspace');
});

test('an empty snapshot reports no findings', () => {
  const report = analyzeGrantMigration({ workspaces: [], platformGrants: [], auditLogs: [] }, now);
  assert.equal(report.summary.findings, 0);
  assert.deepEqual(report.items, []);
});
