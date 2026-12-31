/**
 * Price lists (M-11): the rules for a list; an item's price on it (its own, else less the discount,
 * whole cents); owners and accountants keep the lists through the server; on an invoice or estimate
 * for a customer on a list, picking an item fills the list's price; Settings → Price lists.
 */
import './helpers/dom';
import test, { after, afterEach, before, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import React from 'react';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { listPrice, listsFor, priceFinder, priceListsProblem, type PriceList } from '../lib/priceLists';
import { setLineDescription, type InvoiceLineDraft } from '../lib/invoiceLines';
import InvoiceModal from '../components/sales/InvoiceModal';
import { EstimateLinesEditor } from '../components/sales/EstimateLinesEditor';
import PriceListsSettings from '../components/platform/settings/PriceListsSettings';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import { stubFetch, stubFetchWithBodies } from './helpers/dom';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount, makeCustomer } from './fixtures';
import type { Invoice, InventoryItem, Workspace } from '../types';

const chair = { id: 'chair', name: 'Chair', sku: 'CH', unitPriceCents: 5000, unitCostCents: 2000, quantityAtHand: 10 } as InventoryItem;
const desk = { id: 'desk', name: 'Desk', sku: 'DK', unitPriceCents: 19999, unitCostCents: 9000, quantityAtHand: 3 } as InventoryItem;
const wholesale: PriceList = { id: 'pl_aaaaaaaa', name: 'Wholesale', discountPercent: 10, prices: { chair: 4500 }, customerIds: ['c1'] };

describe('The lists', () => {
  test('an item\'s price: its own on the list, else less the discount in whole cents; a customer on no list keeps the item\'s', () => {
    assert.equal(listPrice(wholesale, chair), 4500);
    assert.equal(listPrice(wholesale, desk), 17999, '199.99 less 10% = 179.991');
    assert.equal(listsFor([wholesale], { customerId: 'c1', home: 'USD' })[0]?.name, 'Wholesale');
    assert.deepEqual(priceFinder([wholesale], { customerId: 'c2', home: 'USD' })(chair), { cents: 5000 });
    const line: InvoiceLineDraft = { id: 'l', description: '', quantity: 2, rateCents: 0, amountCents: 0, accountId: '' };
    const picked = setLineDescription(line, 'Desk', [chair, desk], item => priceFinder([wholesale], { customerId: 'c1', home: 'USD' })(item).cents);
    assert.deepEqual([picked.itemId, picked.rateCents, picked.amountCents], ['desk', 17999, 35998]);
    assert.equal(setLineDescription(line, 'Desk', [chair, desk]).rateCents, 19999, 'no list: the item\'s own price');
  });

  test('what a list needs', () => {
    assert.equal(priceListsProblem([wholesale], 'USD'), null);
    assert.match(String(priceListsProblem([{ name: 'X' }], 'USD')), /2 to 80/);
    assert.match(String(priceListsProblem([{ name: 'Empty' }], 'USD')), /a discount or at least one/);
    assert.match(String(priceListsProblem([{ name: 'Free', discountPercent: 100 }], 'USD')), /below 100/);
    assert.match(String(priceListsProblem([{ name: 'Odd', discountPercent: 2.555 }], 'USD')), /two decimals/);
    assert.match(String(priceListsProblem([{ name: 'Bad', prices: { chair: 12.5 } }], 'USD')), /0 or more/);
    assert.match(String(priceListsProblem([{ name: 'Bad', prices: { chair: null } }], 'USD')), /0 or more/);
    assert.match(String(priceListsProblem([wholesale, { ...wholesale, id: undefined, name: 'Retail' }], 'USD')), /on both "Wholesale" and "Retail"/);
    assert.match(String(priceListsProblem([wholesale, { ...wholesale, id: undefined, customerIds: [] }], 'USD')), /twice/);
    assert.match(String(priceListsProblem([{ ...wholesale, id: 'nope' }], 'USD')), /id is not/);
  });
});

describe('Against the database', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  const ws = `ws_prices_${crypto.randomBytes(4).toString('hex')}`;
  let server: Server;
  let base = '';
  let db: import('../server/db/pgFirestore').Firestore;
  const put = async (uid: string, lists: unknown) => {
    const res = await fetch(`${base}/api/v1/workspaces/${ws}/price-lists`, { method: 'PUT', headers: { 'content-type': 'application/json', 'x-test-uid': uid }, body: JSON.stringify({ lists }) });
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  };
  before(async () => {
    process.env.DATABASE_URL = process.env.LF_TEST_DATABASE_URL;
    const express = (await import('express')).default;
    const { workspaceRouter } = await import('../server/routes/workspaceRoutes');
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
    await db.collection('workspaces').doc(ws).set({ currency: 'USD', uid: 'owner-1', name: 'Prices', members: ['owner-1', 'acct-1', 'book-1'], roles: { 'acct-1': 'accountant', 'book-1': 'bookkeeper' } });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { user: { uid: string; email: string } }).user = { uid: String(req.header('x-test-uid')), email: 'x@example.test' }; next(); });
    app.use('/api/v1/workspaces', workspaceRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    server?.close();
    for (const table of ['auditLogs', 'workspaces']) await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]);
    await db.terminate();
  });

  test('owners and accountants keep the lists; new ones get ids, known ids stay; a bookkeeper and a bad list are refused', async () => {
    const { id: _id, ...fresh } = wholesale;
    assert.equal((await put('book-1', [fresh])).status, 403);
    assert.equal((await put('owner-1', [{ ...fresh, discountPercent: 150 }])).status, 400);
    const saved = await put('owner-1', [fresh]);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const id = (saved.body.lists as PriceList[])[0].id;
    assert.match(id, /^pl_[0-9a-f]{12}$/);
    assert.equal((await put('acct-1', [{ ...fresh, id, name: 'Trade' }])).status, 200);
    const lists = (await db.collection('workspaces').doc(ws).get()).data()?.priceLists as PriceList[];
    assert.deepEqual(lists, [{ id, name: 'Trade', discountPercent: 10, prices: { chair: 4500 }, customerIds: ['c1'] }]);
    // CA-21: every field is kept; the quantities in order, and no customers beside "every customer"
    const sale = { name: 'Spring sale', everyone: true, from: '2026-03-01', until: '2026-03-31', code: 'SPRING-10', steps: [{ quantity: 50, discountPercent: 20 }, { quantity: 10, discountPercent: 10 }], customerIds: ['c1'] };
    const added = ((await put('owner-1', [...lists, sale])).body.lists as PriceList[])[1];
    assert.deepEqual({ ...added, id: '' }, { id: '', name: 'Spring sale', everyone: true, from: '2026-03-01', until: '2026-03-31', code: 'SPRING-10', steps: [{ quantity: 10, discountPercent: 10 }, { quantity: 50, discountPercent: 20 }] });
    const audit = await db.pool.query(`select count(*)::int as n from public."auditLogs" where workspace_id = $1 and data->>'action' = 'PRICE_LISTS_SET'`, [ws]);
    assert.equal(audit.rows[0].n, 3);
  });
});

describe('On screen', () => {
  afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

  describe('lines for a customer on a list', () => {
    beforeEach(() => {
      stubFetch(404);
      useAuthStore.setState({ currentWorkspaceId: 'w1', workspaces: [{ id: 'w1', name: 'W', currency: 'USD', priceLists: [wholesale] } as Workspace] });
      useLedgerStore.setState({ inventory: [chair, desk], taxRates: [] });
    });

    test('an invoice: picking an item fills the customer\'s list price', async () => {
      const saved: Partial<Invoice>[] = [];
      render(<InvoiceModal isOpen onClose={() => {}} onSave={inv => { saved.push(inv); }} customers={[makeCustomer({ id: 'c1', name: 'Acme Ltd' }), makeCustomer({ id: 'c2', name: 'Walk-in' })]} accounts={[makeChartAccount({ id: 'rev', name: 'Sales', type: 'income' })]} />);
      fireEvent.change(screen.getByLabelText('Customer'), { target: { value: 'Acme Ltd' } });
      fireEvent.change(screen.getByLabelText('Item / Description'), { target: { value: 'Chair' } });
      assert.equal((screen.getByLabelText(/^Rate/) as HTMLInputElement).value, '45');
      fireEvent.change(screen.getByLabelText('Customer'), { target: { value: 'Walk-in' } });
      fireEvent.click(screen.getByText('Add Item'));
      fireEvent.change(screen.getAllByLabelText('Item / Description')[1], { target: { value: 'Chair' } });
      assert.equal((screen.getAllByLabelText(/^Rate/)[1] as HTMLInputElement).value, '50', 'not on a list: the item\'s price');
    });

    test('an estimate: the same', () => {
      let lines: Array<Record<string, unknown>> = [{ id: 'e1', description: '', quantity: 1, rateCents: 0, amountCents: 0, accountId: '', priceText: '' }];
      render(<EstimateLinesEditor lines={lines as never} onChange={next => { lines = next as never; }} currency="USD" customerId="c1" />);
      fireEvent.change(screen.getByLabelText('Item or description, line 1'), { target: { value: 'Desk' } });
      assert.deepEqual([lines[0].itemId, lines[0].rateCents, lines[0].priceText], ['desk', 17999, '179.99']);
    });
  });

  test('Settings → Price lists: an owner makes a list for a customer; the problem is said until it has a discount or a price', async () => {
    const ws = setComponentWorkspace('owner');
    useAuthStore.setState({ workspaces: [{ ...ws, currency: 'USD', priceLists: [] }] });
    useLedgerStore.setState({ inventory: [chair, desk], customers: [makeCustomer({ id: 'c1', name: 'Acme Ltd' }), makeCustomer({ id: 'c2', name: 'Bolt Inc' })] });
    const calls = stubFetchWithBodies(200, { status: 'success', lists: [{ ...wholesale, prices: { chair: 4500 } }] });
    render(<PriceListsSettings />);
    fireEvent.click(screen.getByRole('button', { name: 'New price list' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Wholesale' } });
    assert.match(screen.getByRole('status').textContent || '', /a discount or at least one/);
    fireEvent.change(screen.getByLabelText('Discount on every item, %'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: "Add an item's price" }));
    fireEvent.change(screen.getByLabelText('Item 1'), { target: { value: 'chair' } });
    fireEvent.change(screen.getByLabelText('Item 1 price'), { target: { value: '45' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Acme Ltd' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save price list' })); });
    const sent = calls.find(c => c.url === `/api/v1/workspaces/${ws.id}/price-lists`)!;
    assert.deepEqual(sent.body, { lists: [{ name: 'Wholesale', discountPercent: 10, prices: { chair: 4500 }, customerIds: ['c1'] }], opened: [] });
    // the name and the discount are in-place fields (I-22), so the row is read as a whole
    await waitFor(() => assert.match(screen.getByRole('listitem').textContent || '', /10% off every item · Chair \$45\.00 · for Acme Ltd/));
  });

  test('Settings → Price lists: an owner sets a foreign currency on a price list (A-48)', async () => {
    const ws = setComponentWorkspace('owner');
    useAuthStore.setState({ workspaces: [{ ...ws, currency: 'USD', priceLists: [wholesale] }] });
    useLedgerStore.setState({ inventory: [chair, desk], customers: [makeCustomer({ id: 'c1', name: 'Acme Ltd' })] });
    const eurList: PriceList = { id: 'pl_bbbbbbbb', name: 'EU Trade', currency: 'EUR', discountPercent: 15, customerIds: ['c1'] };
    const calls = stubFetchWithBodies(200, { status: 'success', lists: [wholesale, eurList] });
    render(<PriceListsSettings />);
    fireEvent.click(screen.getByRole('button', { name: 'New price list' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'EU Trade' } });
    fireEvent.change(screen.getByLabelText('Currency'), { target: { value: 'eur' } });
    fireEvent.change(screen.getByLabelText('Discount on every item, %'), { target: { value: '15' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Acme Ltd' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save price list' })); });
    const sent = calls.find(c => c.url === `/api/v1/workspaces/${ws.id}/price-lists`)!;
    assert.deepEqual(sent.body, { lists: [wholesale, { name: 'EU Trade', currency: 'EUR', discountPercent: 15, customerIds: ['c1'] }], opened: [wholesale] });
    await waitFor(() => assert.ok(screen.getByText('(EUR)')));
  });
  test('a list that a colleague adds while another one is open does not move the change to the wrong list', async () => {
    const ws = setComponentWorkspace('owner');
    const theirs: PriceList = { id: 'pl_cccccccc', name: 'Added meanwhile', discountPercent: 3 };
    const books = (priceLists: PriceList[]) => useAuthStore.setState({ workspaces: [{ ...ws, currency: 'USD', priceLists }] });
    books([wholesale]);
    useLedgerStore.setState({ inventory: [chair, desk], customers: [makeCustomer({ id: 'c1', name: 'Acme Ltd' })] });
    const calls = stubFetchWithBodies(200, { status: 'success', lists: [theirs, wholesale] });
    render(<PriceListsSettings />);
    fireEvent.click(screen.getByRole('button', { name: /^Change/ }));
    act(() => books([theirs, wholesale]));
    fireEvent.change(screen.getByLabelText('Discount on every item, %'), { target: { value: '20' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save price list' })); });
    const sent = calls.find(c => c.url === `/api/v1/workspaces/${ws.id}/price-lists`)!.body as { lists: PriceList[]; opened: PriceList[] };
    assert.deepEqual(sent.opened, [wholesale]);
    assert.deepEqual(sent.lists.map(l => [l.id, l.discountPercent]), [[wholesale.id, 20]]);
  });
  describe('Settings → Price lists: name and discount change in place (I-22)', () => {
    const edit = async (title: string, value: string, label: string) => {
      await act(async () => { fireEvent.click(screen.getByTitle(title)); });
      const input = screen.getByLabelText(label) as HTMLInputElement;
      fireEvent.change(input, { target: { value } });
      await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
    };
    const open = (role: 'owner' | 'accountant' | 'bookkeeper' | 'viewer', reply: unknown = { status: 'success', lists: [wholesale] }) => {
      const ws = setComponentWorkspace(role);
      useAuthStore.setState({ workspaces: [{ ...ws, currency: 'USD', priceLists: [wholesale] }] });
      useLedgerStore.setState({ inventory: [chair, desk], customers: [makeCustomer({ id: 'c1', name: 'Acme Ltd' })] });
      const calls = stubFetchWithBodies(200, reply);
      render(<PriceListsSettings />);
      return { ws, calls };
    };

    test('an owner renames a list by typing on it; the rest of the list is sent unchanged', async () => {
      const { ws, calls } = open('owner', { status: 'success', lists: [{ ...wholesale, name: 'Trade' }] });
      await edit('Click to edit name of price list wholesale', 'Trade', 'Name of price list Wholesale');
      const sent = calls.find(c => c.url === `/api/v1/workspaces/${ws.id}/price-lists`)!;
      assert.deepEqual(sent.body, { lists: [{ ...wholesale, name: 'Trade' }], opened: [wholesale] });
      await waitFor(() => assert.ok(screen.getAllByText('Trade').length > 0));
    });

    test('an accountant changes the discount; a typed "%" and comma are read', async () => {
      const { ws, calls } = open('accountant', { status: 'success', lists: [{ ...wholesale, discountPercent: 12.5 }] });
      await edit('Click to edit discount of price list wholesale, %', '12,5%', 'Discount of price list Wholesale, %');
      assert.deepEqual(calls.find(c => c.url === `/api/v1/workspaces/${ws.id}/price-lists`)!.body, { lists: [{ ...wholesale, discountPercent: 12.5 }], opened: [wholesale] });
    });

    test('a discount outside 0–100 or a name already used is refused before anything is sent', async () => {
      const other: PriceList = { id: 'pl_cccccccc', name: 'Retail', discountPercent: 5 };
      const ws = setComponentWorkspace('owner');
      useAuthStore.setState({ workspaces: [{ ...ws, currency: 'USD', priceLists: [wholesale, other] }] });
      useLedgerStore.setState({ inventory: [chair, desk], customers: [] });
      const calls = stubFetchWithBodies(200, { status: 'success', lists: [] });
      render(<PriceListsSettings />);
      await edit('Click to edit discount of price list wholesale, %', '150', 'Discount of price list Wholesale, %');
      await edit('Click to edit name of price list retail', 'wholesale', 'Name of price list Retail');
      assert.equal(calls.filter(c => c.url.endsWith('/price-lists')).length, 0, 'nothing sent');
    });

    test('a list with no item prices cannot lose its only discount', async () => {
      const discountOnly: PriceList = { id: 'pl_dddddddd', name: 'Staff', discountPercent: 20 };
      const ws = setComponentWorkspace('owner');
      useAuthStore.setState({ workspaces: [{ ...ws, currency: 'USD', priceLists: [discountOnly] }] });
      useLedgerStore.setState({ inventory: [], customers: [] });
      const calls = stubFetchWithBodies(200, { status: 'success', lists: [] });
      render(<PriceListsSettings />);
      await edit('Click to edit discount of price list staff, %', '', 'Discount of price list Staff, %');
      assert.equal(calls.filter(c => c.url.endsWith('/price-lists')).length, 0);
    });

    test('a bookkeeper or a viewer sees the name and discount as plain text', () => {
      for (const role of ['bookkeeper', 'viewer'] as const) {
        open(role);
        assert.equal(screen.queryByTitle('Click to edit name of price list wholesale'), null, role);
        assert.equal(screen.queryByTitle('Click to edit discount of price list wholesale, %'), null, role);
        assert.ok(screen.getByText('Wholesale'));
        cleanup();
      }
    });
  });
});
