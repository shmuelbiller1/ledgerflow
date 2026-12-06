/**
 * D-56: the label breakdown chart linked to the P&L (src/lib/labelBreakdown.ts, LabelProfitReportView.tsx, the
 * P&L's label filter read from the link).
 *
 * Hand-worked USD figures (cents), March 2026, label "Property":
 *   P5          rent 2,000.00                          → income 200,000 · costs 0      · net 200,000
 *   P6          rent 1,000.00, repairs 450.00          → income 100,000 · costs 45,000 · net 55,000
 *   no value    bank fee 15.00                         → income 0       · costs 1,500  · net −1,500
 *   together    net 200,000 + 55,000 − 1,500 = 253,500 (the P&L of the month)
 * Hand-worked KWD figures (fils): Branch A sales 12.345, stock cost 2.000, rent 0.345 → 12,345 · 2,345 · 10,000
 */
import { stubFetch } from './helpers/dom';
import { expectedMoney, moneyMatcher } from './helpers/currencyExpectations';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { profitByLabel } from '../server/reports/byLabel';
import { labelBreakdownRows, plLabelFilterFromParams, plLabelLink, withPlLabelParams } from '../lib/labelBreakdown';
import LabelProfitReportView from '../components/reporting/LabelProfitReportView';
import ProfitAndLossView from '../components/ledger/ProfitAndLossView';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount, makeTransaction } from './fixtures';
import { getSupabase } from '../lib/db/client';
import type { Transaction } from '../types';

globalThis.ResizeObserver = window.ResizeObserver; // recharts measures its box

const accounts = [
  makeChartAccount({ id: 'cash', name: 'Cash', type: 'asset' }),
  makeChartAccount({ id: 'rent-in', name: 'Rent received', type: 'income', code: '4000' }),
  makeChartAccount({ id: 'repairs', name: 'Repairs', type: 'expense', code: '6100' }),
  makeChartAccount({ id: 'fees', name: 'Bank fees', type: 'expense', code: '6900' }),
];
const tx = (id: string, date: string, lines: unknown[], extra: Partial<Transaction> = {}) => ({ id, workspaceId: 'w', date, description: id, status: 'completed', type: 'actual', lines, ...extra }) as Transaction;
const transactions: Transaction[] = [
  tx('rent', '2026-03-01', [{ accountId: 'cash', amountCents: 300000 }, { accountId: 'rent-in', amountCents: -200000, dimensions: { property: 'P5' } }, { accountId: 'rent-in', amountCents: -100000, dimensions: { property: 'P6' } }]),
  tx('repair', '2026-03-05', [{ accountId: 'repairs', amountCents: 45000 }, { accountId: 'cash', amountCents: -45000 }], { dimensions: { property: 'P6' } } as never),
  tx('fee', '2026-03-09', [{ accountId: 'fees', amountCents: 1500 }, { accountId: 'cash', amountCents: -1500 }]),
];
const names: Record<string, string> = { P5: 'Property 5', P6: 'Property 6' };

describe('D-56 the breakdown rows', () => {
  afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

  test('USD: each value’s income, costs and net, the lines without a value last and named, no link for them', () => {
    const report = profitByLabel(accounts, transactions, 'property', '2026-03-01', '2026-03-31');
    const rows = labelBreakdownRows(report.columns, value => names[value] || value, 'Without a value');
    assert.deepEqual(rows.map(row => [row.label, row.value, row.income, row.costs, row.net]), [
      ['Property 5', 'P5', 200000, 0, 200000],
      ['Property 6', 'P6', 100000, 45000, 55000],
      ['Without a value', '', 0, 1500, -1500],
    ]);
    assert.equal(rows.reduce((sum, row) => sum + row.net, 0), 253500);
  });

  test('KWD: costs are stock cost plus expenses, to the fil', () => {
    const rows = labelBreakdownRows([{ value: 'A', income: 12345, cogs: 2000, expense: 345, netIncome: 10000 }], () => 'Branch A', '—');
    assert.deepEqual(rows.map(row => [row.label, row.income, row.costs, row.net]), [['Branch A', 12345, 2345, 10000]]);
  });

  test('the P&L link carries the period and the value, and the P&L reads back exactly that', () => {
    const link = plLabelLink({ dimensionId: 'property', value: 'P 5/א&b' }, '2026-03-01', '2026-03-31');
    assert.ok(link.startsWith('?') && link.endsWith('#reports'));
    const params = new URLSearchParams(link.slice(1, link.indexOf('#')));
    assert.deepEqual([params.get('report'), params.get('start'), params.get('end')], ['pnl', '2026-03-01', '2026-03-31']);
    assert.deepEqual(plLabelFilterFromParams(params), { dimensionId: 'property', value: 'P 5/א&b' });
    params.set('report', 'balance-sheet');
    assert.equal(plLabelFilterFromParams(params), null, 'only a P&L link sets the P&L filter');
    assert.equal(plLabelFilterFromParams(new URLSearchParams('report=pnl&plLabel=property')), null, 'a value is needed too');
  });
});

describe('D-56 on Profit by label', () => {
  afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

  test('the chart draws the same columns as the table, and each value opens the P&L filtered to it', async () => {
    const ws = setComponentWorkspace('owner');
    useAuthStore.setState({ workspaces: [{ ...ws, currency: 'USD', dimensions: [{ id: 'property', name: 'Property' }] }] });
    useLedgerStore.setState({ dimensionNodes: [{ id: 'P5', dimensionId: 'property', description: 'Property 5' }, { id: 'P6', dimensionId: 'property', description: 'Property 6' }] as never });
    globalThis.fetch = (async () => new Response(JSON.stringify(profitByLabel(accounts, transactions, 'property', '2026-03-01', '2026-03-31')), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
    render(<LabelProfitReportView />);
    const breakdown = await waitFor(() => screen.getByTestId('label-breakdown'));
    const chart = within(breakdown).getByRole('region', { name: 'Net income by Property' });
    fireEvent.click(within(chart).getByRole('button', { name: 'Table' }));
    for (const text of ['Property 5', '$2,000.00', 'Property 6', '$450.00', '$550.00', 'Without a value', '-$15.00']) assert.ok(chart.textContent?.includes(text), text);
    const links = within(within(breakdown).getByRole('navigation', { name: 'Open in Profit & Loss' })).getAllByRole('link');
    assert.deepEqual(links.map(link => link.textContent), ['Profit & Loss for Property 5', 'Profit & Loss for Property 6']);
    const href = links[1].getAttribute('href') || '';
    const params = new URLSearchParams(href.slice(1, href.indexOf('#')));
    assert.deepEqual(plLabelFilterFromParams(params), { dimensionId: 'property', value: 'P6' });
    assert.equal(params.get('report'), 'pnl');
    assert.match(params.get('end') || '', /^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('D-56 the P&L opens filtered from the link', () => {
  afterEach(async () => { cleanup(); window.history.replaceState(null, '', '/'); await getSupabase().auth.dispose(); });

  /** Tel Aviv sells 300.00 and pays 100.00 rent; Haifa sells 200.00 (the AU-2 ledger). Linked to Haifa: income 200.00 only. */
  test('a link for Haifa shows the label filter set to Haifa and only Haifa’s lines', async () => {
    stubFetch(404);
    useAuthStore.setState({ user: null, currentWorkspaceId: null, workspaces: [] });
    useLedgerStore.setState({
      accounts: [
        makeChartAccount({ id: 'cash', code: '1000', name: 'Cash', type: 'asset', category: 'Cash' }),
        makeChartAccount({ id: 'sales', code: '4000', name: 'Sales', type: 'income', category: 'Revenue' }),
        makeChartAccount({ id: 'rent', code: '6100', name: 'Rent', type: 'expense', category: 'Operating' }),
      ],
      transactions: [
        makeTransaction({ id: 't1', date: '2026-03-02', status: 'completed', posted: true, lines: [{ accountId: 'cash', amountCents: 30000, dimensions: { location: 'Tel Aviv' } }, { accountId: 'sales', amountCents: -30000, dimensions: { location: 'Tel Aviv' } }] }),
        makeTransaction({ id: 't2', date: '2026-03-03', status: 'completed', posted: true, lines: [{ accountId: 'cash', amountCents: 20000, dimensions: { location: 'Haifa' } }, { accountId: 'sales', amountCents: -20000, dimensions: { location: 'Haifa' } }] }),
        makeTransaction({ id: 't3', date: '2026-03-04', status: 'completed', posted: true, lines: [{ accountId: 'rent', amountCents: 10000, dimensions: { location: 'Tel Aviv' } }, { accountId: 'cash', amountCents: -10000, dimensions: { location: 'Tel Aviv' } }] }),
      ],
      journalEntries: [], isDataTruncated: false,
    } as never);
    const link = plLabelLink({ dimensionId: 'location', value: 'Haifa' }, '2026-03-01', '2026-03-31');
    window.history.replaceState(null, '', `/${link}`);
    const view = render(<ProfitAndLossView startDate="2026-03-01" endDate="2026-03-31" />);
    assert.equal((view.getByLabelText('Label kind') as HTMLSelectElement).value, 'location');
    assert.equal((view.getByLabelText('Label value') as HTMLInputElement).value, 'Haifa');
    const has = (text: string) => view.queryAllByText(moneyMatcher(text)).length > 0;
    await waitFor(() => assert.ok(has(expectedMoney(20000)), 'Haifa income 200.00'));
    assert.ok(!has(expectedMoney(50000)), 'not the whole 500.00');
    assert.ok(!has(expectedMoney(10000)), 'Tel Aviv rent left out');
  });

  // Codex on #1170: a link for a label kind of the workspace's own (Property) used to filter the figures while the
  // selector, which knew only the four built-in kinds, said "All"
  test('a link for the workspace’s own label kind: the selector names it, and only that property’s lines count', async () => {
    stubFetch(404);
    const ws = setComponentWorkspace('owner');
    useAuthStore.setState({ workspaces: [{ ...ws, currency: 'USD', dimensions: [{ id: 'world', name: 'World', isWorld: true }, { id: 'property', name: 'Property' }] }] } as never);
    useLedgerStore.setState({ accounts, transactions, journalEntries: [], isDataTruncated: false } as never);
    window.history.replaceState(null, '', `/${plLabelLink({ dimensionId: 'property', value: 'P6' }, '2026-03-01', '2026-03-31')}`);
    const view = render(<ProfitAndLossView startDate="2026-03-01" endDate="2026-03-31" />);
    const kind = view.getByLabelText('Label kind') as HTMLSelectElement;
    assert.equal(kind.value, 'property');
    assert.equal(kind.selectedOptions[0]?.textContent, 'Property');
    assert.ok(![...kind.options].some(option => option.value === 'world'), 'a world is not a label kind');
    // P6: rent 1,000.00 and the repair 450.00 → net 550.00; P5's 2,000.00 and the fee are left out
    const has = (text: string) => view.queryAllByText(moneyMatcher(text)).length > 0;
    await waitFor(() => assert.ok(has(expectedMoney(55000)), 'P6 net 550.00'));
    assert.ok(!has(expectedMoney(253500)), 'not the whole month');
  });

  // Codex on #1170: after a link opens the P&L, the address follows the filter, so a reload or a shared link shows the
  // statement on screen and never brings back the link's old value
  test('the address follows the label filter, keeps the report and its dates, and drops the keys when the P&L closes', () => {
    stubFetch(404);
    useAuthStore.setState({ user: null, currentWorkspaceId: null, workspaces: [] });
    useLedgerStore.setState({ accounts, transactions, journalEntries: [], isDataTruncated: false } as never);
    window.history.replaceState(null, '', `/${plLabelLink({ dimensionId: 'location', value: 'Haifa' }, '2026-03-01', '2026-03-31')}`);
    const view = render(<ProfitAndLossView startDate="2026-03-01" endDate="2026-03-31" />);
    const address = () => new URLSearchParams(window.location.search);
    assert.deepEqual([address().get('plLabel'), address().get('plLabelValue')], ['location', 'Haifa']);
    fireEvent.change(view.getByLabelText('Label value'), { target: { value: 'Tel Aviv' } });
    assert.deepEqual([address().get('plLabel'), address().get('plLabelValue')], ['location', 'Tel Aviv']);
    assert.deepEqual(plLabelFilterFromParams(address()), { dimensionId: 'location', value: 'Tel Aviv' }, 'a reload opens Tel Aviv');
    fireEvent.change(view.getByLabelText('Label kind'), { target: { value: '' } });
    assert.deepEqual([address().has('plLabel'), address().has('plLabelValue')], [false, false], 'All: no label in the address');
    assert.equal(address().get('report'), 'pnl', 'the report stays');
    assert.equal(window.location.hash, '#reports');
    fireEvent.change(view.getByLabelText('Label kind'), { target: { value: 'location' } });
    fireEvent.change(view.getByLabelText('Label value'), { target: { value: 'Haifa' } });
    assert.equal(address().get('plLabelValue'), 'Haifa');
    view.unmount();
    assert.equal(address().has('plLabel'), false, 'closing the P&L takes its filter out of the address');
    assert.equal(address().get('report'), 'pnl');
  });

  test('withPlLabelParams sets both keys or removes both, and keeps the rest', () => {
    const start = new URLSearchParams('report=pnl&start=2026-03-01&plLabel=location&plLabelValue=Haifa');
    assert.equal(withPlLabelParams(start, { dimensionId: 'property', value: 'P6' }).toString(), 'report=pnl&start=2026-03-01&plLabel=property&plLabelValue=P6');
    assert.equal(withPlLabelParams(start, null).toString(), 'report=pnl&start=2026-03-01');
    assert.equal(start.get('plLabelValue'), 'Haifa', 'the input is not changed');
  });
});

