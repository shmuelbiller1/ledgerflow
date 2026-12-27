/**
 * OPEN-608 / AF-002: by-label cent rounding on the extensions named in the box that had no test yet —
 * a payment with an advance or withholding, a payment with a realised exchange difference, and a refund of a
 * credit in another currency. Figures that are written out are worked by hand in the comments.
 * Each expected total is checked as an entry, per label, and per account.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linesOfParts, payeeLabels } from '../server/services/paymentOffsetLines';
import { baseOf, takeParts, withBase, type OpenPart } from '../lib/openParts';

interface L { accountId: string; amountCents: number; dimensions?: Record<string, string>; description?: string; [k: string]: unknown }
const N = { branch: 'North' }, S = { branch: 'South' }, E = { branch: 'East' };
const labelOf = (l: { dimensions?: Record<string, string> }) =>
  l.dimensions && Object.keys(l.dimensions).length ? JSON.stringify(Object.entries(l.dimensions).sort(([a], [b]) => a.localeCompare(b))) : '';
const sumBy = <T extends { amountCents: number; dimensions?: Record<string, string> }>(lines: T[], key: (l: T) => string) => {
  const out = new Map<string, number>();
  for (const l of lines) out.set(key(l), (out.get(key(l)) || 0) + l.amountCents);
  return out;
};
const byLabel = (lines: L[]) => sumBy(lines, labelOf);
const byAccount = (lines: L[]) => sumBy(lines, l => l.accountId);
const entrySum = (lines: Array<{ amountCents: number }>) => lines.reduce((s, l) => s + l.amountCents, 0);
const assertPerLabelZero = (lines: L[], message: string) => {
  for (const [label, cents] of byLabel(lines)) assert.equal(cents, 0, `${message}: label ${label || '(none)'} = ${cents}`);
};

test('AF-002 payment with an advance: labels balance, the advance stays unlabelled, every account keeps its total', () => {
  // Applied 10,000 in all: North 7,000, South 3,000. The customer paid 12,000: 2,000 is an advance.
  // cash +12,000; A/R -7,000/-3,000 (its own labels); customer deposits -2,000 (no label).
  const weights = [{ cents: 7_000, dimensions: N }, { cents: 3_000, dimensions: S }];
  const offset = linesOfParts(weights.map(w => ({ ...w, base: w.cents })), -1, () => 'ar') as unknown as L[];
  const advance: L = { accountId: 'deposits', amountCents: -2_000 };
  const lines = payeeLabels(weights, 12_000, [
    { accountId: 'cash', amountCents: 12_000 },
    ...offset,
    advance,
  ], [...offset, advance]) as unknown as L[];
  assert.equal(entrySum(lines), 0, 'the entry balances');
  assertPerLabelZero(lines, 'payment with advance');
  assert.deepEqual(byAccount(lines), new Map([['cash', 12_000], ['ar', -10_000], ['deposits', -2_000]]));
  const advanceLine = lines.find(l => l.accountId === 'deposits')!;
  assert.equal(labelOf(advanceLine), '', 'the advance belongs to no document yet, so it carries no label');
});

test('AF-002 vendor payment with tax withheld at source and three labels: every label and every account still balances', () => {
  // Bills 10,000 in all (North 3,333, South 3,333, East 3,334); paid 10,000, 200 withheld, cash out 9,800.
  // A/P +3,333/+3,333/+3,334 (its own labels); cash -9,800; withholding liability -200.
  const weights = [{ cents: 3_333, dimensions: N }, { cents: 3_333, dimensions: S }, { cents: 3_334, dimensions: E }];
  const offset = linesOfParts(weights.map(w => ({ ...w, base: w.cents })), 1, () => 'ap') as unknown as L[];
  const lines = payeeLabels(weights, 10_000, [
    { accountId: 'withholding', amountCents: -200 },
    ...offset,
    { accountId: 'cash', amountCents: -9_800 },
  ], offset) as unknown as L[];
  assert.equal(entrySum(lines), 0);
  assertPerLabelZero(lines, 'vendor payment with withholding');
  assert.deepEqual(byAccount(lines), new Map([['withholding', -200], ['ap', 10_000], ['cash', -9_800]]));
});

test('AF-002 receipt with a realised exchange difference: the FX line is spread over the paid documents\' labels', () => {
  // Applied 10,000: North 7,000, South 3,000. Customer paid 10,003 home cents; the extra 3 is a gain.
  // cash +10,003; A/R -7,000/-3,000; FX gain -3. Every label then adds to zero.
  const weights = [{ cents: 7_000, dimensions: N }, { cents: 3_000, dimensions: S }];
  const offset = linesOfParts(weights.map(w => ({ ...w, base: w.cents })), -1, () => 'ar') as unknown as L[];
  const lines = payeeLabels(weights, 10_003, [
    { accountId: 'cash', amountCents: 10_003 },
    ...offset,
    { accountId: 'fx', amountCents: -3 },
  ], offset) as unknown as L[];
  assert.equal(entrySum(lines), 0);
  assertPerLabelZero(lines, 'receipt with FX gain');
  assert.deepEqual(byAccount(lines), new Map([['cash', 10_003], ['ar', -10_000], ['fx', -3]]));
  // the gain is split in the documents' proportions: 7,000/3,000 of -3 -> North -2, South -1 (largest remainder)
  assert.deepEqual(byLabel(lines.filter(l => l.accountId === 'fx')), new Map([[JSON.stringify([['branch', 'North']]), -2], [JSON.stringify([['branch', 'South']]), -1]]));
});

test('AF-002 refund of a credit in another currency: one cent of rounding difference is carried by the labels, not left open', () => {
  // A credit of 2 units (1 North, 1 South), at a rate that made each unit hold 1 home cent: the books hold 2.
  // The bank pays 1 home cent for the 2 units; the 1 cent difference is a rounding loss.
  // control +1 North, +1 South; cash -1; FX -1. North: +1 -1 = 0; South: +1 -1 = 0.
  const open: OpenPart[] = [{ cents: 1, base: 1, dimensions: N }, { cents: 1, base: 1, dimensions: S }];
  const cashCents = 1;
  const taken = takeParts(open, 2, cashCents).taken;
  assert.deepEqual(taken.map(p => p.base), [1, 1]);
  const fxAccount = baseOf(taken) !== cashCents;
  assert.equal(fxAccount, true, 'there is a rounding difference to carry');
  const parts = fxAccount || baseOf(taken) === cashCents ? taken : withBase(taken, cashCents);
  const refundCents = baseOf(parts);
  const out = 1; // customer credit: the customer is paid back
  const settled = linesOfParts(parts, out, () => 'ar').map(l => ({ ...l, description: 'refund' })) as unknown as L[];
  const paid: L = { accountId: 'cash', amountCents: -out * cashCents, description: 'refund' };
  const fxLine: L = { accountId: 'fx', amountCents: out * (cashCents - refundCents), description: 'Currency rounding difference: refund' };
  assert.equal(fxLine.amountCents, -1);
  const lines = payeeLabels(parts, 0, [
    ...settled,
    paid,
    ...(fxAccount ? [fxLine] : []),
  ], settled) as unknown as L[];
  assert.equal(entrySum(lines), 0);
  assertPerLabelZero(lines, 'credit refund with FX rounding');
  assert.deepEqual(byAccount(lines), new Map([['ar', 2], ['cash', -1], ['fx', -1]]));
  const slice = (branch: string) => lines.filter(l => labelOf(l) === JSON.stringify([['branch', branch]])).map(l => [l.accountId, l.amountCents]);
  assert.deepEqual(slice('North'), [['ar', 1], ['cash', -1]]);
  assert.deepEqual(slice('South'), [['ar', 1], ['fx', -1]]);
});

test('AF-002 property: 500 random receipts (advance, FX difference, 2-4 labels) balance per label and per account', () => {
  for (let seed = 1; seed <= 500; seed++) {
    const n = 2 + (seed % 3);
    const ws = Array.from({ length: n }, (_, i) => ((seed * (i + 11)) % 9000) + 1);
    const applied = ws.reduce((a, b) => a + b, 0);
    const advanceCents = seed % 3 === 0 ? (seed * 17) % 500 + 1 : 0;
    const fxGain = seed % 2 === 0 ? (seed * 13) % 97 - 48 : 0;
    const payment = applied + advanceCents;
    const weights = ws.map((cents, i) => ({ cents, dimensions: { branch: `L${i}` } }));
    const offset = linesOfParts(weights.map(w => ({ ...w, base: w.cents })), -1, () => 'ar') as unknown as L[];
    const advance: L = { accountId: 'deposits', amountCents: -advanceCents, ...(advanceCents ? {} : { }) };
    const lines = payeeLabels(weights, payment, [
      { accountId: 'cash', amountCents: payment + fxGain },
      ...offset,
      ...(advanceCents ? [advance] : []),
      ...(fxGain ? [{ accountId: 'fx', amountCents: -fxGain }] : []),
    ], [...offset, ...(advanceCents ? [advance] : [])]) as unknown as L[];
    assert.equal(entrySum(lines), 0, `entry seed ${seed}`);
    assertPerLabelZero(lines, `seed ${seed}`);
    const accounts = byAccount(lines);
    assert.equal(accounts.get('cash'), payment + fxGain, `cash seed ${seed}`);
    assert.equal(accounts.get('ar'), -applied, `ar seed ${seed}`);
    if (fxGain) assert.equal(accounts.get('fx'), -fxGain, `fx seed ${seed}`);
    if (advanceCents) {
      assert.equal(accounts.get('deposits'), -advanceCents, `deposits seed ${seed}`);
      assert.equal(labelOf(lines.find(l => l.accountId === 'deposits')!), '', `advance label seed ${seed}`);
    }
  }
});

test('AF-002 workflow: a labelled invoice paid with a partial credit leaves each label balanced on both entries', () => {
  // Invoice: two labels of 5,000 each, total 10,000; credit note of 3,001 (North 1,501, South 1,500) issued by
  // reversal of the invoice's own posted lines? Here the credit is applied as the paymentOffsetLines do: the
  // settled part keeps its own labels, the rest of the payment is spread over the open parts.
  const weights = [{ cents: 1_501, dimensions: N }, { cents: 1_500, dimensions: S }];
  const offset = linesOfParts(weights.map(w => ({ ...w, base: w.cents })), -1, () => 'ar') as unknown as L[];
  const lines = payeeLabels(weights, 3_001, [
    { accountId: 'credit-clearing', amountCents: 3_001 },
    ...offset,
  ], offset) as unknown as L[];
  assert.equal(entrySum(lines), 0);
  assertPerLabelZero(lines, 'partial credit');
  assert.deepEqual(byAccount(lines), new Map([['credit-clearing', 3_001], ['ar', -3_001]]));
  // 1 cent cash: largest label (North 1,501) gets the odd cent; the totals still balance with no label off
  const odd = payeeLabels(weights, 3_001, [{ accountId: 'cash', amountCents: 3_001 }, ...offset], offset) as unknown as L[];
  assertPerLabelZero(odd, 'odd-cent credit');
  assert.deepEqual(byAccount(odd), new Map([['cash', 3_001], ['ar', -3_001]]));
});
