import test from 'node:test';
import assert from 'node:assert/strict';
import { recentRecordLabel } from '../lib/recentRecordLabel';

test('recent records have an ID fallback when a scoped name has not loaded', () => {
  const book = { transactions: [], invoices: [], bills: [], accounts: [] };
  assert.equal(recentRecordLabel({ type: 'journalEntry', id: 'j' }, book), 'Journal entry j');
  assert.equal(recentRecordLabel({ type: 'taxRate', id: 't' }, book), 'Tax code t');
});
