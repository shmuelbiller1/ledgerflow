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
  await page.evaluate(async () => { (await import('/src/lib/numberFields.ts' as string)).guardNumberFields(); });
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
  expect(errors).toEqual([]);
});
