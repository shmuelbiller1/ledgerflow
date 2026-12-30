/**
 * Audit #1002, CA-01: a province whose sales-tax history is missing for a date answers unknown — never
 * the 5% GST alone — and New Brunswick / Newfoundland and Labrador carry their 13% HST era.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { canadaCombinedRate, canadaSalesTaxRateTable, canadaVatComponents } from '../areas/tax/domain/tax/caSalesTax';

const table = canadaSalesTaxRateTable();
const at = (province: string, date: string) => table({ country: 'CA', state: province } as never, date);

test('CA-01: a $1,000 New Brunswick supply on 1 June 2015 is 13% HST ($130), not 5% GST', () => {
  assert.deepEqual(at('NB', '2015-06-01')?.map(c => [c.name, c.rate]), [['HST New Brunswick', 0.13]]);
  assert.equal(Math.round(100_000 * canadaCombinedRate('NB', '2015-06-01')!), 13_000);
  assert.equal(canadaCombinedRate('NB', '2016-06-30'), 0.13);
  assert.equal(canadaCombinedRate('NB', '2016-07-01'), 0.15);
  assert.equal(canadaCombinedRate('NL', '2014-01-01'), 0.13);
  assert.equal(canadaCombinedRate('NL', '2016-07-01'), 0.15);
});

test('CA-01: before a province\'s recorded provincial history, the answer is unknown, not GST only', () => {
  for (const [province, date] of [['NB', '2012-01-01'], ['ON', '2009-06-01'], ['BC', '2012-01-01'], ['QC', '2012-06-01'], ['MB', '2021-06-01'], ['PE', '2013-03-31']]) {
    assert.equal(at(province, date), undefined, `${province} ${date}`);
    assert.deepEqual(canadaVatComponents(province, date), [], `${province} ${date}`);
    assert.equal(canadaCombinedRate(province, date), undefined, `${province} ${date}`);
  }
  // a GST-only territory is known wherever the GST row is
  assert.deepEqual(at('AB', '2012-01-01')?.map(c => c.rate), [0.05]);
});
