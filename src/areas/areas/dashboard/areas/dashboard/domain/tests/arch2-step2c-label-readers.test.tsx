/**
 * ARCH-2 step 2c: since step 1 the ledger door (canonicalLineDimensions) copies a line's map value over its legacy
 * field, so a line saved with class "Retail" (node C1) is stored with `dimensions.class = 'C1'` and `class = 'C1'`.
 * The transaction row, its suggestions, the list's search, filters and sort, and the command palette read the legacy
 * field and showed "C1"; the row's in-place class/location edit set only the legacy field, which the door then
 * overwrote with the old map value. Each now reads the map (an old row's legacy field otherwise) as the node's name,
 * and the edit goes through the map.
 */
import './helpers/dom';
import { inlineEditName } from './helpers/inlineEditName';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import TransactionRow from '../components/transactions/TransactionRow';
import { canonicalEntryDimensions, canonicalLineDimensions } from '../lib/canonicalLineDimensions';
import { lineLabelIsOneOf, lineLabelText, setLineDimension, withLineLabel } from '../lib/dimensionUtils';
import { lineFieldSuggestions } from '../lib/accountChoices';
import { TransactionQueryEngine } from '../lib/TransactionQueryEngine';
import { LedgerEngine } from '../kernel/ledger/LedgerEngine';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { DimensionNode, FilterCriteria, Transaction, TransactionLine } from '../types';
import { makeChartAccount, makeTransaction } from './fixtures';
import { setComponentWorkspace } from './helpers/componentFixtures';

const nodes: DimensionNode[] = [
  { id: 'C1', dimensionId: 'class', description: 'Retail', status: 'active' } as DimensionNode,
  { id: 'C2', dimensionId: 'class', description: 'Wholesale', status: 'active' } as DimensionNode,
  { id: 'L1', dimensionId: 'location', description: 'Haifa', status: 'active' } as DimensionNode,
];
const accounts = [
  makeChartAccount({ id: 'bank', code: '1000', name: 'Checking', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'soft', code: '6200', name: 'Software', type: 'expense' }),
];

/** a line as an editor writes it (setLineDimension) and as the ledger door then stores it */
const stored = (line: TransactionLine): TransactionLine => {
  const written = setLineDimension(setLineDimension(line, 'class', 'Retail', nodes), 'location', 'Haifa', nodes);
  return canonicalLineDimensions(written);
};
const posted = makeTransaction({
  id: 'p1', date: '2026-05-01', description: 'Shop stock', totalAmountCents: 2500, status: 'completed',
  lines: [stored({ id: 'a', accountId: 'soft', accountName: 'Software', amountCents: 2500 }), stored({ id: 'b', accountId: 'bank', accountName: 'Checking', amountCents: -2500 })],
});
// an old row from before ARCH-2: the legacy fields only, holding the names
const old = makeTransaction({
  id: 'o1', date: '2026-04-01', description: 'Old stock', totalAmountCents: 1000, status: 'completed',
  lines: [{ id: 'a', accountId: 'soft', amountCents: 1000, class: 'Wholesale' }, { id: 'b', accountId: 'bank', amountCents: -1000 }],
});
const other = makeTransaction({
  id: 'x1', date: '2026-05-02', description: 'Other', totalAmountCents: 700, status: 'completed',
  lines: [{ id: 'a', accountId: 'soft', amountCents: 700 }, { id: 'b', accountId: 'bank', amountCents: -700 }],
});

describe('ARCH-2 step 2c: lines read by the name in their map', () => {
  test('the door stores the node id in the map alone; the readers show the name', () => {
    const line = posted.lines[0];
    assert.deepEqual(line.dimensions, { class: 'C1', location: 'L1' });
    assert.deepEqual(['class' in line, 'location' in line], [false, false], 'no second copy (step 3)');
    assert.equal(lineLabelText(line, 'class', nodes), 'Retail');
    assert.equal(lineLabelText(line, 'location', nodes), 'Haifa');
    assert.equal(lineLabelText(old.lines[0], 'class', nodes), 'Wholesale', 'an old row: its legacy field');
    assert.equal(lineLabelText(other.lines[0], 'class', nodes), undefined);
    assert.equal(lineLabelText({ dimensions: { class: 'Outlet' } }, 'class', nodes), 'Outlet', 'text that is no node stays as typed');
    assert.equal(lineLabelIsOneOf(line, 'class', ['Retail'], nodes), true, 'by name');
    assert.equal(lineLabelIsOneOf(line, 'class', ['C1'], nodes), true, 'by stored id (a view saved in the last days)');
    assert.equal(lineLabelIsOneOf(line, 'class', ['Wholesale'], nodes), false);
  });

  test('an in-place edit through the map survives the door; an empty one removes the label', () => {
    const edited = canonicalLineDimensions(withLineLabel(posted.lines[0], 'class', 'Wholesale', nodes));
    assert.deepEqual([edited.dimensions?.class, lineLabelText(edited, 'class', nodes)], ['C2', 'Wholesale']);
    // the old way (legacy field only) is undone by the door: this is what the row used to send
    const legacyOnly = canonicalLineDimensions({ ...posted.lines[0], class: 'Wholesale' });
    assert.equal(lineLabelText(legacyOnly, 'class', nodes), 'Retail');
    const cleared = canonicalLineDimensions(withLineLabel(posted.lines[0], 'class', '  ', nodes));
    assert.equal(lineLabelText(cleared, 'class', nodes), undefined);
    assert.equal(lineLabelText(cleared, 'location', nodes), 'Haifa', 'other labels stay');
  });

  test('suggestions offer names, the most used first, cached per transactions and nodes', () => {
    const txs = [posted, old, { ...posted, id: 'p2' }];
    assert.deepEqual(lineFieldSuggestions(txs, 'class', nodes), ['Retail', 'Wholesale']);
    assert.deepEqual(lineFieldSuggestions(txs, 'location', nodes), ['Haifa']);
    assert.equal(lineFieldSuggestions(txs, 'class', nodes), lineFieldSuggestions(txs, 'class', nodes));
    assert.deepEqual(lineFieldSuggestions(txs, 'class'), ['C1', 'Wholesale'], 'without nodes the stored value is all there is');
  });

  test('the list: search, class and location filters and "class:" find the stored entry by name', () => {
    const run = (searchTerm: string, filterCriteria: Partial<FilterCriteria> | null = null) => TransactionQueryEngine.query({
      normalized: LedgerEngine.normalize([posted, old, other]), filterCriteria: filterCriteria as FilterCriteria | null, searchTerm, accounts, activeView: null,
      dimensionNodes: nodes, thresholds: { avg: 0, totalVolume: 0, percentiles: { top10: 0, top25: 0, bottom10: 0 } },
    }).map(t => t.id).sort();
    assert.deepEqual(run('retail'), ['p1']);
    assert.deepEqual(run('haifa'), ['p1']);
    assert.deepEqual(run('class:wholesale'), ['o1']);
    assert.deepEqual(run('location:haifa'), ['p1']);
    assert.deepEqual(run('', { selectedClasses: ['Retail'] }), ['p1']);
    assert.deepEqual(run('', { selectedClasses: ['C1'] }), ['p1']);
    assert.deepEqual(run('', { selectedClasses: ['Wholesale', 'Retail'] }), ['o1', 'p1']);
    assert.deepEqual(run('', { selectedLocations: ['Haifa'] }), ['p1']);
    // "Unspecified" (and a view saved with '' for the first line) finds entries with no label
    assert.deepEqual(run('', { selectedClasses: ['Unspecified'] }), ['x1']);
    assert.deepEqual(run('', { selectedClasses: ['', 'Unspecified'] }), ['x1']);
    assert.deepEqual(run('', { selectedLocations: ['Unspecified'] }), ['o1', 'x1']);
  });

  test('a path under a node reads with the node\'s name; "Unassigned" typed in clears the label', () => {
    assert.equal(lineLabelText({ dimensions: { class: 'C1/Shoes' } }, 'class', nodes), 'Retail/Shoes');
    assert.equal(lineLabelText(canonicalLineDimensions(withLineLabel(posted.lines[0], 'class', 'Unassigned', nodes)), 'class', nodes), undefined);
  });

  test('names are remembered per node list: a new list answers for itself', () => {
    const renamed = nodes.map(n => (n.id === 'C1' ? { ...n, description: 'Shop' } : n));
    assert.equal(lineLabelText(posted.lines[0], 'class', nodes), 'Retail');
    assert.equal(lineLabelText(posted.lines[0], 'class', renamed), 'Shop');
    assert.equal(lineLabelText(posted.lines[0], 'class', nodes), 'Retail');
  });
});

describe('ARCH-2 step 2c: the transaction row', () => {
  beforeEach(() => { setComponentWorkspace('owner'); useLedgerStore.setState({ accounts, transactions: [posted, old], dimensionNodes: nodes, lockDate: null, lockException: null }); });
  afterEach(() => cleanup());
  const row = (tx: Transaction, onUpdate: (id: string, u: Partial<Transaction>) => void = () => {}) => render(
    <TransactionRow tx={{ ...tx, balanceCents: 0 }} isSelected={false} isSetA={false} isSetB={false} isFocused={false} isEven focusedField={null}
      onToggleSelection={() => {}} onVoid={() => {}} onUpdate={onUpdate} onCreateRule={() => {}} onProjectClick={() => {}} onSplit={() => {}}
      formatCurrency={c => String(c)} gridColumns="1fr" />,
  );

  test('shows the class and location by name, and an edit goes through the map so the door keeps it', async () => {
    const updates: Array<Partial<Transaction>> = [];
    row(posted, (_id, u) => updates.push(u));
    assert.ok(screen.getByText('Retail'));
    assert.ok(screen.getByText('Haifa'));
    assert.equal(screen.queryByText('C1'), null);
    fireEvent.click(screen.getByRole('button', { name: inlineEditName('Edit Class of Shop stock') }));
    const input = screen.getByLabelText('Class of Shop stock') as HTMLInputElement;
    assert.equal(input.value, 'Retail');
    fireEvent.change(input, { target: { value: 'Wholesale' } });
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
    const saved = canonicalEntryDimensions({ lines: updates[0].lines });
    assert.deepEqual(saved.lines?.map(l => [l.dimensions?.class, lineLabelText(l, 'class', nodes), lineLabelText(l, 'location', nodes)]), [
      ['C2', 'Wholesale', 'Haifa'], ['C2', 'Wholesale', 'Haifa'],
    ]);
  });

  test('clearing the class in the row removes it from every line; the location stays', async () => {
    const updates: Array<Partial<Transaction>> = [];
    row(posted, (_id, u) => updates.push(u));
    fireEvent.click(screen.getByRole('button', { name: inlineEditName('Edit Class of Shop stock') }));
    const input = screen.getByLabelText('Class of Shop stock') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '' } });
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
    const saved = canonicalEntryDimensions({ lines: updates[0].lines });
    assert.deepEqual(saved.lines?.map(l => [lineLabelText(l, 'class', nodes), lineLabelText(l, 'location', nodes)]), [[undefined, 'Haifa'], [undefined, 'Haifa']]);
  });
});
