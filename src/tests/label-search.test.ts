/**
 * #1319 LAB-1..4, 7: finding entries by label. A house with a unit under it, a second house, and a repair split 60/40
 * over the two; the search box, the command search and saved views read labels as the reports do (labelSearch.ts).
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { LedgerEngine } from '../kernel/ledger/LedgerEngine';
import { TransactionQueryEngine } from '../lib/TransactionQueryEngine';
import { createLabelSearch, entryMeetsLabels, labelTextMatches, readLabelAsks, resolveSavedLabels, savedLabelsOf, searchLabelsOf } from '../lib/labelSearch';
import { lineAllocationParts, linePartDimensions } from '../lib/labelShares';
import { scopeTransactionsToExpression } from '../lib/labelExpression';
import type { SavedViewFilter } from '../stores/useSavedViewsStore';
import type { DimensionNode, Transaction, TransactionLine } from '../types';
import { makeChartAccount, makeTransaction } from './fixtures';

const node = (id: string, dimensionId: string, description: string, over: Partial<DimensionNode> = {}) => ({ id, dimensionId, description, status: 'active', ...over }) as DimensionNode;
const nodes = [
  node('P', 'property', 'Portfolio'), node('H1', 'property', 'house-1', { parentId: 'P' }), node('U1', 'property', 'unit-a', { parentId: 'H1' }),
  node('H2', 'property', 'house-2', { parentId: 'P' }), node('H10', 'property', 'house-10'), node('SM', 'tenant', 'Smith'), node('JO', 'tenant', 'Jones'), node('HA', 'location', 'Haifa'),
];
const dimensions = [{ id: 'property', name: 'Property' }, { id: 'tenant', name: 'Tenant' }, { id: 'cc_7', name: 'Cost center' }, { id: 'location', name: 'Location' }];
const accounts = [makeChartAccount({ id: 'exp', name: 'Repairs', type: 'expense', category: 'Operating' }), makeChartAccount({ id: 'bank', name: 'Bank', type: 'asset', category: 'Cash' })];
const entry = (id: string, line: Partial<TransactionLine>, over: Partial<Transaction> = {}) => makeTransaction({
  id, date: '2026-03-01', status: 'completed', description: id.replace(/_/g, ' '), ...over,
  lines: [{ accountId: 'exp', accountName: 'Repairs', amountCents: 10_000, ...line }, { accountId: 'bank', accountName: 'Bank', amountCents: -10_000 }],
} as never);
const entries = [
  entry('roof', { dimensions: { property: 'H1', tenant: 'SM' } }),
  entry('gas', { dimensions: { property: 'U1' } }),
  entry('paint', { splitAllocations: [{ weight: 60, dimensions: { property: 'H1', tenant: 'SM' } }, { weight: 40, dimensions: { property: 'H2', tenant: 'JO' } }] } as never),
  entry('fence', { dimensions: { property: 'H10' } }),
  entry('stamps', {}),
  entry('lease', { dimensions: { location: 'HA' } }),
];
const search = (searchTerm: string, filter: SavedViewFilter | null = null) => TransactionQueryEngine.query({
  normalized: LedgerEngine.normalize(entries), filterCriteria: null, searchTerm, accounts, activeView: filter ? { filter } : null, dimensionNodes: nodes, dimensions,
  thresholds: { avg: 0, totalVolume: 0, percentiles: { top10: 0, top25: 0, bottom10: 0 } }, currency: 'USD',
}).map(t => t.id).sort();

describe('the search box', () => {
  test('LAB-1: a value also finds what is under it, at any depth', () => {
    assert.deepEqual(search('house-1'), ['gas', 'paint', 'roof']);
    assert.deepEqual(search('portfolio'), ['gas', 'paint', 'roof']);
    assert.deepEqual(search('unit-a'), ['gas'], 'and not what is above it');
  });

  test('LAB-2: a cost split over two values is found under each', () => {
    assert.deepEqual(search('house-2'), ['paint']);
    assert.deepEqual(search('jones'), ['paint']);
  });

  test('LAB-3: any label by its own name or id, several together, and left out with a minus', () => {
    assert.deepEqual(search('property:house-1'), ['gas', 'paint', 'roof']);
    assert.deepEqual(search('property:"house-1"'), ['gas', 'paint', 'roof']);
    assert.deepEqual(search('property:house-1/*'), ['gas', 'paint', 'roof'], 'the form the box used to suggest');
    assert.deepEqual(search('property:house-1 tenant:smith'), ['paint', 'roof']);
    assert.deepEqual(search('property:house-2 tenant:smith'), [], 'house-2 has the Jones share only: both labels on one share, as in a report');
    assert.deepEqual(search('property:house-2 property:house-10'), ['fence', 'paint'], 'two values of one label: either');
    assert.deepEqual(search('property:house-1 -tenant:jones'), ['gas', 'roof']);
    assert.deepEqual(search('property:house-1 gas'), ['gas'], 'the other words still count');
    assert.deepEqual(search('location:haifa'), ['lease']);
    assert.deepEqual(search('property:nowhere'), []);
  });

  test('LAB-7: house-2 is not house-1, and house-1 is not house-10; a misspelt name is still understood', () => {
    assert.deepEqual(search('house-10'), ['fence']);
    assert.equal(labelTextMatches('house-10', 'house-1'), false);
    assert.equal(labelTextMatches('Unit 12, house-1', 'house-1'), true);
    assert.deepEqual(search('hiafa'), ['lease']);
  });

  test('a second word narrows: it used to show every entry of the value', () => {
    assert.deepEqual(search('house-1 roof'), ['roof']);
    assert.deepEqual(search('repairs stamps'), ['stamps'], 'the same for an account named in the search');
  });

  test('either of two with "or"; a misspelt word in an account of two words', () => {
    assert.deepEqual(search('unit-a or house-10'), ['fence', 'gas']);
    assert.deepEqual(search('repiars stamps'), ['stamps']);
  });

  test('an entry described with the words does not hide the one that carries the label, for several words too', () => {
    const more = [...entries, entry('house-1 roof tiles', {})];
    const found = TransactionQueryEngine.query({ normalized: LedgerEngine.normalize(more), filterCriteria: null, searchTerm: 'house-1 roof', accounts, activeView: null, dimensionNodes: nodes, dimensions,
      thresholds: { avg: 0, totalVolume: 0, percentiles: { top10: 0, top25: 0, bottom10: 0 } }, currency: 'USD' }).map(t => t.id).sort();
    assert.deepEqual(found, ['house-1 roof tiles', 'roof']);
  });

  test('words that name an entry do not hide the entries that carry the label', () => {
    const more = [...entries, entry('note about house-1', {})];
    const found = TransactionQueryEngine.query({ normalized: LedgerEngine.normalize(more), filterCriteria: null, searchTerm: 'house-1', accounts, activeView: null, dimensionNodes: nodes, dimensions,
      thresholds: { avg: 0, totalVolume: 0, percentiles: { top10: 0, top25: 0, bottom10: 0 } }, currency: 'USD' }).map(t => t.id).sort();
    assert.deepEqual(found, ['gas', 'note about house-1', 'paint', 'roof']);
  });
});

describe('reading and keeping what was typed', () => {
  test('a label is named by its id or name; the box\'s own words stay its own', () => {
    assert.deepEqual(readLabelAsks('cost-center:hq rent', dimensions), { asks: [{ dimensionId: 'cc_7', text: 'hq', exclude: false }], rest: 'rent' });
    assert.deepEqual(readLabelAsks('Cost Center:hq', dimensions).asks[0].dimensionId, 'cc_7');
    assert.deepEqual(readLabelAsks('type:expense', [{ id: 'type', name: 'Type' }], new Set(['type'])), { asks: [], rest: 'type:expense' });
    assert.deepEqual(readLabelAsks('נכס:בית-1', [{ id: 'property', name: 'נכס' }]).asks, [{ dimensionId: 'property', text: 'בית-1', exclude: false }]);
  });

  test('LAB-4: a view keeps the labels by value id and finds the same entries after a rename', () => {
    const kept = savedLabelsOf('property:house-1 gas', { dimensions, nodes });
    assert.deepEqual(kept, { labels: 'property=H1*', searchTerm: 'gas' });
    assert.deepEqual(search('', { labels: 'property=H1*' }), ['gas', 'paint', 'roof']);
    assert.deepEqual(search('', kept), ['gas']);
    assert.deepEqual(search('', { labels: 'property=H1*;tenant!=JO' }), ['gas', 'roof']);
    assert.deepEqual(savedLabelsOf('property:nowhere', { dimensions, nodes }), { searchTerm: 'property:nowhere' }, 'an unknown value is not kept as a label');
  });

  test('a view whose label is gone shows nothing and says why, never everything', () => {
    assert.deepEqual(search('', { labels: 'vessel=V1*' }), []);
    assert.match(resolveSavedLabels('vessel=V1*', { dimensions, nodes }).problem || '', /Unknown label/);
  });
});

test('any label and one named label find the same entry: a share without the label, a tag, a project on the entry', () => {
  const { finds } = createLabelSearch(nodes);
  const partly = entry('partly', { dimensions: { property: 'H1' }, splitAllocations: [{ weight: 60, dimensions: { property: 'H2' } }, { weight: 40, dimensions: { tenant: 'SM' } }] } as never);
  assert.deepEqual([finds(partly, 'house-1'), finds(partly, 'house-1', 'property')], [true, true], 'the 40% is still house-1');
  const whole = entry('whole', { dimensions: { property: 'H1' }, splitAllocations: [{ weight: 60, dimensions: { property: 'H2' } }, { weight: 40, dimensions: { property: 'H10' } }] } as never);
  assert.deepEqual([finds(whole, 'house-1'), finds(whole, 'house-1', 'property')], [false, false], 'every share says otherwise');
  const tagged = entry('tagged', { tags: ['property:U1'] } as never);
  assert.deepEqual([finds(tagged, 'house-1'), finds(tagged, 'house-1', 'property')], [true, true]);
});

test('a view made from a search that many values answer still finds them', () => {
  const many = Array.from({ length: 60 }, (_, i) => node(`B${i}`, 'property', `barn ${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`));
  assert.deepEqual(savedLabelsOf('property:barn', { dimensions, nodes: many }), { searchTerm: 'property:barn' }, 'too many to name: the words are kept, and read as in the search box');
  assert.deepEqual(search('', { searchTerm: 'property:house-1' }), ['gas', 'paint', 'roof']);
  assert.deepEqual(savedLabelsOf('property:portfolio', { dimensions, nodes }).labels, 'property=P*');
});

test('a workspace label named like a usual one is its own', () => {
  assert.equal(readLabelAsks('project:x', searchLabelsOf([{ id: 'job_1', name: 'Project' }])).asks[0].dimensionId, 'job_1');
});

test('the search and the reports agree on which entries carry a label', () => {
  for (const labels of ['property=H1*', 'property=H1', 'property=H2|H10', 'property=P*;tenant=SM', 'property=U1']) {
    const { expr } = resolveSavedLabels(labels, { dimensions, nodes, homeCurrency: 'USD' });
    assert.deepEqual(entries.filter(e => entryMeetsLabels(e, expr!)).map(e => e.id), scopeTransactionsToExpression(entries, expr).map(e => e.id), labels);
  }
  const split = entries[2].lines[0];
  assert.deepEqual(linePartDimensions(split, ['property']).map(p => p.dimensions), lineAllocationParts(split, ['property']).map(p => p.dimensions));
});
