/**
 * PREV-0 (write-in-loop), QuickBooks import: the accounts an import has to create are made first. When
 * one cannot be created, its rows used to be posted to the cash account instead. The import now stops
 * before any entry and names the account, so nothing lands on the wrong account.
 */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import QBOMigrationWizard from '../components/migration/QBOMigrationWizard';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import { useAuthStore } from '../stores/useAuthStore';

const realFetch = globalThis.fetch;
const realError = toast.error;
afterEach(async () => {
  cleanup();
  globalThis.fetch = realFetch;
  (toast as { error: unknown }).error = realError;
  getSupabase().realtime.disconnect();
  await getSupabase().auth.dispose();
});

async function runSampleImport() {
  render(<QBOMigrationWizard isOpen onClose={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Try with Sample Export' }));
  const next = () => screen.getByRole('button', { name: /^(Continue|Record in the books|Importing Transactions)/ });
  await act(async () => { fireEvent.click(next()); });
  await act(async () => { fireEvent.click(next()); });
  await act(async () => { fireEvent.click(next()); });
}

test('an account the import could not create (no answer, no id) stops it before any entry is sent', async () => {
  setComponentWorkspace('owner');
  // addEntity answers nothing, without an error, when no one is signed in: the case that fell back to cash
  useAuthStore.setState({ user: null } as never);
  useLedgerStore.setState({ accounts: [] } as never);
  const errors: string[] = [];
  (toast as { error: unknown }).error = (message: unknown) => { errors.push(String(message)); return 1; };
  const requests: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    requests.push(String(input));
    return new Response(JSON.stringify({ error: 'Refused' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;

  await runSampleImport();

  await waitFor(() => assert.ok(errors.some(e => /could not be created/.test(e)), errors.join(' | ')));
  assert.match(errors.find(e => /could not be created/.test(e)) || '', /No entry was imported/);
  assert.equal(requests.some(url => url.includes('/transactions/bulk')), false, 'no entry was sent');
});
