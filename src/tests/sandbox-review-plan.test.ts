/**
 * The one selection/eligibility calculation used by the review screen's counts and by actual
 * acceptance: five-house duplicate/eligibility rules, property-required bills, high-risk exclusion,
 * prerequisite closure and a dependency that runs through an excluded parent.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { StoredStep } from '../server/db/pg/sandboxReviewStore';
import type { CommandRisk } from '../server/commands/types';
import { buildReviewPlan, classifySteps, planAcceptance, planSelection, type PlanOptions } from '../server/commands/sandboxReviewPlan';

type Extra = {
  sourceRef?: string;
  projectId?: string;
  vendorId?: string;
  number?: string;
  date?: string;
  amountCents?: number;
  currency?: string;
  deps?: Array<{ collectionId: string; id: string }>;
  risk?: CommandRisk;
  state?: StoredStep['state'];
  command?: string;
};

const risks = new Map<string, CommandRisk>();
const riskOf = (command: string): CommandRisk => risks.get(command) ?? 'normal';
const options = (revision = 'rev-1'): PlanOptions => ({ workspaceCurrency: 'USD', riskOf, revision });

/** The same two-step gate the service passes in, kept local so this file stays a pure unit test. */
function gate(selected: readonly StoredStep[], intent: { stepIds?: readonly string[]; confirmHighRisk?: string }): StoredStep[] {
  const high = selected.filter(step => riskOf(step.command) === 'high');
  if (high.length === 0) return [...selected];
  if (!intent.stepIds) return selected.filter(step => riskOf(step.command) !== 'high');
  if (high.length > 1 || selected.length > 1) throw Object.assign(new Error('Accept a high-risk step on its own'), { code: 'SANDBOX_HIGH_RISK_ALONE' });
  if (intent.confirmHighRisk !== high[0].id) throw Object.assign(new Error('Confirm'), { code: 'SANDBOX_HIGH_RISK_CONFIRM' });
  return [high[0]];
}

function bill(id: string, position: number, extra: Extra = {}, startsWithDependency = false): StoredStep {
  const amount = extra.amountCents ?? 11_200;
  const command = extra.command ?? 'bill.create';
  const number = extra.number ?? `E-10${position}`;
  const projectId = extra.projectId === undefined ? 'house-1' : extra.projectId;
  const bill: Record<string, unknown> = {
    vendorId: extra.vendorId ?? 'vendor-1',
    vendorName: 'Northwind Supplies',
    number,
    date: extra.date ?? '2026-12-01',
    dueDate: '2026-12-31',
    status: 'pending',
    currency: extra.currency ?? 'USD',
    amountCents: amount,
    taxAmountCents: 0,
    splits: [{ accountId: 'expense', amountCents: amount, description: 'Materials' }],
    ...(extra.sourceRef ? { metadata: { sourceRef: extra.sourceRef } } : {}),
  };
  if (projectId) bill.projectId = projectId;
  const deps = (extra.deps ?? []).map(dep => ({ ...dep, baseVersion: null, fromOverlay: true, read: !startsWithDependency, written: startsWithDependency }));
  return {
    id, position, command, input: { bill },
    recordIds: [{ collectionId: 'bills', id: `record-${id}` }],
    dependencies: startsWithDependency ? deps : deps.map(dep => ({ ...dep, written: false, read: true })),
    state: extra.state ?? 'pending', failureReason: null, inverse: null,
    preview: {
      title: `Bill ${number}`, lines: [`Bill ${number} for ${(amount / 100).toFixed(2)}`],
      effects: [], allocatedIds: { 'bills:0': `record-${id}` }, entityId: `record-${id}`,
      accounts: [{ accountId: 'ap', accountName: 'Accounts Payable', amountCents: amount }],
    },
  };
}

test('five-house case: duplicate source evidence is excluded, five ready bills total $720 payable and $0 paid', () => {
  const bills = [
    bill('b1', 1, { sourceRef: 'E-101', projectId: 'house-1', amountCents: 11_200 }),
    bill('b2', 2, { sourceRef: 'E-102', projectId: 'house-2', amountCents: 14_600 }),
    bill('b-dup', 3, { sourceRef: 'E-102', projectId: 'house-2', number: 'E-102', amountCents: 14_600 }),
    bill('b3', 4, { sourceRef: 'E-103', projectId: 'house-3', amountCents: 12_800 }),
    bill('b4', 5, { sourceRef: 'E-104', projectId: 'house-4', amountCents: 15_400 }),
    bill('b5', 6, { sourceRef: 'E-105', projectId: 'house-5', amountCents: 18_000 }),
  ];
  const plan = buildReviewPlan(bills, options(), gate);
  assert.deepEqual(plan.categories.ready, ['b1', 'b2', 'b3', 'b4', 'b5']);
  assert.deepEqual(plan.categories.duplicates, ['b-dup']);
  assert.equal(plan.readyStepCount, 5);
  assert.equal(plan.readyRecordCount, 5);
  assert.deepEqual(plan.amounts, [{ currency: 'USD', acceptedCents: 72_000, payableCents: 72_000, paidCents: 0, cashCents: 0 }]);
  const dup = plan.skipped.find(row => row.stepId === 'b-dup');
  assert.equal(dup?.reason, 'duplicate');
  assert.match(dup?.message ?? '', /same evidence as step 2/);

  const accepted = planAcceptance(bills, { stepIds: undefined }, options(), gate);
  assert.deepEqual(accepted.selected.map(step => step.id), ['b1', 'b2', 'b3', 'b4', 'b5']);
  assert.equal(accepted.amounts[0].payableCents, 72_000);
  assert.equal(accepted.amounts[0].paidCents, 0);
  assert.throws(() => planAcceptance(bills, { stepIds: ['b-dup'] }, options(), gate), (err: { code?: string }) => err.code === 'SANDBOX_DUPLICATE_EXCLUDED');
});

test('probable duplicate matches party, number, date, currency, amount and property; a different property stays distinct', () => {
  const base = { sourceRef: undefined, vendorId: 'v1', number: 'INV-9', date: '2026-12-02', amountCents: 5_000, currency: 'USD' };
  const steps = [
    bill('a', 1, { ...base, projectId: 'house-1' }),
    bill('same', 2, { ...base, projectId: 'house-1' }),
    bill('other-house', 3, { ...base, projectId: 'house-2' }),
  ];
  const { classes } = classifySteps(steps, options());
  assert.equal(classes.get('a')?.category, 'ready');
  assert.equal(classes.get('same')?.category, 'duplicates');
  assert.match(classes.get('same')?.message ?? '', /Probable duplicate of step 1/);
  assert.equal(classes.get('other-house')?.category, 'ready', 'the same invoice for another property is not a duplicate');
});

test('a bill without a property needs input: excluded from ready and refused on explicit accept', () => {
  const steps = [bill('missing', 1, { sourceRef: 'E-105', projectId: '', amountCents: 18_000 }), bill('ok', 2, { sourceRef: 'E-101' })];
  const plan = buildReviewPlan(steps, options(), gate);
  assert.deepEqual(plan.categories.needsInput, ['missing']);
  assert.deepEqual(plan.readyStepIds, ['ok']);
  assert.equal(plan.amounts[0].payableCents, 11_200);
  assert.equal(plan.skipped.find(row => row.stepId === 'missing')?.reason, 'property-required');
  assert.throws(() => planAcceptance(steps, { stepIds: ['missing'] }, options(), gate), (err: { code?: string }) => err.code === 'SANDBOX_INPUT_REQUIRED');
});

test('a three-deep dependency through a duplicate parent is never silently accepted', () => {
  const parentBill = bill('root', 1, { sourceRef: 'E-100' });
  const dupBill = bill('mid', 2, { sourceRef: 'E-100' });
  const rootRef = { collectionId: 'bills', id: 'record-root' };
  const midRef = { collectionId: 'bills', id: 'record-mid' };
  const mid = {
    ...dupBill,
    dependencies: [{ ...rootRef, baseVersion: null, fromOverlay: true, read: true, written: false }, { ...midRef, baseVersion: null, fromOverlay: true, read: false, written: true }],
  };
  const root = { ...parentBill, dependencies: [{ ...rootRef, baseVersion: null, fromOverlay: true, read: false, written: true }] };
  const leaf = bill('leaf', 3, { sourceRef: 'E-200', deps: [midRef] });
  leaf.dependencies = [{ ...midRef, baseVersion: null, fromOverlay: true, read: true, written: false }];
  const chain = [root, mid, leaf];
  const plan = buildReviewPlan(chain, options(), gate);
  assert.deepEqual(plan.categories.ready, ['root']);
  assert.deepEqual(plan.categories.duplicates, ['mid']);
  assert.ok(plan.categories.needsInput.includes('leaf'), 'a step blocked by an excluded prerequisite needs the person to resolve it first');
  assert.equal(plan.skipped.find(row => row.stepId === 'leaf')?.reason, 'dependency');
  assert.equal(plan.readyStepCount, 1);
  assert.throws(() => planAcceptance(chain, { stepIds: ['leaf'] }, options(), gate), (err: { code?: string }) => err.code === 'SANDBOX_DUPLICATE_EXCLUDED');
});

test('explicit selection includes prerequisites and reports them; high-risk steps are excluded from accept all and need two confirmations', () => {
  risks.set('period.close', 'high');
  const parent = bill('parent', 1, { sourceRef: 'E-1' });
  const parentRef = { collectionId: 'bills', id: 'record-parent' };
  const child = bill('child', 2, { sourceRef: 'E-2', deps: [parentRef], command: 'bill.create' });
  child.dependencies = [{ ...parentRef, baseVersion: null, fromOverlay: true, read: true, written: false }];
  parent.dependencies = [{ ...parentRef, baseVersion: null, fromOverlay: true, read: false, written: true }];
  const high = bill('high', 3, { command: 'period.close', sourceRef: 'E-3', amountCents: 0 });

  const plan = buildReviewPlan([parent, child, high], options(), gate);
  assert.deepEqual(plan.categories.separateConfirmation, ['high']);
  assert.deepEqual(plan.readyStepIds, ['parent', 'child']);
  assert.equal(plan.skipped.find(row => row.stepId === 'high')?.reason, 'high-risk');

  const selection = planSelection([parent, child, high], { stepIds: ['child'] }, options(), gate);
  assert.deepEqual(selection.stepIds, ['parent', 'child']);
  assert.deepEqual(selection.prerequisiteIds, ['parent']);
  assert.equal(selection.stepCount, 2);
  assert.equal(selection.recordCount, 2);
  assert.equal(selection.amounts[0].payableCents, 22_400);

  const all = planAcceptance([parent, child, high], { stepIds: undefined }, options(), gate);
  assert.deepEqual(all.selected.map(step => step.id), ['parent', 'child']);
  assert.throws(() => planAcceptance([parent, child, high], { stepIds: ['high'] }, options(), gate), (err: { code?: string }) => err.code === 'SANDBOX_HIGH_RISK_CONFIRM');
  assert.throws(() => planAcceptance([parent, child, high], { stepIds: ['high', 'parent'] }, options(), gate), (err: { code?: string }) => err.code === 'SANDBOX_HIGH_RISK_ALONE');
  const confirmed = planAcceptance([parent, child, high], { stepIds: ['high'], confirmHighRisk: 'high' }, options(), gate);
  assert.deepEqual(confirmed.selected.map(step => step.id), ['high']);
});
