/**
 * Audit of #1570: a default, a contact, a copied document or a change of currency never turns the number on the form
 * into another amount ($100.00 is not ¥10,000), and a document in another currency is never booked one for one by accident.
 */
import './helpers/dom';
import { stubFetchWithBodies } from './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount, makeCustomer, makeInvoice, makeVendor } from './fixtures';
import { documentInCurrency, lineInCurrency, mustAskForRate, sameNumberIn } from '../lib/documentCurrencyChange';
import { savePersonalCurrency } from '../lib/personalCurrency';
import { draftKey } from '../hooks/useFormDraft';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import InvoiceModal from '../components/sales/InvoiceModal';
import BillModal from '../components/purchases/BillModal';
import JournalEntryModal from '../components/ledger/JournalEntryModal';
import ReceivePaymentModal from '../components/sales/ReceivePaymentModal';
import type { Bill, InventoryItem, Invoice } from '../types';

const WS = 'component-workspace', UID = 'test-user';
const accounts = [makeChartAccount({ id: 'rev', name: 'Sales', type: 'income' }), makeChartAccount({ id: 'exp', name: 'Supplies', type: 'expense' }), makeChartAccount({ id: 'bank', name: 'Checking', type: 'asset', category: 'Cash' })];
const customers = [makeCustomer({ id: 'c-cad', name: 'Maple', currency: 'CAD' }), makeCustomer({ id: 'c-none', name: 'Plain Buyer' }), makeCustomer({ id: 'c-jpy', name: 'Kyoto', currency: 'JPY' })];
const vendors = [makeVendor({ id: 'v-cad', name: 'Maple Supply', currency: 'CAD' }), makeVendor({ id: 'v-none', name: 'Plain Supply' })];
const line = (cents: number) => ({ id: 'l', description: 'Work', quantity: 1, rateCents: cents, amountCents: cents, accountId: 'rev' });
const split = (cents: number) => ({ id: 's', description: 'Paper', amountCents: cents, accountId: 'exp' });
const set = (id: string, value: string) => fireEvent.change(document.getElementById(id)!, { target: { value } });
const value = (id: string) => (document.getElementById(id) as HTMLInputElement).value;
const change = (label: string, to: string) => fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value: to } });
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
let calls: ReturnType<typeof stubFetchWithBodies>;
let saved: Array<Record<string, unknown>>;

beforeEach(() => {
  localStorage.clear();
  saved = [];
  calls = stubFetchWithBodies(200, {});
  const ws = setComponentWorkspace('owner', 'USD');
  ws.dimensions = [{ id: 'entity', name: 'Company' }];
  useAuthStore.setState({ workspaces: [ws] });
  markComponentCollectionsLoaded('inventory', 'invoices', 'bills', 'accounts', 'taxRates', 'transactions', 'customers', 'vendors');
  useLedgerStore.setState({ accounts, customers, vendors, inventory: [], bills: [], invoices: [], transactions: [], taxRates: [], dimensionNodes: [{ id: 'J', dimensionId: 'entity', description: 'Kyoto Office', defaultCurrency: 'JPY' }] });
});
afterEach(() => { cleanup(); localStorage.clear(); });

const invoice = (initialInvoice?: Partial<Invoice>) =>
  render(<InvoiceModal isOpen onClose={() => {}} onSave={v => { saved.push(v as Record<string, unknown>); }} customers={customers} accounts={accounts} initialInvoice={initialInvoice} />);
const bill = (initialBill?: Partial<Bill>) =>
  render(<BillModal isOpen onClose={() => {}} onSave={v => { saved.push(v as Record<string, unknown>); }} vendors={vendors} accounts={accounts} initialBill={initialBill} />);

test('the same number in another currency, whatever its decimals; prices, discount and total agree', () => {
  assert.equal(sameNumberIn(10_000, 'USD', 'JPY'), 100);
  assert.equal(sameNumberIn(100, 'JPY', 'KWD'), 100_000);
  assert.equal(sameNumberIn(10_050, 'USD', 'EUR'), 10_050);
  assert.deepEqual(lineInCurrency({ ...line(1_000), quantity: 3, amountCents: 3_000 }, 'USD', 'JPY'), { ...line(10), quantity: 3, amountCents: 30 });
  const document = documentInCurrency({ currency: 'EUR', exchangeRate: 1.1, discountCents: 5_000, metadata: { note: 'x', rateUsed: { rate: 1.1 } } }, 'EUR', 'JPY');
  assert.deepEqual(document, { currency: 'JPY', exchangeRate: 1, discountCents: 50, metadata: { note: 'x' } });
});

test('a rate is asked for unless it is a draft or a document already booked at it', () => {
  const ask = (over: Partial<Parameters<typeof mustAskForRate>[0]>) => mustAskForRate({ document: { exchangeRate: 1 }, currency: 'EUR', home: 'USD', savingAs: 'sent', ...over });
  assert.equal(ask({}), true);
  assert.equal(ask({ savingAs: 'draft' }), false);
  assert.equal(ask({ currency: 'USD' }), false);
  assert.equal(ask({ document: { exchangeRate: 1, metadata: { rateUsed: { rate: 1 } } } }), false, 'typed on purpose');
  assert.equal(ask({ saved: { id: 'i', status: 'sent', currency: 'EUR', exchangeRate: 1 } }), false, 'booked already');
  assert.equal(ask({ saved: { id: 'i', status: 'draft', currency: 'EUR', exchangeRate: 1 } }), true, 'a draft being issued is booked now');
  assert.equal(ask({ saved: { id: 'i', status: 'sent', currency: 'EUR', exchangeRate: 1.1 } }), true, 'its rate was cleared');
});

test('going to another currency and back keeps a saved document\'s rate', async () => {
  invoice({ id: 'i', number: 'INV-1', customerId: 'c-none', customerName: 'Plain Buyer', status: 'sent', currency: 'EUR', exchangeRate: 1.1, items: [line(10_000)], amountCents: 10_000 });
  set('inv-currency', 'GBP');
  assert.equal(value('inv-exchange-rate'), '');
  await press('Save & Close');
  assert.equal(saved.length, 0, 'GBP has no rate yet');
  set('inv-currency', 'EUR');
  await press('Save & Close');
  assert.deepEqual([saved[0]?.currency, saved[0]?.exchangeRate], ['EUR', 1.1]);
  cleanup();
  bill({ id: 'b', number: 'B-1', vendorId: 'v-none', vendorName: 'Plain Supply', status: 'pending', currency: 'EUR', exchangeRate: 1.1, splits: [split(10_000)], amountCents: 10_000 });
  set('bill-currency', 'GBP');
  set('bill-currency', 'EUR');
  assert.equal(value('bill-exchange-rate'), '1.1');
});

test('a document opened with amounts and no currency stays in the company\'s', () => {
  savePersonalCurrency(UID, WS, 'JPY');
  invoice({ customerId: 'c-none', customerName: 'Plain Buyer', items: [line(10_000)] });
  assert.equal(value('inv-currency'), 'USD');
  cleanup();
  bill({ vendorId: 'v-none', vendorName: 'Plain Supply', splits: [split(10_000)] });
  assert.equal(value('bill-currency'), 'USD');
});

test('picking a contact keeps a currency the person chose, and the number they typed', () => {
  savePersonalCurrency(UID, WS, 'JPY');
  bill();
  assert.equal(value('bill-currency'), 'JPY');
  set('bill-currency', 'USD');
  change('Vendor', 'v-none');
  assert.equal(value('bill-currency'), 'USD');
  change('Vendor', 'v-cad');
  assert.equal(value('bill-currency'), 'USD', 'chosen by hand wins over the contact');
  cleanup();
  localStorage.clear();
  invoice({ items: [line(10_000)] });
  change('Customer', 'Kyoto');
  assert.equal(value('inv-currency'), 'JPY', 'the contact\'s own currency');
  assert.match(document.body.textContent || '', /¥100(?!,)/, '100 stays 100');
  change('Customer', 'Somebody New');
  assert.equal(value('inv-currency'), 'USD', 'it goes with the contact');
  assert.match(document.body.textContent || '', /\$100\.00/);
});

test('"Same as last time" brings the last invoice\'s currency with its amounts', async () => {
  savePersonalCurrency(UID, WS, 'JPY');
  useLedgerStore.setState({ invoices: [makeInvoice({ workspaceId: WS, id: 'old', number: 'INV-0', customerId: 'c-none', status: 'paid', date: '2026-08-01', amountCents: 10_000, items: [line(10_000)] })] });
  invoice();
  change('Customer', 'Plain Buyer');
  assert.equal(value('inv-currency'), 'JPY');
  fireEvent.click(screen.getByRole('button', { name: /last/i }));
  assert.equal(value('inv-currency'), 'USD');
  assert.match(document.body.textContent || '', /\$100\.00/);
});

test('a discount already typed keeps a label\'s default away', () => {
  invoice();
  change('Discount (USD)', '50');
  fireEvent.click(screen.getByRole('button', { name: /Labels for line 1/ }));
  change('Company for line 1', 'J');
  assert.equal(value('inv-currency'), 'USD');
});

test('a catalogue price is worked out at the invoice\'s rate, and left empty while there is none', () => {
  useLedgerStore.setState({ inventory: [{ id: 'i', uid: 'u', workspaceId: WS, sku: 'D', reorderPoint: 0, createdAt: '', name: 'Desk', itemType: 'service', unitPriceCents: 10_000, unitCostCents: 0, quantityAtHand: 0 } as InventoryItem] });
  invoice({ customerId: 'c-none', customerName: 'Plain Buyer' });
  set('inv-currency', 'JPY');
  change('Item / Description', 'Desk');
  assert.equal((screen.getByLabelText(/^Rate/) as HTMLInputElement).value, '0');
  change('Item / Description', '');
  set('inv-exchange-rate', '0.008');
  change('Item / Description', 'Desk');
  assert.equal((screen.getByLabelText(/^Rate/) as HTMLInputElement).value, '12500', '$100 at $0.008 a yen');
});

test('a cleared rate is no rate, and a rate being typed is not rewritten', async () => {
  invoice({ customerId: 'c-none', customerName: 'Plain Buyer', currency: 'EUR', items: [line(10_000)] });
  for (const text of ['0', '0.7', '0.75']) { set('inv-exchange-rate', text); assert.equal(value('inv-exchange-rate'), text); }
  set('inv-exchange-rate', '');
  await press('Save & Close');
  assert.equal(saved.length, 0);
  set('inv-exchange-rate', '1');
  set('inv-currency', 'GBP');
  await press('Save & Close');
  assert.equal(saved.length, 0, 'the 1 was typed for EUR');
  set('inv-currency', 'EUR');
  await press('Save & Close');
  assert.deepEqual([saved[0]?.currency, saved[0]?.exchangeRate], ['EUR', 1]);
});

test('a journal draft comes back in the currency it was typed in; a template keeps the book\'s', async () => {
  savePersonalCurrency(UID, WS, 'JPY');
  const kept = (currency?: string) => localStorage.setItem(draftKey('journal-entry', WS, undefined, UID), JSON.stringify({ savedAt: Date.now(), value: {
    description: 'Rent', date: '2026-12-01', reference: '', ...(currency ? { currency, exchangeRate: 1.2 } : {}),
    lines: [{ id: 'a', accountId: 'exp', accountName: '', description: '', debit: 500_000, credit: 0, amountCents: 500_000 }, { id: 'b', accountId: 'bank', accountName: '', description: '', debit: 0, credit: 500_000, amountCents: -500_000 }] } }));
  const open = () => render(<JournalEntryModal isOpen onClose={() => {}} user={useAuthStore.getState().user!} accounts={accounts} workspaceId={WS} />);
  for (const [currency, shown] of [[undefined, 'USD'], ['EUR', 'EUR']] as const) {
    kept(currency);
    open();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Continue/ })); });
    assert.equal(value('je-currency'), shown);
    assert.equal(value('je-line-debit-0'), '5000');
    cleanup(); localStorage.removeItem(draftKey('journal-entry', WS, undefined, UID));
  }
});

test('the bank\'s amount belongs to one payment: another amount or contact starts from the estimate again', async () => {
  useLedgerStore.setState({ invoices: [
    makeInvoice({ workspaceId: WS, id: 'i1', number: 'INV-1', customerId: 'c-none', status: 'sent', currency: 'EUR', exchangeRate: 1.08, amountCents: 10_000, date: '2026-08-01' }),
  ] });
  render(<ReceivePaymentModal isOpen onClose={() => {}} defaultContactId="c-none" defaultDocumentId="i1" />);
  const bank = await screen.findByLabelText('Your bank received (USD)') as HTMLInputElement;
  fireEvent.change(bank, { target: { value: '110' } });
  assert.equal(value('pay-day-rate'), '1.1');
  set('pay-amount', '50'); set('alloc-i1', '50');
  assert.notEqual(value('pay-bank-amount'), '110');
  assert.ok(screen.getByText('An estimate. Type the real amount from your bank.'));
  // applied to nothing, the server takes the money in the books' currency, and the form says so
  set('alloc-i1', '');
  assert.ok(screen.getByLabelText(/Payment Amount \(USD\)/));
  assert.equal(document.getElementById('pay-bank-amount'), null);
  await waitFor(() => assert.ok(calls.length >= 0));
});
