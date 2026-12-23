import { stubFetch } from './helpers/dom';
import { moneyPattern } from './helpers/currencyExpectations';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import SalesByItem from '../components/reporting/SalesByItemReportView';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useAuthStore } from '../stores/useAuthStore';
import { chart, stock, invoices, entries, Y } from './helpers/l123SalesLedger';
import { computeSalesByItem } from '../server/reports/itemReports';
import { setComponentWorkspace } from './helpers/componentFixtures';

const needs = () => useDataNeedsStore.getState();
const keys = ['invoices', 'creditNotes', 'inventory', 'accounts', 'transactions'] as const;
const empty = 'No invoice lines found for the selected period.';

describe('Sales by Item: unknown is not zero', () => {
  beforeEach(() => {
    const ws = setComponentWorkspace();
    needs().resetLoaded(ws.id);
    for (const key of keys) needs().markLoaded(key);
    useLedgerStore.setState({ transactions: [], accounts: [], invoices: [], creditNotes: [], inventory: [], truncatedCollections: {}, isDataTruncated: false });
    stubFetch(503);
  });
  afterEach(cleanup);

  for (const key of keys) it(`waits for ${key}, explains its failure, retries the read, and only then shows a true empty period`, () => {
    useDataNeedsStore.setState({ loaded: { ...needs().loaded, [key]: false } });
    render(<SalesByItem selectedYear={2026} />);
    const notFinal = () => {
      assert.ok(!screen.queryByText(empty), 'unknown period presented as empty');
      assert.doesNotMatch(document.body.textContent || '', new RegExp(moneyPattern(0)), 'unknown total presented as zero');
    };
    notFinal();
    assert.ok(screen.getByText('Loading report records…'));
    act(() => needs().markFailed(key, 'Read unavailable'));
    notFinal();
    assert.match(document.body.textContent || '', /Read unavailable/);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    assert.equal(needs().loaded[key], false);
    assert.equal(needs().failed[key], undefined);
    notFinal();
    act(() => needs().markLoaded(key));
    assert.ok(screen.getByText(empty));
    assert.match(document.body.textContent || '', new RegExp(moneyPattern(0)));
  });

  it('does not present the previous workspace’s loaded flags or failures', () => {
    render(<SalesByItem selectedYear={2026} />);
    assert.ok(screen.getByText(empty));
    act(() => { needs().markFailed(keys[0], 'Book A failure'); useAuthStore.setState({ currentWorkspaceId: 'book-b' }); });
    assert.ok(screen.getByText('Loading report records…'));
    assert.doesNotMatch(document.body.textContent || '', new RegExp(`Book A failure|${moneyPattern(0)}`));
  });

  it('does not claim a capped, empty local fallback is an empty period', async () => {
    // chartAccounts is the cap key for the chart that identifies posted costs.
    useLedgerStore.setState({ truncatedCollections: { chartAccounts: true } });
    const requests: string[] = [];
    let fail!: (response: Response) => void;
    const response = new Promise<Response>(resolve => { fail = resolve; });
    globalThis.fetch = async input => { requests.push(String(input)); return response; };
    render(<SalesByItem selectedYear={2026} />);
    await waitFor(() => assert.ok(requests.some(url => url.includes('/balances/'))));
    assert.ok(screen.getByText('Loading report records…'));
    assert.ok(!screen.queryByText(empty), 'pending period presented as empty');
    assert.doesNotMatch(document.body.textContent || '', new RegExp(moneyPattern(0)));
    await act(async () => { fail(new Response(null, { status: 503 })); });
    assert.ok(await screen.findByRole('button', { name: 'Retry full report' }));
    assert.ok(!screen.queryByText(empty), 'partial period presented as empty');
    assert.match(document.body.textContent || '', /incomplete/i);
    assert.doesNotMatch(document.body.textContent || '', new RegExp(moneyPattern(0)));
  });

  it('waits for a fresh full-period retry and accepts a real server zero even if the invoice subscription failed', async () => {
    useLedgerStore.setState({ truncatedCollections: { invoices: true } });
    needs().markFailed('invoices', 'Read unavailable');
    render(<SalesByItem selectedYear={2026} />);
    const retry = await screen.findByRole('button', { name: 'Retry full report' });
    assert.ok(!screen.queryByText(empty));
    let finish!: (response: Response) => void;
    const response = new Promise<Response>(resolve => { finish = resolve; });
    globalThis.fetch = async () => response;
    fireEvent.click(retry);
    assert.ok(screen.getByText('Loading report records…'));
    assert.ok(!screen.queryByText(empty));
    finish(Response.json(computeSalesByItem({ baseCurrency: 'USD', invoices: [], accounts: [], transactions: [], items: [] })));
    assert.ok(await screen.findByText(empty));
    assert.match(screen.getByTestId('sales-by-item-source').textContent || '', /read from the server/);
    assert.ok(!screen.queryByRole('button', { name: /retry|try again/i }));
  });

  it('discards a late full answer after switching books and does not reuse it on returning', async () => {
    useLedgerStore.setState({ truncatedCollections: { invoices: true } });
    const responses: ((res: Response) => void)[] = [];
    globalThis.fetch = () => new Promise<Response>(resolve => responses.push(resolve));
    render(<SalesByItem selectedYear={2026} />);
    await waitFor(() => assert.equal(responses.length, 1));
    act(() => useAuthStore.setState({ currentWorkspaceId: 'book-b' }));
    await act(async () => { responses[0](Response.json(computeSalesByItem({ baseCurrency: 'USD', invoices: [], accounts: [], transactions: [], items: [] }))); });
    assert.ok(!screen.queryByText(empty));
    act(() => useAuthStore.setState({ currentWorkspaceId: 'component-workspace' }));
    await waitFor(() => assert.equal(responses.length, 2));
    assert.ok(!screen.queryByTestId('sales-by-item-source'));
    assert.ok(!screen.queryByText(empty));
    await act(async () => { responses[1](new Response(null, { status: 503 })); });
    assert.ok(screen.getByRole('button', { name: 'Retry full report' }));
  });

  it('keeps a labelled previous nonempty result during a live refresh, but never across a book switch', async () => {
    const ws = 'component-workspace';
    const items = stock(ws);
    const full = computeSalesByItem({ baseCurrency: 'USD', invoices: invoices(ws), transactions: entries(ws), accounts: chart(ws), items });
    useLedgerStore.setState({ truncatedCollections: { invoices: true } });
    stubFetch(200, full);
    render(<SalesByItem selectedYear={Number(Y)} />);
    assert.ok(await screen.findByText('Gadget'));
    let finish!: (result: Response) => void;
    globalThis.fetch = () => new Promise<Response>(resolve => { finish = resolve; });
    act(() => useLedgerStore.setState({ inventory: items }));
    assert.ok(screen.getByText('Gadget'));
    assert.match(screen.getByTestId('sales-by-item-source').textContent || '', /updating/i);
    await waitFor(() => assert.ok(finish));
    act(() => useAuthStore.setState({ currentWorkspaceId: 'book-b' }));
    assert.ok(!screen.queryByText('Gadget'));
    act(() => useAuthStore.setState({ currentWorkspaceId: ws }));
    assert.ok(!screen.queryByText('Gadget'));
    assert.ok(screen.getByText('Loading report records…'));
  });

  it('does not make guest sample books wait for database subscriptions', () => {
    useAuthStore.setState({ user: null, isGuest: true });
    needs().resetLoaded();
    const requests = stubFetch(500);
    render(<SalesByItem selectedYear={2026} />);
    assert.ok(screen.getByText(empty));
    assert.deepEqual(requests, []);
  });
});
