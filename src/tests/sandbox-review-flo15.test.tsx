/**
 * FLO-15 (#1225) UI verification for `SandboxReviewView`, `TrialBalanceView`, and `FloatingAssistant`
 * (mirrors `e2e/sandbox-review-flo15.spec.ts` so every selector, ARIA role, toast, and payload runs
 * in unit shards as well as Playwright Chromium).
 */
import './helpers/dom';
import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { toast, Toaster } from 'sonner';
import SandboxReviewView from '../components/ledger/SandboxReviewView';
import TrialBalanceView from '../components/ledger/TrialBalanceView';
import FloatingAssistant from '../components/intelligence/FloatingAssistant';
import { setComponentWorkspace } from './helpers/componentFixtures';
import type { FetchCall } from './helpers/dom';
import { getSupabase } from '../lib/db/client';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { formatCurrency } from '../lib/moneyFormat';
import { computeTrialBalance } from '../server/reports/computeReports';
import { stepCommand, stepRisk } from '../server/commands/sandboxStepCommands';
import type { ChartAccount, Transaction } from '../types';

const SANDBOX_ID = '11111111-1111-4111-8111-111111111111';
const RECON_STEP_ID = '22222222-2222-4222-8222-222222222222';
const CLOSE_STEP_ID = '33333333-3333-4333-8333-333333333333';
const ALERT_STEP_ID = '44444444-4444-4444-8444-444444444444';

function stubServer(handler: (call: FetchCall) => { status?: number; body: unknown }): FetchCall[] {
  const calls: FetchCall[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: FetchCall = {
      url: String(input),
      method: init?.method || 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const answer = handler(call);
    return new Response(JSON.stringify(answer.body), {
      status: answer.status ?? 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  return calls;
}

describe('FLO-15 (#1225) sandbox review & assistant step flows', () => {
  const realFetch = globalThis.fetch;

  afterEach(async () => {
    toast.dismiss();
    cleanup();
    globalThis.fetch = realFetch;
    getSupabase().realtime.disconnect();
    await getSupabase().auth.dispose();
  });

  test('reconciliation draft is accepted and live TrialBalanceView matches the previewed figures', async () => {
    setComponentWorkspace('owner', 'USD');
    assert.equal(stepCommand('reconciliations.reconcile').name, 'reconciliations.reconcile');
    assert.equal(stepRisk('reconciliations.reconcile'), 'normal');

    const accounts: ChartAccount[] = [
      { id: 'bank', workspaceId: 'component-workspace', uid: 'component-user', code: '1010', name: 'Operating Bank', type: 'asset', category: 'Cash', balanceCents: 0 },
      { id: 'rent', workspaceId: 'component-workspace', uid: 'component-user', code: '6100', name: 'Rent Expense', type: 'expense', category: 'Operating', balanceCents: 0 },
    ];
    const reconciledEntry: Transaction = {
      id: 'tx-rent-1',
      workspaceId: 'component-workspace',
      uid: 'component-user',
      date: '2026-09-02',
      description: 'September office rent (reconciled)',
      currency: 'USD',
      totalAmountCents: 12500,
      type: 'expense',
      status: 'completed',
      isCleared: true,
      clearanceDate: '2026-09-30',
      lines: [
        { accountId: 'rent', accountName: 'Rent Expense', amountCents: 12500 },
        { accountId: 'bank', accountName: 'Operating Bank', amountCents: -12500 },
      ],
    };

    const previewTrialBalance = computeTrialBalance(accounts, [reconciledEntry], '2026-09-30');
    let accepted = false;
    const makeReview = () => ({
      id: SANDBOX_ID,
      revision: accepted ? 'rev-2' : 'rev-1',
      outcome: accepted ? 'accepted' : 'review',
      accepted: accepted ? [RECON_STEP_ID] : [],
      skipped: [],
      steps: [
        {
          id: RECON_STEP_ID,
          position: 1,
          command: 'reconciliations.reconcile',
          input: {},
          state: accepted ? 'accepted' : 'pending',
          failureReason: null,
          inverse: null,
          preview: {
            title: 'Reconcile September rent (-$125.00, difference $0.00)',
            lines: ['Reconciling difference: $0.00'],
            effects: [],
            allocatedIds: {},
            accounts: [
              { accountId: 'rent', accountName: 'Rent Expense', amountCents: 12500 },
              { accountId: 'bank', accountName: 'Operating Bank', amountCents: -12500 },
            ],
          },
        },
      ],
    });

    const calls = stubServer(call => {
      if (call.url.endsWith('/sandboxes') && call.method === 'GET') {
        return { body: { sandboxes: [{ id: SANDBOX_ID, createdAt: '2026-12-07T10:00:00Z', expiresAt: '2026-12-14T10:00:00Z', pendingSteps: accepted ? 0 : 1 }] } };
      }
      if (call.url.endsWith(`/sandboxes/${SANDBOX_ID}`) && call.method === 'GET') return { body: makeReview() };
      if (call.url.endsWith(`/sandboxes/${SANDBOX_ID}/tools/run_report`)) return { body: previewTrialBalance };
      if (call.url.endsWith(`/sandboxes/${SANDBOX_ID}/accept`)) {
        accepted = true;
        return { body: makeReview() };
      }
      if (call.url.includes('/api/v1/reports/trial-balance')) return { body: previewTrialBalance };
      return { body: {} };
    });

    const { unmount } = render(<SandboxReviewView />);
    await waitFor(() => assert.ok(screen.getByText('Reconcile September rent (-$125.00, difference $0.00)')));
    const draftTable = await screen.findByRole('table', { name: 'Trial balance with the draft applied' });
    assert.match(draftTable.textContent || '', /6100 Rent Expense/);
    assert.match(draftTable.textContent || '', /1010 Operating Bank/);
    assert.match(draftTable.textContent || '', /125\.00/);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    });
    await waitFor(() => assert.ok(screen.getByText('Accepted')));
    assert.deepEqual(
      calls.filter(c => c.url.endsWith('/accept')).map(c => c.body),
      [{ revision: 'rev-1', stepIds: [RECON_STEP_ID] }],
    );
    unmount();

    useLedgerStore.setState({ accounts, transactions: [reconciledEntry], journalEntries: [], baseCurrency: 'USD', truncatedCollections: {} } as never);
    useDataNeedsStore.setState({ loaded: { accounts: true, transactions: true, journalEntries: true }, loadedWorkspaceId: 'component-workspace', failed: {} } as never);
    render(
      <TrialBalanceView
        accounts={accounts}
        asOfDate="2026-09-30"
        formatCurrency={v => formatCurrency(v, 'USD')}
        onDrillDown={() => {}}
      />,
    );
    await waitFor(() => assert.ok(screen.getByText('Rent Expense')));
    assert.ok(screen.getByText('Operating Bank'));
    assert.match(document.body.textContent || '', /125\.00/);
  });

  test('period.close asks for high-risk confirmation and two-step sign-in, then accepts alone', async () => {
    setComponentWorkspace('owner', 'USD');
    assert.equal(stepRisk('period.close'), 'high');

    let twoStepCompleted = false;
    let periodClosed = false;
    const makeReview = () => ({
      id: SANDBOX_ID,
      revision: periodClosed ? 'rev-2' : 'rev-1',
      outcome: 'review',
      accepted: periodClosed ? [CLOSE_STEP_ID] : [],
      skipped: [],
      steps: [
        {
          id: ALERT_STEP_ID,
          position: 1,
          command: 'alerts.update',
          input: { cashLowCents: 50000 },
          state: 'pending',
          failureReason: null,
          inverse: null,
          preview: { title: 'Alert when cash drops below $500.00', lines: ['Low-cash alert: $500.00'], effects: [], allocatedIds: {} },
        },
        {
          id: CLOSE_STEP_ID,
          position: 2,
          command: 'period.close',
          input: { month: '2026-08', mode: 'soft' },
          state: periodClosed ? 'accepted' : 'pending',
          failureReason: null,
          inverse: null,
          preview: { title: 'Close August 2026 (soft close)', lines: ['Closes 2026-08 against unreviewed edits'], effects: [], allocatedIds: {} },
        },
      ],
    });

    const calls = stubServer(call => {
      if (call.url.endsWith('/sandboxes') && call.method === 'GET') {
        return { body: { sandboxes: [{ id: SANDBOX_ID, createdAt: '2026-12-07T10:00:00Z', expiresAt: '2026-12-14T10:00:00Z', pendingSteps: periodClosed ? 1 : 2 }] } };
      }
      if (call.url.endsWith(`/sandboxes/${SANDBOX_ID}`) && call.method === 'GET') return { body: makeReview() };
      if (call.url.endsWith('/tools/run_report')) return { body: { accounts: [], totalDebit: 0, totalCredit: 0, isBalanced: true } };
      if (call.url.endsWith(`/sandboxes/${SANDBOX_ID}/accept`)) {
        const body = (call.body || {}) as Record<string, unknown>;
        if (body.confirmHighRisk !== CLOSE_STEP_ID) {
          return {
            status: 409,
            body: {
              status: 'error',
              code: 'SANDBOX_HIGH_RISK_CONFIRM',
              message: 'Confirm "Close August 2026 (soft close)" to apply it',
              details: { stepId: CLOSE_STEP_ID, preview: { title: 'Close August 2026 (soft close)', lines: ['Closes 2026-08 against unreviewed edits'], effects: [], allocatedIds: {} } },
            },
          };
        }
        if (!twoStepCompleted) {
          return {
            status: 403,
            body: { status: 'error', code: 'TWO_STEP_REQUIRED', message: 'Turn on and complete two-step sign-in before applying this high-risk change.' },
          };
        }
        periodClosed = true;
        return { body: makeReview() };
      }
      return { body: {} };
    });

    render(
      <>
        <Toaster />
        <SandboxReviewView />
      </>,
    );
    await waitFor(() => assert.ok(screen.getByText('Close August 2026 (soft close)')));

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Accept all ready steps' }));
    });
    const dialog = await screen.findByRole('alertdialog');
    assert.match(dialog.textContent || '', /This step is high-risk/);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Apply this step' }));
    });
    await waitFor(() => assert.match(document.body.textContent || '', /Turn on and complete two-step sign-in/));
    assert.equal(screen.getAllByText('Ready to accept').length, 2);

    // Dismiss the open dialog after the refused confirmation, complete two-step sign-in, and accept period.close alone
    if (screen.queryByRole('alertdialog')) {
      fireEvent.click(screen.getByRole('button', { name: 'Keep in the draft' }));
    }
    twoStepCompleted = true;
    const stepRows = screen.getAllByTestId('sandbox-step');
    await act(async () => {
      fireEvent.click(stepRows[1].querySelector('button:nth-of-type(2)') as HTMLElement);
    });
    await screen.findByRole('alertdialog');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Apply this step' }));
    });

    await waitFor(() => assert.match(screen.getAllByTestId('sandbox-step')[1].textContent || '', /Accepted/));
    assert.match(screen.getAllByTestId('sandbox-step')[0].textContent || '', /Ready to accept/);
    assert.deepEqual(
      calls.filter(c => c.url.endsWith('/accept')).map(c => c.body),
      [
        { revision: 'rev-1' },
        { revision: 'rev-1', stepIds: [CLOSE_STEP_ID], confirmHighRisk: CLOSE_STEP_ID },
        { revision: 'rev-1', stepIds: [CLOSE_STEP_ID] },
        { revision: 'rev-1', stepIds: [CLOSE_STEP_ID], confirmHighRisk: CLOSE_STEP_ID },
      ],
    );
  });

  test('"unlock a period" is refused by stepCommand and leaves the draft empty', async () => {
    setComponentWorkspace('owner', 'USD');
    let refusal: { status?: number; code?: string; message?: string } | null = null;
    try {
      stepCommand('period.unlock');
    } catch (err) {
      refusal = err as { status?: number; code?: string; message?: string };
    }
    assert.equal(refusal?.status, 409);
    assert.equal(refusal?.code, 'SANDBOX_COMMAND_UNAVAILABLE');

    stubServer(call => {
      if (call.url.endsWith('/sandboxes') && call.method === 'GET') {
        return { body: { sandboxes: [{ id: SANDBOX_ID, createdAt: '2026-12-07T10:00:00Z', expiresAt: '2026-12-14T10:00:00Z', pendingSteps: 0 }] } };
      }
      if (call.url.endsWith(`/sandboxes/${SANDBOX_ID}`) && call.method === 'GET') {
        return { body: { id: SANDBOX_ID, revision: 'rev-1', steps: [], accepted: [], skipped: [], outcome: 'review' } };
      }
      if (call.url.endsWith('/tools/run_report')) return { body: { accounts: [], totalDebit: 0, totalCredit: 0, isBalanced: true } };
      if (call.url.endsWith('/assistant/turn')) {
        return { status: refusal?.status ?? 409, body: { status: 'error', code: refusal?.code, message: refusal?.message } };
      }
      return { body: {} };
    });

    render(
      <>
        <Toaster />
        <FloatingAssistant />
        <SandboxReviewView />
      </>,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Ask Flo' }));
    });
    const input = await screen.findByLabelText('Your question');
    fireEvent.change(input, { target: { value: 'unlock a period' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send question' }));
    });
    await waitFor(() => assert.match(document.body.textContent || '', /This command is not available as a sandbox step/));
    assert.ok(screen.getByText('The draft is empty.'));
    assert.equal(screen.queryAllByTestId('sandbox-step').length, 0);
  });
});
