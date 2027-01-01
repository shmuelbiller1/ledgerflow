/**
 * The Account Statement screen (H-08): pick a customer and a period; the opening balance, each
 * invoice, payment and credit note, and the closing balance (credits count, refunds put back; L-160).
 */
import { stubFetch } from './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import StatementView from '../components/reporting/StatementView';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useAuthStore } from '../stores/useAuthStore';
import type { Workspace } from '../types';
import { makeCreditNote, makeCustomer, makeInvoice, makePayment } from './fixtures';
import { markComponentCollectionsLoaded } from './helpers/componentFixtures';

describe('Account Statement screen', () => {
  beforeEach(() => {
    stubFetch(404);
    useAuthStore.setState({ currentWorkspaceId: 'w1', workspaces: [{ id: 'w1', name: 'W', currency: 'USD' } as Workspace] });
    useLedgerStore.setState({
      customers: [makeCustomer({ id: 'c0', name: 'Zero Ltd' }), makeCustomer({ id: 'c1', name: 'Acme' })],
      vendors: [],
      invoices: [
        makeInvoice({ id: 'i1', number: 'INV-1', customerId: 'c1', amountCents: 100000, date: '2026-01-10', status: 'sent' }),
        makeInvoice({ id: 'i2', number: 'INV-2', customerId: 'c1', amountCents: 50000, date: '2026-03-05', status: 'sent' }),
      ],
      bills: [],
      payments: [makePayment({ id: 'p1', reference: 'PAY-1', contactId: 'c1', direction: 'received', status: 'posted', amountCents: 60000, date: '2026-03-10' })],
      creditNotes: [makeCreditNote({ id: 'cn1', number: 'CN-1', customerId: 'c1', amountCents: 20000, remainingCents: 0, date: '2026-01-20', status: 'applied' })],
      vendorCredits: [],
    });
  });
  afterEach(() => cleanup());

  test('an embedded statement keeps the Reports page heading hierarchy', () => {
    render(<StatementView embedded startDate="2026-03-01" endDate="2026-03-31" />);
    assert.ok(screen.getByRole('heading', { name: 'Account Statement', level: 2 }));
    assert.equal(screen.queryByRole('heading', { name: 'Account Statement', level: 1 }), null);
  });

  test('opening balance, the entries in the period and the closing balance for the chosen customer', () => {
    render(<StatementView startDate="2026-03-01" endDate="2026-03-31" />);
    fireEvent.change(screen.getByLabelText(/Select Customer/), { target: { value: 'c1' } });
    assert.match(screen.getByText('Opening Balance').parentElement!.textContent || '', /\$800\.00/);   // 1,000 - 200 credit
    assert.match(screen.getByText('Ending Outstanding Balance').parentElement!.textContent || '', /\$700\.00/);
    const table = screen.getByText('Opening Balance Brought Forward').closest('table')!;
    assert.match(table.textContent || '', /INV-2.*\$500\.00.*\$1,300\.00/);
    assert.match(table.textContent || '', /PAY-1.*\$600\.00.*\$700\.00/);
    assert.ok(screen.getByRole('button', { name: 'Download PDF: Account Statement for Acme' }), 'SF-39: the PDF button names the report and contact');
  });

  test('a capped journal or chart list is named on the statement', () => {
    useLedgerStore.setState({ truncatedCollections: { transactions: true } });
    render(<StatementView startDate="2026-03-01" endDate="2026-03-31" />);
    assert.ok(screen.getByTestId('statement-capped'));
    cleanup();
    useLedgerStore.setState({ truncatedCollections: { chartAccounts: true } });
    render(<StatementView startDate="2026-03-01" endDate="2026-03-31" />);
    assert.ok(screen.getByTestId('statement-capped'));
  });

  test('no customers or vendors yet says where to add one and hides the empty select', () => {
    useLedgerStore.setState({ customers: [], vendors: [] });
    markComponentCollectionsLoaded('bills', 'creditNotes', 'customers', 'invoices', 'payments', 'vendorCredits', 'vendors');
    render(<StatementView startDate="2026-03-01" endDate="2026-03-31" />);
    assert.ok(screen.getByText('No customers yet. Add a customer under Sales → Customers.'));
    assert.equal(screen.queryByLabelText(/Select Customer/), null);
    fireEvent.click(screen.getByRole('button', { name: 'Vendor Statement' }));
    assert.ok(screen.getByText('No vendors yet. Add a vendor under Purchases → Vendors.'));
    assert.equal(screen.queryByLabelText(/Select Vendor/), null);
  });
});
