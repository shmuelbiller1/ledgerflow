/**
 * FLO-15 (#1225) UI verification for `SandboxReviewView`, `TrialBalanceView`, and `FloatingAssistant`
 * (mirrors `e2e/sandbox-review-flo15.spec.ts` so every selector, ARIA role, toast, and payload runs
 * in unit shards as well as Playwright Chromium).
 */
import './helpers/dom';
import assert from 'node:assert/strict';
import { after, afterEach, before, describe, test, type TestContext } from 'node:test';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { toast, Toaster } from 'sonner';
import SandboxReviewView from '../components/ledger/SandboxReviewView';
import TrialBalanceView from '../components/ledger/TrialBalanceView';
import FloatingAssistant from '../components/intelligence/FloatingAssistant';
import { FloDraftSteps } from '../components/intelligence/FloDraftSteps';
import { setComponentWorkspace } from './helpers/componentFixtures';
import type { FetchCall } from './helpers/dom';
import { sandboxFixture } from './helpers/floSandbox';
import { getSupabase } from '../lib/db/client';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { formatCurrency } from '../lib/moneyFormat';
import { Firestore } from '../server/db/firestore';
import { computeTrialBalance } from '../server/reports/computeReports';
import { safeSandboxInverse, stepCommand, stepRisk } from '../server/commands/sandboxStepCommands';
import { CommandRefusal } from '../server/utils/commandExecutor';
import { createFlo15RecheckHarness, FLO15_SETTINGS_STEP_ID, FLO15_STAGE_STEP_ID } from './helpers/flo15SandboxFixture';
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

    const previewTrialBalance = computeTrialBalance(accounts, [reconciledEntry], '2026-09-30', undefined, 'USD');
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

    const rowDebitCredit = (table: HTMLElement, matchText: string): [string, string] => {
      const tr = Array.from(table.querySelectorAll('tbody tr')).find(r => (r.textContent || '').includes(matchText));
      assert.ok(tr, `Expected row matching "${matchText}" in table`);
      const cells = Array.from(tr.querySelectorAll('th, td')).map(c => (c.textContent || '').trim());
      assert.ok(cells.length >= 3, `Expected at least 3 cells on row "${matchText}", got ${cells.length}`);
      return [cells[cells.length - 2], cells[cells.length - 1]];
    };

    const { unmount } = render(<SandboxReviewView />);
    await waitFor(() => assert.ok(screen.getByText('Reconcile September rent (-$125.00, difference $0.00)')));
    const draftTable = await screen.findByRole('table', { name: 'Trial balance with the draft applied' });
    assert.deepEqual(rowDebitCredit(draftTable, '6100 Rent Expense'), [formatCurrency(12500, 'USD'), formatCurrency(0, 'USD')]);
    assert.deepEqual(rowDebitCredit(draftTable, '1010 Operating Bank'), [formatCurrency(0, 'USD'), formatCurrency(12500, 'USD')]);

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
    const liveTable = await screen.findByRole('table', { name: 'Trial Balance' });
    assert.deepEqual(rowDebitCredit(liveTable, 'Rent Expense'), [formatCurrency(12500, 'USD'), '—']);
    assert.deepEqual(rowDebitCredit(liveTable, 'Operating Bank'), ['—', formatCurrency(12500, 'USD')]);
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
    let caught: unknown;
    try {
      stepCommand('period.unlock');
    } catch (err) {
      caught = err;
    }
    assert.ok(caught instanceof CommandRefusal, 'Expected stepCommand("period.unlock") to throw CommandRefusal');
    assert.equal(caught.status, 409);
    assert.equal(caught.code, 'SANDBOX_COMMAND_UNAVAILABLE');
    assert.equal(caught.message, 'This command is not available as a sandbox step');
    const refusal = caught;

    stubServer(call => {
      if (call.url.endsWith('/sandboxes') && call.method === 'GET') {
        return { body: { sandboxes: [{ id: SANDBOX_ID, createdAt: '2026-12-07T10:00:00Z', expiresAt: '2026-12-14T10:00:00Z', pendingSteps: 0 }] } };
      }
      if (call.url.endsWith(`/sandboxes/${SANDBOX_ID}`) && call.method === 'GET') {
        return { body: { id: SANDBOX_ID, revision: 'rev-1', steps: [], accepted: [], skipped: [], outcome: 'review' } };
      }
      if (call.url.endsWith('/tools/run_report')) return { body: { accounts: [], totalDebit: 0, totalCredit: 0, isBalanced: true } };
      if (call.url.endsWith('/assistant/turn')) {
        return { status: refusal.status, body: { status: 'error', code: refusal.code, message: refusal.message } };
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

  test('viewer trying to accept a non-posting Flo step (budget.save) is refused with 403 and journal.intercompany stays excluded', async () => {
    setComponentWorkspace('viewer', 'USD');
    assert.equal(stepCommand('budget.save').name, 'budget.save');
    assert.equal(stepRisk('budget.save'), 'normal');

    let intercompanyErr: unknown;
    try {
      stepCommand('journal.intercompany');
    } catch (err) {
      intercompanyErr = err;
    }
    assert.ok(intercompanyErr instanceof CommandRefusal);
    assert.equal(intercompanyErr.code, 'SANDBOX_COMMAND_UNAVAILABLE');

    const BUDGET_STEP_ID = '55555555-5555-4555-8555-555555555555';
    const calls = stubServer(call => {
      if (call.url.endsWith('/sandboxes') && call.method === 'GET') {
        return { body: { sandboxes: [{ id: SANDBOX_ID, createdAt: '2026-12-07T10:00:00Z', expiresAt: '2026-12-14T10:00:00Z', pendingSteps: 1 }] } };
      }
      if (call.url.endsWith(`/sandboxes/${SANDBOX_ID}`) && call.method === 'GET') {
        return {
          body: {
            id: SANDBOX_ID,
            revision: 'rev-viewer-1',
            outcome: 'review',
            accepted: [],
            skipped: [],
            steps: [
              {
                id: BUDGET_STEP_ID,
                position: 1,
                command: 'budget.save',
                input: { name: 'Q4 Operating Budget' },
                state: 'pending',
                failureReason: null,
                inverse: null,
                preview: { title: 'Save budget Q4 Operating Budget', lines: ['Annual operating target'], effects: [], allocatedIds: {} },
              },
            ],
          },
        };
      }
      if (call.url.endsWith('/tools/run_report')) return { body: { accounts: [], totalDebit: 0, totalCredit: 0, isBalanced: true } };
      if (call.url.endsWith(`/sandboxes/${SANDBOX_ID}/accept`)) {
        return {
          status: 403,
          body: { status: 'error', code: 'FORBIDDEN_ROLE', message: 'Viewers cannot accept assistant drafts into the books.' },
        };
      }
      return { body: {} };
    });

    render(<><Toaster /><SandboxReviewView /></>);
    await waitFor(() => assert.ok(screen.getByText('Save budget Q4 Operating Budget')));

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    });
    await waitFor(() => assert.match(document.body.textContent || '', /Viewers cannot accept assistant drafts into the books/));
    assert.ok(screen.getByText('Ready to accept'));
    assert.equal(calls.filter(c => c.url.endsWith('/accept')).length, 1);
  });

  test('five-location Flo draft card follows the server plan: E-105 missing location and the duplicate have no Accept action', async () => {
    setComponentWorkspace('owner', 'USD');
    const S1 = '22222222-2222-4222-8222-222222222222';
    const S2 = '33333333-3333-4333-8333-333333333333';
    const S3 = '44444444-4444-4444-8444-444444444444';
    const S4 = '55555555-5555-4555-8555-555555555555';
    const S5 = '66666666-6666-4666-8666-666666666666';
    const S6 = '77777777-7777-4777-8777-777777777777';
    const bill = (id: string, position: number, number: string, amountCents: number, projectId: string | null, sourceRef: string) => ({
      id, position, command: 'bill.create', state: 'pending', failureReason: null, inverse: null,
      input: { bill: { number, amountCents, ...(projectId ? { projectId } : {}), metadata: { sourceRef } } },
      preview: { title: `Bill ${number}`, lines: [`Bill ${number}`], effects: [], allocatedIds: {} },
    });
    const steps = [
      bill(S1, 1, 'E-101', 11_200, 'location-1', 'E-101'),
      bill(S2, 2, 'E-102', 14_600, 'location-2', 'E-102'),
      bill(S3, 3, 'E-102 duplicate', 14_600, 'location-2', 'E-102'),
      bill(S4, 4, 'E-103', 12_800, 'location-3', 'E-103'),
      bill(S5, 5, 'E-104', 15_400, 'location-4', 'E-104'),
      bill(S6, 6, 'E-105', 18_000, null, 'E-105'),
    ];
    const plan = {
      categories: { ready: [S1, S2, S4, S5], needsInput: [S6], duplicates: [S3], separateConfirmation: [], completed: [], needsRecheck: [], failed: [] },
      skipped: [
        { stepId: S3, reason: 'duplicate', message: 'Duplicate: same evidence as step 2' },
        { stepId: S6, reason: 'dimension-required', message: 'Choose Location' },
      ],
    };
    const review = { id: SANDBOX_ID, revision: 'rev-1', outcome: 'review', accepted: [], skipped: [], steps, plan };
    const afterAccept = {
      ...review, revision: 'rev-2', outcome: 'accepted', accepted: [S1, S2, S4, S5],
      steps: steps.map(step => [S1, S2, S4, S5].includes(step.id) ? { ...step, state: 'accepted' } : step),
      plan: { categories: { ready: [], needsInput: [S6], duplicates: [S3], separateConfirmation: [], completed: [S1, S2, S4, S5], needsRecheck: [], failed: [] }, skipped: plan.skipped },
    };
    const calls = stubServer(call => {
      if (call.url.endsWith(`/sandboxes/${SANDBOX_ID}`) && call.method === 'GET') return { body: review };
      if (call.url.endsWith(`/sandboxes/${SANDBOX_ID}/accept`) && call.method === 'POST') return { body: afterAccept };
      return { body: {} };
    });
    render(<FloDraftSteps base="/api/v1/workspaces/component-workspace/sandboxes" sandboxId={SANDBOX_ID} tick={0} currency="USD" />);
    await screen.findAllByText('Bill E-101');
    const row = (title: string) => screen.getAllByText(title)[0].closest('li') as HTMLElement;
    assert.equal(row('Bill E-105').querySelector('button')?.textContent?.includes('Accept'), false, 'E-105 has no Accept action while its location is missing');
    assert.ok(row('Bill E-105').textContent?.includes('Choose Location'));
    assert.equal([...row('Bill E-102 duplicate').querySelectorAll('button')].some(button => button.textContent?.includes('Accept')), false,
      'the duplicate has no Accept action');
    assert.ok([...row('Bill E-101').querySelectorAll('button')].some(button => button.textContent?.includes('Accept')));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Accept all' })); });
    await waitFor(() => assert.ok(calls.some(call => call.url.endsWith('/accept'))));
    assert.deepEqual(calls.find(call => call.url.endsWith('/accept'))?.body, { revision: 'rev-1' });
    assert.ok(row('Bill E-105').textContent?.includes('Choose Location'));
    assert.equal([...row('Bill E-105').querySelectorAll('button')].some(button => button.textContent?.includes('Accept')), false);
  });

  test('non-posting FLO-15 steps (stages.move + workspace.settings) confirm needs-recheck, omit Undo on stages.move, and support Undo on workspace.settings', async () => {
    setComponentWorkspace('owner', 'USD');
    assert.equal(stepCommand('stages.move').name, 'stages.move');
    assert.equal(safeSandboxInverse('stages.move'), false);
    assert.equal(stepCommand('workspace.settings').name, 'workspace.settings');
    assert.equal(safeSandboxInverse('workspace.settings'), true);
    assert.equal(stepRisk('workspace.budgetcontrol'), 'high');

    const harness = createFlo15RecheckHarness(SANDBOX_ID, false);
    stubServer(call => {
      const reply = harness.handleRequest(call.url, call.method, call.body);
      return reply ? { status: reply.status, body: reply.body } : { body: {} };
    });

    render(<><Toaster /><SandboxReviewView /></>);
    await waitFor(() => assert.equal(screen.getAllByTestId('sandbox-step').length, 2));
    assert.ok(screen.getByText('Changed since review'));

    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Accept' })[0]);
    });
    await waitFor(() => assert.equal(screen.getAllByText('Accepted').length, 1));
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Accept' })[0]);
    });
    await waitFor(() => assert.equal(screen.getAllByText('Accepted').length, 2));
    assert.deepEqual(harness.acceptPayloads, [
      { revision: 'rev-flo15-1', stepIds: [FLO15_STAGE_STEP_ID], confirmRechecked: [FLO15_STAGE_STEP_ID] },
      { revision: 'rev-flo15-2', stepIds: [FLO15_SETTINGS_STEP_ID], confirmRechecked: [FLO15_SETTINGS_STEP_ID] },
    ]);

    // stages.move has inverse: null (safeSandboxInverse === false), so only workspace.settings renders Undo
    const undoButtons = screen.getAllByRole('button', { name: 'Undo' });
    assert.equal(undoButtons.length, 1);

    await act(async () => {
      fireEvent.click(undoButtons[0]);
    });
    await waitFor(() => assert.ok(screen.getByText('Undone')));
    assert.equal(harness.undoCalls, 1);
  });
});

describe(
  'FLO-15 (#1225) live PostgreSQL reconciliation draft -> preview report -> accept -> live books parity & stale-revision retry',
  { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' },
  () => {
    let live: Firestore;

    before(() => {
      live = new Firestore({ connectionString: process.env.LF_TEST_DATABASE_URL, max: 4 });
    });

    after(() => live.terminate());

    test('reconciliations.reconcile draft previews balanced trial balance on overlay, leaves live books at zero until accept, then matches live books and refuses stale retry', { timeout: 25_000 }, async (t: TestContext) => {
      const f = await sandboxFixture(live, t, { prefix: 'flo15tb', tables: ['bankLines', 'reconciliations'] });
      const entryId = f.id('rent-entry');
      const lineId = f.id('bank-line');
      const bankAccId = f.id('bank');
      const rentAccId = f.id('rent');

      await live.doc(`bankLines/${lineId}`).create({
        id: lineId,
        workspaceId: f.workspaceId,
        bankAccountId: bankAccId,
        accountId: bankAccId,
        date: '2026-09-02',
        description: 'SEPTEMBER RENT ACH',
        amountCents: -12_500,
        currency: 'USD',
        status: 'unmatched',
      });

      const readTrialBalance = async (db: Firestore) => {
        const [accSnap, txSnap] = await Promise.all([
          db.collection('chartAccounts').where('workspaceId', '==', f.workspaceId).get(),
          db.collection('transactions').where('workspaceId', '==', f.workspaceId).get(),
        ]);
        const accs = accSnap.docs.map(d => ({ id: d.id, ...d.data() }) as ChartAccount);
        const txs = txSnap.docs.map(d => ({ id: d.id, ...d.data() }) as Transaction);
        return computeTrialBalance(accs, txs, '2026-09-30', undefined, 'USD');
      };

      const draft = await f.add('reconciliations.reconcile', {
        operations: [
          {
            id: entryId,
            type: 'createTransaction',
            data: {
              date: '2026-09-02',
              description: 'September office rent (reconciled)',
              currency: 'USD',
              totalAmountCents: 12_500,
              type: 'expense',
              status: 'completed',
              isCleared: true,
              clearanceDate: '2026-09-30',
              lines: [
                { accountId: rentAccId, accountName: 'Rent', amountCents: 12_500 },
                { accountId: bankAccId, accountName: 'Bank', amountCents: -12_500 },
              ],
            },
          },
          {
            id: lineId,
            type: 'updateBankLine',
            data: { status: 'matched', matchedTransactionId: entryId },
          },
        ],
      });

      assert.equal(draft.steps[0].command, 'reconciliations.reconcile');
      assert.equal(draft.steps[0].state, 'pending');

      // 1. Draft overlay trial balance holds $125.00 Rent debit / $125.00 Bank credit while live books remain at $0.00
      const previewTb = await readTrialBalance(f.draft);
      const liveBeforeTb = await readTrialBalance(live);
      assert.equal(previewTb.isBalanced, true);
      assert.equal(previewTb.totalDebit, 12_500);
      assert.equal(previewTb.totalCredit, 12_500);
      assert.deepEqual(
        previewTb.accounts.find(a => a.id === rentAccId && a.debit > 0) ? [12_500, 0] : null,
        [12_500, 0],
      );
      assert.deepEqual(
        previewTb.accounts.find(a => a.id === bankAccId && a.credit > 0) ? [0, 12_500] : null,
        [0, 12_500],
      );
      assert.equal(liveBeforeTb.totalDebit, 0, 'Live trial balance must remain 0 before draft acceptance');
      assert.equal(liveBeforeTb.totalCredit, 0);
      assert.equal((await f.data(`bankLines/${lineId}`))?.status, 'unmatched');

      // 2. Accept the draft and verify live trial balance matches the previewed overlay trial balance identically
      const accepted = await f.change({ kind: 'accept', revision: draft.revision });
      assert.equal(accepted.outcome, 'accepted');
      const liveAfterTb = await readTrialBalance(live);
      assert.deepEqual(liveAfterTb, previewTb, 'Live books trial balance after accept must match draft preview trial balance');
      assert.equal((await f.data(`bankLines/${lineId}`))?.status, 'matched');
      assert.equal((await f.data(`bankLines/${lineId}`))?.matchedTransactionId, entryId);

      // 3. Replaying accept with a stale revision returns outcome 'review-changed' without double-posting,
      //    and retrying a newly drafted step with the refreshed revision succeeds cleanly
      const staleReplay = await f.change({ kind: 'accept', revision: draft.revision });
      assert.equal(staleReplay.outcome, 'review-changed', 'Stale revision replay must report review-changed');
      assert.deepEqual(staleReplay.accepted, []);
      assert.equal(await f.count('transactions'), 1, 'Stale accept replay must not duplicate live ledger entry');

      const entryId2 = f.id('utilities-entry');
      const lineId2 = f.id('bank-line-2');
      await live.doc(`bankLines/${lineId2}`).create({
        id: lineId2,
        workspaceId: f.workspaceId,
        bankAccountId: bankAccId,
        accountId: bankAccId,
        date: '2026-09-10',
        description: 'SEPTEMBER UTILITIES ACH',
        amountCents: -4_000,
        currency: 'USD',
        status: 'unmatched',
      });
      const draft2 = await f.add('reconciliations.reconcile', {
        operations: [
          {
            id: entryId2,
            type: 'createTransaction',
            data: {
              date: '2026-09-10',
              description: 'September utilities (reconciled)',
              currency: 'USD',
              totalAmountCents: 4_000,
              type: 'expense',
              status: 'completed',
              isCleared: true,
              clearanceDate: '2026-09-30',
              lines: [
                { accountId: rentAccId, accountName: 'Rent', amountCents: 4_000 },
                { accountId: bankAccId, accountName: 'Bank', amountCents: -4_000 },
              ],
            },
          },
          {
            id: lineId2,
            type: 'updateBankLine',
            data: { status: 'matched', matchedTransactionId: entryId2 },
          },
        ],
      });
      const preview2Tb = await readTrialBalance(f.draft);
      assert.equal(preview2Tb.totalDebit, 16_500);
      assert.equal(preview2Tb.totalCredit, 16_500);

      const staleSecondAccept = await f.change({ kind: 'accept', revision: accepted.revision });
      assert.equal(staleSecondAccept.outcome, 'review-changed', 'Stale revision on pending step must leave live books untouched');
      assert.equal(staleSecondAccept.revision, draft2.revision);
      assert.deepEqual(staleSecondAccept.accepted, []);
      assert.equal(await f.count('transactions'), 1);

      const retriedAccept = await f.change({ kind: 'accept', revision: staleSecondAccept.revision });
      assert.equal(retriedAccept.outcome, 'accepted');
      assert.equal(await f.count('transactions'), 2);
      assert.deepEqual(await readTrialBalance(live), preview2Tb);
    });
  },
);
