/**
 * Audit of #1570: a default, a contact, a copied document or a change of currency never turns the number on the form
 * into another amount ($100.00 is not ¥10,000), and a document in another currency is never booked one for one by accident.
 */
import './helpers/dom';
import { stubFetchWithBodies } from './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount, makeCustomer, makeInvoice, makeVendor } from './fixtures';
import { balancedInCurrency, documentInCurrency, linesInCurrency, mustAskForRate, sameNumberIn } from '../lib/documentCurrencyChange';
import { savePersonalCurrency } from '../lib/personalCurrency';
import { draftKey } from '../lib/formDrafts';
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
let saved: Array<Record<string, unknown>>;

beforeEach(() => {
  localStorage.clear();
  saved = [];
  stubFetchWithBodies(200, {});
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
  assert.deepEqual(linesInCurrency([{ ...line(1_000), quantity: 3, amountCents: 3_000 }], { from: 'USD', to: 'JPY' }), [{ ...line(10), quantity: 3, amountCents: 30 }]);
  const document = documentInCurrency({ currency: 'EUR', exchangeRate: 1.1, discountCents: 5_000, metadata: { note: 'x', rateUsed: { rate: 1.1 } } }, { from: 'EUR', to: 'JPY' });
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
  for (const status of ['rejected', 'void', 'cancelled']) assert.equal(ask({ saved: { id: 'i', status, currency: 'EUR', exchangeRate: 1 } }), true, `${status} has no entry yet`);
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
  assert.ok(screen.getByText(/Not applied to a document, so this amount is in USD/));
});

test('"Apply to oldest first" applies the amount in the document\'s currency, whatever its decimals', async () => {
  useLedgerStore.setState({ invoices: [
    makeInvoice({ workspaceId: WS, id: 'usd', number: 'INV-0', customerId: 'c-none', status: 'sent', currency: 'USD', amountCents: 10_000, date: '2026-07-01' }),
    makeInvoice({ workspaceId: WS, id: 'yen', number: 'INV-1', customerId: 'c-none', status: 'sent', currency: 'JPY', exchangeRate: 0.008, amountCents: 5_000, date: '2026-08-01' }),
  ] });
  render(<ReceivePaymentModal isOpen onClose={() => {}} defaultContactId="c-none" defaultDocumentId="yen" />);
  await screen.findByLabelText('Your bank received (USD)');
  set('alloc-yen', '');
  fireEvent.click(screen.getByRole('button', { name: /oldest first/i }));
  assert.equal(value('alloc-yen'), '5000');
  assert.equal(value('alloc-usd'), '', 'one payment is one currency');
  assert.ok(screen.getByLabelText(/Payment Amount \(JPY\)/));
});

test('a rate typed for one contact\'s payment is not used for another\'s', async () => {
  useLedgerStore.setState({ invoices: [
    makeInvoice({ workspaceId: WS, id: 'i1', number: 'INV-1', customerId: 'c-none', status: 'sent', currency: 'EUR', exchangeRate: 1.08, amountCents: 10_000, date: '2026-08-01' }),
    makeInvoice({ workspaceId: WS, id: 'i2', number: 'INV-2', customerId: 'c-jpy', status: 'sent', currency: 'JPY', exchangeRate: 0.008, amountCents: 10_000, date: '2026-08-01' }),
  ] });
  render(<ReceivePaymentModal isOpen onClose={() => {}} defaultContactId="c-none" defaultDocumentId="i1" />);
  await screen.findByLabelText('Your bank received (USD)');
  set('pay-day-rate', '1.1');
  assert.equal(value('pay-day-rate'), '1.1');
  set('pay-contact', 'c-jpy'); set('pay-amount', '10000'); set('alloc-i2', '10000');
  assert.notEqual(value('pay-day-rate'), '1.1');
});

test('passing through a currency with no decimals gives every amount back exactly', async () => {
  // typing "Kyoto Labs" passes through the customer "Kyoto", whose currency is yen
  invoice({ items: [line(10_055)] });
  change('Customer', 'Kyoto');
  assert.match(document.body.textContent || '', /¥101/);
  change('Customer', 'Kyoto Labs');
  await press('Save & Close');
  assert.equal(saved[0]?.amountCents, 10_055);
  cleanup();
  bill({ splits: [split(10_055)] });
  useLedgerStore.setState({ vendors: [...vendors, makeVendor({ id: 'v-jpy', name: 'Kyoto Supply', currency: 'JPY' })] });
  set('bill-currency', 'JPY'); set('bill-currency', 'KWD'); set('bill-currency', 'USD');
  change('Vendor', 'v-none');
  await press('Save & Close');
  assert.equal(saved[1]?.amountCents, 10_055);
});

test('an amount that was not quantity × price stays as it was; one typed over in between counts as typed', () => {
  // a time entry (20 minutes at 100.00), a line reduced by hand, a line with no price
  const lines = [{ ...line(10_000), id: 'a', quantity: 0.33, amountCents: 3_333 }, { ...line(10_000), id: 'b', amountCents: 9_000 }, { ...line(0), id: 'c', amountCents: 5_000 }, { ...line(1_055), id: 'd', quantity: 3, amountCents: 3_165 }];
  assert.deepEqual(linesInCurrency(lines, { from: 'USD', to: 'EUR' }), lines);
  const keep = {};
  const yen = linesInCurrency(lines, { from: 'USD', to: 'JPY', keep });
  assert.deepEqual(yen.map(l => l.amountCents), [33, 90, 50, 33]);
  assert.deepEqual(linesInCurrency(yen, { from: 'JPY', to: 'USD', kept: keep }), lines);
  const edited = yen.map(l => (l.id === 'b' ? { ...l, rateCents: 80, amountCents: 80 } : l));
  assert.deepEqual(linesInCurrency(edited, { from: 'JPY', to: 'USD', kept: keep }).map(l => l.amountCents), [3_333, 8_000, 5_000, 3_165]);
  const doubled = yen.map(l => (l.id === 'd' ? { ...l, quantity: 6, amountCents: 66 } : l));
  assert.equal(linesInCurrency(doubled, { from: 'JPY', to: 'USD', kept: keep })[3].amountCents, 6_330, 'the price is still 10.55');
});

test('a template kept from a dinar entry still balances', () => {
  const row = (debit: number, credit: number) => ({ debit, credit, amountCents: debit || -credit });
  const kept = balancedInCurrency([row(335, 0), row(335, 0), row(0, 670)], { from: 'KWD', to: 'USD' });
  assert.equal(kept.reduce((sum, l) => sum + l.debit - l.credit, 0), 0);
  assert.deepEqual(kept.map(l => l.amountCents), kept.map(l => l.debit || -l.credit));
});

test('a catalogue price follows the currency and the rate until the person types a price', async () => {
  useLedgerStore.setState({ inventory: [{ id: 'i', uid: 'u', workspaceId: WS, sku: 'D', reorderPoint: 0, createdAt: '', name: 'Desk', itemType: 'service', unitPriceCents: 10_000, unitCostCents: 0, quantityAtHand: 0 } as InventoryItem] });
  const price = () => (screen.getByLabelText(/^Rate/) as HTMLInputElement).value;
  invoice({ customerId: 'c-none', customerName: 'Plain Buyer' });
  change('Item / Description', 'Desk');
  set('inv-currency', 'JPY');
  assert.equal(price(), '0', 'no rate, no price');
  await press('Save & Close');
  assert.equal(saved.length, 0);
  set('inv-exchange-rate', '0.008');
  assert.equal(price(), '12500');
  set('inv-exchange-rate', '0.01');
  assert.equal(price(), '10000');
  set('inv-currency', 'USD');
  assert.equal(Number(price()), 100);
  set('inv-currency', 'JPY');
  assert.equal(price(), '10000', 'its rate came back with it');
  change(`Rate (JPY)`, '9000');
  set('inv-exchange-rate', '0.02');
  assert.equal(price(), '9000');
});

test('a dialog that stays open for the next order starts without the last one\'s currency and rate', async () => {
  const props = { onClose: () => {}, vendors, accounts, onSave: (v: unknown) => { saved.push(v as Record<string, unknown>); } };
  const order = (currency?: string) => ({ vendorId: 'v-none', vendorName: 'Plain Supply', splits: [split(10_000)], ...(currency ? { currency } : {}) });
  const view = render(<BillModal {...props} isOpen initialBill={order('EUR')} />);
  set('bill-exchange-rate', '1.1');
  view.rerender(<BillModal {...props} isOpen={false} initialBill={undefined} />);
  view.rerender(<BillModal {...props} isOpen initialBill={order('GBP')} />);
  assert.equal(value('bill-currency'), 'GBP');
  assert.equal(value('bill-exchange-rate'), '');
  await press('Save & Close');
  assert.equal(saved.length, 0);
  view.rerender(<BillModal {...props} isOpen={false} initialBill={undefined} />);
  view.rerender(<BillModal {...props} isOpen initialBill={order()} />);
  assert.equal(value('bill-currency'), 'USD');
});

test('an unsaved invoice taken back keeps the currency chosen and the rate typed', async () => {
  savePersonalCurrency(UID, WS, 'JPY');
  const keep = (over: Record<string, unknown>) => localStorage.setItem(draftKey('invoice', WS, undefined, UID), JSON.stringify({ savedAt: Date.now(), value: { memo: '', terms: '', currencyPicked: true, items: [line(0)], ...over } }));
  const resume = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Continue$/ })); });
  keep({ invoice: { currency: 'EUR', exchangeRate: 1.2, metadata: { rateUsed: { rate: 1.2, source: 'typed' } } } });
  useLedgerStore.setState({ invoices: [makeInvoice({ workspaceId: WS, id: 'old', customerId: 'c-cad', status: 'paid', currency: 'EUR', exchangeRate: 1.3, date: '2026-08-01' })] });
  invoice();
  await resume();
  await act(async () => { await new Promise(done => setTimeout(done, 20)); });
  assert.equal(value('inv-exchange-rate'), '1.2');
  change('Customer', 'Kyoto');
  assert.equal(value('inv-currency'), 'EUR');
  cleanup();
  keep({ invoice: { currency: 'USD', exchangeRate: 1 } });
  invoice();
  await resume();
  assert.equal(value('inv-currency'), 'USD', 'chosen by hand, so the personal default stays away');
});

test('a journal entry opened again does not keep the last one\'s typed rate', () => {
  savePersonalCurrency(UID, WS, 'EUR');
  const journal = (isOpen: boolean) => <JournalEntryModal isOpen={isOpen} onClose={() => {}} user={useAuthStore.getState().user!} accounts={accounts} workspaceId={WS} />;
  const view = render(journal(true));
  const rate = () => document.getElementById('je-fx-rate') as HTMLInputElement;
  fireEvent.change(rate(), { target: { value: '1.5' } });
  view.rerender(journal(false));
  view.rerender(journal(true));
  assert.notEqual(rate().value, '1.5');
});

const DESK = { id: 'desk', uid: 'u', workspaceId: WS, sku: 'D', reorderPoint: 0, createdAt: '', name: 'Desk', itemType: 'stock', unitPriceCents: 10_000, unitCostCents: 0, quantityAtHand: 5 } as InventoryItem;
const typeRate = (text: string) => { for (let n = 1; n <= text.length; n++) set('inv-exchange-rate', text.slice(0, n)); };

test('a saved draft waiting for a rate gets its catalogue price once the rate is typed, key by key', async () => {
  useLedgerStore.setState({ inventory: [DESK] });
  invoice({ customerId: 'c-none', customerName: 'Plain Buyer' });
  set('inv-currency', 'GBP');
  change('Item / Description', 'Desk');
  await press('Save Draft');
  const kept = saved[0] as Partial<Invoice>;
  assert.equal(kept.amountCents, 0);
  cleanup();
  invoice({ ...kept, id: 'd', status: 'draft' });
  typeRate('1.25');
  await press('Save & Close');
  assert.equal(saved[1]?.amountCents, 8_000);
  assert.equal((saved[1]?.metadata as Record<string, unknown>).catalogueLines, null, 'only a draft keeps it, and the stored copy is cleared');
});

test('a free line stays free: on a copied invoice, and when 0 is typed over the catalogue price', async () => {
  useLedgerStore.setState({ inventory: [DESK] });
  invoice({ status: 'draft', customerId: 'c-none', customerName: 'Plain Buyer', items: [line(5_000), { ...line(0), id: 'free', description: 'Desk', itemId: 'desk' }] });
  set('inv-currency', 'EUR'); typeRate('1.25');
  await press('Save & Close');
  assert.equal(saved[0]?.amountCents, 5_000);
  cleanup();
  invoice({ customerId: 'c-none', customerName: 'Plain Buyer' });
  change('Item / Description', 'Desk');
  change('Rate (USD)', '0');
  set('inv-currency', 'EUR'); typeRate('1.25');
  await press('Save & Close');
  assert.equal(saved[1]?.amountCents, 0);
});

test('a free line stays free beside a priced line when the currency changes', async () => {
  useLedgerStore.setState({ inventory: [DESK] });
  invoice({ customerId: 'c-none', customerName: 'Plain Buyer' });
  change('Item / Description', 'Desk');
  change('Rate (USD)', '0');
  set('inv-currency', 'EUR'); typeRate('1.25');
  fireEvent.click(screen.getByText('Add Item'));
  fireEvent.change(screen.getAllByLabelText('Item / Description')[1], { target: { value: 'Other work' } });
  fireEvent.change(screen.getAllByLabelText(/^Rate/)[1], { target: { value: '10' } });
  await press('Save & Close');
  assert.deepEqual((saved[0]?.items as Array<{ amountCents: number }> | undefined)?.map(line => line.amountCents), [0, 1_000]);
  assert.equal(saved[0]?.amountCents, 1_000, 'the free line stays free while the priced line carries the invoice');
});

test('an item picked before the customer takes that customer\'s own price', async () => {
  const ws = useAuthStore.getState().getCurrentWorkspace()!;
  useAuthStore.setState({ workspaces: [{ ...ws, priceLists: [{ id: 'pl_berlin1', name: 'Berlin', currency: 'CAD', customerIds: ['c-cad'], prices: { desk: 8_000 } }] } as never] });
  useLedgerStore.setState({ inventory: [DESK] });
  invoice();
  change('Item / Description', 'Desk');
  change('Customer', 'Maple');
  typeRate('0.75');
  await press('Save & Close');
  assert.deepEqual([saved[0]?.currency, saved[0]?.amountCents], ['CAD', 8_000]);
});

test('"Apply to oldest first" keeps the third decimal of a dinar', async () => {
  useLedgerStore.setState({ invoices: [makeInvoice({ workspaceId: WS, id: 'k', number: 'INV-1', customerId: 'c-none', status: 'sent', currency: 'KWD', exchangeRate: 3.2, amountCents: 1_234, date: '2026-08-01' })] });
  render(<ReceivePaymentModal isOpen onClose={() => {}} defaultContactId="c-none" defaultDocumentId="k" />);
  await screen.findByLabelText('Your bank received (USD)');
  set('alloc-k', '');
  fireEvent.click(screen.getByRole('button', { name: /oldest first/i }));
  assert.equal(value('alloc-k'), '1.234');
});

/** Saving merges the metadata into what is stored, as the server does (ledgerBulkCommit.ts, `merge: true`). */
const stored = (before: Partial<Invoice> | undefined, sent: Record<string, unknown>): Partial<Invoice> => {
  const merge = (a: unknown, b: unknown): unknown => (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)
    ? { ...a, ...Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined).map(([k, v]) => [k, merge((a as Record<string, unknown>)[k], v)])) } : b);
  return { ...(merge(before ?? {}, JSON.parse(JSON.stringify(sent))) as Partial<Invoice>), id: 'd' };
};
const reopen = (draft: Partial<Invoice>) => { cleanup(); saved = []; invoice(draft); };

test('a price typed on a saved draft, 0 too, is still the person\'s own when it is opened again', async () => {
  useLedgerStore.setState({ inventory: [DESK] });
  invoice({ customerId: 'c-none', customerName: 'Plain Buyer' });
  change('Item / Description', 'Desk');
  await press('Save Draft');
  let draft = stored(undefined, saved[0]);
  for (const own of ['55', '0']) {
    reopen(draft);
    change('Rate (USD)', own);
    await press('Save Draft');
    draft = stored(draft, saved[0]);
    reopen(draft);
    set('inv-currency', 'EUR'); typeRate('1.25');
    await press('Save & Close');
    assert.equal(saved[0]?.amountCents, Number(own) * 100);
  }
});

test('a zero typed on a saved draft stays free beside a priced line after a currency change', async () => {
  useLedgerStore.setState({ inventory: [DESK] });
  invoice({ customerId: 'c-none', customerName: 'Plain Buyer' });
  change('Item / Description', 'Desk');
  await press('Save Draft');
  const draft = stored(undefined, saved[0]);
  reopen(draft);
  change('Rate (USD)', '0');
  await press('Save Draft');
  const zeroDraft = stored(draft, saved[0]);
  reopen(zeroDraft);
  set('inv-currency', 'EUR'); typeRate('1.25');
  fireEvent.click(screen.getByText('Add Item'));
  fireEvent.change(screen.getAllByLabelText('Item / Description')[1], { target: { value: 'Extra work' } });
  fireEvent.change(screen.getAllByLabelText(/^Rate/)[1], { target: { value: '1' } });
  await press('Save & Close');
  assert.deepEqual((saved[0]?.items as Array<{ amountCents: number }> | undefined)?.map(line => line.amountCents), [0, 100]);
  assert.equal(saved[0]?.amountCents, 100, 'the free line stays free while the priced line carries the invoice');
});

test('a draft that lost its rate asks for one, although the last save had a rate of 1', async () => {
  for (const [open, id] of [[invoice, 'inv'], [bill, 'bill']] as const) {
    cleanup(); saved = [];
    const fields = open === invoice ? { customerId: 'c-none', customerName: 'Plain Buyer', items: [line(10_000)] } : { vendorId: 'v-none', vendorName: 'Plain Supply', splits: [split(10_000)] };
    const first = { ...fields, id: 'd', status: 'draft', currency: 'AED', exchangeRate: 1, amountCents: 10_000, metadata: { rateUsed: { rate: 1, source: 'typed' } } };
    open(first as never);
    set(`${id}-currency`, 'EUR');
    await press(open === invoice ? 'Save Draft' : 'Save Draft');
    assert.equal(saved.length, 1);
    const again = stored(first as never, saved[0]);
    cleanup(); saved = [];
    open(again as never);
    assert.equal(value(`${id}-exchange-rate`), '');
    await press('Save & Close');
    assert.equal(saved.length, 0);
  }
});

test('a rate typed before the item list has loaded is used once it has; opening alone changes nothing', async () => {
  const draft = { id: 'd', status: 'draft' as const, customerId: 'c-none', customerName: 'Plain Buyer', currency: 'GBP', exchangeRate: 1, items: [{ ...line(0), description: 'Desk', itemId: 'desk' }], metadata: { catalogueLines: [['l', 'desk']] } };
  invoice(draft);
  typeRate('1.25');
  act(() => { useLedgerStore.setState({ inventory: [DESK] }); });
  await press('Save & Close');
  assert.equal(saved[0]?.amountCents, 8_000);
  act(() => { useLedgerStore.setState({ inventory: [] }); });
  reopen({ ...draft, currency: 'USD', items: [{ ...line(9_000), description: 'Desk', itemId: 'desk' }] });
  act(() => { useLedgerStore.setState({ inventory: [DESK] }); });
  await press('Save & Close');
  assert.equal(saved[0]?.amountCents, 9_000, 'the draft\'s own price, not today\'s');
});

test('words added to a picked item keep its price right in another currency', async () => {
  useLedgerStore.setState({ inventory: [DESK] });
  invoice({ customerId: 'c-none', customerName: 'Plain Buyer' });
  change('Item / Description', 'Desk');
  change('Item / Description', 'Desk, oak');
  set('inv-currency', 'JPY'); typeRate('0.008');
  await press('Save & Close');
  assert.equal(saved[0]?.amountCents, 12_500);
});

test('a balanced journal entry stays balanced in a currency without decimals, and comes back exactly', () => {
  const row = (id: string, debit: number, credit: number) => ({ id, debit, credit, amountCents: debit || -credit });
  const entry = [row('a', 50, 0), row('b', 50, 0), row('c', 0, 100)];
  const keep = {};
  const yen = balancedInCurrency(entry, { from: 'USD', to: 'JPY', keep });
  assert.equal(yen.reduce((sum, l) => sum + l.debit - l.credit, 0), 0);
  assert.deepEqual(balancedInCurrency(yen, { from: 'JPY', to: 'USD', kept: keep }), entry);
  // many small lines that round the same way: no line goes below zero or changes side
  const many = [...Array.from({ length: 5 }, (_, i) => row(`d${i}`, 50, 0)), row('c1', 0, 125), row('c2', 0, 125)];
  for (const list of [many, many.map(l => row(l.id, l.credit, l.debit)), Array.from({ length: 6 }, (_, i) => (i < 5 ? row(`s${i}`, 20, 0) : row('t', 0, 100)))]) {
    const kept = {};
    const there = balancedInCurrency(list, { from: 'USD', to: 'JPY', keep: kept });
    assert.equal(there.reduce((sum, l) => sum + l.debit - l.credit, 0), 0);
    assert.ok(there.every(l => l.debit >= 0 && l.credit >= 0 && l.amountCents === (l.debit || -l.credit)));
    assert.deepEqual(balancedInCurrency(there, { from: 'JPY', to: 'USD', kept }), list);
  }
  // an entry still being typed is not "balanced" for the person
  assert.deepEqual(balancedInCurrency([row('a', 50, 0)], { from: 'USD', to: 'JPY' }).map(l => l.debit), [1]);
});
