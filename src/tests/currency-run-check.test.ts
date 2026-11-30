/**
 * The yen/KWD run's gate (scripts/currency-run-check.ts): a new failure blocks, a listed failure that
 * now passes must come off the list, and the list only shrinks.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseReport, check, update, LIST, type KnownFailure } from '../../scripts/currency-run-check';

const line = (file: string, testName: string, status: string) => JSON.stringify({ file, test: testName, status });
const report = [
  line('src/tests/a.test.tsx', 'screen > shows $5.00', 'fail'),
  line('src/tests/a.test.tsx', 'screen > saves', 'pass'),
  line('src/tests/b.test.ts', 'totals', 'fail'),
  line('src/tests/b.test.ts', 'later', 'cancelled'),
  line('src/tests/c.test.ts', 'fixed now', 'pass'),
  line('src/tests/c.test.ts', 'not yet', 'skip'),
  'not json: ignored',
].join('\n');
const known: KnownFailure[] = [
  { currency: 'JPY', file: 'src/tests/a.test.tsx', test: 'screen > shows $5.00', category: 'test:expects-usd-text' },
  { currency: 'JPY', file: 'src/tests/c.test.ts', test: 'fixed now', category: 'bug' },
  { currency: 'JPY', file: 'src/tests/d.test.ts', test: 'in another shard', category: 'bug' },
  { currency: 'KWD', file: 'src/tests/b.test.ts', test: 'totals', category: 'bug' },
];

test('reads the reporter\'s lines', () => {
  const results = parseReport(report);
  assert.equal(results.length, 6);
  assert.deepEqual(results.map(r => r.status), ['fail', 'pass', 'fail', 'cancelled', 'pass', 'skip']);
});

test('a failure not on the list is new; a listed one that passes must come off; other shards and other currencies are ignored', () => {
  const { failures, unexpected, nowPassing } = check(parseReport(report), known, 'JPY');
  assert.equal(failures.length, 2);
  assert.deepEqual(unexpected.map(r => r.test), ['totals']); // listed for KWD only
  assert.deepEqual(nowPassing.map(r => r.test), ['fixed now']);
  assert.deepEqual(check(parseReport(report), known, 'KWD').unexpected.map(r => r.test), ['screen > shows $5.00']);
  // the normal USD run has no list: every failure counts
  assert.equal(check(parseReport(report), known, 'USD').unexpected.length, 2);
});

test('--update drops what ran and passed, keeps what did not run, and adds new failures only when asked', () => {
  const next = update(parseReport(report), known, 'JPY', false);
  assert.deepEqual(next.filter(k => k.currency === 'JPY').map(k => k.test), ['screen > shows $5.00', 'in another shard']);
  assert.equal(next.filter(k => k.currency === 'KWD').length, 1);
  const withNew = update(parseReport(report), known, 'JPY', true);
  assert.ok(withNew.some(k => k.currency === 'JPY' && k.test === 'totals' && k.category === 'triage'));
});

test('the committed list is well formed: yen or KWD only, each test once, a category for each', () => {
  const list = JSON.parse(fs.readFileSync(LIST, 'utf8')) as KnownFailure[];
  const keys = list.map(k => `${k.currency}|${k.file}|${k.test}`);
  assert.equal(new Set(keys).size, keys.length, 'a test is listed twice');
  for (const k of list) {
    assert.ok(k.currency === 'JPY' || k.currency === 'KWD', `${k.currency}: only the yen and KWD runs have known failures`);
    assert.ok(k.file && k.test && k.category, `incomplete entry: ${JSON.stringify(k)}`);
  }
});
