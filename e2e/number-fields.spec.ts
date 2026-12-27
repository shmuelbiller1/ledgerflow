import { expect, test } from '@playwright/test';
import { mountJourney } from './support/journeyFixture';

/** P2-23, in a real browser: the wheel does not count a typed amount down, and a pasted one arrives as it was meant. */
test('a typed amount survives the mouse wheel; a pasted one is read, not mangled', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const { errors } = await mountJourney(page, {
    workspaceId: 'ws-number', ledger: { accounts: [
      { id: 'bank', workspaceId: 'ws-number', code: '1000', name: 'Bank', type: 'asset', category: 'Cash' },
      { id: 'till', workspaceId: 'ws-number', code: '1010', name: 'Till', type: 'asset', category: 'Cash' },
    ] },
    mounts: [{ module: '/src/components/banking/TransferModal.tsx', props: { isOpen: true } }],
  });
  await page.evaluate(async () => { (await import('/src/lib/numberFields.ts' as string)).guardNumberFields(); (await import('/src/areas/platform/ui/typingKeys.ts' as string)).installTypingKeys(); });
  const amount = page.getByLabel('Amount', { exact: true });
  await amount.fill('100');
  await amount.hover();
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(150); // the browser counts after the event; there is nothing to wait for when it does not
  await expect(amount).toHaveValue('100');
  for (const [text, value] of [['1.250,00', '1250.00'], ['$1,250.00', '1250.00'], ['12/31/2026', '1250.00']]) {
    await page.evaluate(copied => navigator.clipboard.writeText(copied), text);
    await amount.focus();
    await amount.selectText();
    await page.keyboard.press('Control+V');
    await expect(amount).toHaveValue(value);
  }
  // P-1: a sum typed over the old amount, worked out by Enter before the form hears of it, and by leaving the box
  await amount.focus();
  await amount.selectText();
  await page.keyboard.type('1200/7');
  await expect(amount).toHaveValue('1200/7');
  await page.keyboard.press('Enter');
  await expect(amount).toHaveValue('171.43');
  await expect(amount).toHaveAttribute('type', 'number');
  await amount.selectText();
  await page.keyboard.type('19.90+5.05');
  await page.keyboard.press('Tab');
  await expect(amount).toHaveValue('24.95');
  await amount.selectText();
  await page.keyboard.type('-3');
  await expect(amount).toHaveValue('-3'); // over a selected amount a minus starts a new amount
  expect(errors).toEqual([]);
});

/** EASE P-5, P-6: a date by one key, a date still typed with its dashes, and Ctrl+Enter pressing the dialog's own button. */
test('date keys and Ctrl+Enter in a real browser', async ({ page }) => {
  const { errors } = await mountJourney(page, {
    workspaceId: 'ws-keys', ledger: { accounts: [
      { id: 'bank', workspaceId: 'ws-keys', code: '1000', name: 'Bank', type: 'asset', category: 'Cash' },
      { id: 'till', workspaceId: 'ws-keys', code: '1010', name: 'Till', type: 'asset', category: 'Cash' },
    ] },
    mounts: [{ module: '/src/components/banking/TransferModal.tsx', props: { isOpen: true } }],
  });
  await page.evaluate(async () => { (await import('/src/areas/platform/ui/typingKeys.ts' as string)).installTypingKeys(); });
  const day = page.locator('input[type=date]').first();
  await day.fill('2026-03-01');
  await day.press('-');
  await expect(day).toHaveValue('2026-02-28');
  await day.press('+');
  await expect(day).toHaveValue('2026-03-01');
  await day.press('h');
  await expect(day).toHaveValue('2026-03-31');
  await day.focus();
  await page.keyboard.type('04-15-2026');
  await expect(day).toHaveValue('2026-04-15');
  const dialog = page.getByRole('dialog');
  await page.evaluate(() => document.addEventListener('click', event => {
    const button = (event.target as Element).closest('button');
    if (button) document.title = `pressed ${button.textContent?.trim()}`;
  }, true));
  for (const side of ['from', 'to']) await dialog.locator('select').nth(side === 'from' ? 0 : 1).selectOption({ index: side === 'from' ? 1 : 2 });
  await dialog.getByLabel('Amount', { exact: true }).fill('25');
  await page.keyboard.press('Control+Enter');
  await expect(page).toHaveTitle(/^pressed .*Transfer/);
  expect(errors).toEqual([]);
});
