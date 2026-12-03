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
