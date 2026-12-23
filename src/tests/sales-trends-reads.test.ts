/** Sales trends asks about every customer in every month: it reads the ledger entries once for that, not each time. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { salesTrends } from '../lib/documentTrends';
import { buildSampleBusinessYear } from '../lib/sampleBusinessYear';
import type { Transaction } from '../types';

test('the entries are read a few times, however many customers and months there are', () => {
  const year = buildSampleBusinessYear({ year: 2026 });
  let reads = 0;
  const transactions = new Proxy(year.transactions, {
    get(target, key, receiver) { if (key === Symbol.iterator) reads++; return Reflect.get(target, key, receiver) as unknown; },
  }) as Transaction[];
  const input = { customers: year.customers, invoices: year.invoices, creditNotes: year.creditNotes, items: year.inventory, transactions, accounts: year.accounts, baseCurrency: year.workspace.currency! };
  const credited = new Set(year.creditNotes.map(note => note.customerId)).size;
  for (const group of ['customer', 'item'] as const) {
    reads = 0;
    const rows = salesTrends(input, '2026-12-31', group);
    assert.ok(rows.length > 12, group);
    // two passes for the posted costs, and three for the returns of each credit note that counts in a slice
    assert.ok(reads <= 2 + 3 * year.creditNotes.length, `${group}: ${reads} reads for ${year.customers.length} customers, ${credited} with credit notes`);
    // the same figures as asking month by month without sharing anything
    assert.deepEqual(rows, salesTrends({ ...input, transactions: year.transactions }, '2026-12-31', group), group);
  }
});
