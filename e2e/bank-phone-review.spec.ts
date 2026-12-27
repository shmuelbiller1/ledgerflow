import { test, expect, type Page } from '@playwright/test';
import { mountJourney } from './support/journeyFixture';

const workspaceId = 'phone-bank';
const bank = { id: 'bank', uid: 'journey-user', workspaceId, code: '1000', name: 'Operating Bank', type: 'asset', subtype: 'bank', category: 'Cash' };
const expense = { id: 'expense', uid: 'journey-user', workspaceId, code: '5000', name: 'Office expense', type: 'expense', category: 'Expenses' };
const line = { id: 'line', uid: 'journey-user', workspaceId, accountId: bank.id, status: 'pending', date: '2026-09-03', description: 'ACME SUPPLIES', amountCents: -42000, currency: 'USD' };
const transaction = { id: 'tx', uid: 'journey-user', workspaceId, date: '2026-09-03', description: 'ACME SUPPLIES', totalAmountCents: 42000, currency: 'USD', status: 'posted', lines: [
  { accountId: bank.id, amountCents: -42000 }, { accountId: expense.id, amountCents: 42000 },
] };

async function noSidewaysScroll(page: Page) {
  const sizes = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth, document: document.documentElement.scrollWidth, body: document.body.scrollWidth }));
  expect(sizes.document).toBeLessThanOrEqual(sizes.viewport);
  expect(sizes.body).toBeLessThanOrEqual(sizes.viewport);
}

for (const theme of ['light', 'dark']) test(`B-7: reconciliation fits 390px and the match action is reachable in ${theme}`, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { errors } = await mountJourney(page, { workspaceId, ledger: { accounts: [bank, expense], bankLines: [line], transactions: [transaction] }, mounts: [{ module: '/src/components/ledger/Reconciliation.tsx' }] });
  if (theme === 'dark') await page.evaluate(() => document.documentElement.classList.replace('light', 'dark'));
  await page.locator('[data-bank-line-id="line"]').getByRole('button', { name: /ACME SUPPLIES/ }).first().click();
  await page.getByRole('button', { name: /Sep 03.*Operating Bank.*ACME SUPPLIES/ }).click();
  const confirm = page.getByRole('button', { name: 'Confirm match' });
  await expect(confirm).toBeVisible();
  await confirm.scrollIntoViewIfNeeded();
  const rect = await confirm.boundingBox();
  expect(rect).not.toBeNull();
  expect(rect!.width).toBeGreaterThanOrEqual(44);
  expect(rect!.height).toBeGreaterThanOrEqual(44);
  expect(rect!.x).toBeGreaterThanOrEqual(0);
  expect(rect!.x + rect!.width).toBeLessThanOrEqual(390);
  expect(rect!.y).toBeGreaterThanOrEqual(0);
  expect(rect!.y + rect!.height).toBeLessThanOrEqual(844);
  await confirm.click({ trial: true });
  await noSidewaysScroll(page);
  expect(errors).toEqual([]);
});

for (const theme of ['light', 'dark']) test(`B-7: the populated To review inbox fits at 390px in ${theme}`, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const draft = { ...transaction, id: 'draft', status: 'draft', payee: 'ACME SUPPLIES' };
  const { errors } = await mountJourney(page, { workspaceId, ledger: { accounts: [bank, expense], transactions: [draft] }, mounts: [{ module: '/src/components/ledger/InboxView.tsx' }] });
  if (theme === 'dark') await page.evaluate(() => document.documentElement.classList.replace('light', 'dark'));
  const row = page.locator('[data-review-row]');
  await expect(row).toBeVisible();
  const accept = page.getByRole('button', { name: /Accept ACME SUPPLIES:/ });
  await accept.scrollIntoViewIfNeeded();
  const acceptBox = await accept.boundingBox();
  expect(acceptBox!.x).toBeGreaterThanOrEqual(0);
  expect(acceptBox!.x + acceptBox!.width).toBeLessThanOrEqual(390);
  expect(acceptBox!.width).toBeGreaterThanOrEqual(44);
  expect(acceptBox!.height).toBeGreaterThanOrEqual(44);
  await accept.click({ trial: true });
  const account = page.getByLabel('Account for ACME SUPPLIES');
  await expect(account).toBeVisible();
  const bounds = await account.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
  await noSidewaysScroll(page);
  expect(errors).toEqual([]);
});

test('EASE P-21: a finger swipes a guess aside: its account the one way, accepted the other', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const draft = { ...transaction, id: 'draft', status: 'draft', payee: 'ACME SUPPLIES' };
  const { errors } = await mountJourney(page, { workspaceId, ledger: { accounts: [bank, expense], transactions: [draft] }, mounts: [{ module: '/src/components/ledger/InboxView.tsx' }] });
  const row = page.locator('[data-review-row]');
  await expect(page.getByText('Swipe a row to the right to accept it, to the left to change its account.')).toBeVisible();
  await row.scrollIntoViewIfNeeded();
  const phone = await context.newCDPSession(page);
  const swipe = async (from: number, to: number) => {
    const box = (await row.boundingBox())!;
    const y = box.y + 20;
    await phone.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from, y }] });
    for (let step = 1; step <= 8; step++) await phone.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from + ((to - from) * step) / 8, y }] });
    return () => phone.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const letGo = await swipe(300, 150);
  await expect(page.getByText('Change the account', { exact: true })).toBeVisible();
  await noSidewaysScroll(page);
  await letGo();
  await expect(page.getByLabel('Account for ACME SUPPLIES')).toBeFocused();
  const saved = page.waitForRequest(request => request.method() === 'POST' && request.url().includes('/api/v1/transactions/batch'));
  await (await swipe(80, 230))();
  await saved;
  expect(errors).toEqual([]);
  await context.close();
});
