/** OR-3: an owner's own fields on journal entries are found by the search of the journal and of the Query page, and are in the file. */
import './helpers/dom';
import test from 'node:test';
import assert from 'node:assert/strict';
import { currentLabelColumns } from '../lib/currentLabelColumns';
import { entryMatches } from '../lib/entryQuery';
import { TransactionQueryEngine } from '../lib/TransactionQueryEngine';
import { LedgerEngine } from '../kernel/ledger/LedgerEngine';
import { useAuthStore } from '../stores/useAuthStore';
import type { Transaction } from '../types';

const entry = (id: string, customFields?: Record<string, unknown>): Transaction => ({
  id, workspaceId: 'w1', date: '2026-11-02', description: `Entry ${id}`, status: 'posted', currency: 'JPY', totalAmountCents: 500,
  lines: [{ accountId: 'a', accountName: 'Rent', amountCents: 500 }, { accountId: 'b', accountName: 'Bank', amountCents: -500 }],
  ...(customFields ? { metadata: { customFields } } : {}),
} as unknown as Transaction);
const entries = [entry('one', { vessel: 'Blue Heron', crates: 0 }), entry('two')];

test('the journal search and the Query page find an entry by what its own field holds', () => {
  const found = TransactionQueryEngine.query({
    normalized: LedgerEngine.normalize(entries), filterCriteria: null, searchTerm: 'heron', accounts: [], activeView: undefined, dimensionNodes: [], dimensions: [],
    thresholds: { avg: 0, totalVolume: 0, percentiles: { top10: 0, top25: 0, bottom10: 0 } }, userUid: 'u1', currency: 'JPY',
  });
  assert.deepEqual(found.map(tx => tx.id), ['one']);
  assert.deepEqual(entries.map(tx => entryMatches(tx, { searchTerm: 'blue heron' }, 'JPY')), [true, false]);
  assert.equal(entryMatches(entries[0], { searchTerm: 'vessel' }, 'JPY'), false, 'the name of a field is not what an entry holds');
});

test('the file has a column for each own field of an entry, after the labels', () => {
  useAuthStore.setState({ currentWorkspaceId: 'w1', workspaces: [{ id: 'w1', uid: 'u1', name: 'W', currency: 'JPY', dimensions: [{ id: 'region', name: 'Region' }], customFields: [
    { id: '1', entityType: 'journal', key: 'vessel', label: 'Vessel', type: 'text' }, { id: '2', entityType: 'journal', key: 'crates', label: 'Crates', type: 'number' },
    { id: '3', entityType: 'bill', key: 'pallet', label: 'Pallet', type: 'text' },
  ] }] as never });
  const columns = currentLabelColumns();
  assert.deepEqual(columns.headers, ['Region', 'Vessel', 'Crates']);
  assert.deepEqual(entries.map(tx => columns.cells(tx)), [['', 'Blue Heron', 0], ['', '', '']]);
});
