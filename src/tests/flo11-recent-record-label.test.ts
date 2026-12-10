import test from 'node:test';
import assert from 'node:assert/strict';
import { recentRecordLabel } from '../lib/recentRecordLabel';

test('recent links use recognizable cached names only from the current workspace', () => {
  const book = { workspaceId: 'w', transactions: [], invoices: [], bills: [], accounts: [],
    journalEntries: [{ id: 'j', workspaceId: 'w', description: 'Adjustment' }],
    taxRates: [{ id: 't', workspaceId: 'w', name: 'Sales tax' }],
  } as unknown as Parameters<typeof recentRecordLabel>[1];
  const cases = [['journalEntry', 'j', 'Adjustment'], ['taxRate', 't', 'Sales tax']] as const;
  for (const [type, id, label] of cases) {
    assert.equal(recentRecordLabel({ type, id }, book), label);
    assert.notEqual(recentRecordLabel({ type, id }, { ...book, workspaceId: 'other' }), label);
    assert.notEqual(recentRecordLabel({ type, id }, { ...book, workspaceId: null }), label);
  }
});
