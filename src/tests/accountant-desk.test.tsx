/** P2-7: an owner hands a connected app's bills to an accountant on the drafts page, and takes them back; the accountant opens them. */
import './helpers/dom';
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { AccountantDesk } from '../components/ledger/AccountantDesk';
import { takeRequestedDraft } from '../lib/draftToReview';
import type { HandoffDesk } from '../lib/agentPartnerContract';

const savedFetch = globalThis.fetch;
const bill = (id: string, currency: string, amountCents: number) => ({ evidenceId: id, app: 'Bills helper', vendorName: `Supplier ${id}`, number: `N-${id}`, date: '2026-03-11', amountCents, currency });
const handoff = (more: Partial<HandoffDesk['handoffs'][number]>): HandoffDesk['handoffs'][number] => ({
  id: 'ho_1', expiresAt: '2026-03-14T10:00:00Z', forMe: false, otherPerson: 'ledger@example.test', sandboxId: 'copy-1', bills: [{ ...bill('a', 'JPY', 2500), decision: 'pending' }], ...more,
});
let desk: HandoffDesk;
let calls: Array<{ method: string; url: string; body?: unknown }>;
let refusal = '';

describe('handing bills to an accountant', () => {
  beforeEach(() => {
    calls = []; refusal = '';
    desk = { handoffs: [], waiting: [bill('a', 'JPY', 2500), bill('b', 'KWD', 1500)], reviewers: [{ uid: 'acc', email: 'ledger@example.test' }, { uid: 'own2', email: 'second@example.test' }] };
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const call = { method: init?.method ?? 'GET', url: String(input), ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) };
      calls.push(call);
      if (call.method === 'GET') return Response.json({ status: 'success', ...desk });
      return refusal ? Response.json({ status: 'error', message: refusal }, { status: 409 }) : Response.json({ status: 'success', handoff: {} });
    }) as typeof fetch;
  });
  afterEach(() => { cleanup(); globalThis.fetch = savedFetch; });
  const sent = (method: string) => calls.filter(call => call.method === method);

  test('the chosen bills go to the chosen person for the chosen time, and the drafts are read again', async () => {
    render(<AccountantDesk workspaceId="w1" uid="u1" />);
    fireEvent.click(await screen.findByText(/^Let an accountant decide/));
    assert.ok(screen.getByText(/2,500/), 'yen has no cents');
    assert.ok(screen.getByText(/1\.500/), 'the dinar has three places');
    assert.equal((screen.getByRole('button', { name: 'Hand over 0 bills' }) as HTMLButtonElement).disabled, true);
    fireEvent.click(screen.getByRole('checkbox', { name: /Supplier b/ }));
    fireEvent.change(screen.getByLabelText('Who decides'), { target: { value: 'own2' } });
    fireEvent.change(screen.getByLabelText('How long'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Hand over 1 bill' }));
    await waitFor(() => assert.equal(sent('GET').length, 2));
    assert.deepEqual(sent('POST').map(call => call.body), [{ accountantId: 'own2', evidenceIds: ['b'], expiresInHours: 24 }]);
  });

  test('a refusal keeps the choice', async () => {
    refusal = 'An item was already decided';
    render(<AccountantDesk workspaceId="w1" uid="u1" />);
    fireEvent.click(await screen.findByText(/^Let an accountant decide/));
    fireEvent.click(screen.getByRole('button', { name: 'Choose all' }));
    fireEvent.click(screen.getByRole('button', { name: 'Hand over 2 bills' }));
    await waitFor(() => assert.equal(sent('GET').length, 2));
    assert.ok(await screen.findByRole('button', { name: 'Hand over 2 bills' }));
  });

  test('the owner takes back what waits, and only reads what was decided', async () => {
    desk = { handoffs: [handoff({}), handoff({ id: 'ho_0', bills: [{ ...bill('c', 'EUR', 990), decision: 'applied' }] })], waiting: [], reviewers: [] };
    render(<AccountantDesk workspaceId="w1" uid="u1" />);
    await screen.findByText('Decided by ledger@example.test');
    assert.ok(screen.getByText(/· Accepted/));
    fireEvent.click(screen.getByRole('button', { name: 'Take back' }));
    await waitFor(() => assert.deepEqual(sent('DELETE').map(call => call.url.replace(/^.*\/api/, '/api')), ['/api/v1/workspaces/w1/accountant-handoffs/ho_1']));
  });

  test('the accountant opens the copy that was handed over', async () => {
    desk = { handoffs: [handoff({ forMe: true })], waiting: [], reviewers: [] };
    render(<AccountantDesk workspaceId="w1" uid="u1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open the draft' }));
    assert.equal(takeRequestedDraft('w1', 'u1'), 'copy-1');
    assert.equal(screen.queryByRole('button', { name: 'Take back' }), null);
  });

  test('without an accountant it says how to invite one; with nothing to decide it draws nothing', async () => {
    desk = { ...desk, reviewers: [] };
    const view = render(<AccountantDesk workspaceId="w1" uid="u1" />);
    fireEvent.click(await screen.findByText(/^Let an accountant decide/));
    assert.ok(screen.getByText(/Invite one in Settings/));
    view.unmount();
    desk = { handoffs: [], waiting: [], reviewers: [] };
    const empty = render(<AccountantDesk workspaceId="w1" uid="u1" />);
    await waitFor(() => assert.equal(sent('GET').length, 2));
    assert.equal(empty.container.textContent, '');
  });
});
