/**
 * The analysis tools read who an entry is with, and its projects, as the reports do: by the customer's or supplier's id or the
 * document's, on any line or a line's share, by any name of the project. Worked out by hand.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CATEGORIZATION_CONSISTENCY_ALGO } from '../lib/algorithms/categorization-consistency';
import { CROSS_DIMENSION_INFERENCE_ALGO, learnCrossDimensionRules } from '../lib/algorithms/cross-dimension-inference';
import { computeLocalizedForensics } from '../lib/algorithms/localized-forensics';
import { buildAlgorithmContext } from '../lib/algorithms/types';
import { entryFacts } from '../areas/reports/domain/entryFacts';
import { booksFindings } from '../lib/booksFindings';
import { formatMoney } from '../lib/moneyFormat';
import type { ChartAccount, DimensionNode, Project, Transaction, Vendor } from '../types';

const BOOKS = 'JPY';
const accounts = [
  { id: 'bank', name: 'Bank', type: 'asset', category: 'Cash', balanceCents: 1_000_000 }, { id: 'payable', name: 'Payable', type: 'liability', category: 'Accounts Payable' },
  { id: 'wood', name: 'Timber', type: 'cost_of_goods', category: 'Materials' }, { id: 'fuel', name: 'Fuel', type: 'expense', category: 'Vans' }, { id: 'sales', name: 'Sales', type: 'income' },
] as unknown as ChartAccount[];
type Line = Record<string, unknown>;
const entry = (id: string, day: string, account: string, cents: number, metadata: Record<string, unknown> = {}, line: Line = {}, more: Line = {}) => ({
  id, date: day, description: id, type: 'journal', status: 'completed', currency: BOOKS, totalAmountCents: cents, metadata,
  lines: [{ accountId: account, accountName: 'As it was', amountCents: cents, ...line }, { accountId: 'payable', amountCents: -cents }], ...more,
}) as unknown as Transaction;
const vendors = [{ id: 'v1', name: 'Mill' }, { id: 'v2', name: 'Harbour' }] as unknown as Vendor[];
const projects = [{ id: 'p1', name: 'Roof', status: 'active', budgetCents: 1_000 }, { id: 'p2', name: 'Cellar', status: 'active', budgetCents: 1_000 }] as unknown as Project[];
const dimensionNodes = [{ id: 'p1', dimensionId: 'project', description: 'Roof', aliases: ['Old Roof'] }] as unknown as DimensionNode[];
const onProject = (project: string) => ({ dimensions: { project } });

test('what a supplier usually goes with: the cost account and the project on the line, not the bank side', () => {
  const books = [1, 2, 3].map(n => entry(`Bill ${n}`, `2026-03-0${n}`, 'wood', 500, { vendorId: 'v1' }, onProject('p1')));
  assert.deepEqual(learnCrossDimensionRules(books, accounts, entryFacts({ vendors, projects, dimensionNodes }, books)), [{ vendor: 'Mill', likelyAccount: 'Timber', likelyProject: 'Roof', confidence: 100 }]);
  const tool = CROSS_DIMENSION_INFERENCE_ALGO.compute(buildAlgorithmContext(books, accounts, '2026-12-31', { start: '2026-01-01', end: '2026-12-31' }, BOOKS, { vendors, projects, dimensionNodes }), {});
  assert.equal(tool.metrics[0].value, '1');
  assert.match(tool.insights[0], /Mill.*Timber.*Roof/);
});

test('the groups looked at are the suppliers and projects there are, a shared line in both of its projects', () => {
  const books = [
    entry('a', '2026-03-01', 'wood', 400, { vendorId: 'v1' }, { splitAllocations: [{ weight: 1, dimensions: { project: 'p1' } }, { weight: 1, dimensions: { project: 'p2' } }] }),
    entry('b', '2026-03-02', 'wood', 400, { vendorId: 'v2' }, onProject('Old Roof')),
    entry('c', '2026-03-03', 'fuel', 400),
    entry('d', '2026-03-04', 'fuel', 400, { vendorId: 'v2' }), entry('e', '2026-03-05', 'fuel', -400, { isReversal: true, reversesTxId: 'd', vendorId: 'v2' }),
  ];
  const facts = entryFacts({ vendors, projects, dimensionNodes }, books);
  assert.deepEqual(books.map(facts.projects), [['Roof', 'Cellar'], ['Roof'], [], [], []]);
  // Mill, Harbour, Roof, Cellar: the entry that names nobody makes no group, nor does the one taken back
  const { analyzed, anomalies } = computeLocalizedForensics(books, BOOKS, facts);
  assert.equal(analyzed, 4);
  assert.deepEqual(anomalies.map(a => a.coordinatePath), ['project/roof'], 'the only group with two entries, both round');
});

test('two suppliers whose names are shown by one path stay two groups', () => {
  const books = [entry('n', '2026-03-01', 'fuel', 100, {}, {}, { payee: 'North Hall' }), entry('o', '2026-03-02', 'fuel', 100, {}, {}, { payee: 'North-Hall' })];
  // one entry each: neither has the two a group needs, so nothing is flagged
  assert.deepEqual(computeLocalizedForensics(books, BOOKS), { analyzed: 2, anomalies: [] });
});

test('consistency looks at descriptions of any alphabet, and not at what was taken back', () => {
  const usual = [1, 2, 3, 4].map(n => entry(`h${n}`, `2026-03-0${n}`, 'fuel', 100, {}, {}, { description: `דלק ${n}` }));
  const books = [...usual, entry('odd', '2026-03-09', 'rent', 100, {}, {}, { description: 'דלק 9' })];
  const chart = [...accounts, { id: 'rent', name: 'Rent', type: 'expense' } as ChartAccount];
  const odd = (entries: Transaction[]) => CATEGORIZATION_CONSISTENCY_ALGO.compute(buildAlgorithmContext(entries, chart, '2026-12-31', { start: '2026-01-01', end: '2026-12-31' }, BOOKS), { consistencyThreshold: 0.8 }).metrics.map(m => m.value);
  assert.deepEqual(odd(books), [1, 1, 0]);
  assert.deepEqual(odd([...books, entry('undo', '2026-03-10', 'rent', -100, { isReversal: true, reversesTxId: 'odd' }, {}, { description: 'ביטול' })]), [0, 1, 1]);
});

test('a project near its budget: each project its share of a line, by any of its names; what was taken back was not entered twice', () => {
  const find = (transactions: Transaction[]) => booksFindings({ transactions, accounts, projects, nodes: dimensionNodes, currency: BOOKS, today: '2026-06-30', whoOf: entryFacts({ vendors }, transactions).who });
  const books = [
    // 1,200 shared 2:1 is 800 and 400; the roof has 150 more under its old name: 950 of 1,000. The cellar has 400 of 1,000
    entry('shared', '2026-05-01', 'wood', 1_200, { vendorId: 'v1' }, { splitAllocations: [{ weight: 2, dimensions: { project: 'p1' } }, { weight: 1, dimensions: { project: 'p2' } }] }),
    entry('old name', '2026-05-02', 'fuel', 150, { vendorId: 'v2' }, onProject('Old Roof')),
  ];
  const near = find(books).filter(line => /budget/.test(line));
  assert.equal(near.length, 1, near.join('\n'));
  assert.ok(near[0].includes('Roof') && near[0].includes(formatMoney(950, BOOKS)), near[0]);

  const twin = (id: string) => entry(id, '2026-05-03', 'fuel', 70, { vendorId: 'v2' }, {}, { description: 'Diesel' });
  const twice = (entries: Transaction[]) => find(entries).filter(line => /twice/.test(line));
  assert.match(twice([...books, twin('x'), twin('y')])[0], /Harbour/);
  assert.deepEqual(twice([...books, twin('x'), twin('y'), entry('undo', '2026-05-04', 'fuel', -70, { isReversal: true, reversesTxId: 'y', vendorId: 'v2' })]), []);
});
