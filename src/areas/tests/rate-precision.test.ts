import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatRate, keepRate } from '../lib/rateFormat';

test('rates keep their precision: small currencies are not rounded to 4 decimals', () => {
  assert.equal(keepRate(0.0000634521), 0.0000634521, '1 IDR in USD (was 0.0001, about 60% off)');
  assert.equal(keepRate(0.006667812345), 0.006667812345, '1 JPY in USD (was 0.0067)');
  assert.equal(keepRate(3.073), 3.073);
  assert.equal(keepRate(1 / 3), 0.3333333333, '10 significant digits');
});

test('rates display with 6 significant digits, never 0.0000', () => {
  assert.equal(formatRate(0.0000634521), '0.0000634521');
  assert.equal(formatRate(0.000063452), '0.000063452');
  assert.equal(formatRate(3.073), '3.073');
  assert.equal(formatRate(1.23456789), '1.23457');
  assert.equal(formatRate(15840.5), '15840.5');
});
