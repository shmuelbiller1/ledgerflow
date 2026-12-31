import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSellerInvoiceDraft, computeSellerCharges, meterSellerUsage } from '../lib/sellerBilling';

import { documentTotals, customRateCode } from '../areas/tax/domain/taxCodes';

const books = [
  { id: 'b1', name: 'Alpha', currency: 'KWD', members: ['u1', { uid: 'u2', active: true }, { uid: 'u3', active: false }] },
  { id: 'b2', name: 'Beta', currency: 'KWD', members: ['u1', 'u2'] },
  { id: 'b3', name: 'Gamma', currency: 'KWD', members: ['u2'] },
  { id: 'old', name: 'Archived', currency: 'KWD', status: 'archived' as const, members: ['u1'] },
  { id: 'pathb', name: 'Group workspace', kind: 'path_b_entity' as const, currency: 'KWD', worldValueCount: 7, members: ['u1', 'u2', 'u3'] },
];

test('metering counts independent Path A books only; Path B worlds are not extra subscriptions', () => {
  const usage = meterSellerUsage(books);
  assert.equal(usage.independentBooks, 3, 'archived book and Path B container are excluded');
  assert.equal(usage.pathBWorkspaces, 1);
  assert.equal(usage.worldValues, 7);
  assert.equal(usage.seatAssignments, 5, 'two active seats + two + one; inactive u3 excluded');
  assert.equal(usage.distinctSeats, 2, 'u1 and u2 across books');
  assert.equal(usage.billableSeats, 5, 'per-workspace seat default');
  assert.equal(meterSellerUsage(books, 'distinct_person').billableSeats, 2);
});

test('KWD flat book fee plus seat fee with tax is worked in fils and matches the main documentTotals rule', () => {
  // 3 books × 1,500 fils = 4,500 fils; 1 included seat per book = 3 seats, 5 - 3 = 2 chargeable × 250 fils = 500 fils.
  // Subtotal 5,000 fils; 5% tax = 250 fils; total = 5,250 fils.
  const plan = { currency: 'KWD', perBookMinor: 1_500, perSeatMinor: 250, includedSeatsPerBook: 1, taxPercent: 5 };
  const charges = computeSellerCharges(books, plan);
  assert.equal(charges.usage.chargeableSeats, 2);
  assert.equal(charges.subtotalMinor, 5_000);
  assert.deepEqual(charges.lines.map(l => [l.description, l.quantity, l.rateMinor, l.amountMinor]), [
    ['Accounting workspace subscription (3 independent books)', 3, 1_500, 4_500],
    ['Additional seats (3 included)', 2, 250, 500],
  ]);

  const draft = buildSellerInvoiceDraft({
    workspaces: books, plan, customerId: 'cust-1', customerName: 'Practice Ltd', date: '2026-12-31', dueDate: '2027-01-15',
  });
  const expected = documentTotals(5_000, 0, customRateCode(5), false);
  assert.equal(expected.taxCents, 250);
  assert.equal(draft.currency, 'KWD');
  assert.equal(draft.status, 'draft');
  assert.equal(draft.amountCents, 5_250);
  assert.equal(expected.amountCents, 5_250);
  assert.equal(draft.taxAmountCents, 250);
  assert.equal(draft.taxVersion, 2);
  assert.equal(draft.lineSumCents, 5_000);
  assert.equal(draft.items?.length, 2);
  assert.equal(draft.items?.[0].amountCents, 4_500);
  assert.equal(draft.metadata?.source, 'seller-billing');
});

test('JPY marginal book tiers use whole yen and refuse an incomplete tier table', () => {
  // 4 books JPY: first 1 × 3,000 = 3,000; next 2 × 2,500 = 5,000; remaining 1 × 2,000 = 2,000; total 10,000 yen. No tax.
  const plan = { currency: 'JPY', bookTiers: [{ upTo: 1, perBookMinor: 3_000 }, { upTo: 3, perBookMinor: 2_500 }, { upTo: null, perBookMinor: 2_000 }] };
  const four = [
    { id: 'a', members: ['u1'] }, { id: 'b', members: ['u1'] }, { id: 'c', members: ['u1'] }, { id: 'd', members: ['u1'] },
  ];
  const charges = computeSellerCharges(four, plan);
  assert.equal(charges.subtotalMinor, 3_000 + 2 * 2_500 + 2_000);
  assert.deepEqual(charges.lines.map(l => [l.quantity, l.rateMinor, l.amountMinor]), [[1, 3_000, 3_000], [2, 2_500, 5_000], [1, 2_000, 2_000]], 'each tier is exact quantity × whole-yen rate');
  const draft = buildSellerInvoiceDraft({ workspaces: four, plan, customerId: 'c', date: '2026-12-31', dueDate: '2026-12-31' });
  assert.equal(draft.currency, 'JPY');
  assert.equal(draft.amountCents, 10_000);
  assert.equal(draft.taxAmountCents, undefined, 'no tax percent supplied means no tax line');
  assert.ok(draft.items?.every(i => i.amountCents === Math.round(i.quantity * i.rateCents)), 'every invoice line is internally consistent');

  assert.throws(() => computeSellerCharges(four, { currency: 'JPY', bookTiers: [{ upTo: 1, perBookMinor: 100 }] }), /does not cover/);
});

test('fractional yen tiers stay exact and tax percent below 1 is an explicit percent, not a fraction', () => {
  const three = [{ id: 'a', members: ['u1'] }, { id: 'b', members: ['u1'] }, { id: 'c', members: ['u1'] }];
  const tiered = computeSellerCharges(three, { currency: 'JPY', bookTiers: [{ upTo: 1, perBookMinor: 100 }, { upTo: null, perBookMinor: 99 }] });
  assert.equal(tiered.subtotalMinor, 298);
  assert.deepEqual(tiered.lines.map(l => [l.quantity, l.rateMinor, l.amountMinor]), [[1, 100, 100], [2, 99, 198]]);
  // 10,000 yen + 0.5% tax = 50 yen (percentRateCode keeps 0.5 as 0.5%, not 50%).
  const taxed = buildSellerInvoiceDraft({
    workspaces: [{ id: 'a', members: ['u1'] }, { id: 'b', members: ['u1'] }],
    plan: { currency: 'JPY', perBookMinor: 5_000, taxPercent: 0.5 },
    customerId: 'c', date: '2026-12-31', dueDate: '2026-12-31',
  });
  assert.equal(taxed.lineSumCents, 10_000);
  assert.equal(taxed.taxAmountCents, 50);
  assert.equal(taxed.amountCents, 10_050);
  assert.equal(taxed.taxRate, 0.005, 'the invoice form stores 1% or less as its fraction so it reopens at 0.5%');
});

test('no invented rates, no currency conversion, and nothing to invoice fails closed', () => {
  assert.throws(() => computeSellerCharges(books, { currency: 'KWD' }), /owner decision/);
  assert.throws(() => buildSellerInvoiceDraft({
    workspaces: books, plan: { currency: 'JPY', perBookMinor: 1_000 }, currency: 'USD',
    customerId: 'c', date: '2026-12-31', dueDate: '2027-01-15',
  }), /does not match/);
  assert.throws(() => buildSellerInvoiceDraft({
    workspaces: [{ id: 'x', kind: 'path_b_entity' }], plan: { currency: 'USD', perBookMinor: 1_000 }, customerId: 'c', date: '2026-12-31', dueDate: '2027-01-15',
  }), /nothing to invoice/);
});
