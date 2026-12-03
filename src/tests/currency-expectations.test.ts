import test from 'node:test';
import assert from 'node:assert/strict';
import { expectedMoney, inputMoney, moneyMatcher, moneyPattern } from './helpers/currencyExpectations';
import { TEST_CURRENCY } from './helpers/testCurrency';

const examples = {
  USD: { text: '$123.45', negative: '-$123.45', input: '123.45' },
  JPY: { text: '¥12,345', negative: '-¥12,345', input: '12345' },
  KWD: { text: 'KWD\u00a012.345', negative: '-KWD\u00a012.345', input: '12.345' },
};

test('currency test expectations preserve exact integer minor-unit fixtures and precision', () => {
  const example = examples[TEST_CURRENCY as keyof typeof examples];
  assert.ok(example, 'the currency matrix has independently worked expectations');
  assert.equal(expectedMoney(12345), example.text);
  assert.equal(expectedMoney(-12345), example.negative);
  assert.equal(inputMoney(12345), example.input);
  assert.match(example.text, new RegExp(moneyPattern(12345)));
  assert.match(example.text.replace(/\s+/g, ' '), moneyMatcher(example.text));
  assert.doesNotMatch(`${example.text}0`, moneyMatcher(example.text), 'matchers never permit wrong precision');
  assert.doesNotMatch(example.negative, moneyMatcher(example.text), 'matchers preserve the sign');
});
