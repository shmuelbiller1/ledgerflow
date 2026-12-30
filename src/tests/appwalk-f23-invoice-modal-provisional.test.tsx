/** AI #3: opening and closing the new invoice form reserves no number; a provisional number is never saved. */
import './helpers/dom';
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import InvoiceModal from '../components/sales/InvoiceModal';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import type { Invoice, Workspace } from '../types';
import { makeChartAccount, makeCustomer } from './fixtures';

const customers = [makeCustomer({ id: 'c1', name: 'Juniper Bookshop' })];
const accounts = [makeChartAccount({ id: 'rev', name: 'Sales', type: 'income' })];

const input = (label: RegExp | string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });

test('opening and closing the form asks only for a provisional preview and reserves nothing', async () => {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
    calls.push({ url: String(url), body });
    if (String(url).endsWith('/next-number')) return Response.json({ number: 'INV-2026-0007' });
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  try {
    useAuthStore.setState({ currentWorkspaceId: 'w1', workspaces: [{ id: 'w1', name: 'Willow Stationery', currency: 'USD' } as Workspace] });
    useLedgerStore.setState({ inventory: [], invoices: [], taxRates: [] });
    const first = render(<InvoiceModal isOpen onClose={() => {}} onSave={() => {}} customers={customers} accounts={accounts} />);
    await waitFor(() => assert.equal(input('Invoice Number').value, 'INV-2026-0007'));
    assert.ok(screen.getByText(/Provisional number only/), 'the form says the number is provisional');
    assert.equal(input('Invoice Number').getAttribute('aria-describedby'), 'inv-number-provisional');
    assert.ok(calls.length > 0);
    assert.ok(calls.every(call => call.body.preview === true), 'only a preview request is sent, never a reservation');
    first.unmount();
    render(<InvoiceModal isOpen onClose={() => {}} onSave={() => {}} customers={customers} accounts={accounts} />);
    await waitFor(() => assert.equal(input('Invoice Number').value, 'INV-2026-0007'));
    assert.ok(calls.every(call => call.body.preview === true), 'reopening sends no reservation either');
  } finally {
    cleanup();
    globalThis.fetch = realFetch;
  }
});

test('saving a new invoice omits the provisional number so the server assigns the real one', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: RequestInfo | URL) => {
    if (String(url).endsWith('/next-number')) return Response.json({ number: 'INV-2026-0008' });
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  try {
    useAuthStore.setState({ currentWorkspaceId: 'w1', workspaces: [{ id: 'w1', name: 'Willow Stationery', currency: 'USD' } as Workspace] });
    useLedgerStore.setState({ inventory: [], invoices: [], taxRates: [] });
    const saved: Partial<Invoice>[] = [];
    render(<InvoiceModal isOpen onClose={() => {}} onSave={inv => { saved.push(inv); }} customers={customers} accounts={accounts} />);
    await waitFor(() => assert.equal(input('Invoice Number').value, 'INV-2026-0008'));
    type(input('Customer'), 'Juniper Bookshop');
    type(input('Item / Description'), 'Printed journals');
    type(input(/^Rate/), '120');
    type(screen.getByLabelText('Income Account'), 'Sales');
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await waitFor(() => assert.equal(saved.length, 1));
    assert.equal('number' in saved[0], false, 'the provisional number is not saved');
    assert.equal(saved[0].status, 'draft');
  } finally {
    cleanup();
    globalThis.fetch = realFetch;
    getSupabase().realtime.disconnect();
    await getSupabase().auth.dispose();
  }
});
