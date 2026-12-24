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
  assert.deepEqual(report.comparison, []);
});

test('D4: compares current stored policy against the proposed canonical entitlement on representative records', () => {
  const report = analyzeGrantMigration({
    workspaces: [
      // manual legacy bypass: both keep access, owner still decides the durable grant
      { id: 'ws_legacy', uid: 'u1', plan: 'free', bypassBilling: true },
      // active grant whose mirror is off: current says no bypass, canonical resolver says bypass
      { id: 'ws_grant', uid: 'u2', plan: 'free', bypassBilling: false },
      // stored paid plan without Stripe facts or a grant: canonical reports it as an override
      { id: 'ws_plan', uid: 'u3', plan: 'pro' },
      // stale grant baseline: current says enterprise, canonical releases it to the recorded baseline
      { id: 'ws_stale', uid: 'u4', plan: 'enterprise', planBeforeGrant: 'free' },
      // paid subscription + grant: canonical keeps the grant plan and Stripe facts are separate
      { id: 'ws_paid', uid: 'u5', plan: 'growth', stripeSubscriptionId: 'sub_1', subscriptionStatus: 'active', subscriptionPlan: 'growth' },
    ],
    platformGrants: [
      { id: 'g1', uid: 'u2', kind: 'complimentary', level: 'full', scope: 'all_owned_workspaces', status: 'active', expiresAt: null },
      { id: 'g2', uid: 'u5', kind: 'tester', scope: 'all_owned_workspaces', status: 'active', expiresAt: null },
    ],
    auditLogs: [],
  }, now);
  const row = (id) => report.comparison.find((item) => item.workspaceId === id);
  assert.equal(report.readOnly, true);
  assert.equal(report.writesPerformed, 0);
  assert.equal(report.comparison.length, 5);
  assert.equal(row('ws_legacy').same, true, 'same access today; the legacy grant question stays an owner decision');
  assert.equal(row('ws_legacy').requiresOwnerDecision, true);
  assert.equal(row('ws_grant').current.billingBypassed, false);
  assert.equal(row('ws_grant').proposed.billingBypassed, true);
  assert.equal(row('ws_grant').proposed.effectivePlan, 'enterprise');
  assert.equal(row('ws_grant').same, false);
  assert.ok(row('ws_grant').differences.some((d) => d.startsWith('bypass:')));
  assert.equal(row('ws_plan').current.planSource, 'stored_plan');
  assert.equal(row('ws_plan').proposed.planSource, 'plan_override');
  assert.equal(row('ws_plan').same, false);
  assert.equal(row('ws_plan').requiresOwnerDecision, true);
  assert.equal(row('ws_stale').current.effectivePlan, 'enterprise');
  assert.equal(row('ws_stale').proposed.effectivePlan, 'free');
  assert.equal(row('ws_stale').proposed.planSource, 'grant_baseline');
  assert.equal(row('ws_paid').proposed.effectivePlan, 'growth');
  assert.equal(row('ws_paid').proposed.planSource, 'platform_grant');
  assert.equal(row('ws_paid').same, false);
  assert.equal(report.summary.comparisonSame, 1);
  assert.equal(report.summary.comparisonDiffers, 4);
  assert.ok(report.summary.comparisonNeedsOwnerReview >= 3);
});

test('the proposed outcome is what enforcement answers: ended bypass dates and preserved access over a stale plan', () => {
  const report = analyzeGrantMigration({
    workspaces: [
      { id: 'ws_until', uid: 'u1', plan: 'pro', bypassBilling: true, bypassBillingUntil: '2026-01-01T00:00:00.000Z' },
      { id: 'ws_kept', uid: 'u2', plan: 'enterprise', bypassBilling: false, legacyBypassBilling: true, planBeforeGrant: 'free' },
    ],
    platformGrants: [], auditLogs: [],
  }, now);
  const row = (id) => report.comparison.find((item) => item.workspaceId === id).proposed;
  assert.equal(row('ws_until').billingBypassed, false, 'a bypass whose date has passed gives nothing');
  assert.equal(row('ws_kept').billingBypassed, true);
  assert.equal(row('ws_kept').effectivePlan, 'free', 'the ended grant’s Enterprise plan is not kept');
});

test('a tester grant and its own audit row are not a discrepancy; one audit-only workspace is flagged once', () => {
  const audit = (id, entityId) => ({ id, action: 'ADMIN_ACCESS_GIVEN', entityId, details: { description: 'Gave tester access' } });
  const report = analyzeGrantMigration({
    workspaces: [{ id: 'ws1', uid: 'u1', plan: 'free' }, { id: 'ws2', uid: 'u2', plan: 'free' }],
    platformGrants: [{ id: 'g1', uid: 'u1', kind: 'tester', scope: 'all_owned_workspaces', status: 'revoked', expiresAt: null }],
    auditLogs: [audit('a1', 'ws1'), audit('a2', 'ws2'), audit('a3', 'ws2')],
  }, now);
  assert.deepEqual(report.items.filter((i) => i.category === 'tester_audit_only').map((i) => i.workspaceId), ['ws2']);
});
