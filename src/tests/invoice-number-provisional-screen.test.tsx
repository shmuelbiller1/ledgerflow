/**
 * Screen side of provisional invoice numbers: the form shows a provisional number on open, asks only for a preview
 * when saving (not a reservation), keeps an existing invoice's old number, works in a foreign currency, and lets a
 * retry reuse the previewed number without asking for another.
 */
import { stubFetchWithBodies } from './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import InvoiceModal from '../components/sales/InvoiceModal';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import type { Invoice, Workspace } from '../types';
import { makeChartAccount, makeCustomer } from './fixtures';

const customers = [makeCustomer({ id: 'c1', name: 'Acme Ltd' })];
const accounts = [makeChartAccount({ id: 'rev', name: 'Sales', type: 'income' })];
const input = (label: RegExp | string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });

let previewBodies: Array<Record<string, unknown>> = [];
let previewRequests = 0;

function setup(initialInvoice?: Partial<Invoice>, onSave = (_invoice: Partial<Invoice>) => {}) {
  const saved: Partial<Invoice>[] = [];
  render(
    <InvoiceModal
      isOpen
      onClose={() => {}}
      onSave={invoice => { onSave(invoice); saved.push(invoice); }}
      customers={customers}
      accounts={accounts}
      initialInvoice={initialInvoice}
    />,
  );
  return saved;
}

describe('Invoice dialog provisional numbers on screen', () => {
  beforeEach(() => {
    stubFetchWithBodies(404, {});
    const fallback = globalThis.fetch;
    previewBodies = [];
    previewRequests = 0;
    globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).includes('/next-number')) {
        previewRequests += 1;
        previewBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
        return Response.json({ number: `INV-${99 + previewRequests}` });
      }
      return fallback(url, init);
    }) as typeof fetch;
    useAuthStore.setState({
      currentWorkspaceId: 'w1',
      workspaces: [{ id: 'w1', name: 'W', currency: 'USD' } as Workspace],
    });
    useLedgerStore.setState({
      inventory: [],
      taxRates: [{ id: 'gst', uid: 'u', workspaceId: 'w1', name: 'GST', rate: 10, type: 'Sales', createdAt: '2026-01-01' }],
    });
  });

  afterEach(async () => {
    cleanup();
    getSupabase().realtime.disconnect();
    await getSupabase().auth.dispose();
  });

  test('an abandoned form reserves nothing; a foreign-currency save previews without reserving', async () => {
    setup();
    assert.equal(input('Invoice Number').value, 'INV-…');
    assert.ok(screen.getByText(/Next free number, not saved yet/i));
    assert.equal(previewRequests, 0, 'opening the form asks for no number');
    cleanup();

    const saved = setup({ currency: 'EUR', exchangeRate: 1.1 });
    type(input('Customer'), 'Acme Ltd');
    type(input('Item / Description'), 'Design');
    type(input(/^Rate/), '100');
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await waitFor(() => assert.equal(saved.length, 1));
    assert.equal(previewRequests, 1);
    assert.deepEqual(previewBodies[0], { type: 'invoice', previewOnly: true });
    assert.equal(saved[0].number, 'INV-100');
    assert.equal(saved[0].currency, 'EUR');
    assert.equal(saved[0].exchangeRate, 1.1);
  });

  test('editing an old record keeps its number and removes/re-adds lines without taking a number', async () => {
    const saved = setup({
      id: 'old-invoice', number: 'INV-2025-0042', customerId: 'c1', customerName: 'Acme Ltd',
      status: 'draft', currency: 'USD', date: '2025-03-02', dueDate: '2025-04-01',
      amountCents: 1000, lineSumCents: 1000,
      items: [{ id: 'l1', description: 'Old work', quantity: 1, rateCents: 1000, amountCents: 1000, accountId: 'rev' }],
    } as Partial<Invoice>);
    assert.equal(input('Invoice Number').value, 'INV-2025-0042');
    fireEvent.click(screen.getByLabelText('Remove line 1'));
    fireEvent.click(screen.getByText('Add Item'));
    type(input('Item / Description'), 'Work again');
    type(input(/^Rate/), '10');
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await waitFor(() => assert.equal(saved.length, 1));
    assert.equal(saved[0].number, 'INV-2025-0042');
    assert.equal(previewRequests, 0, 'editing an old record takes no new number');
  });

  test('a refused save keeps the previewed number for retry; a fresh form starts provisional again', async () => {
    const saved: Partial<Invoice>[] = [];
    let attempts = 0;
    render(
      <InvoiceModal
        isOpen
        onClose={() => {}}
        onSave={invoice => {
          attempts += 1;
          if (attempts === 1) throw new Error('Credit limit refused');
          saved.push(invoice);
        }}
        customers={customers}
        accounts={accounts}
      />,
    );
    type(input('Customer'), 'Acme Ltd');
    type(input('Item / Description'), 'Design');
    type(input(/^Rate/), '100');
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await waitFor(() => assert.equal(input('Invoice Number').value, 'INV-100'));
    assert.equal(previewRequests, 1, 'the preview asked once and reserved nothing');

    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await waitFor(() => assert.equal(saved.length, 1));
    assert.equal(saved[0].number, 'INV-100');
    assert.equal(previewRequests, 1, 'the retry used the same offered number');

    cleanup();
    setup();
    assert.equal(input('Invoice Number').value, 'INV-…', 'the next new form starts provisional, not with a burned number');
  });
});
