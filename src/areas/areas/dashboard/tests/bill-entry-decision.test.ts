/** The bill window says beforehand what the server decides: the amount owed with its tax, against the server's own limit. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { billDecision, billToSave, copyBillLine } from '../areas/purchases/domain/billEntry';
import { planLineTaxes } from '../areas/tax/domain/lineTax';
import { serverBillApproval } from '../server/services/billApprovalGuard';
import type { Bill } from '../types';

const limit = { billThresholdCents: 100_000 };
const ask = (amountCents: number, more: Partial<Parameters<typeof billDecision>[0]> = {}) =>
  billDecision({ asked: 'approved', bill: { currency: 'USD', amountCents }, home: 'USD', invoiceApproval: limit, lockedToPending: false, ...more });

test('over the limit is held first; at the limit it is free, as the server has it', () => {
  assert.deepEqual(ask(100_000), { status: 'approved', notTheirs: false, overLimit: false, deciding: false });
  assert.deepEqual(ask(100_001), { status: 'pending', notTheirs: false, overLimit: true, deciding: false });
  assert.equal(ask(500_000, { asked: 'draft' }).status, 'draft');
});

test('another currency is measured in the books’ own, by its own smallest unit', () => {
  // 1,200 dinars of three decimals at 3.25 are 3,900.00 dollars; 90,000 yen at 0.0067 are 603.00
  assert.equal(ask(1_200_000, { bill: { currency: 'KWD', exchangeRate: 3.25, amountCents: 1_200_000 } }).overLimit, true);
  assert.equal(ask(90_000, { bill: { currency: 'JPY', exchangeRate: 0.0067, amountCents: 90_000 } }).overLimit, false);
});

test('a held bill is decided once; raised, the limit counts again', () => {
  const saved: Partial<Bill> = { status: 'pending', currency: 'USD', amountCents: 250_000 };
  assert.deepEqual(ask(250_000, { saved }), { status: 'approved', notTheirs: false, overLimit: false, deciding: true });
  assert.equal(ask(250_001, { saved }).status, 'pending');
  assert.equal(ask(0, { saved }).deciding, false);
});

test('somebody who may not decide a held bill can correct or withdraw it, not release it', () => {
  const saved: Partial<Bill> = { status: 'pending', currency: 'USD', amountCents: 250_000 };
  for (const asked of ['unpaid', 'approved'] as const) assert.deepEqual([ask(250_000, { saved, asked, lockedToPending: true }).status, ask(250_000, { saved, asked, lockedToPending: true }).notTheirs], ['pending', true]);
  assert.equal(ask(250_000, { saved, asked: 'draft', lockedToPending: true }).status, 'draft');
});

test('a claim that was approved and goes up waits again, unless the owner turned that off', () => {
  const saved: Partial<Bill> = { status: 'approved', currency: 'USD', amountCents: 5_000, metadata: { expenseClaim: { state: 'approved' } } };
  assert.equal(ask(6_000, { saved }).overLimit, true);
  assert.equal(ask(6_000, { saved, invoiceApproval: { ...limit, raisedClaimsWait: false } }).overLimit, false);
});

test('an approved bill or claim saved again without going up stays approved', () => {
  for (const saved of [{ status: 'approved', currency: 'USD', amountCents: 5_000, metadata: { expenseClaim: { state: 'approved' } } }, { status: 'unpaid', currency: 'USD', amountCents: 250_000 }] as Partial<Bill>[]) {
    assert.equal(ask(saved.amountCents!, { saved }).status, 'approved');
    assert.equal(ask(saved.amountCents! - 1, { saved }).status, 'approved');
  }
});

test('the window and the server hold the same bills, whatever was saved before', () => {
  const claim = { metadata: { expenseClaim: { state: 'approved' } } };
  let held = 0;
  for (const raisedClaimsWait of [true, false]) {
    const invoiceApproval = { ...limit, raisedClaimsWait };
    // two people may approve, so the server never lets one approve what they entered
    const workspace = { uid: 'o', members: ['o', 'a'], roles: { a: 'accountant' }, currency: 'USD', invoiceApproval };
    for (const status of [undefined, 'draft', 'rejected', 'approved', 'unpaid', 'overdue'] as const) for (const before of [5_000, 100_000, 250_000]) for (const more of [{}, claim]) for (const now of [4_000, 5_000, 6_000, 100_000, 100_001, 250_000, 250_001]) {
      const saved = status && { status, currency: 'USD', amountCents: before, ...more } as Partial<Bill>;
      const server = serverBillApproval(saved, { currency: 'USD', amountCents: now, status: 'approved' }, workspace, 'o', '2026-03-02T00:00:00.000Z').status === 'pending';
      const screen = ask(now, { saved, invoiceApproval }).overLimit;
      assert.equal(screen, server, JSON.stringify({ status, before, now, more, raisedClaimsWait }));
      held += Number(server);
    }
  }
  assert.ok(held > 50);
});

test('a line copied to a new bill leaves the order line behind', () => {
  const line = { amountCents: 500, accountId: 'a', description: 'Paper', itemId: 'i', quantity: 2, orderLine: 1, orderQuantity: 2 } as NonNullable<Bill['splits']>[number];
  assert.equal(copyBillLine(line).orderLine, 1);
  assert.equal('orderLine' in copyBillLine(line, false), false);
  assert.equal(copyBillLine(line, false).quantity, 2);
  const stale = copyBillLine({ amountCents: 12000, accountId: 'a', taxRate: 0.2, taxCodeId: 'vat20', taxAmountCents: 2000 } as never);
  assert.equal('taxAmountCents' in stale, false, 'calculated line tax cents are not copied as a manual override');
});

test('a mixed bill keeps its header tax code so lines that use bill tax keep it when reopened', () => {
  const vat = { id: 'vat20', name: 'VAT 20%', treatment: 'standard' as const, components: [{ name: 'VAT', rate: 20 }] };
  const lines = [
    { id: 'l1', accountId: 'a', amountCents: 12000 },
    { id: 'l2', accountId: 'b', amountCents: 5000, taxTreatment: 'out_of_scope' as const },
  ];
  const plan = planLineTaxes(lines, { pricesIncludeTax: true, codes: [vat], defaultCode: vat });
  assert.ok(plan);
  assert.equal(plan.taxCodeId, undefined, 'two different line treatments have no single line code');
  const saved = billToSave({
    bill: {}, lines, decision: { status: 'pending', notTheirs: false, overLimit: false, deciding: false },
    currency: 'USD', home: 'USD', totals: plan as never, taxCode: vat as never,
    lineTax: { taxCodeId: plan.taxCodeId, treatment: plan.treatment }, pricesIncludeTax: true,
    customFields: {}, memo: '', labels: [],
  });
  assert.equal(saved.taxCodeId, 'vat20', 'the header code stays on the saved bill');
  const reopened = planLineTaxes(saved.splits as never, { pricesIncludeTax: true, codes: [vat], defaultCode: vat });
  assert.equal(reopened?.taxCents, 2000, 'the line using bill tax keeps its tax after reopening');
});
