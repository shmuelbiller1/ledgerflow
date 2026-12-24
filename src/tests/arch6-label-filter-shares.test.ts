/**
 * ARCH-6 step 2: the reports' label filter (scopeTransactionsToLabel, the P&L's AU-2 filter) keeps a split
 * line's share for the chosen value, the same split the label reports use, so filtering by each value in turn
 * adds back to the unfiltered ledger.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { scopeTransactionsToLabel } from '../lib/reportLabelScope';
import type { Transaction, TransactionLine } from '../types';

const entry = (id: string, lines: TransactionLine[]): Transaction => ({
  id, uid: 'u', workspaceId: 'ws', date: '2026-03-15', description: id, totalAmountCents: 0, currency: 'USD',
  status: 'completed', type: 'actual', lines,
});
const sumAccount = (txs: Transaction[], accountId: string) =>
  txs.flatMap(t => t.lines || []).filter(l => l.accountId === accountId).reduce((s, l) => s + l.amountCents, 0);

describe('ARCH-6: the label filter shares split lines', () => {
  test('filtering by House 1 keeps exactly its share of a bill split between two houses', () => {
    const bill = entry('bill', [
      { accountId: 'power', amountCents: 9_000, splitAllocations: [
        { dimensions: { property: 'House 1' }, weight: 1 }, { dimensions: { property: 'House 2' }, weight: 2 },
      ] },
      { accountId: 'cash', amountCents: -9_000 },
    ]);
    assert.equal(sumAccount(scopeTransactionsToLabel([bill], { dimensionId: 'property', value: 'House 1' }, undefined, 'USD'), 'power'), 3_000);
    assert.equal(sumAccount(scopeTransactionsToLabel([bill], { dimensionId: 'property', value: 'house 2' }, undefined, 'USD'), 'power'), 6_000, 'case does not matter');
  });

  test('a plain labelled line is kept whole, as before', () => {
    const e = entry('e', [{ accountId: 'repairs', amountCents: 700, dimensions: { property: 'House 1' } }, { accountId: 'cash', amountCents: -700 }]);
    assert.equal(sumAccount(scopeTransactionsToLabel([e], { dimensionId: 'property', value: 'House 1' }, undefined, 'USD'), 'repairs'), 700);
    assert.equal(scopeTransactionsToLabel([e], { dimensionId: 'property', value: 'House 2' }, undefined, 'USD').length, 0);
  });

  test('property: filtering by every value in turn adds back to the ledger, account by account', () => {
    let seed = 62;
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed % n; };
    const values = ['A', 'B', 'C'];
    for (let run = 0; run < 200; run++) {
      const ledger: Transaction[] = [];
      for (let e = 0; e < 1 + rnd(5); e++) {
        const lines: TransactionLine[] = [];
        for (let i = 0; i < 1 + rnd(4); i++) {
          const line: TransactionLine = { accountId: ['x', 'y'][rnd(2)], amountCents: (1 + rnd(50_000)) * (rnd(2) ? 1 : -1), dimensions: { property: values[rnd(3)] } };
          if (rnd(2)) line.splitAllocations = [0, 1, 2].slice(0, 1 + rnd(3)).map(() => ({ dimensions: { property: values[rnd(3)] }, weight: 1 + rnd(9) }));
          lines.push(line);
        }
        ledger.push(entry(`e${run}-${e}`, lines));
      }
      for (const account of ['x', 'y']) {
        const filtered = values.reduce((s, v) => s + sumAccount(scopeTransactionsToLabel(ledger, { dimensionId: 'property', value: v }, undefined, 'USD'), account), 0);
        assert.equal(filtered, sumAccount(ledger, account), `run ${run} account ${account}`);
      }
    }
  });
});

describe('ARCH-6 step 2b: project profitability shares split cost lines', () => {
  test('a cost line split 1:3 between two projects counts its share in each, and the total is kept', async () => {
    const { computeProjectProfitability } = await import('../lib/projectProfitability');
    const { makeChartAccount } = await import('./fixtures');
    const accounts = [
      makeChartAccount({ id: 'cash', code: '1000', name: 'Cash', type: 'asset', category: 'Cash' }),
      makeChartAccount({ id: 'materials', code: '5100', name: 'Materials', type: 'expense', category: 'Expenses' }),
    ];
    const bill = entry('bill', [
      { accountId: 'materials', amountCents: 10_000, splitAllocations: [
        { dimensions: { project: 'Kitchen' }, weight: 1 }, { dimensions: { project: 'Roof' }, weight: 3 },
      ] },
      { accountId: 'cash', amountCents: -10_000 },
    ]);
    const rows = computeProjectProfitability({ baseCurrency: 'USD', invoices: [], transactions: [bill], accounts });
    const cost = Object.fromEntries(rows.map(r => [r.project, r.expenseCents]));
    assert.deepEqual(cost, { Kitchen: 2_500, Roof: 7_500 });
  });
});

describe('ARCH-6 step 2c: the cash-flow label scope shares split lines', () => {
  test("a bill split 1:2 between houses keeps House 1's share and the unlabelled cash line", async () => {
    const { scopeEntriesContainingLabel } = await import('../lib/reportLabelScope');
    const bill = entry('bill', [
      { accountId: 'power', amountCents: 9_000, splitAllocations: [
        { dimensions: { property: 'House 1' }, weight: 1 }, { dimensions: { property: 'House 2' }, weight: 2 },
      ] },
      { accountId: 'cash', amountCents: -9_000 },
    ]);
    const kept = scopeEntriesContainingLabel([bill], { dimensionId: 'property', value: 'House 1' }, undefined, 'USD');
    assert.equal(sumAccount(kept, 'power'), 3_000);
    // House 2's share is another label on the entry, so the shared cash line is not attributed to House 1 alone
    assert.equal(sumAccount(kept, 'cash'), 0);
  });

  test('an unsplit entry is scoped exactly as before', async () => {
    const { scopeEntriesContainingLabel } = await import('../lib/reportLabelScope');
    const e = entry('e', [{ accountId: 'repairs', amountCents: 700, dimensions: { property: 'House 1' } }, { accountId: 'cash', amountCents: -700 }]);
    const kept = scopeEntriesContainingLabel([e], { dimensionId: 'property', value: 'House 1' }, undefined, 'USD');
    assert.equal(sumAccount(kept, 'repairs'), 700);
    assert.equal(sumAccount(kept, 'cash'), -700);
  });
});

describe('ARCH-6 step 2d: snapshots and the drill-down share split lines', () => {
  const split = () => entry('bill', [
    { accountId: 'power', amountCents: 9_000, splitAllocations: [
      { dimensions: { property: 'House 1' }, weight: 1 }, { dimensions: { property: 'House 2' }, weight: 2 },
    ] },
    { accountId: 'cash', amountCents: -9_000, dimensions: { property: 'House 1' } },
  ]);

  test('balance snapshots hold each value its share, and are marked as sharing', async () => {
    const { sumEntries, snapshotFromEntries } = await import('../server/services/balanceSnapshots');
    const sums = sumEntries([split()], ['property']);
    assert.equal(sums.byLabel.property['House 1'].power, 3_000);
    assert.equal(sums.byLabel.property['House 2'].power, 6_000);
    assert.equal(snapshotFromEntries('ws', '2026-12-31', [], [split()], 'test').labelShares, true);
  });

  test("the drill-down filtered by House 2 lists the bill line at House 2's share", async () => {
    const { explainFigure } = await import('../server/reports/explain');
    const { makeChartAccount } = await import('./fixtures');
    const accounts = [makeChartAccount({ id: 'power', code: '6200', name: 'Electricity', type: 'expense', category: 'Expenses' })];
    const out = explainFigure(accounts, [split()], { accountIds: ['power'], label: { dimensionId: 'property', value: 'House 2' } } as never);
    assert.deepEqual(out.lines.map(l => l.amountCents), [6_000]);
    assert.equal(out.totalCents, 6_000);
  });
});

describe('ARCH-6 step 2e: allocation parts for pivots and budgets', () => {
  test('a line allocated across two labels at once splits into one part per allocation, carrying both labels', async () => {
    const { lineAllocationParts } = await import('../lib/labelShares');
    const line: TransactionLine = { accountId: 'power', amountCents: 1_001, baseAmountCents: 3_000, splitAllocations: [
      { dimensions: { property: 'House 1', project: 'Roof' }, weight: 1 },
      { dimensions: { property: 'House 2', project: 'Kitchen' }, weight: 1 },
    ] };
    const parts = lineAllocationParts(line, ['property', 'project']);
    assert.deepEqual(parts.map(p => [p.dimensions?.property, p.dimensions?.project]), [['House 1', 'Roof'], ['House 2', 'Kitchen']]);
    assert.equal(parts.reduce((s, p) => s + p.amountCents, 0), 1_001);
    assert.equal(parts.reduce((s, p) => s + (p.baseAmountCents ?? 0), 0), 3_000);
    assert.deepEqual(lineAllocationParts(line, ['fund']), [line], 'allocations that name none of the labels leave the line whole');
  });
});
