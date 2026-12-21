import test from 'node:test';
import assert from 'node:assert/strict';
import { validCr10FixtureSize } from '../../perf/cr10-benchmark-limits';

test('CR10 local fixture bounds require explicit serial opt-in for up to 100k entries', () => {
  assert.equal(validCr10FixtureSize(10000, 50000, 10, false), true);
  assert.equal(validCr10FixtureSize(100, 50001, 1, false), false);
  assert.equal(validCr10FixtureSize(1000, 100000, 1, true), true);
  assert.equal(validCr10FixtureSize(1001, 50001, 1, true), false);
  assert.equal(validCr10FixtureSize(100, 50001, 4, true), false);
  assert.equal(validCr10FixtureSize(100, 100001, 1, true), false);
  for (const invalid of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(validCr10FixtureSize(invalid, 1, 1, true), false);
    assert.equal(validCr10FixtureSize(1, invalid, 1, true), false);
    assert.equal(validCr10FixtureSize(1, 1, invalid, true), false);
  }
});
