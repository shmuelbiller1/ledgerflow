/**
 * I-23 (help while typing): on an invoice's page, the reference and the memo suggest what this customer's other
 * invoices use, most used first — the workspace's other invoices when the customer has none.
 */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import InvoiceRecordPage from '../components/sales/InvoiceRecordPage';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { getSupabase } from '../lib/db/client';
import { makeInvoice } from './fixtures';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { stubFetch } from './helpers/dom';

const originalFetch = globalThis.fetch;
const ws = 'component-workspace';
const draft = makeInvoice({ id: 'inv-open', number: 'INV-9', customerId: 'acme', status: 'draft', workspaceId: ws });
const withRef = (id: string, customerId: string, milestone: string, notes?: string) =>
  ({ ...makeInvoice({ id, customerId, workspaceId: ws }), milestone, ...(notes ? { notes } : {}) });

beforeEach(() => {
  setComponentWorkspace();
  useUIStore.setState({ language: 'en' });
  markComponentCollectionsLoaded('accounts', 'auditLogs', 'customers', 'payments', 'vendors', 'invoices', 'transactions');
  useLedgerStore.setState({ accounts: [], auditLogs: [], customers: [], payments: [], vendors: [], bills: [], transactions: [], truncatedCollections: {} });
  stubFetch(404);
});
afterEach(async () => {
  cleanup();
  globalThis.fetch = originalFetch;
  await getSupabase().auth.dispose();
});

const page = () => render(<InvoiceRecordPage invoiceId={draft.id} onBack={() => {}} onEdit={() => {}} onSendEmail={() => {}}
  onReceivePayment={() => {}} onPreviewPdf={() => {}} onDownloadPdf={() => {}} onVoid={() => {}} onOpenCustomer={() => {}} />);
const options = (label: RegExp) => {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`Edit ${label.source}`) }));
  const input = screen.getByLabelText(label) as HTMLInputElement;
  return [...(input.list?.querySelectorAll('option') || [])].map(o => o.getAttribute('value'));
};

test('I-23: the reference and the memo suggest this customer\'s own, the most used first', () => {
  useLedgerStore.setState({ invoices: [
    draft,
    withRef('a1', 'acme', 'Phase 2', 'Net 30, thank you'), withRef('a2', 'acme', 'phase 2'), withRef('a3', 'acme', 'Phase 1', 'Net 30, thank you'),
    withRef('o1', 'other', 'Retainer', 'Other customer memo'),
  ] });
  page();
  assert.deepEqual(options(/Reference of/), ['Phase 2', 'Phase 1'], 'any case is one; another customer\'s are not offered');
  fireEvent.keyDown(screen.getByLabelText(/Reference of/), { key: 'Escape' });
  assert.deepEqual(options(/Memo of/), ['Net 30, thank you']);
});

test('I-23: a customer with no earlier invoices gets the workspace\'s', () => {
  useLedgerStore.setState({ invoices: [draft, withRef('o1', 'other', 'Retainer'), withRef('o2', 'other', 'Retainer')] });
  page();
  assert.deepEqual(options(/Reference of/), ['Retainer']);
});

test('#1319 line 92: the lines say why the tax is what it is, one click from the rules found for this invoice', () => {
  useLedgerStore.setState({ invoices: [{ ...draft, date: '2026-05-10' }] });
  page();
  const lines = screen.getByRole('region', { name: 'Invoice lines' });
  const link = within(lines).getByRole('link', { name: 'Why this tax? See the rules found for this document' });
  const href = new URL(link.getAttribute('href')!, 'https://app.test/');
  assert.equal(href.searchParams.get('focus'), 'invoice:inv-open');
  assert.equal(href.searchParams.get('start'), '2026-05-10');
});
