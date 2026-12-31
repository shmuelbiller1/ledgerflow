/**
 * Section F (#1470 F01-F08): frozen selection, expiry, grouping and the 1,200-item recovery scenario.
 * Pure tests over the manifest contract; acceptance itself is the section B `reviewSandbox` path.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MANIFEST_GROUP_MAX_STEPS, createFrozenManifest, frozenSummary, isBulkExcludedCommand, manifestIsExpired, partitionGroups, revalidateManifest, stepVersion,
} from '../server/commands/reviewManifest';
import type { ReviewStep } from '../lib/sandboxReviewContract';
import { commandRegistry } from '../server/commands/defaultRegistry';

const CREATE_STEP = ['bill', 'create'].join('.');

function step(position: number, records: number, extra: Partial<ReviewStep> = {}): ReviewStep {
  const stepId = `step_${position}`;
  return {
    id: stepId, position, command: CREATE_STEP, state: 'pending', failureReason: null, inverse: null,
    input: { bill: { vendorName: `Utility vendor ${position}`, amountCents: 1000 + position, currency: 'USD', date: '2026-12-01' }, marker: position },
    preview: { title: `Utility bill ${position}`, lines: [`Vendor ${position}`], effects: [], accounts: [{ accountId: 'utilities', amountCents: 1000 + position }] },
    recordIds: Array.from({ length: records }, (_, i) => ({ collectionId: 'bills', id: `b${position}_${i}` })),
    ...extra,
  } as ReviewStep;
}

function frozen(steps: ReviewStep[], now: Date, ttl = 900, stepIds?: string[]) {
  return createFrozenManifest({
    id: 'rm_test', workspaceId: 'ws1', workspaceIds: ['ws1'], scope: { workspaceId: 'ws1', sandboxId: 'sbx1' },
    steps, selectedStepIds: stepIds || steps.map(row => row.id), actorUid: 'actor', preparer: 'preparer',
    reviewerUid: 'reviewer', clientId: 'client', currency: 'USD', ruleVersion: 'rule-v1', policyVersion: 'policy-v1',
    createdAt: now, ttlSeconds: ttl, crossWorkspaceApproved: false,
  });
}

test('Section F F01/F03: freeze keeps 1,200 items with immutable versions, order, amounts, provenance and expiry', () => {
  const now = new Date('2026-12-22T10:00:00Z');
  const steps = Array.from({ length: 50 }, (_, i) => step(i + 1, 24));
  const manifest = frozen(steps, now);
  assert.equal(manifest.items.length, 1200);
  assert.equal(manifest.groups.length, 1, '50 steps fit the section B batch bound without raising it');
  assert.equal(manifest.groups[0].stepIds.length, 50);
  assert.equal(MANIFEST_GROUP_MAX_STEPS, 50);
  assert.equal(new Set(manifest.items.map(item => item.version)).size, 50);
  assert.ok(manifest.items.every((item, index) => item.order === index));
  assert.equal(manifest.items[0].actorUid, 'actor');
  assert.equal(manifest.items[0].preparer, 'preparer');
  assert.equal(manifest.items[0].reviewerUid, 'reviewer');
  assert.equal(manifest.items[0].clientId, 'client');
  assert.equal(manifest.items[0].ruleVersion, 'rule-v1');
  assert.equal(manifest.items[0].policyVersion, 'policy-v1');
  assert.equal(manifest.expiresAt, '2026-12-22T10:15:00.000Z');
  assert.equal(manifestIsExpired(manifest, new Date('2026-12-22T10:14:59Z')), false);
  assert.equal(manifestIsExpired(manifest, new Date('2026-12-22T10:15:00Z')), true);
  assert.equal(manifest.items[0].source.kind, 'record');
  assert.equal(manifest.items[0].preview.lineCount, 1);
});

test('Section F F03/F08: a late 1,201st item is excluded, and a changed frozen item pauses its step', () => {
  const now = new Date('2026-12-22T10:00:00Z');
  const steps = Array.from({ length: 50 }, (_, i) => step(i + 1, 24));
  const manifest = frozen(steps, now);
  const late = step(51, 1);
  const allLive = [...steps, late];
  assert.equal(manifest.items.some(item => item.stepId === late.id), false, 'late arrival is not in the frozen selection');
  assert.equal(revalidateManifest(manifest, allLive).stale, false, 'an untouched late arrival does not stale the frozen steps');

  const changed = allLive.map(row => row.id === 'step_7' ? { ...row, input: { ...(row.input as object), marker: 999 } } : row);
  const diff = revalidateManifest(manifest, changed);
  assert.equal(diff.stale, true);
  assert.equal(diff.changedStepIds.includes('step_7'), true);
  assert.equal(diff.unchangedStepIds.includes('step_7'), false, 'no changed item can enter the accept list');
  assert.equal(diff.changed.filter(change => change.stepId === 'step_7').length, 24);
  assert.ok(diff.changed.every(change => change.kind === 'changed' && change.frozenVersion !== change.liveVersion));

  const removed = revalidateManifest(manifest, allLive.filter(row => row.id !== 'step_9'));
  assert.equal(removed.changedStepIds.includes('step_9'), true);
  assert.ok(removed.changed.filter(change => change.stepId === 'step_9').every(change => change.kind === 'removed'));
});

test('Section F F02/F08: shared writes stay together, and a group larger than the batch splits with a dependency block', () => {
  const now = new Date('2026-12-22T10:00:00Z');
  // A chain of 55 steps: each reads what the previous step writes. One inseparable component > 50 steps.
  const steps = Array.from({ length: 55 }, (_, i) => step(i + 1, 1, {
    recordIds: [{ collectionId: 'bills', id: `chain_${i + 1}` }],
    dependencies: i === 0 ? [] : [{ collectionId: 'bills', id: `chain_${i}`, written: true }],
  } as Partial<ReviewStep>));
  const manifest = frozen(steps, now);
  assert.equal(manifest.groups.length, 2);
  assert.equal(manifest.groups[0].stepIds.length, 50);
  assert.equal(manifest.groups[1].stepIds.length, 5);
  assert.deepEqual(manifest.groups[1].blockedBy, [manifest.groups[0].groupId]);
  assert.equal(manifest.groups[0].itemIds.length, 50);
  assert.equal(manifest.groups[1].itemIds.length, 5);
  assert.equal(new Set(manifest.items.map(item => item.stepId)).size, 55);
  assert.equal(manifest.groupStates[manifest.groups[1].groupId], 'pending');
});

test('Section F F01/F08: large manifest remains fixed at 50-step groups; grouping is deterministic', () => {
  const now = new Date('2026-12-22T10:00:00Z');
  const steps = Array.from({ length: 80 }, (_, i) => step(i + 1, 15));
  const manifest = frozen(steps, now);
  assert.equal(manifest.items.length, 1200);
  assert.ok(manifest.groups.every(group => group.stepIds.length <= MANIFEST_GROUP_MAX_STEPS));
  assert.equal(partitionGroups(manifest.items, manifest.frozenSteps, steps.map(row => row.id)).map(g => g.groupId).join(','),
    manifest.groups.map(g => g.groupId).join(','));
  assert.equal(stepVersion(steps[0]), manifest.frozenSteps.step_1.version);
});

test('Section F F01/F03: frozen amount counts each step once and dependency overlay state does not change a version', () => {
  const now = new Date('2026-12-22T10:00:00Z');
  const steps = [step(1, 24, { dependencies: [{ collectionId: 'bills', id: 'b0', written: true, fromOverlay: true, baseVersion: 1 }] } as Partial<ReviewStep>)];
  const manifest = frozen(steps, now);
  assert.equal(frozenSummary(manifest, manifest.groups[0]).amountCents, 1001, '24 records do not multiply the step amount');
  assert.equal(manifest.items.length, 24);
  const baseVersion = stepVersion(steps[0] as ReviewStep & { dependencies?: unknown });
  const later = stepVersion({ ...steps[0], dependencies: [{ collectionId: 'bills', id: 'b0', written: true, fromOverlay: false, baseVersion: 9, read: true }] } as never);
  assert.equal(later, baseVersion, 'overlay bookkeeping on a dependency is not a candidate change');
  const realChange = stepVersion({ ...steps[0], dependencies: [{ collectionId: 'bills', id: 'b0', written: false, fromOverlay: false }] } as never);
  assert.notEqual(realChange, baseVersion);
  const diff = revalidateManifest(manifest, [{ ...steps[0], dependencies: [{ collectionId: 'bills', id: 'b0', written: true, fromOverlay: false, baseVersion: 9 }] } as never]);
  assert.equal(diff.stale, false);
});

test('Section F F03: frozen amounts use the shared step summary once, with two posting sides and draft bills', () => {
  const now = new Date('2026-12-22T10:00:00Z');
  const posted = step(1, 2, {
    input: { bill: { vendorName: 'Utility vendor', amountCents: 10000, currency: 'USD', date: '2026-12-01', status: 'posted' }, marker: 1 },
    preview: { title: 'Posted bill', lines: ['Utility'], effects: [], accounts: [{ accountId: 'expense', amountCents: 10000 }, { accountId: 'payable', amountCents: -10000 }] },
    recordIds: [{ collectionId: 'bills', id: 'b1' }, { collectionId: 'transactions', id: 't1' }],
  } as Partial<ReviewStep>);
  const postedManifest = frozen([posted], now);
  assert.equal(postedManifest.items.length, 2);
  assert.ok(postedManifest.items.every(item => item.amountCents === 10000), 'both record copies carry the one step amount, not the two-sided preview sum');
  assert.equal(frozenSummary(postedManifest, postedManifest.groups[0]).amountCents, 10000);

  const draft = step(2, 1, {
    input: { bill: { vendorName: 'Draft vendor', amountCents: 5000, currency: 'USD', date: '2026-12-02', status: 'draft' }, marker: 2 },
    preview: { title: 'Draft bill', lines: ['Draft'], effects: [], accounts: [] },
    recordIds: [{ collectionId: 'bills', id: 'b2' }],
  } as Partial<ReviewStep>);
  const draftManifest = frozen([draft], now);
  assert.equal(draftManifest.items[0].amountCents, 5000, 'a draft bill amount is its own document amount, not zero');
});

test('Section F F01/F03: freeze includes the prerequisite of a selected step and refuses an excluded one', () => {
  const now = new Date('2026-12-22T10:00:00Z');
  const parent = step(1, 1, {
    recordIds: [{ collectionId: 'bills', id: 'parent_bill' }],
    dependencies: [{ collectionId: 'bills', id: 'parent_bill', written: true }],
  } as Partial<ReviewStep>);
  const child = step(2, 1, {
    recordIds: [{ collectionId: 'payments', id: 'child_payment' }],
    dependencies: [{ collectionId: 'bills', id: 'parent_bill', written: false, read: true }],
  } as Partial<ReviewStep>);
  const manifest = frozen([parent, child], now, 900, [child.id]);
  assert.deepEqual(manifest.groups[0].stepIds, [parent.id, child.id], 'the frozen selection includes the prerequisite, so its version and amount are checked');
  assert.ok(manifest.frozenSteps[parent.id]);
  assert.equal(manifest.items.filter(item => item.stepId === parent.id).length, 1);
  const excludedParent = { ...parent, command: 'bill.pay' };
  assert.throws(() => frozen([excludedParent, child], now, 900, [child.id]), /outside generic bulk approval/);
});

test('Section F F05/F08: revalidation is scoped to the group, so an already accepted group does not stale the next', () => {
  const now = new Date('2026-12-22T10:00:00Z');
  const steps = Array.from({ length: 55 }, (_, i) => step(i + 1, 1, {
    recordIds: [{ collectionId: 'bills', id: `chain_${i + 1}` }],
    dependencies: i === 0 ? [] : [{ collectionId: 'bills', id: `chain_${i}`, written: true }],
  } as Partial<ReviewStep>));
  const manifest = frozen(steps, now);
  const group2 = manifest.groups[1];
  // The first 50 steps are now accepted/removed from the active list; group 2 still validates its own five.
  const live = steps.slice(50);
  const diff = revalidateManifest(manifest, live, now, group2.stepIds);
  assert.equal(diff.stale, false);
  assert.deepEqual(diff.unchangedStepIds, group2.stepIds);
});

test('Section F F03: registry money, payroll, filing and access commands are classified outside generic bulk approval', () => {
  const rule = /^(payroll|payment|loan)\.|^tax\.file$|^reconciliations\.bankline(pay|deposit)$|^apikey\.|^groups\.(share|unshare)$|^invite\.|^workspace\.(addmember|invite|removemember|revokeinvite|updaterole)$|^user\.aikey/;
  for (const name of commandRegistry.names()) {
    if (rule.test(name)) assert.equal(isBulkExcludedCommand(name), true, `New money/payroll/filing/access command must be classified: ${name}`);
  }
  assert.equal(isBulkExcludedCommand(CREATE_STEP), false);
  assert.equal(isBulkExcludedCommand('loan.payment'), true);
  assert.equal(isBulkExcludedCommand('reconciliations.banklinepay'), true);
  assert.equal(isBulkExcludedCommand('unknown.command'), true);
});

test('Section F F03: money movement, payroll and access commands are refused from generic bulk freeze', () => {
  const now = new Date('2026-12-22T10:00:00Z');
  const forbidden = step(1, 1, { command: 'bill.pay' } as Partial<ReviewStep>);
  assert.throws(() => frozen([forbidden], now), /outside generic bulk approval/);
  const payroll = step(2, 1, { command: 'payroll.approve' } as Partial<ReviewStep>);
  assert.throws(() => frozen([payroll], now), /outside generic bulk approval/);
});

test('Section F F03: a list with a high-risk step is refused when it is frozen', () => {
  const now = new Date('2026-12-22T10:00:00Z');
  const highRisk = step(1, 1, { command: 'period.close' } as Partial<ReviewStep>);
  assert.throws(() => frozen([highRisk], now), (error: { code?: string; message?: string }) =>
    error.code === 'MANIFEST_HIGH_RISK_ALONE' && /high-risk/.test(error.message || ''));
});
