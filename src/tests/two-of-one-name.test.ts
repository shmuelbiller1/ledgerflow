/** Two customers, or two suppliers, of one name are two rows wherever a report says who an entry is with. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { partyOfEntries, payeeOfEntries } from '../areas/reports/domain/partyOfEntry';
import { computeIncomeBySource } from '../lib/reportGenerators';
import type { ChartAccount, Transaction } from '../types';

const accounts = [{ id: 'sales', code: '4000', name: 'Sales', type: 'income' }, { id: 'ar', code: '1100', name: 'Owed to us', type: 'asset' }] as unknown as ChartAccount[];
const sale = (id: string, amountCents: number, metadata: object, payee?: string) => ({ id, date: '2026-03-01', status: 'completed', type: 'actual', currency: 'USD', description: `Invoice ${id}`, metadata, ...(payee ? { payee } : {}),
  lines: [{ accountId: 'ar', amountCents }, { accountId: 'sales', amountCents: -amountCents }] }) as unknown as Transaction;
const entries = [sale('a', 100, { customerId: 'c1' }), sale('b', 250, { invoiceId: 'i2' }), sale('c', 40, { customerId: 'c3' }), sale('d', 7, {}, 'dana reed')];
const papers = (more: [object, object] = [{}, {}]) => ({ invoices: [{ id: 'i2', customerId: 'c2', customerName: 'Dana Reed' }], customers: [
  { id: 'c2', name: 'Dana Reed', createdAt: '2026-02-01', ...more[1] }, { id: 'c1', name: 'Dana Reed', createdAt: '2026-01-01', ...more[0] }, { id: 'c3', name: 'Fern Mill' }] });

test('each of the two has its own income, told apart by email or else by number; a bare name is neither of them', () => {
  const rows = (books: ReturnType<typeof papers>) => Object.fromEntries(computeIncomeBySource(accounts, entries, undefined, undefined, 'USD', books).map(r => [r.source, r.totalAmountCents]));
  const numbered = rows(papers());
  assert.deepEqual([numbered['Dana Reed (1)'], numbered['Dana Reed (2)'], numbered['Fern Mill']], [100, 250, 40]);
  assert.equal(Object.values(numbered).reduce((a, b) => a + b, 0), 397, 'the rows add up to the income');
  const mailed = rows(papers([{ email: 'dana@north.example' }, { email: 'dana@south.example' }]));
  assert.deepEqual([mailed['Dana Reed (dana@north.example)'], mailed['Dana Reed (dana@south.example)']], [100, 250]);
  assert.deepEqual(rows(papers([{ email: 'same@example.test' }, { email: 'Same@example.test' }])), numbered, 'one address for both tells nothing');
});

test('the pivot and the customer and supplier tools name them the same way', () => {
  const of = partyOfEntries('customer', papers(), entries), payee = payeeOfEntries(papers(), entries);
  assert.deepEqual(entries.map(of), ['Dana Reed (1)', 'Dana Reed (2)', 'Fern Mill', 'Dana Reed']);
  assert.deepEqual(entries.map(payee), ['Dana Reed (1)', 'Dana Reed (2)', 'Fern Mill', 'dana reed']);
  const bills = [sale('x', 1, { vendorId: 'v1' }), sale('y', 1, { vendorId: 'v2' })];
  assert.deepEqual(bills.map(partyOfEntries('vendor', { vendors: [{ id: 'v1', name: 'Oak Supply' }, { id: 'v2', name: 'oak supply ' }] }, bills)), ['Oak Supply (1)', 'oak supply (2)']);
});
