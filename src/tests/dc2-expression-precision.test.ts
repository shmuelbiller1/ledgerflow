import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateAmountExpression } from '../lib/amountExpression';
import { TruthEngine } from '../modules/integrity/TruthEngine';

for (const [currency, expression, minor] of [
  ['USD', '1.005 * 1', 101], ['USD', '-1.005 * 1', -101],
  ['JPY', '1.499 + 0', 1], ['JPY', '-1.5 + 0', -2],
  ['KWD', '0.001 * 1', 1], ['KWD', '0.0005 * 1', 1], ['KWD', '-0.0005 * 1', -1],
  ['CLF', '0.0001 * 1', 1],
] as const) test(`DC2: ${expression} rounds once at ${currency}'s own minor unit`, () => {
  assert.equal(evaluateAmountExpression(expression, currency), minor);
  assert.equal(TruthEngine.parseAmountToCents(expression, currency), minor);
});
test('DC2: full safe integer range is checked after exact currency scaling, never via a float', () => {
  assert.equal(TruthEngine.parseAmountToCents('9007199254740.991 + 0', 'KWD'), Number.MAX_SAFE_INTEGER);
  assert.equal(TruthEngine.parseAmountToCents('-9007199254740.991 + 0', 'KWD'), -Number.MAX_SAFE_INTEGER);
  assert.throws(() => TruthEngine.parseAmountToCents('9007199254740.992 + 0', 'KWD'), /This is not an amount/);
  assert.throws(() => evaluateAmountExpression('9007199254740.992 + 0', 'KWD'), /too large/);
});
test('DC2: existing cents-only evaluator callers retain their contract and limits', () => {
  assert.equal(evaluateAmountExpression('100 / 3 * 2'), 6667);
  assert.equal(evaluateAmountExpression('-1.005 * 1'), -101);
  assert.throws(() => evaluateAmountExpression('1/0', 'KWD'), /cannot be divided by zero/);
  assert.throws(() => evaluateAmountExpression('1+'.repeat(50) + '1', 'JPY'), /too long/);
  assert.throws(() => evaluateAmountExpression('('.repeat(13) + '1' + ')'.repeat(13), 'KWD'), /Too many brackets/);
});

test('DC2: Flo calculate and practice quick-split retain their explicit cents-only API', async () => {
  const { calculate } = await import('../server/services/sandboxTools');
  const { tryEvaluateAmountInput } = await import('../lib/practiceAutomation');
  assert.deepEqual(calculate({ expression: '1.005 * 1' }), { expression: '1.005 * 1', cents: 101, amount: 1.01 });
  assert.deepEqual(tryEvaluateAmountInput('1.005 * 1', 'USD'), { ok: true, cents: 101 });
  assert.deepEqual(calculate({ expression: '0.001 * 1' }), { expression: '0.001 * 1', cents: 0, amount: 0 });
});
