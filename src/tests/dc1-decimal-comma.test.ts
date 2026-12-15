import test from 'node:test';
import assert from 'node:assert/strict';
import { TruthEngine } from '../modules/integrity/TruthEngine';
import { parseAmountToCents } from '../lib/moneyFormat';

for (const [currency, scale] of [['EUR', 100], ['USD', 100], ['JPY', 1], ['KWD', 1000]] as const) {
  test(`DC1: dialogs share AF-011 decimal-comma meaning (${currency})`, () => {
    const cases = [
      ['12,50', Math.round(12.5 * scale)], ['0,99', Math.round(.99 * scale)],
      ['1.234,56', Math.round(1234.56 * scale)], ['(12,50)', -Math.round(12.5 * scale)],
      ['12,50 CR', -Math.round(12.5 * scale)], ['12,50 DR', Math.round(12.5 * scale)],
    ] as const;
    for (const [text, minor] of cases) {
      assert.equal(TruthEngine.parseAmountToCents(text, currency), minor, text);
      if (!/\b(?:CR|DR)$/.test(text)) assert.equal(TruthEngine.parseAmountToCents(text, currency), parseAmountToCents(text, { currency }), 'same existing AF-011 normalization');
    }
  });
}
test('DC1: normalize expression literals without changing expression grammar or grouping meaning', () => {
  assert.equal(TruthEngine.parseAmountToCents('12,50 + 0,99', 'EUR'), 1349);
  assert.equal(TruthEngine.parseAmountToCents('(12,50 + 0,99) * 2', 'EUR'), 2698);
  assert.equal(TruthEngine.parseAmountToCents('1.234,56 / 2', 'EUR'), 61728);
  assert.equal(TruthEngine.parseAmountToCents('1,000+250', 'JPY'), 1250);
  assert.equal(TruthEngine.parseAmountToCents('1,234.56', 'USD'), 123456);
  assert.equal(TruthEngine.parseAmountToCents('12.345', 'KWD'), 12345);
  assert.equal(TruthEngine.parseAmountToCents('١٬٢٣٤٫٥٠', 'EUR'), 123450);
  // Existing shared AF-011 contract: a comma with three following digits is grouping.
  assert.equal(TruthEngine.parseAmountToCents('1,234', 'EUR'), 123400);
  for (const bad of ['', null, undefined, 'abc', '1.2.3', '1/0', '1+alert(1)']) assert.throws(() => TruthEngine.parseAmountToCents(bad, 'EUR'));
  assert.equal(TruthEngine.parseAmountToCentsOrZero('1.2.3', 'EUR'), 0);
});
