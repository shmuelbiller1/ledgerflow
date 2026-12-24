// Worked figures below are USD documents / two-decimal source data; keep their books explicit.
/**
 * A-190 screen: top customers. Big Ltd invoiced $1,000 this January inside the default
 * year-to-date period and ranks above Small Ltd's $200 (lib test works the full figures).
 */
import { stubFetch } from './helpers/dom';
import { currencyBookCases } from './helpers/currencyBookCases';
import test, { afterEach, beforeEach, describe, mock } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import TopPartiesReportView from '../components/reporting/TopPartiesReportView';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { getSupabase } from '../lib/db/client';

const year = '2026';

// the documents of these tests are of 2026
beforeEach(() => mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-20T12:00:00Z') }));
afterEach(() => mock.timers.reset());

describe('Top customers and vendors screen', () => {
  beforeEach(() => {
    stubFetch(404);
    setComponentWorkspace('owner', 'USD');
    markComponentCollectionsLoaded('customers', 'invoices', 'payments', 'creditNotes', 'vendors', 'bills', 'vendorCredits');
    useLedgerStore.setState({
      customers: [
        { id: 'c1', name: 'Big Ltd', workspaceId: 'component-workspace' },
        { id: 'c2', name: 'Small Ltd', workspaceId: 'component-workspace' },
      ],
      vendors: [],
      invoices: [
        { id: 'i1', customerId: 'c1', status: 'sent', date: `${year}-01-10`, amountCents: 100_000, amountPaidCents: 0, currency: 'USD', workspaceId: 'component-workspace' },
        { id: 'i2', customerId: 'c2', status: 'sent', date: `${year}-01-12`, amountCents: 20_000, amountPaidCents: 0, currency: 'USD', workspaceId: 'component-workspace' },
      ],
      bills: [], payments: [], creditNotes: [], vendorCredits: [], truncatedCollections: {},
    } as never);
  });
  afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

  test('JPY ranking and trend convert USD at the stored rate into whole yen', () => {
    const workspace = useAuthStore.getState().getCurrentWorkspace()!;
    useAuthStore.setState({ workspaces: [{ ...workspace, currency: 'JPY' }] });
    const [invoice] = useLedgerStore.getState().invoices;
    // USD 100.00 at ¥150 per dollar = ¥15,000, not ¥1,500,000.
    useLedgerStore.setState({ invoices: [{ ...invoice, amountCents: 10_000, exchangeRate: 150 }] });
    render(<TopPartiesReportView />);
    assert.match(screen.getByRole('rowheader', { name: 'Big Ltd' }).parentElement!.textContent || '', /¥15,000/);
    assert.ok(screen.getByRole('img', { name: /highest month ¥15,000/ }));
  });

  test('capped credits mean an empty loaded ranking is provisional, not no activity', () => {
    useLedgerStore.setState({ invoices: [], truncatedCollections: { creditNotes: true } });
    render(<TopPartiesReportView />);
    assert.ok(screen.getByText(/No activity in the loaded records/));
    assert.equal(screen.getByRole('note').getAttribute('data-provenance'), 'incomplete');
    assert.equal(screen.queryByText(/Nothing was invoiced/), null);
  });

  test('the biggest customer is first with its invoiced amount and a labelled trend', () => {
    render(<TopPartiesReportView />);
    const big = screen.getByRole('rowheader', { name: 'Big Ltd' });
    const small = screen.getByRole('rowheader', { name: 'Small Ltd' });
    assert.ok(big.compareDocumentPosition(small) & Node.DOCUMENT_POSITION_FOLLOWING, 'Big Ltd ranks first');
    assert.match(big.parentElement!.textContent || '', /\$1,000\.00/);
    assert.match(small.parentElement!.textContent || '', /\$200\.00/);
    assert.ok(screen.getByRole('img', { name: /12-month trend: highest month \$1,000\.00/ }), 'the trend line says its figures');
  });
});


// Additional books coverage; the historical USD worked examples above remain unchanged.
for (const { currency, money } of currencyBookCases) {
  test(`${currency} top-party ranking displays its own minor units without dollar conversion`, () => {
    stubFetch(404); setComponentWorkspace('owner', currency);
    markComponentCollectionsLoaded('customers', 'invoices', 'vendors', 'bills', 'payments', 'creditNotes', 'vendorCredits');
    useLedgerStore.setState({ customers: [{ id: 'matrix', name: 'Matrix customer', workspaceId: 'component-workspace' }], invoices: [{ id: 'matrix-inv', customerId: 'matrix',
      status: 'sent', date: `${year}-01-10`, amountCents: 12345, amountPaidCents: 0, currency, workspaceId: 'component-workspace' }],
      vendors: [], bills: [], payments: [], creditNotes: [], vendorCredits: [], truncatedCollections: {} } as never);
    try {
      render(<TopPartiesReportView />);
      const row = screen.getByRole('rowheader', { name: /Matrix customer/ }).parentElement!;
      assert.ok(row.textContent?.includes(money));
      assert.ok(screen.getAllByRole('img').some(image => image.getAttribute('aria-label')?.includes(`12-month trend: highest month ${money}`)));
    } finally { cleanup(); }
  });
}
