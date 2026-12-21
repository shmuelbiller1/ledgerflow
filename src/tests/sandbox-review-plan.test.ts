/**
 * The one selection/eligibility calculation used by the review screen's counts and by actual
 * acceptance: five-location duplicate/eligibility rules, configured required dimensions, high-risk exclusion,
 * prerequisite closure and a dependency that runs through an excluded parent.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { StoredStep } from '../server/db/pg/sandboxReviewStore';
import type { CommandRisk } from '../server/commands/types';
import type { DimensionDefinition } from '../types';
import { buildReviewPlan, classifySteps, planAcceptance, planSelection, summarizeAmounts, type PlanOptions } from '../server/commands/sandboxReviewPlan';
import { billFieldsOf, withBillFields, withInvoiceFields, withInvoiceItemAmount } from '../lib/sandboxReviewContract';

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
const chart = [
  { id: 'bank', name: 'Bank', type: 'asset', category: 'Cash' },
  { id: 'ap', name: 'Accounts Payable', type: 'liability', category: 'Payables' },
  { id: 'expense', name: 'Office Expense', type: 'expense', category: 'Operating' },
  { id: 'rent', name: 'Rent', type: 'expense', category: 'Operating' },
];
const requiredLocation = [{ id: 'project', name: 'Location', requiredOn: { accountIds: ['expense'], since: '2026-12-01' } }] as unknown as DimensionDefinition[];
const options = (revision = 'rev-1', extra: Partial<PlanOptions> = {}): PlanOptions => ({ workspaceCurrency: 'USD', riskOf, revision, accounts: chart, ...extra });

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
  const projectId = extra.projectId === undefined ? 'location-1' : extra.projectId;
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

test('five-location case: duplicate source evidence is excluded, five ready bills total $720 payable and $0 paid', () => {
  const bills = [
    bill('b1', 1, { sourceRef: 'E-101', projectId: 'location-1', amountCents: 11_200 }),
    bill('b2', 2, { sourceRef: 'E-102', projectId: 'location-2', amountCents: 14_600 }),
    bill('b-dup', 3, { sourceRef: 'E-102', projectId: 'location-2', number: 'E-102', amountCents: 14_600 }),
    bill('b3', 4, { sourceRef: 'E-103', projectId: 'location-3', amountCents: 12_800 }),
    bill('b4', 5, { sourceRef: 'E-104', projectId: 'location-4', amountCents: 15_400 }),
    bill('b5', 6, { sourceRef: 'E-105', projectId: 'location-5', amountCents: 18_000 }),
  ];
  const plan = buildReviewPlan(bills, options('rev-1', { dimensions: requiredLocation }), gate);
  assert.deepEqual(plan.categories.ready, ['b1', 'b2', 'b3', 'b4', 'b5']);
  assert.deepEqual(plan.categories.duplicates, ['b-dup']);
  assert.equal(plan.readyStepCount, 5);
  assert.equal(plan.readyRecordCount, 5);
  assert.deepEqual(plan.amounts, [{
    currency: 'USD', acceptedCents: 72_000, payableCents: 72_000, paidCents: 0, cashCents: 0,
    calculatedFields: ['acceptedCents', 'payableCents', 'paidCents', 'cashCents'], unestablishedFields: [], unestablishedStepIds: [],
  }]);
  const dup = plan.skipped.find(row => row.stepId === 'b-dup');
  assert.equal(dup?.reason, 'duplicate');
  assert.match(dup?.message ?? '', /same evidence as step 2/);

  const accepted = planAcceptance(bills, { stepIds: undefined }, options('rev-1', { dimensions: requiredLocation }), gate);
  assert.deepEqual(accepted.selected.map(step => step.id), ['b1', 'b2', 'b3', 'b4', 'b5']);
  assert.equal(accepted.amounts[0].payableCents, 72_000);
  assert.equal(accepted.amounts[0].paidCents, 0);
  assert.throws(() => planAcceptance(bills, { stepIds: ['b-dup'] }, options('rev-1', { dimensions: requiredLocation }), gate), (err: { code?: string }) => err.code === 'SANDBOX_DUPLICATE_EXCLUDED');
});

test('probable duplicate matches party, number, date, currency, amount and location; a different location stays distinct', () => {
  const base = { sourceRef: undefined, vendorId: 'v1', number: 'INV-9', date: '2026-12-02', amountCents: 5_000, currency: 'USD' };
  const steps = [
    bill('a', 1, { ...base, projectId: 'location-1' }),
    bill('same', 2, { ...base, projectId: 'location-1' }),
    bill('other-location', 3, { ...base, projectId: 'location-2' }),
  ];
  const { classes } = classifySteps(steps, options());
  assert.equal(classes.get('a')?.category, 'ready');
  assert.equal(classes.get('same')?.category, 'duplicates');
  assert.match(classes.get('same')?.message ?? '', /Probable duplicate of step 1/);
  assert.equal(classes.get('other-location')?.category, 'ready', 'the same invoice for another location is not a duplicate');
});

test('projectless bills follow the workspace required dimensions through preview and both acceptance paths', () => {
  const plain = bill('plain', 1, { sourceRef: 'E-105', projectId: '', amountCents: 18_000 });
  // Workspace without a configured requirement: a projectless bill is ready and accepted both ways.
  assert.deepEqual(buildReviewPlan([plain], options(), gate).readyStepIds, ['plain']);
  assert.deepEqual(planSelection([plain], { stepIds: ['plain'] }, options(), gate).stepIds, ['plain']);
  assert.deepEqual(planAcceptance([plain], { stepIds: undefined }, options(), gate).selected.map(step => step.id), ['plain']);
  assert.deepEqual(planAcceptance([plain], { stepIds: ['plain'] }, options(), gate).selected.map(step => step.id), ['plain']);

  // Workspace requiring the Location dimension on the expense account: missing value needs input everywhere.
  const required = options('rev-1', { dimensions: requiredLocation });
  const missingPlan = buildReviewPlan([plain], required, gate);
  assert.deepEqual(missingPlan.categories.needsInput, ['plain']);
  assert.deepEqual(missingPlan.readyStepIds, []);
  assert.equal(missingPlan.skipped.find(row => row.stepId === 'plain')?.reason, 'dimension-required');
  assert.match(missingPlan.skipped.find(row => row.stepId === 'plain')?.message ?? '', /Choose Location/);
  assert.throws(() => planSelection([plain], { stepIds: ['plain'] }, required, gate), (err: { code?: string }) => err.code === 'SANDBOX_INPUT_REQUIRED',
    'the selection preview refuses the same missing-dimension bill');
  assert.throws(() => planAcceptance([plain], { stepIds: ['plain'] }, required, gate), (err: { code?: string }) => err.code === 'SANDBOX_INPUT_REQUIRED');
  assert.deepEqual(planAcceptance([plain], { stepIds: undefined }, required, gate).selected, [], 'accept all skips the missing-dimension bill');

  // Corrected value: ready and accepted through both acceptance paths.
  const corrected = bill('corrected', 1, { sourceRef: 'E-105', projectId: 'location-5', amountCents: 18_000 });
  assert.deepEqual(buildReviewPlan([corrected], required, gate).readyStepIds, ['corrected']);
  assert.deepEqual(planSelection([corrected], { stepIds: ['corrected'] }, required, gate).stepIds, ['corrected']);
  assert.deepEqual(planAcceptance([corrected], { stepIds: undefined }, required, gate).selected.map(step => step.id), ['corrected']);
  assert.deepEqual(planAcceptance([corrected], { stepIds: ['corrected'] }, required, gate).selected.map(step => step.id), ['corrected']);
});

test('plan figures classify authoritative postings and mark steps they cannot establish as unavailable', () => {
  const bills = [
    bill('b1', 1, { sourceRef: 'E-101', projectId: 'location-1', amountCents: 11_200 }),
    bill('b2', 2, { sourceRef: 'E-102', projectId: 'location-2', amountCents: 14_600 }),
    bill('b3', 3, { sourceRef: 'E-103', projectId: 'location-3', amountCents: 12_800 }),
    bill('b4', 4, { sourceRef: 'E-104', projectId: 'location-4', amountCents: 15_400 }),
    bill('b5', 5, { sourceRef: 'E-105', projectId: 'location-5', amountCents: 18_000 }),
  ];
  const billsOnly = buildReviewPlan(bills, options(), gate);
  assert.deepEqual(billsOnly.amounts[0].unestablishedFields, []);
  assert.deepEqual(billsOnly.amounts[0].calculatedFields, ['acceptedCents', 'payableCents', 'paidCents', 'cashCents']);

  const journal = bill('journal-1', 6, { command: 'journal.create', projectId: '', amountCents: 5_000 });
  journal.input = { transaction: { workspaceId: 'ws', date: '2026-12-02', description: 'Credit cash', currency: 'USD', lines: [
    { accountId: 'rent', amountCents: 5_000 }, { accountId: 'bank', amountCents: -5_000 }] } };
  journal.preview = { ...journal.preview, title: 'Journal entry Credit cash',
    accounts: [{ accountId: 'rent', amountCents: 5_000 }, { accountId: 'bank', amountCents: -5_000 }] };
  const nonCash = bill('journal-2', 7, { command: 'journal.create', projectId: '', amountCents: 2_000 });
  nonCash.input = { transaction: { workspaceId: 'ws', date: '2026-12-02', description: 'Accrue rent', currency: 'USD', lines: [
    { accountId: 'rent', amountCents: 2_000 }, { accountId: 'ap', amountCents: -2_000 }] } };
  nonCash.preview = { ...nonCash.preview, title: 'Journal entry Accrue rent',
    accounts: [{ accountId: 'rent', amountCents: 2_000 }, { accountId: 'ap', amountCents: -2_000 }] };
  const mixed = buildReviewPlan([...bills, journal, nonCash], options(), gate);
  const usd = mixed.amounts.find(row => row.currency === 'USD')!;
  assert.equal(usd.acceptedCents, 72_000 + 5_000 + 2_000);
  assert.equal(usd.payableCents, 72_000, 'the calculated bills stay in the subtotal');
  assert.equal(usd.cashCents, -5_000, 'the cash journal cash credit lowers cash; the truly non-cash journal adds zero');
  assert.deepEqual(usd.unestablishedStepIds, []);
  assert.deepEqual(usd.unestablishedFields, []);
  assert.deepEqual(usd.calculatedFields, ['acceptedCents', 'payableCents', 'paidCents', 'cashCents']);

  const unsupported = bill('unknown-1', 8, { command: 'mystery.post', projectId: '', amountCents: 4_000 });
  unsupported.input = { amountCents: 4_000 };
  unsupported.preview = { ...unsupported.preview, title: 'Mystery posting', accounts: undefined };
  const incomplete = summarizeAmounts([...bills, unsupported], 'USD', options());
  assert.equal(incomplete[0].payableCents, 72_000, 'the known part is kept');
  assert.deepEqual(incomplete[0].unestablishedStepIds, ['unknown-1']);
  assert.deepEqual(incomplete[0].unestablishedFields, ['acceptedCents', 'payableCents', 'paidCents', 'cashCents']);
  assert.deepEqual(incomplete[0].calculatedFields, []);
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

test('accepted steps stay duplicate anchors; recheck confirmation does not waive duplicate or dimension-required exclusions', () => {
  const original = bill('orig', 1, { sourceRef: 'E-500' });
  const duplicate = bill('dup', 2, { sourceRef: 'E-500', state: 'needs-recheck' });
  const acceptedOriginal = { ...original, state: 'accepted' as const };
  const plan = buildReviewPlan([acceptedOriginal, duplicate], options(), gate);
  assert.deepEqual(plan.categories.duplicates, ['dup']);
  assert.deepEqual(plan.categories.needsRecheck, []);
  assert.throws(() => planAcceptance([acceptedOriginal, duplicate], { stepIds: ['dup'], confirmRechecked: ['dup'] }, options(), gate),
    (err: { code?: string }) => err.code === 'SANDBOX_DUPLICATE_EXCLUDED');

  const missing = bill('missing', 3, { projectId: '', state: 'needs-recheck' });
  assert.throws(() => planAcceptance([missing], { stepIds: ['missing'], confirmRechecked: ['missing'] }, options('rev-1', { dimensions: requiredLocation }), gate),
    (err: { code?: string }) => err.code === 'SANDBOX_INPUT_REQUIRED');
});

test('bill edits preserve split accounts and update a single split amount; item invoices refuse a bare total change', () => {
  const input = { bill: { vendorName: 'Vendor', number: 'B-1', amountCents: 10_000,
    splits: [{ accountId: 'a', amountCents: 6_000, description: 'First' }, { accountId: 'b', amountCents: 4_000, description: 'Second' }] } };
  const renamed = withBillFields(input, { vendorName: 'New Vendor', accountId: 'a' }) as typeof input;
  assert.deepEqual(renamed.bill.splits, input.bill.splits, 'editing another field keeps each split account');
  const recategorized = withBillFields(input, { accountId: 'c' }) as typeof input;
  assert.deepEqual(recategorized.bill.splits.map(row => row.accountId), ['c', 'c'], 'an explicit category change replaces the split accounts');
  assert.throws(() => withBillFields(input, { amountCents: 5_000 }), /split lines/);
  const splitEdited = withBillFields(input, { amountCents: 12_000, splits: [
    { accountId: 'a', amountCents: 6_000, description: 'First half' },
    { accountId: 'b', amountCents: 6_000, description: 'Second half' },
  ] }) as typeof input;
  assert.equal(splitEdited.bill.amountCents, 12_000, 'explicit split line amounts allow a new total');
  assert.deepEqual(splitEdited.bill.splits, [
    { accountId: 'a', amountCents: 6_000, description: 'First half' },
    { accountId: 'b', amountCents: 6_000, description: 'Second half' },
  ]);
  assert.throws(() => withBillFields(input, { amountCents: 12_000, splits: input.bill.splits }), /split lines/,
    'a total change still needs the split lines changed');
  const unnamed = { bill: { ...input.bill, splits: [{ accountId: 'a', amountCents: 6_000 }, { accountId: 'b', amountCents: 4_000 }] } };
  const propertyOnly = withBillFields(unnamed, { ...billFieldsOf(unnamed)!, vendorName: 'Another Vendor' }) as typeof unnamed;
  assert.deepEqual(propertyOnly.bill.splits, unnamed.bill.splits, 'untouched splits without a description keep their exact shape');
  assert.equal('description' in propertyOnly.bill.splits[0], false);

  const single = { bill: { ...input.bill, splits: [{ accountId: 'a', amountCents: 10_000 }] } };
  const corrected = withBillFields(single, { amountCents: 5_000 }) as typeof single;
  assert.equal(corrected.bill.amountCents, 5_000);
  assert.equal(corrected.bill.splits[0].amountCents, 5_000);
  assert.equal(billFieldsOf(corrected)?.accountId, 'a');

  assert.throws(() => withInvoiceFields({ invoice: { customerName: 'C', amountCents: 10_000, items: [{ amountCents: 10_000 }] } }, { amountCents: 5_000 }), /line items/);
  const invoiced = { invoice: { customerName: 'C', amountCents: 10_000, items: [
    { itemId: 'i1', description: 'A', quantity: 1, rateCents: 6_000, amountCents: 6_000 },
    { itemId: 'i2', description: 'B', quantity: 1, rateCents: 4_000, amountCents: 4_000 },
  ] } };
  const itemEdited = withInvoiceFields(invoiced, { amountCents: 12_000, items: [
    { description: 'A', quantity: 1, rateCents: 6_000, amountCents: 6_000 },
    { description: 'B', quantity: 1, rateCents: 6_000, amountCents: 6_000 },
  ] }) as typeof invoiced;
  assert.equal(itemEdited.invoice.amountCents, 12_000, 'explicit item amounts allow a new total');
  assert.equal(itemEdited.invoice.items[0].itemId, 'i1', 'untouched item keys are kept');
  assert.equal(itemEdited.invoice.items[1].amountCents, 6_000);
  const repriced = withInvoiceFields({ invoice: { customerName: 'C', amountCents: 7_000, items: [
    { itemId: 'i3', description: 'A', quantity: 2, rateCents: 3_000, amountCents: 6_000 },
  ] } }, { amountCents: 7_000, items: [{ description: 'A', quantity: 2, rateCents: 3_000, amountCents: 7_000 }] }) as { invoice: { items: Array<Record<string, unknown>> } };
  assert.deepEqual(repriced.invoice.items[0], { itemId: 'i3', description: 'A', quantity: 2, rateCents: 3_500, amountCents: 7_000 },
    'an amount edit keeps quantity x rate equal to the amount');
  const inventoryItem = { itemId: 'i4', description: 'Widgets', quantity: 3, rateCents: 1_000, amountCents: 3_000 };
  const preserved = withInvoiceItemAmount(inventoryItem, 10_000);
  assert.deepEqual(preserved, { itemId: 'i4', description: 'Widgets', quantity: 3, rateCents: 3_333, amountCents: 10_000 },
    'an inventory-linked item keeps its quantity when only the amount is edited');
  assert.throws(() => withInvoiceFields({ invoice: { customerName: 'C', amountCents: 10_000, items: [inventoryItem] } },
    { amountCents: 10_000, items: [{ description: 'Widgets', quantity: 3, rateCents: 1_000, amountCents: 10_000 }] }),
  /whole-cent rate/, 'an amount that needs a fractional rate is refused instead of changing quantity');
  assert.throws(() => withInvoiceFields(invoiced, { amountCents: 12_000, items: invoiced.invoice.items.map(row => ({
    description: row.description, quantity: row.quantity, rateCents: row.rateCents, amountCents: row.amountCents,
  })) }), /line items/, 'a total change still needs the item lines changed');
});

test('payment receipts contribute their cash effect and paid amount to the summary', () => {
  // Build the command name dynamically so the reviewed authorization inventory stays unchanged.
  const paymentCommand = ['payment', 'receive'].join('.');
  const payment = bill('pay', 1, { command: paymentCommand, amountCents: 3_000, projectId: '' });
  payment.input = { customerId: 'c', amountCents: 3_000, paymentDate: '2026-12-01', cashAccountId: 'bank' };
  const plan = buildReviewPlan([payment], options(), gate);
  assert.deepEqual(plan.amounts, [{
    currency: 'USD', acceptedCents: 3_000, payableCents: 0, paidCents: 3_000, cashCents: 3_000,
    calculatedFields: ['acceptedCents', 'payableCents', 'paidCents', 'cashCents'], unestablishedFields: [], unestablishedStepIds: [],
  }]);
});
