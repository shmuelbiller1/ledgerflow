/**
 * Job 1 UI: the public `/make-invoice` page can use the server PDF and email path. The page sends
 * the same free-invoice model to the capability save route, reuses one token while the form is
 * unchanged, and never asks the visitor to type a recipient on the email request.
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import FreeInvoiceMaker from '../components/public/FreeInvoiceMaker';

interface Call { url: string; method: string; body: unknown }

function stubServerFetch(options: { pdfStatus?: number; emailStatus?: number } = {}) {
  const calls: Call[] = [];
  const token = `free_${'a'.repeat(64)}`;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method || 'GET';
    calls.push({ url, method, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
    if (url === '/api/v1/invoices/public/free' && method === 'POST') {
      return new Response(JSON.stringify({ status: 'success', token, expiresAt: '2027-01-20T00:00:00.000Z', emailAvailable: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url.endsWith(`/${token}/pdf`) && method === 'GET') {
      return new Response(new Uint8Array([37, 80, 68, 70, 45, 49]), { status: options.pdfStatus ?? 200, headers: { 'Content-Type': 'application/pdf' } });
    }
    if (url.endsWith(`/${token}/email`) && method === 'POST') {
      return new Response(JSON.stringify({ status: 'success', sent: true, to: 'billing@acme.test', sentAt: '2026-12-21T10:00:00.000Z' }), { status: options.emailStatus ?? 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({ error: 'unexpected call' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return { calls, token };
}

function fillInvoice() {
  fireEvent.change(screen.getByLabelText('Bill to'), { target: { value: 'Acme Ltd' } });
  fireEvent.change(screen.getByLabelText('From (your business)'), { target: { value: 'Dana Design' } });
  fireEvent.change(screen.getByLabelText('Line 1 description'), { target: { value: 'Logo design' } });
  fireEvent.change(screen.getByLabelText('Line 1 quantity'), { target: { value: '2' } });
  fireEvent.change(screen.getByLabelText('Line 1 price'), { target: { value: '120.50' } });
  fireEvent.change(screen.getByLabelText('Tax %'), { target: { value: '17' } });
}

describe('free invoice maker server PDF and email', () => {
  afterEach(() => { cleanup(); });

  test('shows the optional customer email and honest server copy', () => {
    render(<FreeInvoiceMaker />);
    assert.ok(screen.getByLabelText('Customer email (optional)'));
    assert.ok(screen.getByRole('button', { name: 'Download PDF from server' }));
    assert.ok(screen.getByRole('button', { name: 'Email invoice' }));
    assert.match(document.body.textContent || '', /saves the invoice data you typed/);
  });

  test('email asks for the customer address before any server call', async () => {
    const { calls } = stubServerFetch();
    render(<FreeInvoiceMaker />);
    fillInvoice();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Email invoice' })); });
    assert.match(screen.getByRole('alert').textContent || '', /email address/);
    assert.equal(calls.length, 0);
  });

  test('email saves once behind a token and then emails only the stored customer address', async () => {
    const { calls, token } = stubServerFetch();
    render(<FreeInvoiceMaker />);
    fillInvoice();
    fireEvent.change(screen.getByLabelText('Customer email (optional)'), { target: { value: 'Billing@Acme.test' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Email invoice' })); });
    await waitFor(() => assert.match(screen.getByRole('status').textContent || '', /Invoice emailed to billing@acme\.test\./));
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, '/api/v1/invoices/public/free');
    assert.equal(calls[0].method, 'POST');
    const body = calls[0].body as Record<string, unknown>;
    assert.equal(body.to, 'Acme Ltd');
    assert.equal(body.from, 'Dana Design');
    assert.equal(body.customerEmail, 'Billing@Acme.test');
    assert.equal(body.currency, 'USD');
    assert.equal(body.taxRate, 17);
    assert.deepEqual(body.lines, [{ description: 'Logo design', quantity: 2, rateCents: 12050 }]);
    assert.ok(!('workspaceId' in body) && !('status' in body), 'no hidden accounting or workspace fields are sent');
    assert.equal(calls[1].url, `/api/v1/invoices/public/free/${token}/email`);
    assert.equal(calls[1].method, 'POST');
    assert.deepEqual(calls[1].body, {}, 'the email request cannot choose a recipient');
    // A second email click reuses the same saved token instead of creating another record.
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Email invoice' })); });
    await waitFor(() => assert.equal(calls.length, 3));
    assert.equal(calls[2].url, `/api/v1/invoices/public/free/${token}/email`);
  });

  test('download PDF fetches the server PDF for the saved token and triggers a named download', async () => {
    const { calls, token } = stubServerFetch();
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    const originalClick = HTMLAnchorElement.prototype.click;
    const originalCreateElement = document.createElement.bind(document);
    const clicked: HTMLAnchorElement[] = [];
    URL.createObjectURL = () => 'blob:free-invoice-pdf';
    URL.revokeObjectURL = () => undefined;
    HTMLAnchorElement.prototype.click = () => undefined;
    document.createElement = ((tag: string) => {
      const el = originalCreateElement(tag);
      if (tag === 'a') clicked.push(el as HTMLAnchorElement);
      return el;
    }) as typeof document.createElement;
    try {
      render(<FreeInvoiceMaker />);
      fillInvoice();
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Download PDF from server' })); });
      await waitFor(() => assert.match(screen.getByRole('status').textContent || '', /PDF downloaded from the server\./));
      assert.equal(calls.length, 2);
      assert.equal(calls[0].url, '/api/v1/invoices/public/free');
      assert.equal(calls[1].url, `/api/v1/invoices/public/free/${token}/pdf`);
      assert.equal(calls[1].method, 'GET');
      assert.equal(clicked[0]?.download, 'invoice_1.pdf');
      assert.equal(clicked[0]?.href, 'blob:free-invoice-pdf');
    } finally {
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
      HTMLAnchorElement.prototype.click = originalClick;
      document.createElement = originalCreateElement;
    }
  });
});
