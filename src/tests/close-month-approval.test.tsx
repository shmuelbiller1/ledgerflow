/**
 * Closing a month from Month-End Close (step 24, docs/design/test-month-gaps.md): one approval
 * before a hard close, built from what the books hold: the lock date, the earlier months that
 * close with it, checks signed off after review, unlocked dates that close again, and who may
 * reopen with a reason. Nothing closes until the person presses the confirm button. A check that
 * cannot pass says plainly what is still open and who can clear or sign it.
 */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import MonthEndCloseView from '../components/ledger/MonthEndCloseView';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useAuthStore } from '../stores/useAuthStore';
import { getSupabase } from '../lib/db/client';
import type { CloseStep } from '../lib/closeSteps';
import type { Workspace } from '../types';

type Call = { url: string; method: string; body: Record<string, unknown> };

describe('Closing a month: one clear approval', () => {
  let calls: Call[] = [];
  beforeEach(() => {
    calls = [];
    useLedgerStore.setState({ truncatedCollections: {}, isDataTruncated: false });
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
      calls.push({ url, method: init?.method || 'GET', body });
      if (url.includes('/registry/month-end-checklist')) return Response.json({ metadata: { agreements: [] } });
      let answer: unknown = url.includes('/rest/v1/') ? [] : null;
      if (url.includes('/sign-off')) answer = { status: 'success', signOffs: { [body.itemId]: { by: 'test@example.test', at: '2026-05-31T10:00:00Z' } } };
      return new Response(JSON.stringify(answer), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
  });
  afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

  const open = (steps: CloseStep[] = [], extra: Partial<Workspace> = {}) => {
    const ws = setComponentWorkspace('owner');
    useAuthStore.setState({ workspaces: [{ ...ws, closeSteps: steps, ...extra } as never] });
    markComponentCollectionsLoaded('accounts', 'assets', 'bankLines', 'bills', 'creditNotes', 'invoices', 'journalEntries', 'transactions', 'vendorCredits', 'customers', 'inventory', 'payments', 'recurring', 'vendors');
    useDataNeedsStore.setState({ loadedWorkspaceId: ws.id });
    render(<MonthEndCloseView />);
    fireEvent.change(screen.getByLabelText('Month'), { target: { value: '2026-05' } });
  };
  const closeButton = () => screen.getByRole('button', { name: 'Close May 2026' }) as HTMLButtonElement;
  const closeCalls = () => calls.filter(c => c.url.endsWith('/periods/2026-05/close'));

  test('the first press asks for approval with the consequences; Cancel closes nothing; the confirm press closes', async () => {
    open([], { lockException: { fromDate: '2026-05-10', toDate: '2026-05-12', reason: 'Late supplier bill' } });
    await waitFor(() => assert.equal(closeButton().disabled, false));
    fireEvent.click(closeButton());
    assert.equal(closeCalls().length, 0, 'the first press does not close');
    assert.ok(await screen.findByRole('region', { name: 'Close May 2026 and lock the books?' }));
    const text = document.body.textContent || '';
    assert.match(text, /This locks the books through May 31, 2026, and no one can add, change or delete an entry dated on or before that date\./);
    assert.match(text, /Closing a month also closes every month before it\./);
    assert.match(text, /Every check is done or signed off\./);
    assert.match(text, /It also locks again the dates unlocked from May 10, 2026 to May 12, 2026\./);
    assert.match(text, /Only the owner can reopen it later, and must give a reason\./);
    const confirm = screen.getByRole('button', { name: 'Close May 2026 and lock' });
    assert.match(confirm.className, /\bbtn-primary\b/);
    assert.doesNotMatch(confirm.className, /bg-\[var\(--brass\)\]/);
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    assert.match(cancel.className, /\bbtn-quiet\b/);
    assert.doesNotMatch(cancel.className, /border-\[var\(--line\)\]/);
    fireEvent.click(cancel);
    assert.equal(screen.queryByRole('region', { name: 'Close May 2026 and lock the books?' }), null);
    assert.equal(closeCalls().length, 0, 'Cancel closes nothing');
    fireEvent.click(closeButton());
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Close May 2026 and lock' })); });
    await waitFor(() => assert.equal(closeCalls().length, 1));
    assert.deepEqual(closeCalls()[0].body, { mode: 'hard' });
  });

  test('a check that cannot pass: says what is still open and who can clear it; close stays disabled', async () => {
    open([{ id: 'cs_payroll01', title: 'Get the payroll report', frequency: 'monthly' }]);
    await waitFor(() => assert.ok(screen.getByText(/Review and sign off: Get the payroll report\./)));
    assert.match(document.body.textContent || '', /Owners, accountants and bookkeepers can clear and sign off checklist items; only owners and accountants can close the month\./);
    assert.equal(closeButton().disabled, true, 'nobody closes over an unsigned check');
    fireEvent.click(closeButton());
    assert.equal(closeCalls().length, 0);
    assert.equal(screen.queryByRole('button', { name: 'Close May 2026 and lock' }), null);
  });

  test('an exception signed off after review is named in the approval before the close', async () => {
    open([{ id: 'cs_payroll01', title: 'Get the payroll report', frequency: 'monthly' }]);
    fireEvent.click(await screen.findByRole('button', { name: 'Sign off: Get the payroll report' }));
    await waitFor(() => assert.equal(closeButton().disabled, false));
    fireEvent.click(closeButton());
    assert.ok(await screen.findByRole('region', { name: 'Close May 2026 and lock the books?' }));
    const text = document.body.textContent || '';
    assert.match(text, /Signed off after review: Get the payroll report\./);
    assert.doesNotMatch(text, /Every check is done or signed off\./);
  });
});
