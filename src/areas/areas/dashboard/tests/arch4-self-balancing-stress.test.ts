/**
 * ARCH-4: self-balancing labels under stress. With several self-balancing labels at once and foreign-currency
 * lines, the added Due To / Due From lines must make every value of every label net to zero, in the entry's
 * currency and in the home currency, without changing either total of the entry.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { balanceDimensionLines } from '../lib/selfBalancingDimensions';
import { labelRoleProblems } from '../lib/labelRoles';
import type { DimensionDefinition, Transaction, TransactionLine } from '../types';

const clearing = { dueFromAccountId: 'due_from', dueToAccountId: 'due_to' };
const fund: DimensionDefinition = { id: 'fund', name: 'Fund', role: 'self-balancing' };
const entity: DimensionDefinition = { id: 'entity', name: 'Entity', role: 'self-balancing' };
const program: DimensionDefinition = { id: 'program', name: 'Program' };

const tx = (lines: TransactionLine[], currency = 'USD'): Transaction => ({
  id: 'tx', uid: 'u', workspaceId: 'ws', date: '2026-12-01', description: 'stress', totalAmountCents: 0,
  currency, status: 'completed', type: 'actual', lines,
});

/** Net per value of one label, in the entry currency or the home currency. */
function netsBy(lines: TransactionLine[], dimId: string, inHome: boolean): Map<string, number> {
  const nets = new Map<string, number>();
  for (const l of lines) {
    const v = String(l.dimensions?.[dimId] ?? '');
    nets.set(v, (nets.get(v) ?? 0) + (inHome ? (l.baseAmountCents ?? l.amountCents) : l.amountCents));
  }
  return nets;
}

function assertEveryValueNetsToZero(lines: TransactionLine[], dimIds: string[], inHome: boolean) {
  for (const id of dimIds) {
    for (const [value, cents] of netsBy(lines, id, inHome)) {
      assert.equal(cents, 0, `${id}=${value} nets to ${cents} ${inHome ? 'at home' : 'in the entry currency'}`);
    }
  }
}

const sum = (lines: TransactionLine[], inHome: boolean) => lines.reduce((s, l) => s + (inHome ? (l.baseAmountCents ?? l.amountCents) : l.amountCents), 0);

describe('ARCH-4: self-balancing labels under stress', () => {
  test('two self-balancing labels at once: both balance, and every added line carries both values', () => {
    const entry = tx([
      { accountId: 'exp', amountCents: 70_000, dimensions: { fund: 'Grant', entity: 'US', program: 'P1' } },
      { accountId: 'exp', amountCents: 30_000, dimensions: { fund: 'Operating', entity: 'IL', program: 'P2' } },
      { accountId: 'cash', amountCents: -100_000, dimensions: { fund: 'Operating', entity: 'US', program: 'P1' } },
    ]);
    const out = balanceDimensionLines(entry, [fund, entity, program], clearing);
    assert.deepEqual(out.balancedDimensions, ['fund', 'entity']);
    assert.deepEqual(out.skippedUnlabelledDimensions, []);
    for (const l of out.addedLines) {
      assert.ok(l.dimensions?.fund && l.dimensions?.entity, `added line carries both values: ${JSON.stringify(l.dimensions)}`);
    }
    assert.equal(sum(out.lines, false), 0);
    assertEveryValueNetsToZero(out.lines, ['fund', 'entity'], false);
    assert.deepEqual(labelRoleProblems({ ...entry, lines: out.lines }, [fund, entity]), []);
  });

  test('a foreign-currency entry nets to zero per value in the entry currency and at home', () => {
    // EUR entry at 1.0837 USD: per-line home amounts round independently, so the per-value home nets are not
    // simply the entry-currency nets times the rate.
    const rate = 1.0837;
    const line = (amountCents: number, dims: Record<string, string>, accountId = 'exp'): TransactionLine =>
      ({ accountId, amountCents, baseAmountCents: Math.round(amountCents * rate), dimensions: dims });
    const lines = [
      line(33_333, { fund: 'Grant', entity: 'DE' }),
      line(33_333, { fund: 'Operating', entity: 'FR' }),
      line(33_334, { fund: 'Grant', entity: 'FR' }),
    ];
    const credit = { accountId: 'cash', amountCents: -100_000, baseAmountCents: -lines.reduce((s, l) => s + l.baseAmountCents!, 0), dimensions: { fund: 'Operating', entity: 'DE' } };
    const entry = tx([...lines, credit], 'EUR');
    const out = balanceDimensionLines(entry, [fund, entity], clearing);
    assert.equal(sum(out.lines, false), 0, 'entry currency total unchanged');
    assert.equal(sum(out.lines, true), 0, 'home currency total unchanged');
    assertEveryValueNetsToZero(out.lines, ['fund', 'entity'], false);
    assertEveryValueNetsToZero(out.lines, ['fund', 'entity'], true);
    for (const l of out.addedLines) assert.equal(typeof l.baseAmountCents, 'number', 'added lines carry a home amount');
  });

  test('a value already balanced in the entry currency but off at home by rounding gets a home-only line', () => {
    const entry = tx([
      { accountId: 'a', amountCents: 1, baseAmountCents: 1, dimensions: { fund: 'Grant' } },
      { accountId: 'b', amountCents: -1, baseAmountCents: -2, dimensions: { fund: 'Grant' } },
      { accountId: 'c', amountCents: 5, baseAmountCents: 6, dimensions: { fund: 'Operating' } },
      { accountId: 'd', amountCents: -5, baseAmountCents: -5, dimensions: { fund: 'Operating' } },
    ], 'JPY');
    const out = balanceDimensionLines(entry, [fund], clearing);
    assert.equal(out.addedLines.length, 2);
    assert.ok(out.addedLines.every(l => l.amountCents === 0));
    assert.equal(sum(out.lines, true), 0);
    assertEveryValueNetsToZero(out.lines, ['fund'], true);
  });

  test('an unlabelled line skips only its own label; the others still balance', () => {
    const entry = tx([
      { accountId: 'exp', amountCents: 500, dimensions: { fund: 'Grant', entity: 'US' } },
      { accountId: 'cash', amountCents: -500, dimensions: { fund: 'Operating' } },
    ]);
    const out = balanceDimensionLines(entry, [fund, entity], clearing);
    assert.deepEqual(out.skippedUnlabelledDimensions, ['entity']);
    assert.deepEqual(out.balancedDimensions, ['fund']);
    assertEveryValueNetsToZero(out.lines, ['fund'], false);
  });

  test('property: random entries with up to three self-balancing labels and foreign rates always net to zero', () => {
    let seed = 20261208;
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed % n; };
    const third: DimensionDefinition = { id: 'region', name: 'Region', role: 'self-balancing' };
    for (let run = 0; run < 300; run++) {
      const dims = [fund, entity, third].slice(0, 1 + rnd(3));
      const rate = [1, 0.0067, 1.0837, 3.2541, 110.5][rnd(5)];
      const lines: TransactionLine[] = [];
      for (let i = 0, n = 2 + rnd(6); i < n; i++) {
        const amountCents = (1 + rnd(1_000_000)) * (rnd(2) ? 1 : -1);
        const dimensions = Object.fromEntries(dims.map(d => [d.id, `${d.id}-${rnd(3)}`]));
        lines.push({ accountId: `a${i}`, amountCents, baseAmountCents: Math.round(amountCents * rate), dimensions });
      }
      const net = lines.reduce((s, l) => s + l.amountCents, 0);
      const homeNet = lines.reduce((s, l) => s + l.baseAmountCents!, 0);
      lines.push({ accountId: 'plug', amountCents: -net, baseAmountCents: -homeNet, dimensions: Object.fromEntries(dims.map(d => [d.id, `${d.id}-0`])) });
      const out = balanceDimensionLines(tx(lines), dims, clearing);
      const ids = dims.map(d => d.id);
      assert.deepEqual(out.balancedDimensions, ids, `run ${run}`);
      assert.equal(sum(out.lines, false), 0, `run ${run} entry total`);
      assert.equal(sum(out.lines, true), 0, `run ${run} home total`);
      assertEveryValueNetsToZero(out.lines, ids, false);
      assertEveryValueNetsToZero(out.lines, ids, true);
    }
  });
});
