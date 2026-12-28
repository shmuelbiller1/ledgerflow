import { test, expect } from '@playwright/test';
import { mountJourney } from './support/journeyFixture';

/**
 * A-285: the assistant's drafts screen by keyboard and screen reader. Tab reaches every step's Preview,
 * Accept and Remove (and Undo once accepted); Enter on Preview opens the step's preview, Escape closes it
 * and focus returns to the step's Preview button, and Tab stays inside the preview while it is open; each step is named by its title and described by its
 * command and state; the high-risk question closes on Escape and gives focus back to the step's Accept.
 */
const SANDBOX = 'draft-keys';
const step = (id: string, position: number, command: string, title: string, state = 'pending') => ({
  id, position, command, input: {}, state, failureReason: null, inverse: { command: 'journal.void', input: {} },
  preview: { title, lines: [`${title} line`], effects: [], allocatedIds: {}, accounts: [{ accountId: 'ar', accountName: 'Accounts receivable', amountCents: 12000 }] },
});
const review = (steps: unknown[]) => ({ id: SANDBOX, revision: 'rev-1', steps, accepted: [], skipped: [], outcome: 'review' });

test('drafts screen: every step by keyboard, preview opens with Enter and closes with Escape back to the step', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  let accepts = 0;
  const { errors } = await mountJourney(page, {
    workspaceId: 'keys', ledger: {},
    mounts: [{ module: '/src/components/ledger/SandboxReviewView.tsx' }],
    api: ({ url, method }) => {
      if (url.endsWith('/sandboxes') && method === 'GET') return { json: { sandboxes: [{ id: SANDBOX, createdAt: '2026-11-23T00:00:00Z', expiresAt: '2026-11-30T00:00:00Z', pendingSteps: 2 }] } };
      if (url.endsWith(`/sandboxes/${SANDBOX}`) && method === 'GET') return { json: review([step('s1', 1, 'customers.create', 'Create customer Acme'), step('s2', 2, 'workspace.purge', 'Purge closed years')]) };
      if (url.endsWith('/tools/run_report')) return { json: { accounts: [], totalDebit: 0, totalCredit: 0, isBalanced: true } };
      if (url.endsWith('/accept')) {
        accepts += 1;
        return { status: 409, json: { status: 'error', code: 'SANDBOX_HIGH_RISK_CONFIRM', message: 'Confirm', details: { stepId: 's2', preview: { title: 'Purge closed years', lines: ['Deletes 3 closed years'] } } } };
      }
      return null;
    },
  });
  const steps = page.getByTestId('sandbox-step');
  await expect(steps).toHaveCount(2);

  // each step reads its title, command and state
  await expect(steps.nth(0)).toHaveAccessibleName('Create customer Acme');
  await expect(steps.nth(0)).toHaveAccessibleDescription(/customers\.create.*Ready to accept/);
  await expect(steps.nth(1)).toHaveAccessibleDescription(/workspace\.purge.*Ready to accept/);

  // Tab reaches each step's Preview, Accept and Remove, in order
  const reached: string[] = [];
  await page.getByRole('button', { name: 'Accept all ready steps' }).focus();
  for (let i = 0; i < 20; i += 1) {
    await page.keyboard.press('Tab');
    const label = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      const row = el?.closest('[data-testid="sandbox-step"]');
      return row ? `${row.getAttribute('aria-labelledby')}:${(el?.textContent || el?.getAttribute('aria-label') || '').trim()}` : '';
    });
    if (label) reached.push(label);
  }
  for (const id of ['s1', 's2']) {
    for (const control of ['Preview', 'Accept', 'Remove']) expect(reached).toContain(`sandbox-step-${id}-title:${control}`);
  }

  // Enter opens the preview; Escape closes it and focus is back on the step's Preview
  const preview = steps.nth(0).getByRole('button', { name: 'Preview' });
  await preview.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: '1. Create customer Acme' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('customers.create');
  await expect(dialog).toContainText('Accounts receivable');
  await expect(dialog.getByRole('button', { name: 'Close' })).toBeFocused();
  // Tab and Shift+Tab stay inside the open dialog (useDialog)
  for (const key of ['Tab', 'Shift+Tab', 'Tab']) {
    await page.keyboard.press(key);
    expect(await dialog.evaluate(node => node.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(preview).toBeFocused();

  // the high-risk question: Escape keeps the step in the draft and focus returns to its Accept
  const acceptPurge = steps.nth(1).getByRole('button', { name: 'Accept' });
  await acceptPurge.focus();
  await page.keyboard.press('Enter');
  const question = page.getByRole('alertdialog');
  await expect(question).toContainText('Deletes 3 closed years');
  await expect(question.getByRole('button', { name: 'Keep in the draft' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(question).toHaveCount(0);
  await expect(acceptPurge).toBeFocused();
  expect(accepts).toBe(1);
  expect(errors).toEqual([]);
});

const editableBill = (id = 's1') => ({
  id, position: 1, command: 'bill.create', state: 'pending', failureReason: null, inverse: null, recordIds: [],
  input: { bill: { vendorId: 'vendor-1', vendorName: 'Northwind Supplies', number: 'E-1', date: '2026-12-01', dueDate: '2026-12-31',
    status: 'pending', currency: 'USD', amountCents: 12_000, taxAmountCents: 0,
    splits: [{ accountId: 'exp', amountCents: 12_000, description: 'Materials' }], metadata: { sourceRef: 'E-1' } } },
  preview: { title: 'Bill E-1', lines: ['Bill E-1 — 120.00 USD'], effects: [], allocatedIds: { 'bills:0': 'record-s1' }, entityId: 'record-s1' },
});

test('Preview over a dirty editor closes with Escape and keeps the unsaved text', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const step = editableBill();
  const reviewData = { id: SANDBOX, revision: 'rev-1', steps: [step], accepted: [], skipped: [], outcome: 'review' };
  const { errors } = await mountJourney(page, {
    workspaceId: 'keys', ledger: { accounts: [{ id: 'exp', name: 'Office Expense', type: 'expense', category: 'Operating', code: '6000' }] },
    mounts: [{ module: '/src/components/ledger/SandboxReviewView.tsx' }],
    api: ({ url, method }) => {
      if (url.endsWith('/sandboxes') && method === 'GET') return { json: { sandboxes: [{ id: SANDBOX, createdAt: '2026-11-23T00:00:00Z', expiresAt: '2026-11-30T00:00:00Z', pendingSteps: 1 }] } };
      if (url.endsWith(`/sandboxes/${SANDBOX}`) && method === 'GET') return { json: reviewData };
      if (url.endsWith('/tools/run_report')) return { json: { accounts: [], totalDebit: 0, totalCredit: 0, isBalanced: true } };
      return null;
    },
  });
  await page.getByRole('button', { name: 'Edit Bill E-1' }).click();
  const form = page.getByRole('form', { name: 'Edit Bill E-1' });
  await form.getByLabel('Bill number').fill('DRAFT-KEEP');
  await page.getByRole('button', { name: 'Preview' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(form).toBeVisible();
  await expect(form.getByLabel('Bill number')).toHaveValue('DRAFT-KEEP');
  expect(errors).toEqual([]);
});

test('Escape and Cancel are locked while a save is pending and keep the editor open', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const step = editableBill();
  const reviewData = { id: SANDBOX, revision: 'rev-1', steps: [step], accepted: [], skipped: [], outcome: 'review' };
  let releasePut!: () => void;
  const putGate = new Promise<void>(resolve => { releasePut = resolve; });
  const { errors } = await mountJourney(page, {
    workspaceId: 'keys', ledger: { accounts: [{ id: 'exp', name: 'Office Expense', type: 'expense', category: 'Operating', code: '6000' }] },
    mounts: [{ module: '/src/components/ledger/SandboxReviewView.tsx' }],
    api: ({ url, method }) => {
      if (url.endsWith('/sandboxes') && method === 'GET') return { json: { sandboxes: [{ id: SANDBOX, createdAt: '2026-11-23T00:00:00Z', expiresAt: '2026-11-30T00:00:00Z', pendingSteps: 1 }] } };
      if (url.endsWith(`/sandboxes/${SANDBOX}`) && method === 'GET') return { json: reviewData };
      if (url.endsWith('/tools/run_report')) return { json: { accounts: [], totalDebit: 0, totalCredit: 0, isBalanced: true } };
      return null;
    },
  });
  await page.route(`**/api/v1/workspaces/keys/sandboxes/${SANDBOX}/steps/s1`, async route => {
    await putGate;
    await route.fulfill({ status: 200, json: { ...reviewData, revision: 'rev-2', steps: [{ ...step, state: 'needs-recheck' }] } });
  });
  await page.getByRole('button', { name: 'Edit Bill E-1' }).click();
  const form = page.getByRole('form', { name: 'Edit Bill E-1' });
  await form.getByLabel('Bill number').fill('PENDING-SAVE');
  const saveButton = form.getByRole('button', { name: 'Save changes' });
  await saveButton.click();
  await expect(saveButton).toBeVisible();
  await expect(saveButton).toHaveAccessibleName('Save changes');
  await expect(saveButton).toContainText('Saving…');
  await expect(saveButton).toBeDisabled();
  await expect(saveButton).toHaveAttribute('aria-busy', 'true');
  await page.keyboard.press('Escape');
  await expect(form).toBeVisible();
  await expect(form.getByLabel('Bill number')).toHaveValue('PENDING-SAVE');
  const cancelButton = form.getByRole('button', { name: 'Cancel' });
  await expect(cancelButton).toHaveText('Cancel');
  await expect(cancelButton).toBeDisabled();
  releasePut();
  await expect(form).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('50-layout high-risk review is scrollable and its actions remain reachable at 390px', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const lines = Array.from({ length: 50 }, (_, i) => `Remove csv_2_${i.toString(16).padStart(8, '0')}: ${'LongColumn'.repeat(20)}`);
  const snapshot = { ...step('bulk', 1, 'workspace.restoremaps', 'Restore saved layouts'), preview: { title: 'Restore saved layouts', lines, effects: [], allocatedIds: {} } };
  let confirms = 0;
  const { errors } = await mountJourney(page, {
    workspaceId: 'bulk', ledger: {}, mounts: [{ module: '/src/components/ledger/SandboxReviewView.tsx' }],
    api: ({ url, method }) => {
      if (url.endsWith('/sandboxes') && method === 'GET') return { json: { sandboxes: [{ id: SANDBOX, createdAt: '2026-11-23T00:00:00Z', expiresAt: '2026-11-30T00:00:00Z', pendingSteps: 1 }] } };
      if (url.endsWith(`/sandboxes/${SANDBOX}`) && method === 'GET') return { json: review([snapshot]) };
      if (url.endsWith('/tools/run_report')) return { json: { accounts: [], totalDebit: 0, totalCredit: 0, isBalanced: true } };
      if (url.endsWith('/accept')) { confirms++; return { status: 409, json: { status: 'error', code: 'SANDBOX_HIGH_RISK_CONFIRM', message: 'Confirm', details: { stepId: 'bulk', preview: snapshot.preview } } }; }
      return null;
    },
  });
  await page.getByTestId('sandbox-step').getByRole('button', { name: 'Accept', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText(lines[0]);
  await expect(dialog).toContainText(lines[49]);
  const panel = dialog.locator(':scope > div');
  const dimensions = await panel.evaluate(el => ({ height: el.clientHeight, content: el.scrollHeight, width: el.scrollWidth, clientWidth: el.clientWidth, top: el.scrollTop, maxHeight: innerHeight * 0.85 }));
  expect(dimensions.content).toBeGreaterThan(dimensions.height);
  expect(dimensions.height).toBeLessThanOrEqual(Math.ceil(dimensions.maxHeight));
  expect(dimensions.width).toBeLessThanOrEqual(dimensions.clientWidth + 1);
  const keep = dialog.getByRole('button', { name: 'Keep in the draft' });
  await keep.scrollIntoViewIfNeeded();
  await expect(keep).toBeInViewport();
  await keep.click();
  await expect(dialog).toHaveCount(0);
  expect(confirms).toBe(1);
  expect(errors).toEqual([]);
});
