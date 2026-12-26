/** Two customers, or two suppliers, of one name are two rows wherever a report says who an entry is with. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { partyOfEntries, payeeOfEntries } from '../areas/reports/domain/partyOfEntry';
import { computeIncomeBySource } from '../lib/reportGenerators';
import type { ChartAccount, Transaction, Vendor } from '../types';
import { projectSuppliers } from '../areas/reports/domain/projectSuppliers';
import { computeTransactionsByCustomer, computeTransactionsByVendor } from '../server/reports/partyReports';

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

test('a number made up for one of two is never what a third is really called', () => {
  const third = { id: 'c4', name: 'Dana Reed (1)', createdAt: '2026-03-01' }, books = papers(), all = { ...books, customers: [...books.customers, third] };
  const rows = computeIncomeBySource(accounts, [...entries, sale('e', 300, { customerId: 'c4' })], undefined, undefined, 'USD', all).map(r => [r.source, r.totalAmountCents]);
  assert.deepEqual(rows.filter(([, cents]) => [100, 250, 300].includes(cents as number)).sort((a, b) => Number(a[1]) - Number(b[1])), [['Dana Reed (2)', 100], ['Dana Reed (3)', 250], ['Dana Reed (1)', 300]]);
});

test('the pivot and the customer and supplier tools name them the same way', () => {
  const of = partyOfEntries('customer', papers(), entries), payee = payeeOfEntries(papers(), entries);
  assert.deepEqual(entries.map(of), ['Dana Reed (1)', 'Dana Reed (2)', 'Fern Mill', 'Dana Reed']);
  assert.deepEqual(entries.map(payee), ['Dana Reed (1)', 'Dana Reed (2)', 'Fern Mill', 'dana reed']);
  const bills = [sale('x', 1, { vendorId: 'v1' }), sale('y', 1, { vendorId: 'v2' })];
  assert.deepEqual(bills.map(partyOfEntries('vendor', { vendors: [{ id: 'v1', name: 'Oak Supply' }, { id: 'v2', name: 'oak supply ' }] }, bills)), ['Oak Supply (1)', 'oak supply (2)']);
});

test('transactions by customer and by supplier: today\'s name for all of one\'s documents, and two of one name apart', () => {
  const sent = { date: '2026-03-01', status: 'sent', currency: 'USD', amountCents: 100 }, customers = [...papers().customers.slice(0, 2), { id: 'c3', name: 'Fern & Mill' }];
  const rows = computeTransactionsByCustomer(customers as never, [{ ...sent, id: 'i1', customerId: 'c1', customerName: 'Dana Reed' }, { ...sent, id: 'i2', customerId: 'c2', customerName: 'Dana Reed' }, { ...sent, id: 'i3', customerId: 'c3', customerName: 'Fern Mill' }, { ...sent, id: 'i4', customerId: 'gone', customerName: 'Old Friend' }] as never,
    [{ ...sent, id: 'p3', status: 'posted', direction: 'received', contactId: 'c3', contactName: 'Fern Mill' }] as never, [], 'USD');
  assert.deepEqual(rows.map(r => [r.id, r.partyName]).sort(), [['i1', 'Dana Reed (1)'], ['i2', 'Dana Reed (2)'], ['i3', 'Fern & Mill'], ['i4', 'Old Friend'], ['p3', 'Fern & Mill']]);
  const bills = computeTransactionsByVendor([{ id: 'v1', name: 'Oak & Co' }] as never, [{ ...sent, id: 'b1', status: 'approved', vendorId: 'v1', vendorName: 'Oak Supply' }] as never, [{ ...sent, id: 'p1', status: 'posted', direction: 'made', contactId: 'v1', contactName: 'Oak Supply' }] as never, [], 'USD');
  assert.deepEqual([...new Set(bills.map(r => r.partyName))], ['Oak & Co']);
});

test('a project\'s suppliers: each has the project\'s share of its bills, a payment adds nothing, two of one name have their own', () => {
  const books = [{ id: 'cost', code: '5000', name: 'Materials', type: 'expense' }, { id: 'ap', code: '2000', name: 'We owe', type: 'liability' }, { id: 'bank', code: '1010', name: 'Bank', type: 'asset' }] as unknown as ChartAccount[];
  const entry = (id: string, metadata: object, lines: object[]) => ({ id, date: '2026-03-01', status: 'completed', type: 'actual', currency: 'USD', description: id, metadata, lines }) as unknown as Transaction;
  const on = (project: string) => ({ dimensions: { project } });
  const transactions = [
    entry('bill', { billId: 'b1' }, [{ accountId: 'cost', amountCents: 300, ...on('j1') }, { accountId: 'cost', amountCents: 700, ...on('j2') }, { accountId: 'ap', amountCents: -1000 }]),
    entry('paid', { billId: 'b1', vendorId: 'v1' }, [{ accountId: 'ap', amountCents: 1000, ...on('j1') }, { accountId: 'bank', amountCents: -1000, ...on('j1') }]),
    entry('credit', { vendorId: 'v1' }, [{ accountId: 'ap', amountCents: 50 }, { accountId: 'cost', amountCents: -50, ...on('j1') }]),
    entry('other', { vendorId: 'v2' }, [{ accountId: 'cost', amountCents: 90, ...on('j1') }, { accountId: 'bank', amountCents: -90 }]),
  ];
  const vendors = [{ id: 'v1', name: 'Oak Supply', createdAt: '2026-01-01' }, { id: 'v2', name: 'Oak Supply', createdAt: '2026-02-01' }, { id: 'v3', name: 'Elm Yard' }, { id: 'v4', name: 'Nobody' }] as unknown as Vendor[];
  const found = projectSuppliers('j1', vendors, { bills: [{ id: 'b1', vendorId: 'v1' }, { id: 'b3', vendorId: 'v3', projectId: 'j1' }] }, { transactions, accounts: books, nodes: [], projects: [{ id: 'j1', name: 'Barn' }, { id: 'j2', name: 'Loft' }] as never, homeCurrency: 'USD' });
  assert.deepEqual(found.map(f => [f.vendor.id, f.vendor.name, f.costCents]), [['v1', 'Oak Supply (1)', 250], ['v2', 'Oak Supply (2)', 90], ['v3', 'Elm Yard', 0]]);
});
