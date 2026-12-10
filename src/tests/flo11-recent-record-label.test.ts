import test from 'node:test';
import assert from 'node:assert/strict';
import { recentRecordLabel } from '../lib/recentRecordLabel';

test('recent links use recognizable cached names only from the current workspace', () => {
  const book = { workspaceId: 'w', transactions: [], invoices: [], bills: [], accounts: [],
    estimates: [{ id: 'e', workspaceId: 'w', number: 'EST-27' }],
    payments: [{ id: 'p', workspaceId: 'w', number: 'PAY-2' }],
    creditNotes: [{ id: 'c', workspaceId: 'w', number: 'CR-3' }],
    vendorCredits: [{ id: 'v', workspaceId: 'w', number: 'VC-4' }],
    assets: [{ id: 'a', workspaceId: 'w', name: 'Equipment' }],
    loans: [{ id: 'l', workspaceId: 'w', lender: 'Local bank' }],
    journalEntries: [{ id: 'j', workspaceId: 'w', description: 'Adjustment' }],
    taxRates: [{ id: 't', workspaceId: 'w', name: 'Sales tax' }],
  } as unknown as Parameters<typeof recentRecordLabel>[1];
  const cases = [['estimate', 'e', 'Estimate EST-27'], ['payment', 'p', 'Payment PAY-2'],
    ['creditNote', 'c', 'Credit note CR-3'], ['vendorCredit', 'v', 'Vendor credit VC-4'],
    ['asset', 'a', 'Equipment'], ['loan', 'l', 'Local bank'], ['journalEntry', 'j', 'Adjustment'], ['taxRate', 't', 'Sales tax']] as const;
  for (const [type, id, label] of cases) {
    assert.equal(recentRecordLabel({ type, id }, book), label);
    assert.notEqual(recentRecordLabel({ type, id }, { ...book, workspaceId: 'other' }), label);
    assert.notEqual(recentRecordLabel({ type, id }, { ...book, workspaceId: null }), label);
  }
});
