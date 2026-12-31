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
    assert.ok(within(purchase).getByText((content: string) => content.includes('\u2212$100.00')));
    assert.ok(within(purchase).getByText('View records'));

    fireEvent.click(purchase);
    const dialog = await waitFor(() => view.getByRole('dialog'));
    assert.ok(within(dialog).getByText('Buy equipment'));
    assert.ok(within(dialog).getByText((content: string) => content.includes('\u2212$100.00')));
    fireEvent.click(within(dialog).getByLabelText('Close'));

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
});
