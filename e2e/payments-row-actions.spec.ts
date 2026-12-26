import { test, expect } from '@playwright/test';
import { mountJourney } from './support/journeyFixture';

/** P4.2 (#1333, #1470): Payments row actions by keyboard, a refused return, and Escape focus return. */
const workspaceId = 'payments-row-actions';
const mine = { uid: 'journey-user', workspaceId, currency: 'USD', direction: 'received', method: 'check', depositAccountId: '1015', allocations: [], unappliedCents: 0 };
const payments = [
  { ...mine, id: 'p1', number: 'PAY-1042', reference: 'CHK-1042', contactId: 'c1', contactName: 'Quay club', date: '2026-03-02', depositedAt: '2026-03-05', depositTransactionId: 'd1', amountCents: 12_000, status: 'posted' },
];
const accounts = [
  { id: '1015', workspaceId, code: '1015', name: 'Undeposited funds', type: 'asset', category: 'Cash' },
  { id: '6990', workspaceId, code: '6990', name: 'Bank charges', type: 'expense', category: 'Other' },
];

test('Payments row actions work by keyboard, a closed-month return is refused beside its date, and Escape restores focus', async ({ page }) => {
  const { errors } = await mountJourney(page, {
    workspaceId,
    ledger: { payments, accounts },
    mounts: [{ module: '/src/components/finance/PaymentsView.tsx' }],
    api: request => {
      if (request.method === 'POST' && new URL(request.url).pathname === '/api/v1/payments/p1/void') {
        return {
          status: 409,
          json: {
            status: 'error',
            code: 'PERIOD_LOCKED',
            message: 'Period Locked: 2026-03-10 is in a closed period (closed through 2026-03-31).',
          },
        };
      }
      return null;
    },
  });

  const files = page.getByRole('button', { name: 'Files for payment CHK-1042' });
  await expect(files).toBeVisible();
  const rows = page.getByRole('row');
  await expect(rows).toHaveCount(2);

  // First row action, opened from the keyboard, shows the files it promises.
  await files.focus();
  await page.keyboard.press('Enter');
  const filesDialog = page.getByRole('dialog', { name: 'Payment files · CHK-1042' });
  await expect(filesDialog).toBeVisible();
  await expect(filesDialog).toContainText('No files yet.');

  // Escape closes the dialog and returns focus to the row button that opened it.
  await page.keyboard.press('Escape');
  await expect(filesDialog).toHaveCount(0);
  await expect(files).toBeFocused();

  // A bank return date in a closed month is refused by the server.
  const returned = page.getByRole('button', { name: 'Returned by the bank: the payment of Quay club' });
  await returned.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Returned by the bank' });
  await expect(dialog).toBeVisible();
  const date = dialog.getByLabel('Day the bank returned it');
  await date.fill('2026-03-10');
  await dialog.getByRole('button', { name: 'Record the return' }).click();

  // The reason is a plain sentence beside the date, the typed date stays, and no row is added.
  const reason = dialog.getByRole('alert');
  await expect(reason).toHaveText('2026-03-10 is in a closed period (closed through 2026-03-31). Use a date after the lock date, or ask an owner or accountant to reopen the period.');
  await expect(date).toHaveValue('2026-03-10');
  await expect(date).toHaveAttribute('aria-invalid', 'true');
  await expect(dialog).toBeVisible();
  await expect(rows).toHaveCount(2);
  await expect(page.getByText(/Returned by the bank on/)).toHaveCount(0);
  expect(errors).toEqual([]);
});
