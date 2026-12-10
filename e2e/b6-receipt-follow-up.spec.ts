import { test, expect } from '@playwright/test';
import { openFixture, seedAndRender, stubApi, type MountOptions } from './helpers/browserMount';

test('B-6: phone-sized receipt follow-up lists an old unmatched receipt and opens its file', async ({ page }) => {
  // The isolated Vite fixture compiles the full inbox and its guarded document-reader dependencies on first use.
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const fixture = 'fixture-b6-receipt-follow-up';
  const options: MountOptions = {
    title: 'B-6 Receipt follow-up',
    screen: '/src/components/purchases/ReceiptFollowUpInbox.tsx',
    screenExport: 'ReceiptFollowUpInbox',
    workspace: { id: 'b6-browser', name: 'Browser books', currency: 'USD' },
    collections: {},
    loaded: {},
    api: ({ url }) => url.endsWith('/receipt-follow-up') ? ({
      status: 'success',
      data: {
        rows: [{
          attachmentId: 'b6-browser-receipt', billId: 'b6-browser-bill', billNumber: 'V-2026-18', vendorName: 'North Paper',
          receiptName: 'paper-receipt.pdf', receivedAt: '2026-11-01T09:00:00.000Z', ageDays: 38,
          amountCents: 100_000, currency: 'USD', bankStatus: 'unmatched',
        }],
        complete: { receipts: true, bills: true, allocations: true, payments: true, bankLines: true },
        truncated: false, rowLimitReached: false, cutoffAt: '2026-11-25T09:00:00.000Z', asOf: '2026-12-09T09:00:00.000Z',
      },
    }) : {},
  };
  const errors = await openFixture(page, fixture, options.title);
  await stubApi(page, options);
  await seedAndRender(page, options, { uid: 'b6-browser-owner', email: 'owner@example.test', displayName: 'Owner' });
  await page.route('**/rest/v1/documents**', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    json: {
      id: 'b6-browser-receipt',
      updated_at: '2026-11-01T09:00:00.000Z',
      data: {
        workspaceId: 'b6-browser', linkedCollection: 'bills', linkedId: 'b6-browser-bill', uid: 'b6-browser-owner',
        name: 'paper-receipt.pdf', fileUrl: 'data:application/pdf;base64,JVBERi0=', mimeType: 'application/pdf',
        createdAt: '2026-11-01T09:00:00.000Z',
      },
    },
  }));

  await page.getByRole('button', { name: 'Receipts to match' }).click();
  const inbox = page.getByRole('dialog', { name: 'Receipt follow-up' });
  await expect(inbox.getByText('paper-receipt.pdf')).toBeVisible();
  await expect(inbox.getByText('No bank line matched')).toBeVisible();
  await expect(inbox.getByText('North Paper')).toBeVisible();
  const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(pageWidth).toBeLessThanOrEqual(390);

  await inbox.getByRole('button', { name: 'Open receipt' }).click();
  await expect(page.getByRole('dialog', { name: 'paper-receipt.pdf' })).toBeVisible();
  await expect(page.getByTitle('Preview paper-receipt.pdf')).toBeVisible();
  expect(errors).toEqual([]);
});
