import assert from 'node:assert/strict';
import test from 'node:test';
import { FINANCIAL_ALGORITHMS } from '../lib/algorithms/index';
import { mostUsedLabel } from '../lib/algorithms/multidimensional-matrix';
import { MULTI_ENTITY_BLUEPRINTS, multiEntityBlueprintInputs } from '../lib/multiEntityBlueprints';
import { presetDimensions } from '../lib/businessPresets';
import type { AlgorithmContext } from '../lib/algorithms/types';
import type { Transaction } from '../types';

const tool = FINANCIAL_ALGORITHMS['1'];
const line = (accountId: string, amountCents: number, dimensions?: Record<string, string>) => ({ accountId, amountCents, ...(dimensions ? { dimensions } : {}) });
const entry = (id: string, currency: string, lines: ReturnType<typeof line>[], more: Partial<Transaction> = {}) =>
  ({ id, date: '2026-05-10', status: 'posted', currency, description: id, lines, ...more }) as unknown as Transaction;
const run = (transactions: Transaction[], reportingCurrency: string, minVolume = 0) =>
  tool.compute({ transactions, accounts: [], reportingCurrency } as unknown as AlgorithmContext, { minVolume });

for (const [trade, label, first, second, currency, expected] of [
  ['transport', 'vehicle', 'Van 12', 'Van 7', 'USD', [120.5, 30]],
  ['restaurants', 'branch', 'Harbour', 'Station', 'JPY', [12050, 3000]],
  ['law', 'matter', 'M-1', 'M-2', 'KWD', [12.05, 3]],
] as const) {
  test(`the label tool groups by the label ${trade} uses, in ${currency}`, () => {
    const books = [
      entry('a', currency, [line('cost', 12_050, { [label]: first }), line('bank', -12_050, { [label]: first })]),
      entry('b', currency, [line('cost', 3_000, { [label]: second }), line('bank', -3_000, { [label]: second })]),
    ];
    const result = run(books, currency);
    assert.equal(result.metrics.find(m => m.label === 'Label analyzed')?.value, label);
    const rows = result.charts![0].data as Array<{ name: string; volume: number }>;
    assert.deepEqual(rows, [{ name: first, volume: expected[0] }, { name: second, volume: expected[1] }]);
    assert.equal(run(books, currency, expected[0]).charts![0].data.length, 1, 'the smaller value is under the minimum');
  });
}

test('with no label on any line it says so instead of naming one', () => {
  const result = run([entry('a', 'USD', [line('cost', 100), line('bank', -100)])], 'USD');
  assert.equal(result.metrics.find(m => m.label === 'Label analyzed')?.value, 'None');
  assert.deepEqual(result.charts![0].data, []);
  assert.match(result.insights![0], /No line carries a label yet/);
});

test('the most used label wins, whether it sits on the line, the entry or a tag', () => {
  assert.equal(mostUsedLabel([
    entry('a', 'USD', [line('cost', 1, { region: 'North' }), line('bank', -1)]),
    entry('b', 'USD', [line('cost', 1), line('bank', -1)], { tags: ['campaign:Spring'] }),
  ]), 'campaign');
  assert.equal(mostUsedLabel([entry('c', 'USD', [line('cost', 1), line('bank', -1)], { projectId: 'P' })]), 'project');
  assert.equal(mostUsedLabel([]), null);
});

test('a distributor gets one Warehouse label, the one stock follows', () => {
  const blueprint = MULTI_ENTITY_BLUEPRINTS.find(b => b.id === 'regional_distributor')!;
  const preset = presetDimensions([], 'regional_distributor');
  const added = multiEntityBlueprintInputs(blueprint).dimensions.filter(d => !preset.some(p => p.id === d.id));
  assert.deepEqual([...preset, ...added].filter(d => d.name === 'Warehouse').map(d => d.id), ['location']);
  assert.ok(blueprint.nodes.some(n => n.dimensionId === 'location'));
});
