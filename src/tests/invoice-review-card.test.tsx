/**
 * Step 9 "create the sales invoices": the form reads the customer's usual Location from the books,
 * offers each shop once, shows number, date and terms on a short review card before saving, and
 * saves one invoice once. The card never saves or posts anything by itself.
 */
import { stubFetch } from './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import InvoiceModal from '../components/sales/InvoiceModal';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import type { DimensionNode, Invoice, Workspace } from '../types';
import { makeChartAccount, makeCustomer } from './fixtures';

const accounts = [makeChartAccount({ id: 'rev', name: 'Product Sales', type: 'income' })];
const customers = [
  makeCustomer({ id: 'c1', name: 'Alder Street Offices' }),
  makeCustomer({ id: 'c2', name: 'Bramble Grocers' }),
  makeCustomer({ id: 'c3', name: 'Cedar Works' }),
];
const nodes: DimensionNode[] = [
  { id: 'L1', dimensionId: 'location', description: 'Harbour Gate', status: 'active' },
  { id: 'L2', dimensionId: 'location', description: 'Mill Square', status: 'active' },
  // the same shop saved a second time under another value
  { id: 'L3', dimensionId: 'location', description: 'Harbour Gate', status: 'active' },
];
const line = (over: Record<string, unknown>) => ({ id: 'l1', description: 'Website audit', quantity: 1, rateCents: 125000, amountCents: 125000, accountId: 'rev', ...over });
const pastInvoices = [
  { id: 'i1', customerId: 'c1', number: 'INV-1001', date: '2026-11-05', status: 'sent', amountCents: 125000, items: [line({ dimensions: { location: 'L1' } })] },
  { id: 'i2', customerId: 'c2', number: 'INV-1002', date: '2026-11-12', status: 'sent', amountCents: 84000, items: [line({ id: 'a', dimensions: { location: 'L1' } }), line({ id: 'b', dimensions: { location: 'L2' } })] },
  { id: 'i3', customerId: 'c3', number: 'INV-1003', date: '2026-11-12', status: 'void', amountCents: 5000, items: [line({ dimensions: { location: 'L2' } })] },
] as unknown as Invoice[];
const input = (label: RegExp | string) => screen.getByLabelText(label) as HTMLInputElement;

describe('Invoice form reads the books and asks for one short review', () => {
  beforeEach(() => {
    stubFetch(404);
    useAuthStore.setState({ currentWorkspaceId: 'w1', workspaces: [{ id: 'w1', name: 'W', currency: 'USD' } as Workspace] });
    useLedgerStore.setState({ inventory: [], taxRates: [], invoices: pastInvoices, dimensionNodes: nodes, transactions: [], projects: [] });
  });
  afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

  test('picking a customer fills the line Location from their last invoice, one value for one shop', () => {
    render(<InvoiceModal isOpen onClose={() => {}} onSave={() => {}} customers={customers} accounts={accounts} />);
    fireEvent.change(input('Customer'), { target: { value: 'Alder Street Offices' } });
    const labelsButton = screen.getByRole('button', { name: /Labels for line 1/ });
    assert.match(labelsButton.textContent || '', /Location Harbour Gate/);
    fireEvent.click(labelsButton);
    assert.equal(input('Location for line 1').value, 'L1', 'the workspace\'s own value, not the second node for the same shop');
    const offered = Array.from(document.querySelectorAll('datalist option')).filter(option => option.textContent === 'Harbour Gate') as HTMLOptionElement[];
    assert.equal(offered.length, 1, 'the shop is offered once');
    assert.equal(offered[0].value, 'L1');
  });

  test('switching to a customer with a saved Location default replaces the Location filled from history', () => {
    const withDefault = [
      ...customers,
      makeCustomer({ id: 'c4', name: 'Dune Bakery', metadata: { documentDefaults: { dimensions: { location: 'L2' } } } }),
    ];
    render(<InvoiceModal isOpen onClose={() => {}} onSave={() => {}} customers={withDefault} accounts={accounts} />);
    fireEvent.change(input('Customer'), { target: { value: 'Alder Street Offices' } });
    assert.match(screen.getByRole('button', { name: /Labels for line 1/ }).textContent || '', /Location Harbour Gate/);
    fireEvent.change(input('Customer'), { target: { value: 'Dune Bakery' } });
    const labelsButton = screen.getByRole('button', { name: /Labels for line 1/ });
    assert.match(labelsButton.textContent || '', /Location Mill Square/, 'the new customer default replaces the old automatic value');
    fireEvent.click(labelsButton);
    assert.equal(input('Location for line 1').value, 'L2');
  });

  test('two Locations on the customer\'s last invoice fill nothing, and a void invoice is not a source', () => {
    render(<InvoiceModal isOpen onClose={() => {}} onSave={() => {}} customers={customers} accounts={accounts} />);
    fireEvent.change(input('Customer'), { target: { value: 'Bramble Grocers' } });
    const labelsButton = screen.getByRole('button', { name: /Labels for line 1/ });
    assert.doesNotMatch(labelsButton.textContent || '', /Location /);
    fireEvent.click(labelsButton);
    assert.equal(input('Location for line 1').value, '');
    cleanup();
    render(<InvoiceModal isOpen onClose={() => {}} onSave={() => {}} customers={customers} accounts={accounts} />);
    fireEvent.change(input('Customer'), { target: { value: 'Cedar Works' } });
    assert.doesNotMatch(screen.getByRole('button', { name: /Labels for line 1/ }).textContent || '', /Location /);
  });

  test('the review card shows number, date, terms, lines, Location and total; two presses save one invoice', async () => {
    const saved: Partial<Invoice>[] = [];
    render(<InvoiceModal isOpen onClose={() => {}} onSave={invoice => { saved.push(invoice); }} customers={customers} accounts={accounts}
      initialInvoice={{
        customerId: 'c1', customerName: 'Alder Street Offices', number: 'INV-2001', date: '2026-11-05', paymentTerms: 'net_30', dueDate: '2026-12-05',
        items: [{ id: 'n1', description: 'Website audit', quantity: 1, rateCents: 125000, amountCents: 125000, accountId: 'rev' }],
      }} />);
    const card = screen.getByRole('region', { name: 'Review invoice' });
    const text = card.textContent || '';
    for (const expected of ['Alder Street Offices', 'INV-2001', '2026-11-05', '2026-12-05', 'Net 30', 'Website audit', 'Location: Harbour Gate', '$1,250.00', 'Nothing is saved until you press one of the buttons below.']) {
      assert.ok(text.includes(expected), `the review card shows ${expected}`);
    }
    assert.equal(saved.length, 0, 'the card does not save or post anything by itself');
    await act(async () => { fireEvent.click(screen.getByText('Save & Close')); fireEvent.click(screen.getByText('Save & Close')); });
    assert.equal(saved.length, 1, 'one invoice, not two');
    assert.equal(saved[0].items?.[0].dimensions?.location, 'L1');
  });
});
