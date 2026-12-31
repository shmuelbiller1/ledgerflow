/**
 * F-26 screen: investing/financing lines show a signed amount and open the records behind them,
 * empty sections say there is no activity, and the company filter is only offered with more than
 * one company and defaults to all companies.
 */
import { stubFetch } from './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import CashFlowView from '../components/ledger/CashFlowView';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useAuthStore } from '../stores/useAuthStore';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount, makeTransaction } from './fixtures';
import { ReportMoneyContext } from '../hooks/useReportMoney';
import { useUIStore } from '../stores/useUIStore';
import type { DimensionNode } from '../types';

const chart = [
  makeChartAccount({ id: 'bankA', code: '1010', name: 'Bank A', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'bankB', code: '1020', name: 'Bank B', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'equipment', code: '1500', name: 'Equipment', type: 'asset', category: 'Fixed Assets' }),
  makeChartAccount({ id: 'capital', code: '3000', name: 'Owner Capital', type: 'equity', category: 'Equity' }),
  makeChartAccount({ id: 'sales', code: '4000', name: 'Sales', type: 'income', category: 'Revenue' }),
];

describe('F-26 cash flow screen sections and company filter', () => {
  afterEach(() => { cleanup(); });

  test('investing/financing lines carry signs and records, no-activity text shows for empty sections, and the company filter defaults to all', async () => {
    stubFetch(404);
    const workspace = setComponentWorkspace('owner', 'USD');
    useAuthStore.setState({ workspaces: [{ ...workspace, dimensions: [{ id: 'world', name: 'Company', isWorld: true }] }] as never });
    const nodes = ['A', 'B'].map(id => ({ id, dimensionId: 'world', description: `${id} company` })) as DimensionNode[];
    const ledger = [
      makeTransaction({
        id: 'f26-buy-equipment', date: '2026-03-02', description: 'Buy equipment', status: 'completed', posted: true,
        lines: [
          { accountId: 'equipment', amountCents: 10_000, dimensions: { world: 'A' } },
          { accountId: 'bankA', amountCents: -10_000, dimensions: { world: 'A' } },
        ],
      } as never),
      makeTransaction({
        id: 'f26-owner-capital', date: '2026-03-03', description: 'Owner contribution', status: 'completed', posted: true,
        lines: [
          { accountId: 'bankA', amountCents: 5_000, dimensions: { world: 'A' } },
          { accountId: 'capital', amountCents: -5_000, dimensions: { world: 'A' } },
        ],
      } as never),
    ];
    useLedgerStore.setState({ accounts: chart, transactions: ledger, truncatedCollections: {}, isDataTruncated: false, dimensionNodes: nodes });
    const view = render(<CashFlowView startDate="2026-03-01" endDate="2026-03-31" />);

    // Default is all companies; both companies are offered.
    const companySelect = view.getByLabelText('Company');
    assert.equal((companySelect as HTMLSelectElement).value, '');
    assert.ok(within(companySelect).getByRole('option', { name: 'All companies' }));
    assert.ok(view.getByTestId('cf-category-investing-fixed-asset-purchases'));
    assert.ok(view.getByTestId('cf-category-financing-owner-contributions'));
    assert.equal(view.queryByTestId('cf-section-empty-investing'), null);
    assert.equal(view.queryByTestId('cf-section-empty-financing'), null);
    // money out is shown with a minus sign and the records link is on the line
    const purchase = view.getByTestId('cf-category-investing-fixed-asset-purchases');
    const purchaseAmount = within(purchase).getByText((content: string) => content.includes('\u2212$100.00'));
    assert.ok(purchaseAmount);
    assert.equal(purchaseAmount.closest('button'), null, 'the printed figure is not inside a button');
    assert.ok(within(purchase).getByText('View records'));
    // The investing total is printed as text, not only inside a hidden button.
    const investingTotal = view.getByTestId('cf-section-total-investing');
    assert.equal(within(investingTotal).getByText((content: string) => content.includes('$100.00')).closest('button'), null);
    // Print and Close use the shared button classes.
    assert.match(view.getByRole('button', { name: /Print Statement/i }).className, /\bbtn-tonal\b/);

    const opened: unknown[] = [];
    const previousOpen = useUIStore.getState().openRecord;
    useUIStore.setState({ openRecord: record => { opened.push(record); } });
    fireEvent.click(purchase);
    const dialog = await waitFor(() => view.getByRole('dialog'));
    assert.ok(within(dialog).getByText('Buy equipment'));
    assert.ok(within(dialog).getByText((content: string) => content.includes('\u2212$100.00')));
    const close = within(dialog).getByLabelText('Close');
    assert.match(close.className, /\bbtn-quiet\b/);
    assert.match(close.className, /\bbtn-icon\b/);
    fireEvent.click(within(dialog).getByRole('button', { name: /Buy equipment/ }));
    assert.deepEqual(opened, [{ type: 'transaction', id: 'f26-buy-equipment' }]);
    useUIStore.setState({ openRecord: previousOpen });
    fireEvent.click(close);

    // Company B has no investing or financing records: both sections say there is no activity.
    fireEvent.change(companySelect, { target: { value: 'B' } });
    await waitFor(() => assert.ok(view.getByTestId('cf-section-empty-investing')));
    assert.ok(view.getByTestId('cf-section-empty-financing'));
    assert.match(view.getByTestId('cf-section-empty-investing').textContent || '', /No investing activity/i);
    assert.match(view.getByTestId('cf-section-empty-financing').textContent || '', /No financing activity/i);
  });

  test('the company filter is not offered when the workspace has one company', () => {
    stubFetch(404);
    const workspace = setComponentWorkspace('owner', 'USD');
    useAuthStore.setState({ workspaces: [{ ...workspace, dimensions: [{ id: 'world', name: 'Company', isWorld: true }] }] as never });
    const nodes = [{ id: 'A', dimensionId: 'world', description: 'A company' }] as DimensionNode[];
    useLedgerStore.setState({ accounts: chart, transactions: [], truncatedCollections: {}, isDataTruncated: false, dimensionNodes: nodes });
    const view = render(<CashFlowView startDate="2026-03-01" endDate="2026-03-31" />);
    assert.equal(view.queryByLabelText('Company'), null);
  });

  test('the same company in the selector and the label filter makes one clause, not a refusal', async () => {
    stubFetch(404);
    const workspace = setComponentWorkspace('owner', 'USD');
    useAuthStore.setState({ workspaces: [{ ...workspace, dimensions: [{ id: 'world', name: 'Company', isWorld: true }] }] as never });
    const nodes = ['A', 'B'].map(id => ({ id, dimensionId: 'world', description: id === 'A' ? 'A company' : 'B company' })) as DimensionNode[];
    const ledger = [
      makeTransaction({
        id: 'f26-a-capital', date: '2026-03-03', description: 'Owner contribution', status: 'completed', posted: true,
        lines: [
          { accountId: 'bankA', amountCents: 5_000, dimensions: { world: 'A' } },
          { accountId: 'capital', amountCents: -5_000, dimensions: { world: 'A' } },
        ],
      } as never),
      makeTransaction({
        id: 'f26-b-capital', date: '2026-03-04', description: 'Owner contribution B', status: 'completed', posted: true,
        lines: [
          { accountId: 'bankB', amountCents: 7_000, dimensions: { world: 'B' } },
          { accountId: 'capital', amountCents: -7_000, dimensions: { world: 'B' } },
        ],
      } as never),
    ];
    useLedgerStore.setState({ accounts: chart, transactions: ledger, truncatedCollections: {}, isDataTruncated: false, dimensionNodes: nodes });
    const view = render(<CashFlowView startDate="2026-03-01" endDate="2026-03-31" />);
    fireEvent.change(view.getByLabelText('Company'), { target: { value: 'A' } });
    fireEvent.change(view.getByLabelText('Label kind'), { target: { value: 'world' } });
    fireEvent.change(view.getByLabelText('Label value'), { target: { value: 'A' } });
    await waitFor(() => assert.ok(view.getByTestId('cf-category-financing-owner-contributions')));
    assert.equal(view.queryByTestId('cf-label-refusal'), null);
    assert.ok(within(view.getByTestId('cf-category-financing-owner-contributions')).getByText((content: string) => content.includes('$50.00')));
  });

  test('category amounts and detail rows use the report money formatter', async () => {
    stubFetch(404);
    const workspace = setComponentWorkspace('owner', 'USD');
    useAuthStore.setState({ workspaces: [{ ...workspace, dimensions: [{ id: 'world', name: 'Company', isWorld: true }] }] as never });
    const nodes = [{ id: 'A', dimensionId: 'world', description: 'A company' }] as DimensionNode[];
    const ledger = [
      makeTransaction({
        id: 'f26-money', date: '2026-03-02', description: 'Buy equipment', status: 'completed', posted: true,
        lines: [
          { accountId: 'equipment', amountCents: 10_000, dimensions: { world: 'A' } },
          { accountId: 'bankA', amountCents: -10_000, dimensions: { world: 'A' } },
        ],
      } as never),
    ];
    useLedgerStore.setState({ accounts: chart, transactions: ledger, truncatedCollections: {}, isDataTruncated: false, dimensionNodes: nodes });
    const format = (cents: number | null | undefined) => `R${((Number(cents) || 0) / 100).toFixed(2)}`;
    const view = render(
      <ReportMoneyContext.Provider value={{ format: format as never, onShown: () => undefined }}>
        <CashFlowView startDate="2026-03-01" endDate="2026-03-31" />
      </ReportMoneyContext.Provider>
    );
    const category = view.getByTestId('cf-category-investing-fixed-asset-purchases');
    assert.ok(within(category).getByText('\u2212R100.00'));
    fireEvent.click(category);
    const dialog = await waitFor(() => view.getByRole('dialog'));
    assert.ok(within(dialog).getByText('\u2212R100.00'));
  });

  test('when the ledger becomes capped the selected company is cleared with its control', async () => {
    stubFetch(404);
    const workspace = setComponentWorkspace('owner', 'USD');
    useAuthStore.setState({ workspaces: [{ ...workspace, dimensions: [{ id: 'world', name: 'Company', isWorld: true }] }] as never });
    const nodes = ['A', 'B'].map(id => ({ id, dimensionId: 'world', description: `${id} company` })) as DimensionNode[];
    const ledger = [
      makeTransaction({
        id: 'f26-buy', date: '2026-03-02', description: 'Buy equipment', status: 'completed', posted: true,
        lines: [
          { accountId: 'equipment', amountCents: 10_000, dimensions: { world: 'A' } },
          { accountId: 'bankA', amountCents: -10_000, dimensions: { world: 'A' } },
        ],
      } as never),
    ];
    useLedgerStore.setState({ accounts: chart, transactions: ledger, truncatedCollections: {}, isDataTruncated: false, dimensionNodes: nodes });
    const view = render(<CashFlowView startDate="2026-03-01" endDate="2026-03-31" />);
    fireEvent.change(view.getByLabelText('Company'), { target: { value: 'B' } });
    await waitFor(() => assert.ok(view.getByTestId('cf-section-empty-investing')));
    useLedgerStore.setState({ truncatedCollections: { transactions: true }, isDataTruncated: true });
    await waitFor(() => assert.equal(view.queryByLabelText('Company'), null));
    await waitFor(() => assert.ok(view.getByTestId('cf-category-investing-fixed-asset-purchases')));
  });
});
