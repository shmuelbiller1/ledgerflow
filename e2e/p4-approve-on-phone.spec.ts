import { test, expect, type Locator, type Page } from '@playwright/test';
import { mountJourney } from './support/journeyFixture';

/**
 * P-4: approving a held bill on a phone. At 390 × 844 the approvals inbox (P-2) and the bill page
 * with Approve / Reject (P-1) fit without sideways scroll, in light and dark, and both decisions sit
 * where a thumb reaches: fully on screen as the bill opens (no hunting), at least 44 px tall, and
 * in the lower part of the screen. The Reject reason step keeps its two buttons in reach too.
 */

const PHONE = { width: 390, height: 844 };
// The thumb zone of a phone held in one hand: below the top quarter of the screen.
const THUMB_TOP = Math.round(PHONE.height * 0.25);

const workspaceId = 'p4-phone-approvals';
const vendor = { id: 'v-paper', uid: 'journey-user', workspaceId, name: 'Northwind Paper and Office Supplies Ltd' };
// 750000 minor units is over the default approval limit (DEFAULT_BILL_LIMIT_CENTS, 500000), so the bill is held.
const heldBill = {
  id: 'bill-held', uid: 'journey-user', workspaceId, number: 'B-24', vendorId: vendor.id, vendorName: vendor.name,
  date: '2026-11-02', dueDate: '2026-12-02', amountCents: 750000, currency: 'USD', status: 'pending',
  splits: [{ amountCents: 750000, accountId: 'exp-1', description: 'Paper for the autumn catalogue' }],
  metadata: { approvalHeld: true, approval: { state: 'awaiting', thresholdCents: 500000, requestedBy: 'u-sam', requestedAt: '2026-11-02T09:30:00Z' } },
};
const accounts = [{ id: 'exp-1', uid: 'journey-user', workspaceId, code: '5000', name: 'Office expense', type: 'expense', category: 'Expenses' }];

async function noSidewaysScroll(page: Page) {
  const sizes = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth, document: document.documentElement.scrollWidth, body: document.body.scrollWidth }));
  expect(sizes.document, 'the page scrolls sideways').toBeLessThanOrEqual(sizes.viewport);
  expect(sizes.body, 'the page scrolls sideways').toBeLessThanOrEqual(sizes.viewport);
}

/** A decision a thumb reaches: on screen without scrolling, 44 px or more, and below the top quarter. */
async function inThumbReach(button: Locator, what: string) {
  await expect(button, what).toBeVisible();
  const box = await button.boundingBox();
  expect(box, what).not.toBeNull();
  expect(box!.height, `${what}: at least 44 px tall`).toBeGreaterThanOrEqual(44);
  expect(box!.width, `${what}: at least 44 px wide`).toBeGreaterThanOrEqual(44);
  expect(box!.x, `${what}: inside the screen`).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width, `${what}: inside the screen`).toBeLessThanOrEqual(PHONE.width);
  expect(box!.y + box!.height, `${what}: on screen without scrolling`).toBeLessThanOrEqual(PHONE.height);
  expect(box!.y, `${what}: in thumb reach, below the top quarter`).toBeGreaterThanOrEqual(THUMB_TOP);
  // nothing (a toast, the cookie notice, a sticky bar) covers its middle
  const covered = await button.evaluate(el => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !(hit && (hit === el || el.contains(hit)));
  });
  expect(covered, `${what}: not covered`).toBe(false);
}

for (const theme of ['light', 'dark'] as const) {
  test(`P-4: the approvals inbox and Approve / Reject fit a 390 px phone in ${theme}`, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('ledgerflow-cookie-consent', 'essential'));
    await page.setViewportSize(PHONE);
    const { errors } = await mountJourney(page, {
      workspaceId, ledger: { bills: [heldBill], vendors: [vendor], accounts },
      mounts: [{ module: '/src/components/purchases/Purchases.tsx' }],
    });
    if (theme === 'dark') await page.evaluate(() => document.documentElement.classList.replace('light', 'dark'));

    // P-2 on a phone: the inbox fits and its row is a full-size target
    const inbox = page.getByTestId('bill-approvals-inbox');
    await expect(inbox).toBeVisible();
    const row = inbox.getByRole('button', { name: /Open bill B-24/ });
    await row.scrollIntoViewIfNeeded();
    const rowBox = await row.boundingBox();
    expect(rowBox!.height, 'the inbox row is at least 44 px tall').toBeGreaterThanOrEqual(44);
    expect(rowBox!.x).toBeGreaterThanOrEqual(0);
    expect(rowBox!.x + rowBox!.width).toBeLessThanOrEqual(PHONE.width);
    await noSidewaysScroll(page);

    // P-1 on a phone: opening the row shows both decisions in thumb reach
    await row.click();
    const decision = page.getByTestId('bill-approval-decision');
    await expect(decision).toBeVisible();
    await page.evaluate(() => new Promise(requestAnimationFrame));
    await inThumbReach(decision.getByRole('button', { name: 'Approve', exact: true }), 'Approve');
    await inThumbReach(decision.getByRole('button', { name: /^Reject/ }), 'Reject');
    await noSidewaysScroll(page);

    // the reason step keeps its two buttons in reach, with the keyboard-free layout of a phone
    await decision.getByRole('button', { name: /^Reject/ }).click();
    await expect(decision.getByRole('textbox')).toBeVisible();
    await inThumbReach(decision.getByRole('button', { name: 'Reject with this reason' }), 'Reject with this reason');
    await inThumbReach(decision.getByRole('button', { name: 'Cancel' }), 'Cancel');
    await noSidewaysScroll(page);
    expect(errors).toEqual([]);
  });
}
