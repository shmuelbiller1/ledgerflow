import { test } from 'node:test';
import assert from 'node:assert/strict';
import { customRateCode, documentTotals } from '../areas/tax/domain/taxCodes';

const austin = [{ name: 'Texas', rate: 6.25 }, { name: 'Austin', rate: 1 }, { name: 'Austin MTA', rate: 1 }];

test('a custom rate with parts keeps the breakdown by jurisdiction (review 29 Nov)', () => {
  const code = customRateCode(8.25, austin)!;
  assert.deepEqual(code.components, austin);
  const totals = documentTotals(100_000, 0, code, false);
  assert.equal(totals.taxCents, 8_250);
  assert.deepEqual(totals.components.map(c => [c.name, c.taxCents]), [['Texas', 6_250], ['Austin', 1_000], ['Austin MTA', 1_000]]);
});

test('a provider custom rate at or below 1% keeps its parts', () => {
  const one = customRateCode(1, [{ level: 'district' as const, name: 'Local', code: 'D1', ids: ['d1'], rate: 1 }])!;
  assert.equal(one.components[0].rate, 1);
  assert.equal(one.components[0].name, 'Local');
  assert.equal(one.components[0].code, 'D1');
  assert.deepEqual(one.components[0].ids, ['d1']);
  const half = customRateCode(0.5, [{ name: 'Local', rate: 0.5 }])!;
  assert.equal(half.components[0].rate, 0.5);
  assert.equal(half.components[0].name, 'Local');
});

test('parts that do not add up to the rate are ignored: one Tax part, as before', () => {
  assert.deepEqual(customRateCode(8.25, [{ name: 'Texas', rate: 6.25 }])!.components, [{ name: 'Tax', rate: 8.25 }]);
  assert.deepEqual(customRateCode(8.25)!.components, [{ name: 'Tax', rate: 8.25 }]);
  assert.equal(customRateCode(0, austin), null);
});
