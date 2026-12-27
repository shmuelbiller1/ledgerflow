/** CA-24: a shipping method on an invoice or a quote is free once the other lines reach its own amount. */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { goodsCentsOf, shippingPrice } from '../areas/sales/domain/shippingPrice';
import { cataloguePricer } from '../lib/cataloguePrice';
import { blankEstimateLine, type EstimateLineDraft } from '../lib/estimateLines';
import InvoiceModal from '../components/sales/InvoiceModal';
import { EstimateLinesEditor } from '../components/sales/EstimateLinesEditor';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import { stubFetch } from './helpers/dom';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { expectedMoney, inputMoney, moneyMatcher } from './helpers/currencyExpectations';
import { makeChartAccount, makeCustomer } from './fixtures';
import type { InventoryItem } from '../types';

const lamp = { id: 'lamp', workspaceId: 'ws-1', name: 'Lamp', sku: 'LA', unitPriceCents: 5000, unitCostCents: 2000, quantityAtHand: 90 } as InventoryItem;
const courier = (currency: string, freeAboveCents?: number) => ({ id: 'ship', workspaceId: 'ws-1', name: 'Courier', sku: 'SHIP-C', itemType: 'service', unitPriceCents: 1500, unitCostCents: 0, quantityAtHand: 0, metadata: { shippingMethod: { carrier: 'Courier', zone: 'Domestic', currency, freeAboveCents } } }) as unknown as InventoryItem;

describe('what shipping costs', () => {
  const usd = { currency: 'USD', home: 'USD', rate: 1 };
  test('free from the amount itself, never without one', () => {
    assert.equal(shippingPrice(lamp, { ...usd, goodsCents: 9 }), undefined);
    assert.deepEqual(shippingPrice(courier('USD', 10000), { ...usd, goodsCents: 9999 }), { cents: 1500 });
    assert.deepEqual(shippingPrice(courier('USD', 10000), { ...usd, goodsCents: 10000 }), { cents: 0, freeFromCents: 10000 });
    assert.deepEqual(shippingPrice(courier('USD'), { ...usd, goodsCents: 1e9 }), { cents: 1500 });
  });

  test('another currency: at the document’s rate, as it is, or typed by the person', () => {
    // 1 EUR = 1.25 USD
    const eur = { currency: 'EUR', home: 'USD', rate: 1.25, goodsCents: 8000 };
    assert.deepEqual(shippingPrice(courier('USD', 10000), eur), { cents: 0, freeFromCents: 8000 });
    assert.deepEqual(shippingPrice(courier('USD', 10001), eur), { cents: 1200 });
    assert.deepEqual(shippingPrice(courier('EUR', 8001), eur), { cents: 1500 }, 'a price in euro stays that price');
    assert.deepEqual(shippingPrice(courier('GBP'), eur), { cents: 0, pricedIn: 'GBP' });
    assert.deepEqual(shippingPrice(courier('EUR'), usd), { cents: 0, pricedIn: 'EUR' });
    // 1 USD = 160 JPY in yen books: 1500 yen is 9.38 dollars
    assert.deepEqual(shippingPrice(courier('JPY'), { currency: 'USD', home: 'JPY', rate: 160 }), { cents: 938 });
    assert.equal(cataloguePricer(undefined, undefined, 'USD', eur)(courier('USD'), 1), 1200);
    assert.equal(cataloguePricer([{ id: 'pl_all00000', name: 'All', everyone: true, prices: { ship: 700 } }], undefined, 'USD', { ...usd, goodsCents: 10000 })(courier('USD', 10000), 1), 0, 'free also beside a price list');
  });

  test('two shipping lines do not count for each other', () => {
    const lines = [{ id: 'a', description: 'Lamp', amountCents: 5000 }, { id: 'b', description: 'Courier', amountCents: 1500 }, { id: 'c', description: 'Setup', amountCents: 700 }];
    assert.equal(goodsCentsOf(lines, [lamp, courier('USD')]), 5700);
    assert.equal(goodsCentsOf(lines, [lamp, courier('USD')], 'a'), 700);
    assert.equal(goodsCentsOf([lines[0], { id: 'b', itemId: 'ship', description: 'Courier, express', amountCents: 1500 }], [lamp, courier('USD')]), 5000, 'its own words do not make it goods');
  });
});

describe('on screen', () => {
  let currency = '';
  afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });
  beforeEach(() => {
    stubFetch(404);
    currency = setComponentWorkspace('owner').currency!;
    useLedgerStore.setState({ inventory: [lamp, courier(currency, 10000)], taxRates: [], customers: [makeCustomer({ id: 'c1' })] });
  });

  test('an invoice: free while the goods reach the amount, and charged again below it; a typed price stays', () => {
    render(<InvoiceModal isOpen onClose={() => {}} onSave={() => {}} customers={[makeCustomer({ id: 'c1' })]} accounts={[makeChartAccount({ id: 'rev', name: 'Sales', type: 'income' })]} />);
    fireEvent.click(screen.getByRole('button', { name: /^Add.*(line|item)/i }));
    const [goods, shipping] = screen.getAllByLabelText('Item / Description');
    const quantity = () => screen.getAllByLabelText('Qty')[0];
    const rate = () => Number((screen.getAllByLabelText(/^Rate/)[1] as HTMLInputElement).value);
    fireEvent.change(shipping, { target: { value: 'Courier' } });
    assert.equal(rate(), Number(inputMoney(1500)));
    fireEvent.change(goods, { target: { value: 'Lamp' } });
    fireEvent.change(quantity(), { target: { value: '2' } });
    assert.equal(rate(), 0);
    assert.ok(screen.getByText(moneyMatcher(`Free: the order is ${expectedMoney(10000)} or more.`)));
    fireEvent.change(quantity(), { target: { value: '1' } });
    assert.equal(rate(), Number(inputMoney(1500)));
    assert.equal(screen.queryByText(/^Free: the order is/), null);
    fireEvent.change(screen.getAllByLabelText(/^Rate/)[1], { target: { value: inputMoney(900) } });
    fireEvent.change(quantity(), { target: { value: '5' } });
    assert.equal(rate(), Number(inputMoney(900)));
  });

  test('an invoice: a shipping line with words of its own is still shipping', () => {
    render(<InvoiceModal isOpen onClose={() => {}} onSave={() => {}} customers={[makeCustomer({ id: 'c1' })]} accounts={[makeChartAccount({ id: 'rev', name: 'Sales', type: 'income' })]} />);
    fireEvent.click(screen.getByRole('button', { name: /^Add.*(line|item)/i }));
    const [goods, shipping] = screen.getAllByLabelText('Item / Description');
    const rates = () => screen.getAllByLabelText(/^Rate/).map(field => Number((field as HTMLInputElement).value));
    fireEvent.change(goods, { target: { value: 'Setup' } });
    fireEvent.change(screen.getAllByLabelText(/^Rate/)[0], { target: { value: inputMoney(9000) } });
    fireEvent.change(shipping, { target: { value: 'Courier' } });
    // 9000 of goods and 1500 of shipping: counted together they would reach 10000, be free, and not reach it again
    fireEvent.change(screen.getAllByLabelText('Item / Description')[1], { target: { value: 'Courier, express' } });
    assert.deepEqual(rates(), [Number(inputMoney(9000)), Number(inputMoney(1500))]);
  });

  test('a method in another currency says so instead of giving a wrong price', () => {
    useLedgerStore.setState({ inventory: [courier('CHF')] });
    render(<InvoiceModal isOpen onClose={() => {}} onSave={() => {}} customers={[]} accounts={[makeChartAccount({ id: 'rev', name: 'Sales', type: 'income' })]} />);
    fireEvent.change(screen.getByLabelText('Item / Description'), { target: { value: 'Courier' } });
    assert.ok(screen.getByText(`This shipping price is in CHF. Type it in ${currency}.`));
  });

  test('a quote: the same, also when a line is taken out', () => {
    let lines: EstimateLineDraft[] = [];
    function Form() { const [now, setNow] = useState([blankEstimateLine(), blankEstimateLine()]); lines = now; return <EstimateLinesEditor lines={now} onChange={setNow} currency={currency} />; }
    render(<Form />);
    fireEvent.change(screen.getByLabelText('Item or description, line 2'), { target: { value: 'Courier' } });
    assert.deepEqual([lines[1].rateCents, lines[1].amountCents], [1500, 1500]);
    fireEvent.change(screen.getByLabelText('Item or description, line 1'), { target: { value: 'Lamp' } });
    fireEvent.change(screen.getByLabelText('Quantity, line 1'), { target: { value: '3' } });
    assert.deepEqual([lines[1].rateCents, lines[1].amountCents, lines[1].priceText], [0, 0, inputMoney(0)]);
    assert.ok(screen.getByText(/^Free: the order is/));
    fireEvent.click(screen.getAllByRole('button', { name: /^Remove/ })[0]);
    assert.deepEqual([lines.length, lines[0].rateCents, lines[0].amountCents], [1, 1500, 1500]);
  });

  test('shipping among a quote’s extras is free by the quote itself, not by other extras', () => {
    let extras: EstimateLineDraft[] = [];
    let order: (cents: number) => void = () => {};
    function Form() {
      const [now, setNow] = useState([blankEstimateLine(), blankEstimateLine()]);
      const [ordered, setOrdered] = useState([{ ...blankEstimateLine(), description: 'Setup', amountCents: 15000 }]);
      extras = now;
      order = amountCents => setOrdered(all => [{ ...all[0], amountCents }]);
      return <EstimateLinesEditor lines={now} onChange={setNow} currency={currency} ordered={ordered} />;
    }
    render(<Form />);
    fireEvent.change(screen.getByLabelText('Item or description, line 2'), { target: { value: 'Courier' } });
    assert.equal(extras[1].amountCents, 0);
    act(() => order(9000));
    assert.equal(extras[1].amountCents, 1500, 'the quote went below the amount');
    fireEvent.change(screen.getByLabelText('Item or description, line 1'), { target: { value: 'Lamp' } });
    fireEvent.change(screen.getByLabelText('Quantity, line 1'), { target: { value: '9' } });
    assert.equal(extras[1].amountCents, 1500, 'lamps that may not be taken');
  });
});
