/**
 * CA-21: a price list may hold for every customer, only between two days, and lower a price from a quantity. The lowest
 * price of the lists that fit is filled; the line says which list it is from, and a price the person typed stays.
 */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { codeAnswer, priceFinder, priceListsProblem, type PriceList } from '../lib/priceLists';
import { cataloguePricer } from '../lib/cataloguePrice';
import { discountMismatches } from '../lib/discountMismatch';
import { blankEstimateLine, type EstimateLineDraft } from '../lib/estimateLines';
import InvoiceModal from '../components/sales/InvoiceModal';
import { EstimateLinesEditor } from '../components/sales/EstimateLinesEditor';
import PriceListsSettings from '../components/platform/settings/PriceListsSettings';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import { stubFetch, stubFetchWithBodies } from './helpers/dom';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { inputMoney } from './helpers/currencyExpectations';
import { makeChartAccount, makeCustomer, makeInvoice } from './fixtures';
import type { Invoice, InventoryItem } from '../types';

const lamp = { id: 'lamp', workspaceId: 'ws-1', name: 'Lamp', sku: 'LA', unitPriceCents: 5000, unitCostCents: 2000, quantityAtHand: 90 } as InventoryItem;
const rug = { id: 'rug', workspaceId: 'ws-1', name: 'Rug', sku: 'RU', unitPriceCents: 999, unitCostCents: 300, quantityAtHand: 90 } as InventoryItem;
const trade: PriceList = { id: 'pl_trade000', name: 'Trade', discountPercent: 10, prices: { lamp: 4400 }, customerIds: ['c1'] };
const spring: PriceList = { id: 'pl_spring00', name: 'Spring sale', everyone: true, from: '2026-03-01', until: '2026-03-31', discountPercent: 5, steps: [{ quantity: 10, discountPercent: 20 }] };
const find = (customerId: string | undefined, date?: string, lists = [trade, spring], currency = 'USD') => priceFinder(lists, { customerId, currency, home: 'USD', date });
const told = (found: { cents: number; list?: PriceList }) => [found.cents, found.list?.name];

describe('which price', () => {
  test('the lowest of the lists that fit the customer, the day and the quantity', () => {
    assert.deepEqual(told(find(undefined, '2026-02-28')(lamp)), [5000, undefined]);
    assert.deepEqual(told(find(undefined, '2026-03-01')(lamp)), [4750, 'Spring sale'], 'the first day counts');
    assert.deepEqual(told(find(undefined, '2026-03-31T10:00:00Z')(lamp)), [4750, 'Spring sale'], 'and the last');
    assert.deepEqual(told(find(undefined, '2026-04-01')(lamp)), [5000, undefined]);
    assert.deepEqual(told(find(undefined)(lamp)), [5000, undefined], 'a document without a date is in no sale');
    assert.deepEqual(told(find('c1', '2026-03-10')(lamp)), [4400, 'Trade']);
    assert.deepEqual(told(find('c1', '2026-03-10')(lamp, 10)), [4000, 'Spring sale']);
    assert.deepEqual(told(find('c1', '2026-03-10')(lamp, 9.99)), [4400, 'Trade']);
    assert.deepEqual(told(find('c2', '2026-03-10')(rug, 10)), [799, 'Spring sale'], '9.99 less 20% = 7.992');
  });

  test('a quantity counts instead of the discount, never on top; it also lowers an own price', () => {
    const list: PriceList = { id: 'pl_x0000000', name: 'X', everyone: true, discountPercent: 15, prices: { lamp: 6000 }, steps: [{ quantity: 100, discountPercent: 30 }, { quantity: 10, discountPercent: 10 }] };
    const price = (item: InventoryItem, quantity: number) => find(undefined, undefined, [list])(item, quantity).cents;
    assert.deepEqual([price(rug, 1), price(rug, 10), price(rug, 100)], [849, 849, 699]);
    assert.deepEqual([price(lamp, 1), price(lamp, 10), price(lamp, 100)], [6000, 5400, 4200], 'an own price may be above the item’s');
  });

  test('in another currency: percentages for everyone hold there, amounts in the books’ currency do not', () => {
    const list: PriceList = { id: 'pl_x0000000', name: 'X', everyone: true, discountPercent: 10, prices: { lamp: 4000 } };
    assert.deepEqual(told(find(undefined, undefined, [list], 'EUR')(rug)), [899, 'X']);
    assert.deepEqual(told(find(undefined, undefined, [list], 'EUR')(lamp)), [5000, undefined]);
    assert.deepEqual(told(find(undefined, undefined, [{ ...list, currency: 'USD' }], 'EUR')(rug)), [999, undefined], 'a list that names its currency is only for that one');
    assert.deepEqual(told(find('c1', undefined, [trade], 'EUR')(rug)), [999, undefined], 'as before for a customer’s own list');
    // 9.99 dollars at 1 euro = 1.25 dollars = 7.99 euros, less 10%
    assert.equal(cataloguePricer([list], undefined, 'USD', { currency: 'EUR', rate: 1.25 })(rug, 1), 719);
  });

  test('what is refused', () => {
    const why = (change: Partial<PriceList>) => String(priceListsProblem([{ ...spring, ...change }], 'USD'));
    assert.equal(priceListsProblem([trade, spring], 'USD'), null);
    assert.match(why({ from: '2026-02-30' }), /real days/);
    assert.match(why({ from: '2026-04-01' }), /not before the first/);
    assert.match(why({ steps: [{ quantity: 0, discountPercent: 5 }] }), /above 0/);
    assert.match(why({ steps: [{ quantity: 5, discountPercent: 100 }] }), /below 100/);
    assert.match(why({ steps: [{ quantity: 5, discountPercent: 5 }, { quantity: 5, discountPercent: 9 }] }), /5 is there twice/);
    assert.equal(why({ discountPercent: undefined }), 'null', 'quantities alone are enough');
    // two lists without days for one customer are refused; one for some days stands beside the customer’s own
    assert.match(String(priceListsProblem([trade, { ...trade, id: undefined, name: 'Other' }], 'USD')), /on both/);
    assert.equal(priceListsProblem([trade, { ...trade, id: undefined, name: 'Other', from: '2026-05-01' }], 'USD'), null);
  });

  test('a list with a code holds only with it, and beside the customer’s own list', () => {
    const coded: PriceList = { id: 'pl_code0000', name: 'Fair', everyone: true, discountPercent: 30, code: 'Fair-26', until: '2026-05-31' };
    const at = (code?: string, date = '2026-05-01') => told(priceFinder([trade, coded], { customerId: 'c1', home: 'USD', date, code })(lamp));
    assert.deepEqual([at(), at('fair 26'), at('FAIR27'), at('FAIR26', '2026-06-01')], [[4400, 'Trade'], [3500, 'Fair'], [4400, 'Trade'], [4400, 'Trade']]);
    const why = (lists: unknown[]) => String(priceListsProblem(lists, 'USD'));
    assert.match(why([{ ...coded, code: 'a-1' }]), /3 to 40/);
    assert.match(why([coded, { ...coded, id: undefined, name: 'Other', code: 'FAIR26' }]), /another list has the code FAIR26/);
    assert.equal(codeAnswer([coded], { home: 'USD', code: 'nope' }), undefined);
    assert.equal(codeAnswer([coded], { home: 'USD', code: 'fair26', date: '2026-07-01' })?.holds, false);
    const invoice = makeInvoice({ workspaceId: 'ws-1', customerId: 'c2', date: '2026-05-10', metadata: { priceCode: 'fair26' }, items: [{ id: 'l', itemId: 'lamp', description: 'Lamp', quantity: 1, rateCents: 3500, amountCents: 3500, accountId: 'sales' }] });
    assert.deepEqual(discountMismatches({ invoices: [invoice], items: [lamp], lists: [coded], workspaceId: 'ws-1', currency: 'USD', startDate: '2026-05-01', endDate: '2026-05-31' }).rows, []);
  });

  test('the discount review compares with the price of that day and quantity', () => {
    const line = (quantity: number, rateCents: number) => ({ id: `l${quantity}`, itemId: 'lamp', description: 'Lamp', quantity, rateCents, amountCents: quantity * rateCents, accountId: 'sales' });
    const invoice = makeInvoice({ workspaceId: 'ws-1', customerId: 'c2', date: '2026-03-10', items: [line(1, 4750), line(12, 4750)] });
    const { rows } = discountMismatches({ invoices: [invoice], items: [lamp], lists: [trade, spring], workspaceId: 'ws-1', currency: 'USD', startDate: '2026-03-01', endDate: '2026-04-30' });
    assert.deepEqual(rows.map(row => [row.line, row.expectedCents, row.differenceCents]), [[1, 4000, 750]]);
  });
});

describe('on screen', () => {
  afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });
  beforeEach(() => {
    stubFetch(404);
    const ws = setComponentWorkspace('owner');
    useAuthStore.setState({ workspaces: [{ ...ws, priceLists: [trade, { ...spring, from: undefined, until: '2099-12-31' }] }] });
    useLedgerStore.setState({ inventory: [lamp, rug], taxRates: [], customers: [makeCustomer({ id: 'c1', name: 'Northwind Studio' })] });
  });
  const rate = () => Number((screen.getByLabelText(/^Rate/) as HTMLInputElement).value);
  const typed = (minor: number) => Number(inputMoney(minor));

  test('an invoice: another quantity or another day changes a price from the catalogue, never a typed one', () => {
    const open = (initialInvoice?: Partial<Invoice>) => render(<InvoiceModal isOpen onClose={() => {}} onSave={() => {}} initialInvoice={initialInvoice as Invoice} customers={[makeCustomer({ id: 'c1', name: 'Northwind Studio' })]} accounts={[makeChartAccount({ id: 'rev', name: 'Sales', type: 'income' })]} />);
    open();
    fireEvent.change(screen.getByLabelText('Item / Description'), { target: { value: 'Lamp' } });
    assert.equal(rate(), typed(4750));
    assert.ok(screen.getByText('Spring sale'), 'the line says which list');
    fireEvent.change(screen.getByLabelText('Qty'), { target: { value: '10' } });
    assert.equal(rate(), typed(4000));
    fireEvent.change(screen.getByLabelText('Invoice Date'), { target: { value: '2100-01-05' } });
    assert.equal(rate(), typed(5000), 'after the last day');
    assert.equal(screen.queryByText('Spring sale'), null);
    fireEvent.change(screen.getByLabelText('Invoice Date'), { target: { value: '2026-03-05' } });
    fireEvent.change(screen.getByLabelText(/^Rate/), { target: { value: inputMoney(3000) } });
    fireEvent.change(screen.getByLabelText('Qty'), { target: { value: '1' } });
    assert.equal(rate(), typed(3000));
  });

  test('a code on an invoice: asked for only where a list has one, it changes the prices and is saved', async () => {
    const saved: Array<Partial<Invoice>> = [];
    const open = () => render(<InvoiceModal isOpen onClose={() => {}} onSave={inv => { saved.push(inv); }} customers={[makeCustomer({ id: 'c1', name: 'Northwind Studio' })]} accounts={[makeChartAccount({ id: 'rev', name: 'Sales', type: 'income' })]} />);
    open();
    assert.equal(screen.queryByLabelText('Offer code'), null);
    cleanup();
    const ws = useAuthStore.getState().getCurrentWorkspace()!;
    useAuthStore.setState({ workspaces: [{ ...ws, priceLists: [{ id: 'pl_code0000', name: 'Fair', everyone: true, discountPercent: 30, code: 'FAIR26' }] }] });
    open();
    fireEvent.change(screen.getByLabelText('Item / Description'), { target: { value: 'Lamp' } });
    assert.equal(rate(), typed(5000));
    fireEvent.change(screen.getByLabelText('Offer code'), { target: { value: 'fair' } });
    assert.ok(screen.getByText('No price list has this code.'));
    fireEvent.change(screen.getByLabelText('Offer code'), { target: { value: 'fair26' } });
    assert.equal(rate(), typed(3500));
    fireEvent.change(screen.getByLabelText('Item / Description'), { target: { value: 'Rug' } });
    assert.equal(rate(), typed(699), 'an item picked after the code');
    fireEvent.change(screen.getByLabelText('Customer'), { target: { value: 'Northwind Studio' } });
    fireEvent.change(screen.getByPlaceholderText('Type or select account'), { target: { value: 'Sales' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Save.*Draft/i })); });
    assert.equal(saved[0]?.metadata?.priceCode, 'fair26');
    fireEvent.change(screen.getByLabelText('Offer code'), { target: { value: '' } });
    assert.equal(rate(), typed(999), 'without the code, the item’s own price');
  });

  test('a code taken off a saved draft is taken off it, not only left out', async () => {
    const saved: Array<Partial<Invoice>> = [];
    const draft = makeInvoice({ status: 'draft', customerId: 'c1', customerName: 'Northwind Studio', date: '2026-03-05', dueDate: '2026-04-05', items: [{ id: 'l1', itemId: 'lamp', description: 'Lamp', quantity: 2, rateCents: 4600, amountCents: 9200, accountId: 'rev' }], metadata: { priceCode: 'gone' } });
    render(<InvoiceModal isOpen onClose={() => {}} onSave={inv => { saved.push(inv); }} initialInvoice={draft} customers={[makeCustomer({ id: 'c1', name: 'Northwind Studio' })]} accounts={[makeChartAccount({ id: 'rev', name: 'Sales', type: 'income' })]} />);
    fireEvent.change(screen.getByLabelText('Offer code'), { target: { value: '' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Draft/i })); });
    assert.equal(saved[0]?.metadata?.priceCode, null);
    assert.equal(saved[0]?.items?.[0].rateCents, 4600, 'a price that was saved stays');
  });

  test('a draft that is opened again keeps its price until its quantity makes another one', () => {
    const draft = makeInvoice({ status: 'draft', customerId: 'c1', date: '2026-03-05', items: [{ id: 'l1', itemId: 'lamp', description: 'Lamp', quantity: 2, rateCents: 4600, amountCents: 9200, accountId: 'rev' }], metadata: { catalogueLines: [['l1', 'lamp']] } });
    render(<InvoiceModal isOpen onClose={() => {}} onSave={() => {}} initialInvoice={draft} customers={[makeCustomer({ id: 'c1', name: 'Northwind Studio' })]} accounts={[makeChartAccount({ id: 'rev', name: 'Sales', type: 'income' })]} />);
    assert.equal(rate(), typed(4600));
    fireEvent.change(screen.getByLabelText('Qty'), { target: { value: '3' } });
    assert.equal(rate(), typed(4600), 'three cost the same on the lists as two');
    fireEvent.change(screen.getByLabelText('Qty'), { target: { value: '30' } });
    assert.equal(rate(), typed(4000));
  });

  test('a quantity changed before the items are loaded is priced when they arrive', () => {
    const draft = makeInvoice({ status: 'draft', customerId: 'c1', date: '2026-03-05', items: [{ id: 'l1', itemId: 'lamp', description: 'Lamp', quantity: 2, rateCents: 4600, amountCents: 9200, accountId: 'rev' }], metadata: { catalogueLines: [['l1', 'lamp']] } });
    useLedgerStore.setState({ inventory: [] });
    render(<InvoiceModal isOpen onClose={() => {}} onSave={() => {}} initialInvoice={draft} customers={[makeCustomer({ id: 'c1', name: 'Northwind Studio' })]} accounts={[makeChartAccount({ id: 'rev', name: 'Sales', type: 'income' })]} />);
    fireEvent.change(screen.getByLabelText('Qty'), { target: { value: '30' } });
    assert.equal(rate(), typed(4600));
    act(() => { useLedgerStore.setState({ inventory: [lamp, rug] }); });
    assert.equal(rate(), typed(4000));
    fireEvent.change(screen.getByLabelText('Qty'), { target: { value: '2' } });
    assert.equal(rate(), typed(4400));
  });

  test('an estimate: the same', () => {
    let lines: EstimateLineDraft[] = [];
    const currency = useAuthStore.getState().getCurrentWorkspace()!.currency!;
    function Form() { const [now, setNow] = useState([blankEstimateLine()]); lines = now; return <EstimateLinesEditor lines={now} onChange={setNow} currency={currency} customerId="c1" />; }
    render(<Form />);
    fireEvent.change(screen.getByLabelText('Item or description, line 1'), { target: { value: 'Lamp' } });
    assert.equal(lines[0].rateCents, 4400);
    assert.ok(screen.getByText('Trade'));
    fireEvent.change(screen.getByLabelText('Quantity, line 1'), { target: { value: '10' } });
    assert.deepEqual([lines[0].rateCents, lines[0].amountCents, lines[0].priceText], [4000, 40000, inputMoney(4000)]);
    fireEvent.change(screen.getByLabelText(/^Price/), { target: { value: inputMoney(3900) } });
    fireEvent.change(screen.getByLabelText('Quantity, line 1'), { target: { value: '1' } });
    assert.equal(lines[0].rateCents, 3900);
    // a typed price that happens to be the list's price of that quantity is still the person's own
    fireEvent.change(screen.getByLabelText(/^Price/), { target: { value: inputMoney(4400) } });
    fireEvent.change(screen.getByLabelText('Quantity, line 1'), { target: { value: '10' } });
    assert.equal(lines[0].rateCents, 4400);
    // picking an item makes the line follow it, also when the line already cost the same
    const { quantityText } = lines[0];
    fireEvent.change(screen.getByLabelText(/^Price/), { target: { value: inputMoney(4000) } });
    fireEvent.change(screen.getByLabelText('Item or description, line 1'), { target: { value: 'Lam' } });
    fireEvent.change(screen.getByLabelText('Item or description, line 1'), { target: { value: 'Lamp' } });
    fireEvent.change(screen.getByLabelText('Quantity, line 1'), { target: { value: '1' } });
    assert.deepEqual([quantityText, lines[0].rateCents], ['10', 4400]);
  });

  test('Settings: a list for everyone with days and quantities is made, sent and read back in words', async () => {
    const ws = useAuthStore.getState().getCurrentWorkspace()!;
    useAuthStore.setState({ workspaces: [{ ...ws, priceLists: [] }] });
    const wanted = { name: 'Spring sale', everyone: true, from: '2026-03-01', until: '2026-03-31', code: 'SPRING', steps: [{ quantity: 10, discountPercent: 12.5 }] };
    const calls = stubFetchWithBodies(200, { status: 'success', lists: [{ ...wanted, id: 'pl_spring00' }] });
    render(<PriceListsSettings />);
    fireEvent.click(screen.getByRole('button', { name: 'New price list' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Spring sale' } });
    fireEvent.change(screen.getByLabelText(/^First day/), { target: { value: '2026-03-01' } });
    fireEvent.change(screen.getByLabelText(/^Last day/), { target: { value: '2026-02-01' } });
    fireEvent.change(screen.getByLabelText(/^Only with this code/), { target: { value: ' SPRING ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add a quantity' }));
    assert.match(screen.getByRole('status').textContent || '', /not before the first/);
    fireEvent.change(screen.getByLabelText(/^Last day/), { target: { value: '2026-03-31' } });
    assert.match(screen.getByRole('status').textContent || '', /above 0/);
    fireEvent.change(screen.getByLabelText('From this many, 1'), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText('Discount, %, 1'), { target: { value: '12,5' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'For every customer' }));
    assert.equal(screen.queryByRole('group', { name: 'Customers on this list' }), null);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save price list' })); });
    assert.deepEqual(calls.find(call => call.url.endsWith('/price-lists'))!.body, { lists: [wanted], opened: [] });
    assert.match(screen.getByRole('listitem').textContent || '', /12\.5% off from 10 · .+2026.* to .+2026.* · with the code SPRING · for every customer/);
  });
});
