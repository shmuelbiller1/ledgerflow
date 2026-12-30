/**
 * #2086 TB-2: the realised exchange gain/loss line on a payment belongs to the money applied to documents,
 * never to the part that stayed unapplied. Each figure below is worked by hand in two currencies.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { payeeLabels } from '../server/services/paymentOffsetLines';

interface L { accountId: string; amountCents: number; dimensions?: Record<string, string> }

const labelOf = (l: { dimensions?: Record<string, string> }) =>
  l.dimensions && Object.keys(l.dimensions).length ? Object.keys(l.dimensions).sort().map(k => `${k}=${l.dimensions![k]}`).join(',') : '';
const byLabel = (lines: L[]) => {
  const out = new Map<string, number>();
  for (const l of lines) out.set(labelOf(l), (out.get(labelOf(l)) || 0) + l.amountCents);
  return out;
};
const byAccount = (lines: L[]) => {
  const out = new Map<string, number>();
  for (const l of lines) out.set(l.accountId, (out.get(l.accountId) || 0) + l.amountCents);
  return out;
};
const entrySum = (lines: Array<{ amountCents: number }>) => lines.reduce((s, l) => s + l.amountCents, 0);

test('TB-2 USD books, EUR invoice 400.00 at 1.10 paid 450.00 at 1.12: the 8.00 gain stays on Project A and not on the 50.00 unapplied', () => {
  // Invoice EUR 400.00 at 1.10 = USD 440.00 (base 44,000 cents), all Project A.
  // Payment EUR 450.00 at 1.12 = USD 504.00 (cash 50,400).
  // Applied EUR 400.00 = USD 448.00 (44,800), unapplied EUR 50.00 = USD 56.00 (5,600).
  // Exchange gain = 50,400 - 44,000 - 5,600 = 800 cents (USD 8.00), a credit (negative line).
  const weights = [{ cents: 40_000, dimensions: { project: 'A' } }];
  const offsetF: L = { accountId: 'ar', amountCents: -44_000, dimensions: { project: 'A' } };
  const offsetE: L = { accountId: 'ar', amountCents: -5_600 };
  const fx: L = { accountId: 'fx', amountCents: -800 };
  const lines = payeeLabels(weights, 45_000, [
    { accountId: 'cash', amountCents: 50_400 },
    offsetF,
    offsetE,
    fx,
  ], [offsetF, offsetE], 'fx');

  assert.equal(entrySum(lines), 0, 'entry balances');
  assert.deepEqual(byLabel(lines), new Map([['project=A', 0], ['', 0]]), 'each label balances');
  assert.deepEqual(byAccount(lines), new Map([['cash', 50_400], ['ar', -49_600], ['fx', -800]]));
  const fxLines = lines.filter(l => l.accountId === 'fx');
  assert.equal(fxLines.length, 1, 'one FX line');
  assert.equal(labelOf(fxLines[0]), 'project=A', 'all of the gain is Project A');
  assert.equal(fxLines[0].amountCents, -800, 'all 8.00 stays on Project A');
  const unlabelled = lines.filter(l => labelOf(l) === '');
  assert.deepEqual(byAccount(unlabelled), new Map([['cash', 5_600], ['ar', -5_600]]), 'unapplied cash has no FX line');
});

test('TB-2 USD books, KWD invoice 100.000 at 3.25 paid 120.000 at 3.30: the 5.00 gain stays on Project B and not on the 20.000 unapplied', () => {
  // Invoice KWD 100.000 (100,000 fils) at 3.25 USD/KWD = USD 325.00 (base 32,500 cents), all Project B.
  // Payment KWD 120.000 (120,000 fils) at 3.30 = USD 396.00 (cash 39,600).
  // Applied KWD 100.000 = USD 330.00 (33,000); unapplied KWD 20.000 = USD 66.00 (6,600).
  // Exchange gain = 39,600 - 32,500 - 6,600 = 500 cents (USD 5.00), a credit.
  const weights = [{ cents: 100_000, dimensions: { project: 'B' } }];
  const offsetF: L = { accountId: 'ar', amountCents: -32_500, dimensions: { project: 'B' } };
  const offsetE: L = { accountId: 'ar', amountCents: -6_600 };
  const fx: L = { accountId: 'fx', amountCents: -500 };
  const lines = payeeLabels(weights, 120_000, [
    { accountId: 'cash', amountCents: 39_600 },
    offsetF,
    offsetE,
    fx,
  ], [offsetF, offsetE], 'fx');

  assert.equal(entrySum(lines), 0, 'entry balances');
  assert.deepEqual(byLabel(lines), new Map([['project=B', 0], ['', 0]]), 'each label balances');
  assert.deepEqual(byAccount(lines), new Map([['cash', 39_600], ['ar', -39_100], ['fx', -500]]));
  const fxLines = lines.filter(l => l.accountId === 'fx');
  assert.equal(fxLines.length, 1, 'one FX line');
  assert.equal(labelOf(fxLines[0]), 'project=B', 'all of the gain is Project B');
  assert.equal(fxLines[0].amountCents, -500, 'all 5.00 stays on Project B');
  const unlabelled = lines.filter(l => labelOf(l) === '');
  assert.deepEqual(byAccount(unlabelled), new Map([['cash', 6_600], ['ar', -6_600]]), 'unapplied cash has no FX line');
});

test('TB-2 JPY books, USD invoice 10.00 at 150 paid 12.00 at 152: the 20 yen gain stays on Project C and not on the unapplied 2.00', () => {
  // Books in JPY (no minor unit). Invoice USD 10.00 (1,000 cents) at 150 JPY/USD = 1,500 yen (base 1,500), Project C.
  // Payment USD 12.00 (1,200 cents) at 152 = 1,824 yen (cash 1,824).
  // Applied USD 10.00 = 1,500 yen; unapplied USD 2.00 at 152 = 304 yen.
  // Exchange gain = 1,824 - 1,500 - 304 = 20 yen, a credit.
  const weights = [{ cents: 1_000, dimensions: { project: 'C' } }];
  const offsetF: L = { accountId: 'ar', amountCents: -1_500, dimensions: { project: 'C' } };
  const offsetE: L = { accountId: 'ar', amountCents: -304 };
  const fx: L = { accountId: 'fx', amountCents: -20 };
  const lines = payeeLabels(weights, 1_200, [
    { accountId: 'cash', amountCents: 1_824 },
    offsetF,
    offsetE,
    fx,
  ], [offsetF, offsetE], 'fx');

  assert.equal(entrySum(lines), 0, 'entry balances');
  assert.deepEqual(byLabel(lines), new Map([['project=C', 0], ['', 0]]), 'each label balances');
  assert.deepEqual(byAccount(lines), new Map([['cash', 1_824], ['ar', -1_804], ['fx', -20]]));
  const fxLines = lines.filter(l => l.accountId === 'fx');
  assert.equal(fxLines.length, 1, 'one FX line');
  assert.equal(labelOf(fxLines[0]), 'project=C', 'all of the gain is Project C');
  assert.equal(fxLines[0].amountCents, -20, 'all 20 yen stays on Project C');
  const unlabelled = lines.filter(l => labelOf(l) === '');
  assert.deepEqual(byAccount(unlabelled), new Map([['cash', 304], ['ar', -304]]), 'unapplied cash has no FX line');
});
