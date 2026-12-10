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

  const assertHeaderDoesNotOverlap = async () => {
    const titleBox = await inbox.getByRole('heading', { name: 'Receipt follow-up' }).boundingBox();
    const actionsBox = await inbox.getByRole('button', { name: 'Export visible receipts as CSV' }).locator('..').boundingBox();
    expect(titleBox).not.toBeNull();
    expect(actionsBox).not.toBeNull();
    if (!titleBox || !actionsBox) throw new Error('Receipt inbox header geometry is unavailable');
    const overlaps = titleBox.x < actionsBox.x + actionsBox.width && titleBox.x + titleBox.width > actionsBox.x
      && titleBox.y < actionsBox.y + actionsBox.height && titleBox.y + titleBox.height > actionsBox.y;
    expect(overlaps).toBe(false);
  };
  await assertHeaderDoesNotOverlap();
  await page.setViewportSize({ width: 768, height: 1024 });
  await assertHeaderDoesNotOverlap();

  const openReceipt = inbox.getByRole('button', { name: 'Open receipt' });
  await openReceipt.click();
  const previewDialog = page.getByRole('dialog', { name: 'paper-receipt.pdf' });
  await expect(previewDialog).toBeVisible();
  const preview = page.getByTitle('Preview paper-receipt.pdf');
  await expect(preview).toBeVisible();

  // A real browser focus from the embedded PDF must return to the dialog, where both Tab directions
  // remain trapped and Escape closes the preview before restoring focus to its source-row control.
  await preview.click();
  const closePreview = previewDialog.getByRole('button', { name: 'Close receipt preview' });
  const downloadReceipt = previewDialog.getByRole('link', { name: 'Download receipt' });
  await expect(closePreview).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(downloadReceipt).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(closePreview).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(previewDialog).toHaveCount(0);
  await expect(openReceipt).toBeFocused();
  expect(errors).toEqual([]);
});
