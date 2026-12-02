import { test } from 'node:test';
import assert from 'node:assert/strict';
import { customRateCode, documentTotals } from '../lib/taxCodes';

const austin = [{ name: 'Texas', rate: 6.25 }, { name: 'Austin', rate: 1 }, { name: 'Austin MTA', rate: 1 }];

test('a custom rate with parts keeps the breakdown by jurisdiction (review 29 Nov)', () => {
  const code = customRateCode(8.25, austin)!;
  assert.deepEqual(code.components, austin);
  const totals = documentTotals(100_000, 0, code, false);
  assert.equal(totals.taxCents, 8_250);
  assert.deepEqual(totals.components.map(c => [c.name, c.taxCents]), [['Texas', 6_250], ['Austin', 1_000], ['Austin MTA', 1_000]]);
});

test('parts that do not add up to the rate are ignored: one Tax part, as before', () => {
  assert.deepEqual(customRateCode(8.25, [{ name: 'Texas', rate: 6.25 }])!.components, [{ name: 'Tax', rate: 8.25 }]);
  assert.deepEqual(customRateCode(8.25)!.components, [{ name: 'Tax', rate: 8.25 }]);
  assert.equal(customRateCode(0, austin), null);
});
