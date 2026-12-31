import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import InvoiceRecordPage from '../components/sales/InvoiceRecordPage';
import BillRecordPage from '../components/purchases/BillRecordPage';
import { useAuthStore } from '../stores/useAuthStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { makeBill, makeInvoice, makePayment } from './fixtures';

const oldFetch = globalThis.fetch;
let response: { id: string; data: Record<string, unknown> } | null;
let fail: boolean;
beforeEach(() => {
  setComponentWorkspace('viewer', 'USD');
  markComponentCollectionsLoaded('accounts', 'auditLogs', 'bills', 'customers', 'invoices', 'payments', 'transactions', 'vendors');
  useLedgerStore.setState({ accounts: [], auditLogs: [], bills: [], customers: [], invoices: [], payments: [], transactions: [], vendors: [], truncatedCollections: { invoices: true, bills: true } });
  response = null; fail = false;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (/\/rest\/v1\/(invoices|bills)/.test(String(input))) {
      return new Response(JSON.stringify(fail ? { message: 'Offline' } : response ? [response] : []), { status: fail ? 400 : 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
});
afterEach(async () => { cleanup(); globalThis.fetch = oldFetch; await getSupabase().auth.dispose(); });

for (const kind of ['invoice', 'bill'] as const) {
  const caption = kind === 'invoice' ? 'Invoice' : 'Bill';
  const view = (id = 'p1') => kind === 'invoice'
    ? <InvoiceRecordPage invoiceId={id} scopedLink onBack={() => {}} onEdit={() => {}} onSendEmail={() => {}} onReceivePayment={() => {}} onPreviewPdf={() => {}} onDownloadPdf={() => {}} onVoid={() => {}} onOpenCustomer={() => {}} />
    : <BillRecordPage billId={id} scopedLink onBack={() => {}} onEdit={() => {}} onPay={() => {}} onPreviewPdf={() => {}} onVoid={() => {}} onOpenVendor={() => {}} onApproveClaim={() => {}} />;
  const record = (workspaceId = 'component-workspace') => kind === 'invoice'
    ? makeInvoice({ id: 'p1', workspaceId, number: 'CAP-1', amountCents: 10000, amountPaidCents: 2500, status: 'sent' })
    : makeBill({ id: 'p1', workspaceId, number: 'CAP-1', amountCents: 10000, amountPaidCents: 2500, status: 'pending' });

  test(`${kind}: loads a capped record and its real $100 total and $75 due`, async () => {
    response = { id: 'p1', data: record() as unknown as Record<string, unknown> };
    render(view());
    assert.ok(screen.getByText(`Loading ${kind}…`));
    assert.ok(await screen.findByRole('heading', { name: `${caption} CAP-1` }));
    assert.match(document.body.textContent || '', /100\.00/);
    assert.match(document.body.textContent || '', /75\.00/);
  });
  test(`${kind}: foreign record is not shown, even if its id is known`, async () => {
    response = { id: 'p1', data: record('other-workspace') as unknown as Record<string, unknown> };
    render(view());
    assert.ok(await screen.findByRole('heading', { name: `${caption} not found` }));
    assert.equal(screen.queryByRole('heading', { name: `${caption} CAP-1` }), null);
  });
  test(`${kind}: failure remains retryable, and workspace switch hides old data`, async () => {
    fail = true;
    render(view());
    assert.ok(await screen.findByRole('heading', { name: `${caption} unavailable` }));
    fail = false; response = { id: 'p1', data: record() as unknown as Record<string, unknown> };
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    assert.ok(await screen.findByRole('heading', { name: `${caption} CAP-1` }));
    act(() => useAuthStore.setState({ currentWorkspaceId: 'other-workspace' }));
    assert.equal(screen.queryByRole('heading', { name: `${caption} CAP-1` }), null);
    assert.ok(screen.getByText(`Loading ${kind}…`));
    act(() => useDataNeedsStore.setState({ loadedWorkspaceId: 'other-workspace' }));
    assert.ok(await screen.findByRole('heading', { name: `${caption} not found` }));
  });
  test(`${kind}: stale other-workspace list and payments are not exposed`, async () => {
    response = { id: 'p1', data: record() as unknown as Record<string, unknown> };
    const payment = makePayment({ id: 'foreign-payment', workspaceId: 'other-workspace', amountCents: 90000,
      direction: kind === 'invoice' ? 'received' : 'made', allocations: [{ documentType: kind, documentId: 'p1', amountCents: 90000 }] });
    act(() => useLedgerStore.setState(kind === 'invoice' ? { invoices: [record('other-workspace') as ReturnType<typeof makeInvoice>], payments: [payment] } : { bills: [record('other-workspace') as ReturnType<typeof makeBill>], payments: [payment] }));
    render(view());
    assert.ok(await screen.findByRole('heading', { name: `${caption} CAP-1` }));
    assert.doesNotMatch(document.body.textContent || '', /900\.00/);
  });
}
