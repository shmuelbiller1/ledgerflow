/**
 * F-13 screen: the company label narrows the cash flow statement without a refusal, an empty
 * company shows the empty statement, the section line opens its entries, and the statement has a
 * print root with its sections.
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

describe('F-13 cash flow screen with the company label', () => {
  afterEach(() => { cleanup(); });

  test('company filter narrows, never refuses, empty company is empty, and a section line drills down to its entries', async () => {
    stubFetch(404);
    const workspace = setComponentWorkspace('owner', 'USD');
    useAuthStore.setState({ workspaces: [{ ...workspace, dimensions: [{ id: 'world', name: 'Company', isWorld: true }] }] as never });
    const chart = [
      makeChartAccount({ id: 'bankA', code: '1010', name: 'Bank A', type: 'asset', category: 'Cash' }),
      makeChartAccount({ id: 'bankB', code: '1020', name: 'Bank B', type: 'asset', category: 'Cash' }),
      makeChartAccount({ id: 'sales', code: '4000', name: 'Sales', type: 'income', category: 'Revenue' }),
      makeChartAccount({ id: 'rent', code: '6100', name: 'Rent', type: 'expense', category: 'Operating' }),
    ];
    const nodes = ['A', 'B', 'C'].map(id => ({ id, dimensionId: 'world', description: `${id} company` })) as DimensionNode[];
    const ledger = [
      makeTransaction({
        id: 'f13-view-a', date: '2026-03-02', description: 'A sale', status: 'completed', posted: true,
        lines: [
          { accountId: 'bankA', amountCents: 30_000, dimensions: { world: 'A' } },
          { accountId: 'sales', amountCents: -30_000, dimensions: { world: 'A' } },
        ],
      } as never),
      makeTransaction({
        id: 'f13-view-b', date: '2026-03-03', description: 'B sale', status: 'completed', posted: true,
        lines: [
          { accountId: 'bankB', amountCents: 20_000, dimensions: { world: 'B' } },
          { accountId: 'sales', amountCents: -20_000, dimensions: { world: 'B' } },
        ],
      } as never),
      makeTransaction({
        id: 'f13-view-shared', date: '2026-03-04', description: 'shared rent', status: 'completed', posted: true,
        lines: [
          { accountId: 'rent', amountCents: 5_000, dimensions: { world: 'A' } },
          { accountId: 'rent', amountCents: 4_000, dimensions: { world: 'B' } },
          { accountId: 'bankA', amountCents: -9_000 },
        ],
      } as never),
    ];
    useLedgerStore.setState({ accounts: chart, transactions: ledger, truncatedCollections: {}, isDataTruncated: false, dimensionNodes: nodes });
    const view = render(<CashFlowView startDate="2026-03-01" endDate="2026-03-31" />);
    assert.ok(view.container.querySelector('[data-print-root]'), 'the statement is its own print root');
    assert.ok(view.getAllByRole('button', { name: /Print Statement/i }).length > 0);

    fireEvent.change(view.getByLabelText('Label kind'), { target: { value: 'world' } });
    fireEvent.change(view.getByLabelText('Label value'), { target: { value: 'A' } });
    await waitFor(() => assert.equal(view.queryByTestId('cf-label-refusal'), null, 'company filter never refuses'));
    await waitFor(() => assert.ok(view.getAllByText((content: string) => content.includes('$300.00')).length > 0, 'A keeps its own sale'));
    // the shared unlabelled bank line is not attributed to A, and B's sale is outside A
    assert.equal(view.queryAllByText((content: string) => content.includes('$200.00')).length, 0);

    fireEvent.click(view.getByTestId('cf-section-drill-operating'));
    const dialog = await waitFor(() => view.getByRole('dialog'));
    assert.ok(within(dialog).getAllByText('A sale').length > 0, 'the drill-down lists the entry behind the section');
    assert.equal(within(dialog).queryByText('B sale'), null, 'same company filter inside the drill-down');
    assert.ok(within(dialog).getAllByText('Operating Activities').length > 0, 'each line says its section');

    fireEvent.change(view.getByLabelText('Label value'), { target: { value: 'C' } });
    await waitFor(() => assert.ok(view.getAllByText(/No cash movement in the loaded records/i).length > 0, 'empty statement for a company with no cash'));
    assert.equal(view.queryByTestId('cf-label-refusal'), null);
  });
});
