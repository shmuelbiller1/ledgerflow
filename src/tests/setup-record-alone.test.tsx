/** Step 15: setup asks once about recording alone, with no guessed limit and a plain list of what still waits. */
import './helpers/dom';
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import SetupWizard from '../components/onboarding/SetupWizard';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { Workspace } from '../types';
import { makeChartAccount } from './fixtures';

const savedFetch = globalThis.fetch;
const deviceZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
let calls: Array<{ url: string; method: string; body: unknown }> = [];

function openBooks(extra: Record<string, unknown> = {}) {
  const workspace = {
    id: 'w1', uid: 'u1', name: 'Tansy & Rye Bakery', currency: 'USD', timezone: deviceZone,
    fiscalYearStartMonth: 1, roles: { u1: 'owner' }, ...extra,
  } as unknown as Workspace;
  useAuthStore.setState({
    user: { uid: 'u1', getIdToken: async () => 'token' } as never,
    isGuest: false, currentWorkspaceId: 'w1', workspaces: [workspace],
  });
}

async function reachAiStep() {
  render(<SetupWizard onStarted={() => {}} onDone={() => {}} />);
  fireEvent.click(screen.getByLabelText('Services', { exact: true }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next' })); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next' })); });
  await screen.findByRole('heading', { name: 'Connect your own AI' });
}

describe('setup asks once about recording alone', () => {
  beforeEach(() => {
    calls = [];
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, body });
      if (url.endsWith('/flo/recording') && method === 'PATCH') {
        return Response.json({ status: 'success', recording: { enabled: true, byUid: 'u1', at: 'now', askAboveCents: 25000, currency: 'USD', ...(body as object) } });
      }
      return Response.json({ status: 'success' });
    }) as typeof fetch;
    openBooks();
    useLedgerStore.setState({ accounts: [
      makeChartAccount({ id: 'cash', name: 'Checking', type: 'asset', category: 'Cash' }),
      makeChartAccount({ id: 'loan', name: 'Bank Loan', type: 'liability', category: 'Long-term' }),
      makeChartAccount({ id: 'ar', name: 'Accounts Receivable', type: 'asset', category: 'Receivables' }),
      makeChartAccount({ id: 'obe', name: 'Opening Balance Equity', type: 'equity', category: 'Equity' }),
    ] });
  });
  afterEach(() => { cleanup(); globalThis.fetch = savedFetch; });

  test('off by default, no amount is guessed, what still waits is listed, and leaving keeps it off', async () => {
    await reachAiStep();
    assert.ok(screen.getByRole('heading', { name: 'Let Flo record by itself' }));
    assert.equal(screen.getByTestId('recording-state').textContent, 'Off');
    assert.equal((screen.getByLabelText('Always ask above (USD)') as HTMLInputElement).value, '');
    assert.equal((screen.getByRole('button', { name: 'Turn on' }) as HTMLButtonElement).disabled, true);
    assert.match(screen.getByText(/What still waits for a person:/).textContent || '', /paying, payroll, refunds.*closed months/);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Not now' })); });
    assert.ok(screen.getByRole('heading', { name: 'Your books are set up' }));
    assert.equal(calls.some(call => call.url.endsWith('/flo/recording')), false, 'record-alone stays off unless the owner turns it on');
  });

  test('prefills only the saved limit in the books and turns on only when the owner presses Turn on', async () => {
    openBooks({ scheduledWorkflows: { floRecording: { enabled: false, askAboveCents: 25000, currency: 'USD' } } });
    await reachAiStep();
    const amount = screen.getByLabelText('Always ask above (USD)') as HTMLInputElement;
    assert.match(amount.value, /250/);
    const turnOn = screen.getByRole('button', { name: 'Turn on' }) as HTMLButtonElement;
    assert.equal(turnOn.disabled, false);
    await act(async () => { fireEvent.click(turnOn); });
    await waitFor(() => assert.ok(calls.some(call => call.url.endsWith('/flo/recording') && call.method === 'PATCH')));
    const sent = calls.find(call => call.url.endsWith('/flo/recording'))!.body;
    assert.deepEqual(sent, { enabled: true, askAboveCents: 25000, askAbovePerDayCents: null });
  });
});
