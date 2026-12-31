/** #1319 SellerBillingPanel: shows clients/snapshots, previews caller-entered rates and never claims a charge. */
import './helpers/dom';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import SellerBillingPanel from '../components/platform/SellerBillingPanel';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { getSupabase } from '../lib/db/client';

afterEach(async () => {
  cleanup();
  getSupabase().realtime.disconnect();
  await getSupabase().auth.dispose();
});

describe('SellerBillingPanel', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; });

  it('shows client books, previews KWD usage from typed rates and states no charge', async () => {
    const ws = setComponentWorkspace('owner', 'KWD');
    useAuthStore.setState({ workspaces: [{ ...ws, currency: 'KWD' }], currentWorkspaceId: ws.id });
    const calls: Array<{ url: string; body?: Record<string, unknown> }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
      if (url.includes('/api/v1/seller/clients')) {
        return new Response(JSON.stringify({ status: 'success', clients: [{ id: 'ws_c1', name: 'Client One', currency: 'KWD' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/api/v1/seller/billing-runs')) {
        return new Response(JSON.stringify({ status: 'success', runs: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/api/v1/account/groups')) {
        return new Response(JSON.stringify({ status: 'success', groups: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/api/v1/commands/seller.meteringpreview')) {
        return new Response(JSON.stringify({ status: 'success', data: {
          usage: { independentBooks: 2, pathBWorkspaces: 1, worldValues: 3, billableSeats: 3, chargeableSeats: 1, distinctSeats: 2 },
          lines: [
            { description: 'Accounting workspace subscription (2 independent books)', quantity: 2, rateMinor: 1500, amountMinor: 3000 },
            { description: 'Additional seats (2 included)', quantity: 1, rateMinor: 250, amountMinor: 250 },
          ],
          subtotalMinor: 3250, currency: 'KWD', workspaceIds: ['ws_c1', 'ws_c2'], chargeStatus: 'not_charged', draft: { lineSumCents: 3250, taxAmountCents: 163, amountCents: 3413 },
        } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ status: 'error' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    render(<SellerBillingPanel />);
    await waitFor(() => assert.ok(screen.getByText('Client One')));
    assert.ok(screen.getByText(/LedgerFlow does not choose prices, save invoices or charge here/));
    assert.ok(screen.getByText(/No plan, subscription, price, client user or charge is created/));

    fireEvent.change(screen.getByLabelText('Per book fee'), { target: { value: '1.500' } });
    fireEvent.change(screen.getByLabelText('Per seat fee'), { target: { value: '0.250' } });
    fireEvent.change(screen.getByLabelText('Included seats per book'), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText('Seller tax percent'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview usage and draft' }));
    await waitFor(() => assert.ok(screen.getByText(/Preview — not saved, not sent, not charged/)));
    assert.ok(screen.getByText(/2 independent book\(s\).*Path B world values 3 \(not billed\)/));
    assert.ok(screen.getByText(/Draft total with tax \(unsaved\)/));
    const previewCall = calls.find(c => c.url.includes('seller.meteringpreview'));
    assert.ok(previewCall);
    const input = previewCall!.body!.input as Record<string, unknown>;
    assert.deepEqual((input.plan as Record<string, unknown>), { currency: 'KWD', perBookMinor: 1500, perSeatMinor: 250, includedSeatsPerBook: 1, taxPercent: 5 });
    assert.equal(previewCall!.body!.workspaceId, 'component-workspace');
  });
});
