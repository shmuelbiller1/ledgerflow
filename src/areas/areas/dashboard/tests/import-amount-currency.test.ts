import test from 'node:test';
import assert from 'node:assert/strict';
import { parseImportedAmount } from '../lib/importAmount';

test('imported text is converted to each book currency minor unit', () => {
  assert.equal(parseImportedAmount('123', 'JPY'), 123, 'JPY has no fractional minor units');
  assert.equal(parseImportedAmount('123.456', 'KWD'), 123456, 'KWD has three fractional minor units');
  assert.equal(parseImportedAmount('123.45', 'USD'), 12345);
});
