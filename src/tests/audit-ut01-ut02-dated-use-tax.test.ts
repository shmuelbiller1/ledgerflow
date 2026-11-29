/**
 * Audit #1002, UT-01 / UT-02: use tax reads the product treatment and the state rate in force on the
 * bill's date; a date with no verified row is unknown and stays out of the estimate.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewUseTax } from '../lib/tax/usUseTax';
import { stateSalesTaxRate } from '../lib/tax/usStateSalesTax';
import { productTreatment } from '../lib/tax/usProductTaxability';

const review = (state: string, date: string, category: string) => reviewUseTax({
  state, from: date, to: date, homeCurrency: 'USD',
  items: [{ id: 'x', productTaxCategory: category }] as never,
  bills: [{ id: 'bill', date, status: 'approved', currency: 'USD', amountCents: 100_000, taxAmountCents: 0, splits: [{ itemId: 'x', amountCents: 100_000 }] }] as never,
});

test('UT-01: Illinois groceries on 1 Nov 2025 are at the 1% state rate ($10 on $1,000), exempt from 2026', () => {
  const nov = review('IL', '2025-11-01', 'groceries');
  assert.equal(nov.rows[0].exemptCents, 0);
  assert.equal(nov.totals.estimatedUseTaxCents, 1_000);
  assert.equal(productTreatment('IL', 'groceries', '2025-12-31')?.rate, 0.01);
  assert.equal(productTreatment('IL', 'groceries', '2026-01-01')?.treatment, 'exempt');
  assert.equal(review('IL', '2026-01-02', 'groceries').totals.estimatedUseTaxCents, 0);
});

test('UT-01: a category with no verified row for the date is unknown, not the 2026 answer backdated', () => {
  assert.equal(productTreatment('AL', 'groceries', '2025-06-01'), undefined);
  const out = review('AL', '2025-06-01', 'groceries');
  assert.equal(out.rows[0].unclearCents, 100_000);
  assert.equal(out.totals.estimatedUseTaxCents, 0);
});

test('UT-02: South Dakota is 4.5% through 30 June 2023 and 4.2% from 1 July 2023', () => {
  assert.equal(stateSalesTaxRate('SD', '2023-06-30'), 0.045);
  assert.equal(stateSalesTaxRate('SD', '2023-07-01'), 0.042);
  assert.equal(review('SD', '2023-06-01', 'general').totals.estimatedUseTaxCents, 4_500);
  assert.equal(review('SD', '2023-07-01', 'general').totals.estimatedUseTaxCents, 4_200);
  assert.equal(stateSalesTaxRate('SD', '2016-03-01'), undefined, 'the 2016 change is not dated to the day: unknown');
});

test('UT-02: New Mexico GRT state rate steps 5.125% → 5% (1 Jul 2022) → 4.875% (1 Jul 2023)', () => {
  assert.equal(stateSalesTaxRate('NM', '2022-06-30'), 0.05125);
  assert.equal(stateSalesTaxRate('NM', '2022-07-01'), 0.05);
  assert.equal(stateSalesTaxRate('NM', '2023-07-01'), 0.04875);
});

test('UT-01 (Codex #1062): invoice pricing from the rule packs uses the dated grocery row, not the current one', async () => {
  const { ruleRateTable } = await import('../lib/tax/ruleRateTable');
  const rate = (date: string) => (ruleRateTable()({ country: 'US', state: 'IL' } as never, date, 'groceries') || []).reduce((s, c) => s + c.rate, 0);
  assert.equal(rate('2025-11-01'), 0.01, 'qualifying food at the 1% state rate in 2025');
  assert.equal(rate('2026-03-01'), 0, 'exempt from 2026');
});
