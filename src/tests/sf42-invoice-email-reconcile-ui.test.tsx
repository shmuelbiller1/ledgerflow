/** SF-42: the invoice screen lets an owner reconcile an approved email whose send state is unknown. */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import InvoiceRecordPage from '../components/sales/InvoiceRecordPage';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { getSupabase } from '../lib/db/client';
import { makeInvoice } from './fixtures';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';

const originalFetch = globalThis.fetch;
const ws = 'component-workspace';
const invoice = makeInvoice({ id: 'inv-email-trouble', number: 'INV-9', customerId: 'acme', status: 'sent', workspaceId: ws });
const noop = () => {};

beforeEach(() => {
  setComponentWorkspace();
  useUIStore.setState({ language: 'en' });
  markComponentCollectionsLoaded('accounts', 'auditLogs', 'customers', 'payments', 'vendors', 'invoices', 'transactions');
  useLedgerStore.setState({ accounts: [], auditLogs: [], customers: [], payments: [], vendors: [], bills: [], invoices: [invoice], transactions: [], truncatedCollections: {} });
});

afterEach(async () => {
  cleanup();
  globalThis.fetch = originalFetch;
  await getSupabase().auth.dispose();
});

const page = () => render(
  <InvoiceRecordPage invoiceId={invoice.id} onBack={noop} onEdit={noop} onSendEmail={noop}
    onReceivePayment={noop} onPreviewPdf={noop} onDownloadPdf={noop} onVoid={noop} onOpenCustomer={noop} />,
);

for (const event of ['sending', 'ambiguous'] as const) {
  test(`SF-42: owner sees the unknown ${event} send, records evidence, and clears it for retry`, async () => {
    const claimId = `approved-${'a'.repeat(64)}`;
    const bodies: unknown[] = [];
    let cleared = false;
    let logCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith(`/api/v1/workspaces/${ws}/emails/log/${invoice.id}`)) {
        logCalls += 1;
        return Response.json({
          status: 'success',
          events: [{
            id: claimId,
            event: cleared ? 'retry-authorized' : event,
            recipient: 'billing@acme.example',
            error: cleared ? null : 'Provider outcome unknown; verify delivery before authorizing a retry.',
            timestamp: new Date(Date.now() - 16 * 60_000).toISOString(),
          }],
        });
      }
      if (url.endsWith(`/api/v1/workspaces/${ws}/emails/invoices/${invoice.id}`) && init?.method === 'POST') {
        bodies.push(typeof init.body === 'string' ? JSON.parse(init.body) : init.body);
        cleared = true;
        return Response.json({ status: 'success' });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    page();
    const button = await screen.findByRole('button', { name: 'It did not go out, try again' });
    assert.ok(screen.getByRole('button', { name: 'It arrived' }), 'the owner can also confirm the email arrived');
    assert.equal((button as HTMLButtonElement).disabled, true, 'evidence is needed before sending');
    assert.ok(screen.getByText('What did the email provider show?'));
    assert.ok(screen.getByText('Provider outcome unknown; verify delivery before authorizing a retry.'));
    assert.ok(screen.getByText(/The approved email to billing@acme\.example/));

    fireEvent.change(screen.getByLabelText('What did the email provider show?'), { target: { value: 'No message in provider search' } });
    fireEvent.click(button);
    await waitFor(() => assert.equal(bodies.length, 1));
    assert.deepEqual(bodies[0], { reconciliation: { claimId, sent: false, evidence: 'No message in provider search' } });
    await waitFor(() => assert.equal(screen.queryByRole('button', { name: 'It did not go out, try again' }), null));
    assert.ok(screen.getAllByText('The email is cleared. It can be approved again.').length >= 1);
    assert.ok(logCalls >= 2, 'the send log is read again after reconcile');
  });
}

test('SF-42: owner confirms the email arrived and records sent: true', async () => {
  const claimId = `approved-${'b'.repeat(64)}`;
  const bodies: unknown[] = [];
  let cleared = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith(`/api/v1/workspaces/${ws}/emails/log/${invoice.id}`)) {
      return Response.json({
        status: 'success',
        events: [{
          id: claimId,
          event: cleared ? 'sent' : 'ambiguous',
          recipient: 'billing@acme.example',
          error: cleared ? null : 'Provider outcome unknown; verify delivery before authorizing a retry.',
          timestamp: new Date(Date.now() - 16 * 60_000).toISOString(),
        }],
      });
    }
    if (url.endsWith(`/api/v1/workspaces/${ws}/emails/invoices/${invoice.id}`) && init?.method === 'POST') {
      bodies.push(typeof init.body === 'string' ? JSON.parse(init.body) : init.body);
      cleared = true;
      return Response.json({ status: 'success' });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;

  page();
  const arrived = await screen.findByRole('button', { name: 'It arrived' });
  assert.equal((arrived as HTMLButtonElement).disabled, true, 'evidence is needed before confirming');
  fireEvent.change(screen.getByLabelText('What did the email provider show?'), { target: { value: 'Provider shows the message accepted' } });
  fireEvent.click(arrived);
  await waitFor(() => assert.equal(bodies.length, 1));
  assert.deepEqual(bodies[0], { reconciliation: { claimId, sent: true, evidence: 'Provider shows the message accepted' } });
  await waitFor(() => assert.equal(screen.queryByRole('button', { name: 'It arrived' }), null));
  assert.ok(screen.getAllByText('The email is cleared. It can be approved again.').length >= 1);
});

test('SF-42: a sending row shows the warning only after 15 minutes', async () => {
  let logCalls = 0;
  const sendingAt = (ageMinutes: number) => Response.json({
    status: 'success',
    events: [{
      id: `approved-${'c'.repeat(64)}`, event: 'sending', recipient: 'billing@acme.example', error: null,
      timestamp: new Date(Date.now() - ageMinutes * 60_000).toISOString(),
    }],
  });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith(`/api/v1/workspaces/${ws}/emails/log/${invoice.id}`)) {
      logCalls += 1;
      return sendingAt(14);
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  page();
  await waitFor(() => assert.ok(logCalls >= 1));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  assert.equal(screen.queryByLabelText('What did the email provider show?'), null, 'one minute before 15 the warning is not shown yet');
  assert.equal(screen.queryByRole('button', { name: 'It did not go out, try again' }), null);
  cleanup();

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith(`/api/v1/workspaces/${ws}/emails/log/${invoice.id}`)) return sendingAt(16);
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  page();
  await screen.findByRole('button', { name: 'It did not go out, try again' });
  assert.ok(screen.getByText(/The approved email to billing@acme\.example started sending/), 'one minute after 15 the warning is shown');
});

test('SF-42: a viewer sees no owner reconcile control or send-log request', async () => {
  setComponentWorkspace('viewer');
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return Response.json({ status: 'success', events: [] });
  }) as typeof fetch;

  page();
  await waitFor(() => assert.ok(screen.getAllByText(/INV-9/).length >= 1));
  assert.equal(screen.queryByRole('button', { name: 'It did not go out, try again' }), null);
  assert.equal(screen.queryByLabelText('What did the email provider show?'), null);
  assert.equal(urls.some(url => url.includes('/emails/log/')), false);
});
