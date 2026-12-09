import { test, expect } from '@playwright/test';
import { mountJourney, remountJourney, setLedgerField } from './support/journeyFixture';
import { stepCommand, stepRisk } from '../src/server/commands/sandboxStepCommands';
import { CommandRefusal } from '../src/server/utils/commandExecutor';
import { computeTrialBalance } from '../src/server/reports/computeReports';
import type { ChartAccount, Transaction } from '../src/types';

/**
 * FLO-15 (#1225) browser UI contract tests on the assistant sandbox review screen (`SandboxReviewView`),
 * live books (`TrialBalanceView`), and assistant panel (`FloatingAssistant`) — paired with the live
 * PostgreSQL overlay -> preview -> accept -> live Trial Balance parity & stale-revision retry suite in
 * `src/tests/sandbox-review-flo15.test.tsx` and `src/tests/flo15-area-steps.test.ts`:
 *  1. A reconciliation draft (`reconciliations.reconcile`) is previewed and accepted, and the
 *     live books (`TrialBalanceView`) match the draft's previewed per-account Debit/Credit columns to the cent.
 *  2. A high-risk period close step (`period.close`) asks for confirmation AND two-step sign-in
 *     (`TWO_STEP_REQUIRED`), and once two-step sign-in is satisfied is accepted alone while
 *     leaving adjacent pending steps untouched in the draft.
 *  3. "unlock a period" (`period.unlock`) is refused with the server's real `CommandRefusal` (`409`,
 *     `SANDBOX_COMMAND_UNAVAILABLE`) gate and leaves nothing drafted or accepted.
 */

const SANDBOX_ID = 'flo15-browser-draft';
const RECON_STEP_ID = '11111111-1111-4111-8111-111111111111';
const CLOSE_STEP_ID = '22222222-2222-4222-8222-222222222222';
const ALERT_STEP_ID = '33333333-3333-4333-8333-333333333333';

const ACCOUNTS: ChartAccount[] = [
  { id: 'bank', workspaceId: 'flo15-recon', uid: 'journey-user', code: '1010', name: 'Operating Bank', type: 'asset', category: 'Cash', balanceCents: 0 },
  { id: 'rent', workspaceId: 'flo15-recon', uid: 'journey-user', code: '6100', name: 'Rent Expense', type: 'expense', category: 'Operating', balanceCents: 0 },
];

const RECONCILED_ENTRY: Transaction = {
  id: 'tx-rent-1',
  workspaceId: 'flo15-recon',
  uid: 'journey-user',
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

test('reconciliation draft is accepted on the review screen and the live books match the preview', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });

  expect(stepCommand('reconciliations.reconcile').name).toBe('reconciliations.reconcile');
  expect(stepRisk('reconciliations.reconcile')).toBe('normal');

  let accepted = false;
  const previewTrialBalance = computeTrialBalance(ACCOUNTS, [RECONCILED_ENTRY], '2026-09-30');
  const emptyLiveTrialBalance = computeTrialBalance(ACCOUNTS, [], '2026-09-30');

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
        input: {
          operations: [
            { id: 'bl-sep-1', type: 'updateBankLine', data: { status: 'matched', matchedTransactionId: 'tx-rent-1' } },
            { id: 'tx-rent-1', type: 'updateTransaction', data: { isCleared: true } },
          ],
        },
        state: accepted ? 'accepted' : 'pending',
        failureReason: null,
        inverse: null,
        preview: {
          title: 'Reconcile September rent (-$125.00, difference $0.00)',
          lines: [
            'Match bank line RENT PAYMENT (-$125.00) to entry Rent ($125.00)',
            'Reconciling difference: $0.00',
          ],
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

  const acceptPayloads: unknown[] = [];
  const { errors } = await mountJourney(page, {
    workspaceId: 'flo15-recon',
    ledger: { accounts: ACCOUNTS, transactions: [] },
    mounts: [
      { module: '/e2e/support/journeyRuntime.ts', exportName: 'Toaster' },
      { module: '/src/components/ledger/SandboxReviewView.tsx' },
    ],
    api: ({ url, method, body }) => {
      if (url.endsWith('/sandboxes') && method === 'GET') {
        return {
          json: {
            sandboxes: [
              { id: SANDBOX_ID, createdAt: '2026-12-07T10:00:00Z', expiresAt: '2026-12-14T10:00:00Z', pendingSteps: accepted ? 0 : 1 },
            ],
          },
        };
      }
      if (url.endsWith(`/sandboxes/${SANDBOX_ID}`) && method === 'GET') {
        return { json: makeReview() };
      }
      if (url.endsWith(`/sandboxes/${SANDBOX_ID}/tools/run_report`) && method === 'POST') {
        return { json: previewTrialBalance };
      }
      if (url.endsWith(`/sandboxes/${SANDBOX_ID}/accept`) && method === 'POST') {
        acceptPayloads.push(body);
        accepted = true;
        return { json: makeReview() };
      }
      if (url.includes('/api/v1/reports/trial-balance') && method === 'GET') {
        return { json: accepted ? previewTrialBalance : emptyLiveTrialBalance };
      }
      return null;
    },
  });

  const stepRow = page.getByTestId('sandbox-step');
  await expect(stepRow).toHaveCount(1);
  await expect(stepRow).toHaveAccessibleName('Reconcile September rent (-$125.00, difference $0.00)');
  await expect(stepRow).toHaveAccessibleDescription(/reconciliations\.reconcile.*Ready to accept/);

  const draftTable = page.getByRole('table', { name: 'Trial balance with the draft applied' });
  const draftRentRow = draftTable.locator('tbody tr', { hasText: '6100 Rent Expense' });
  const draftBankRow = draftTable.locator('tbody tr', { hasText: '1010 Operating Bank' });
  await expect(draftRentRow.locator('th, td').nth(1)).toHaveText('$125.00');
  await expect(draftRentRow.locator('th, td').nth(2)).toHaveText('$0.00');
  await expect(draftBankRow.locator('th, td').nth(1)).toHaveText('$0.00');
  await expect(draftBankRow.locator('th, td').nth(2)).toHaveText('$125.00');

  // Inspect step preview dialog before accepting
  await stepRow.getByRole('button', { name: 'Preview' }).click();
  const previewDialog = page.getByRole('dialog', { name: /Reconcile September rent/ });
  await expect(previewDialog).toContainText('reconciliations.reconcile');
  await expect(previewDialog).toContainText('Reconciling difference: $0.00');
  await previewDialog.getByRole('button', { name: 'Close' }).click();

  // Accept the reconciliation draft
  await stepRow.getByRole('button', { name: 'Accept' }).click();
  await expect(stepRow).toContainText('Accepted');
  expect(acceptPayloads).toEqual([{ revision: 'rev-1', stepIds: [RECON_STEP_ID] }]);

  // Deliver the accepted entry to the live store and open the live TrialBalanceView screen
  await setLedgerField(page, 'transactions', [RECONCILED_ENTRY]);
  await remountJourney(page, [
    {
      module: '/src/components/ledger/TrialBalanceView.tsx',
      props: {
        accounts: ACCOUNTS,
        asOfDate: '2026-09-30',
        formatCurrency: '__fn:formatCurrency',
        onDrillDown: '__fn:noop',
      },
    },
  ]);

  const liveTable = page.getByRole('table', { name: 'Trial Balance' });
  const liveRentRow = liveTable.locator('tbody tr', { hasText: 'Rent Expense' });
  const liveBankRow = liveTable.locator('tbody tr', { hasText: 'Operating Bank' });
  await expect(liveRentRow.locator('th, td').nth(2)).toHaveText('$125.00');
  await expect(liveRentRow.locator('th, td').nth(3)).toHaveText('—');
  await expect(liveBankRow.locator('th, td').nth(2)).toHaveText('—');
  await expect(liveBankRow.locator('th, td').nth(3)).toHaveText('$125.00');
  expect(errors).toEqual([]);
});

test('period.close asks for high-risk confirmation and two-step sign-in, and is accepted alone', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });

  expect(stepCommand('period.close').name).toBe('period.close');
  expect(stepRisk('period.close')).toBe('high');

  let twoStepCompleted = false;
  let periodClosed = false;
  const acceptCalls: Array<Record<string, unknown>> = [];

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
        preview: {
          title: 'Alert when cash drops below $500.00',
          lines: ['Low-cash alert threshold: $500.00'],
          effects: [],
          allocatedIds: {},
        },
      },
      {
        id: CLOSE_STEP_ID,
        position: 2,
        command: 'period.close',
        input: { month: '2026-08', mode: 'soft' },
        state: periodClosed ? 'accepted' : 'pending',
        failureReason: null,
        inverse: null,
        preview: {
          title: 'Close August 2026 (soft close)',
          lines: ['Closes 2026-08 against unreviewed edits'],
          effects: [],
          allocatedIds: {},
        },
      },
    ],
  });

  const { errors } = await mountJourney(page, {
    workspaceId: 'flo15-period',
    ledger: {},
    mounts: [
      { module: '/e2e/support/journeyRuntime.ts', exportName: 'Toaster' },
      { module: '/src/components/ledger/SandboxReviewView.tsx' },
    ],
    api: ({ url, method, body }) => {
      if (url.endsWith('/sandboxes') && method === 'GET') {
        return {
          json: {
            sandboxes: [
              { id: SANDBOX_ID, createdAt: '2026-12-07T10:00:00Z', expiresAt: '2026-12-14T10:00:00Z', pendingSteps: periodClosed ? 1 : 2 },
            ],
          },
        };
      }
      if (url.endsWith(`/sandboxes/${SANDBOX_ID}`) && method === 'GET') {
        return { json: makeReview() };
      }
      if (url.endsWith('/tools/run_report')) {
        return { json: { accounts: [], totalDebit: 0, totalCredit: 0, isBalanced: true } };
      }
      if (url.endsWith(`/sandboxes/${SANDBOX_ID}/accept`) && method === 'POST') {
        const payload = (body || {}) as Record<string, unknown>;
        acceptCalls.push(payload);
        if (payload.confirmHighRisk !== CLOSE_STEP_ID) {
          return {
            status: 409,
            json: {
              status: 'error',
              code: 'SANDBOX_HIGH_RISK_CONFIRM',
              message: 'Confirm "Close August 2026 (soft close)" to apply it',
              details: {
                stepId: CLOSE_STEP_ID,
                preview: {
                  title: 'Close August 2026 (soft close)',
                  lines: ['Closes 2026-08 against unreviewed edits'],
                  effects: [],
                  allocatedIds: {},
                },
              },
            },
          };
        }
        if (!twoStepCompleted) {
          return {
            status: 403,
            json: {
              status: 'error',
              code: 'TWO_STEP_REQUIRED',
              message: 'Turn on and complete two-step sign-in before applying this high-risk change.',
            },
          };
        }
        periodClosed = true;
        return { json: makeReview() };
      }
      return null;
    },
  });

  const steps = page.getByTestId('sandbox-step');
  await expect(steps).toHaveCount(2);

  await page.getByRole('button', { name: 'Accept all ready steps' }).click();
  const confirmDialog = page.getByRole('alertdialog');
  await expect(confirmDialog).toContainText('This step is high-risk');
  await expect(confirmDialog).toContainText('It is applied on its own, and only after you confirm it here.');
  await expect(confirmDialog).toContainText('Closes 2026-08 against unreviewed edits');

  await confirmDialog.getByRole('button', { name: 'Apply this step' }).click();
  await expect(page.getByText('Turn on and complete two-step sign-in before applying this high-risk change.')).toBeVisible();
  await expect(steps.nth(0)).toContainText('Ready to accept');
  await expect(steps.nth(1)).toContainText('Ready to accept');

  // Dismiss the open high-risk confirmation dialog, complete two-step sign-in, and accept period.close alone
  await confirmDialog.getByRole('button', { name: 'Keep in the draft' }).click();
  await expect(confirmDialog).toHaveCount(0);

  twoStepCompleted = true;
  await steps.nth(1).getByRole('button', { name: 'Accept' }).click();
  await expect(page.getByRole('alertdialog')).toContainText('This step is high-risk');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Apply this step' }).click();

  await expect(steps.nth(1)).toContainText('Accepted');
  await expect(steps.nth(0)).toContainText('Ready to accept');

  expect(acceptCalls).toEqual([
    { revision: 'rev-1' },
    { revision: 'rev-1', stepIds: [CLOSE_STEP_ID], confirmHighRisk: CLOSE_STEP_ID },
    { revision: 'rev-1', stepIds: [CLOSE_STEP_ID] },
    { revision: 'rev-1', stepIds: [CLOSE_STEP_ID], confirmHighRisk: CLOSE_STEP_ID },
  ]);
  expect(errors).toEqual([]);
});

test('"unlock a period" is refused by the real sandbox admission gate and leaves the draft untouched', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });

  let caught: unknown;
  try {
    stepCommand('period.unlock');
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(CommandRefusal);
  const refusal = caught as CommandRefusal;
  expect(refusal.status).toBe(409);
  expect(refusal.code).toBe('SANDBOX_COMMAND_UNAVAILABLE');
  expect(refusal.message).toBe('This command is not available as a sandbox step');
  const realServerRefusal = {
    status: refusal.status,
    code: refusal.code,
    message: refusal.message,
  };

  const { errors } = await mountJourney(page, {
    workspaceId: 'flo15-unlock-refused',
    ledger: {},
    mounts: [
      { module: '/e2e/support/journeyRuntime.ts', exportName: 'Toaster' },
      { module: '/src/components/intelligence/FloatingAssistant.tsx' },
      { module: '/src/components/ledger/SandboxReviewView.tsx' },
    ],
    api: ({ url, method }) => {
      if (url.endsWith('/sandboxes') && method === 'GET') {
        return {
          json: {
            sandboxes: [
              { id: SANDBOX_ID, createdAt: '2026-12-07T10:00:00Z', expiresAt: '2026-12-14T10:00:00Z', pendingSteps: 0 },
            ],
          },
        };
      }
      if (url.endsWith(`/sandboxes/${SANDBOX_ID}`) && method === 'GET') {
        return { json: { id: SANDBOX_ID, revision: 'rev-1', steps: [], accepted: [], skipped: [], outcome: 'review' } };
      }
      if (url.endsWith('/tools/run_report')) {
        return { json: { accounts: [], totalDebit: 0, totalCredit: 0, isBalanced: true } };
      }
      if (url.endsWith('/assistant/turn') && method === 'POST') {
        return {
          status: realServerRefusal!.status,
          json: {
            status: 'error',
            code: realServerRefusal!.code,
            message: realServerRefusal!.message,
          },
        };
      }
      return null;
    },
  });

  await page.getByRole('button', { name: 'Ask Flo' }).click();
  const panel = page.getByRole('dialog', { name: 'Flo · your AI assistant' });
  await panel.getByLabel('Your question').fill('unlock a period');
  await panel.getByRole('button', { name: 'Send question' }).click();

  await expect(panel.getByText(/This command is not available as a sandbox step/)).toBeVisible();
  await expect(page.getByText('The draft is empty.')).toBeVisible();
  await expect(page.getByTestId('sandbox-step')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('viewer is refused on Accept and owner confirms needs-recheck + Undo on non-posting FLO-15 steps', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });

  expect(stepCommand('budget.save').name).toBe('budget.save');
  expect(stepCommand('stages.move').name).toBe('stages.move');
  expect(stepRisk('workspace.budgetcontrol')).toBe('high');

  const STAGE_STEP_ID = '66666666-6666-4666-8666-666666666666';
  let viewerMode = true;
  let stepState: 'needs-recheck' | 'accepted' | 'undone' = 'needs-recheck';
  const acceptBodies: unknown[] = [];
  let undoCount = 0;

  const makeReview = () => ({
    id: SANDBOX_ID,
    revision: stepState === 'needs-recheck' ? 'rev-stage-1' : stepState === 'accepted' ? 'rev-stage-2' : 'rev-stage-3',
    outcome: stepState === 'accepted' ? 'accepted' : 'review',
    accepted: stepState === 'accepted' ? [STAGE_STEP_ID] : [],
    skipped: [],
    steps: [
      {
        id: STAGE_STEP_ID,
        position: 1,
        command: 'stages.move',
        input: { kind: 'invoice', recordId: 'inv-42', stageId: 'approved' },
        state: stepState,
        failureReason: null,
        inverse: { command: 'stages.move', input: { kind: 'invoice', recordId: 'inv-42', stageId: 'review' } },
        preview: {
          title: 'Move invoice INV-0042 to Approved stage',
          lines: ['Workflow stage: Review -> Approved'],
          effects: [],
          allocatedIds: {},
        },
      },
    ],
  });

  const { errors } = await mountJourney(page, {
    workspaceId: 'flo15-viewer-and-undo',
    ledger: {},
    mounts: [
      { module: '/e2e/support/journeyRuntime.ts', exportName: 'Toaster' },
      { module: '/src/components/ledger/SandboxReviewView.tsx' },
    ],
    api: ({ url, method, body }) => {
      if (url.endsWith('/sandboxes') && method === 'GET') {
        return {
          json: {
            sandboxes: [
              { id: SANDBOX_ID, createdAt: '2026-12-07T10:00:00Z', expiresAt: '2026-12-14T10:00:00Z', pendingSteps: stepState === 'needs-recheck' ? 1 : 0 },
            ],
          },
        };
      }
      if (url.endsWith(`/sandboxes/${SANDBOX_ID}`) && method === 'GET') {
        return { json: makeReview() };
      }
      if (url.endsWith('/tools/run_report')) {
        return { json: { accounts: [], totalDebit: 0, totalCredit: 0, isBalanced: true } };
      }
      if (url.endsWith(`/sandboxes/${SANDBOX_ID}/accept`) && method === 'POST') {
        acceptBodies.push(body);
        if (viewerMode) {
          return {
            status: 403,
            json: { status: 'error', code: 'FORBIDDEN_ROLE', message: 'Viewers cannot accept assistant drafts into the books.' },
          };
        }
        stepState = 'accepted';
        return { json: makeReview() };
      }
      if (url.endsWith(`/sandboxes/${SANDBOX_ID}/steps/${STAGE_STEP_ID}/undo`) && method === 'POST') {
        undoCount += 1;
        stepState = 'undone';
        return { json: { status: 'ok' } };
      }
      return null;
    },
  });

  await expect(page.getByText('Move invoice INV-0042 to Approved stage')).toBeVisible();
  await expect(page.getByText('Changed since review')).toBeVisible();

  // 1. Viewer attempt is refused with 403 and leaves the step unaccepted
  await page.getByTestId('sandbox-step').first().getByRole('button', { name: 'Accept' }).click();
  await expect(page.getByText(/Viewers cannot accept assistant drafts into the books/)).toBeVisible();
  await expect(page.getByTestId('sandbox-step').first()).toContainText('Books changed: recheck');

  // 2. Owner confirms needs-recheck and accepts, then Undoes back to Undone
  viewerMode = false;
  await page.getByTestId('sandbox-step').first().getByRole('button', { name: 'Accept' }).click();
  await expect(page.getByTestId('sandbox-step').first()).toContainText('Accepted');
  expect(acceptBodies[1]).toEqual({
    revision: 'rev-stage-1',
    stepIds: [STAGE_STEP_ID],
    confirmRechecked: [STAGE_STEP_ID],
  });

  await page.getByTestId('sandbox-step').first().getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByTestId('sandbox-step').first()).toContainText('Undone');
  expect(undoCount).toBe(1);
  expect(errors).toEqual([]);
});
