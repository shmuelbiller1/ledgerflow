import { test, expect } from '@playwright/test';
import { mountJourney } from './support/journeyFixture';

/** CE-06: the Payments page (view 'PaymentsView'): a check the bank took back, on a computer and a phone. */
const workspaceId = 'returned-payment';
const mine = { uid: 'journey-user', workspaceId, currency: 'USD', direction: 'received', method: 'check', depositAccountId: '1015', allocations: [], unappliedCents: 0 };
const payments = [
  { ...mine, id: 'p1', contactId: 'c1', contactName: 'Quay club', date: '2026-03-02', depositedAt: '2026-03-05', depositTransactionId: 'd1', amountCents: 12_000, status: 'posted' },
  { ...mine, id: 'p2', contactId: 'c2', contactName: 'Marlow kites', date: '2026-02-02', amountCents: 8_000, status: 'void', returnedByBank: { date: '2026-02-12', bankAccountId: '1010', feeCents: 0 } },
];
const accounts = [
  { id: '1010', workspaceId, code: '1010', name: 'Checking', type: 'asset', category: 'Cash' },
  { id: '6990', workspaceId, code: '6990', name: 'Bank charges', type: 'expense', category: 'Other' },
];
for (const width of [1280, 390]) {
  test(`a check the bank returned at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    const { errors } = await mountJourney(page, { workspaceId, ledger: { payments, accounts }, mounts: [{ module: '/src/components/finance/PaymentsView.tsx' }] });
    await expect(page.getByText(/Returned by the bank on/)).toBeVisible();
    if (process.env.LF_PIC) await page.screenshot({ path: `${process.env.LF_PIC}/ret-list-${width}.png` });
    await page.getByRole('button', { name: 'Returned by the bank: the payment of Quay club' }).click();
    const dialog = page.getByRole('dialog', { name: 'Returned by the bank' });
    await expect(dialog).toContainText('$120.00');
    await expect(dialog.getByLabel('Day the bank returned it')).toHaveAttribute('min', '2026-03-05');
    await dialog.getByLabel(/What the bank charged/).fill('15');
    await expect(dialog.getByLabel('Account for the bank’s charge')).toHaveValue('6990');
    if (process.env.LF_PIC) await page.screenshot({ path: `${process.env.LF_PIC}/ret-${width}.png` });
    await expect(dialog.getByRole('button', { name: 'Record the return' })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  });
}

test('the bank page asks about a line that looks like it (ReturnedLinesPanel)', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 850 });
  const bankLines = [{ id: 'l1', uid: 'journey-user', workspaceId, accountId: '1010', status: 'pending', date: '2026-03-12', description: 'RETURNED ITEM 1042', amountCents: -12_000 }];
  const { errors } = await mountJourney(page, { workspaceId, ledger: { payments, accounts, bankLines }, mounts: [{ module: '/src/areas/sales/ui/ReturnedLinesPanel.tsx' }] });
  const panel = page.getByRole('region', { name: 'Did the bank return a payment?' });
  await expect(panel).toContainText('Quay club');
  if (process.env.LF_PIC) await page.screenshot({ path: `${process.env.LF_PIC}/ret-panel.png` });
  await panel.getByRole('button', { name: /^Record it/ }).click();
  await expect(page.getByLabel('Day the bank returned it')).toHaveValue('2026-03-12');
  expect(errors).toEqual([]);
});
