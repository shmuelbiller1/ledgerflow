import { test, expect, type Locator, type Page } from '@playwright/test';
import { installSampleWorkspace } from './support/p42SampleWorkspace';
import { openTool } from './support/openTool';

const PNG_BYTES = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nWQAAAAASUVORK5CYII=', 'base64');
const PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n');

async function openSample(page: Page) {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/#dashboard', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#main-content').getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
}

async function pickVisibleFile(page: Page, trigger: Locator, file: { name: string; mimeType: string; buffer: Buffer }) {
  const pending = page.waitForEvent('filechooser');
  await trigger.click();
  const chooser = await pending;
  await chooser.setFiles(file);
}

async function mockDocumentSave(page: Page) {
  let count = 0;
  await page.route('**/api/v1/commands/document.save', async route => {
    count += 1;
    return route.fulfill({ status: 200, json: { status: 'ok', command: 'document.save', data: { id: `doc-upload-${count}` } } });
  });
}

test('P4.2 Snap a receipt: visible picker refuses a wrong type and a large photo, then shows the file name, removes it and chooses the same file again', async ({ page }) => {
  test.setTimeout(90_000);
  await installSampleWorkspace(page);
  await openSample(page);

  const quickCreate = page.locator('button[aria-haspopup="dialog"]').and(page.getByRole('button', { name: 'New', exact: true }));
  await quickCreate.first().click();
  await page.locator('[role="dialog"]').last().getByRole('button', { name: 'Snap a receipt', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Snap a receipt' });
  await expect(dialog).toBeVisible();

  const picked = 'Take or choose a photo';
  await pickVisibleFile(page, dialog.getByText(picked, { exact: true }), { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not a photo') });
  await expect(dialog.getByRole('alert')).toHaveText('Choose a photo of the receipt.');

  await pickVisibleFile(page, dialog.getByText(picked, { exact: true }), { name: 'big-receipt.png', mimeType: 'image/png', buffer: Buffer.alloc(700_001, 1) });
  await expect(dialog.getByRole('alert')).toContainText('larger than 700 KB');

  await pickVisibleFile(page, dialog.getByText(picked, { exact: true }), { name: 'fictional-receipt.png', mimeType: 'image/png', buffer: PNG_BYTES });
  await expect(dialog.getByRole('img', { name: 'Snapped receipt' })).toBeVisible();
  await expect(dialog.getByText('fictional-receipt.png', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Remove photo', exact: true }).click();
  await expect(dialog.getByRole('img', { name: 'Snapped receipt' })).toHaveCount(0);
  await expect(dialog.getByText('fictional-receipt.png', { exact: true })).toHaveCount(0);

  await pickVisibleFile(page, dialog.getByText(picked, { exact: true }), { name: 'fictional-receipt.png', mimeType: 'image/png', buffer: PNG_BYTES });
  await expect(dialog.getByText('fictional-receipt.png', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('img', { name: 'Snapped receipt' })).toBeVisible();
});

test('P4.2 Customer files: visible picker and drop attach a PDF, a large file says why, and a removed file can be chosen again', async ({ page }) => {
  test.setTimeout(90_000);
  await installSampleWorkspace(page);
  await mockDocumentSave(page);
  await openSample(page);

  const main = page.locator('#main-content');
  await openTool(page, 'Sales');
  await expect(main.getByRole('heading', { name: 'Sales', exact: true })).toBeVisible({ timeout: 20_000 });
  await main.getByRole('button', { name: 'Customers', exact: true }).click();
  await main.getByRole('button', { name: 'View customer Dana דנה', exact: true }).click();
  await expect(main.getByRole('button', { name: 'Back to Customers', exact: true })).toBeVisible({ timeout: 20_000 });

  const files = main.locator('section[aria-label="Files of Dana דנה"]');
  await pickVisibleFile(page, files.getByText('Choose files', { exact: true }), {
    name: 'huge.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(700_001, 1),
  });
  await expect(page.getByText(/huge\.pdf is .*the most is 700 KB/i)).toBeVisible();
  await expect(files.getByRole('list')).toHaveCount(0);

  const dataTransfer = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['%PDF-1.4 dropped receipt'], 'dropped-receipt.pdf', { type: 'application/pdf' }));
    return transfer;
  });
  await files.getByTestId('attachment-dropzone').dispatchEvent('drop', { dataTransfer });
  await expect(files.getByText('dropped-receipt.pdf', { exact: true })).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await files.getByRole('button', { name: 'Remove dropped-receipt.pdf', exact: true }).click();
  await expect(files.getByText('dropped-receipt.pdf', { exact: true })).toHaveCount(0);

  await pickVisibleFile(page, files.getByText('Choose files', { exact: true }), {
    name: 'fictional-contract.pdf', mimeType: 'application/pdf', buffer: PDF_BYTES,
  });
  await expect(files.getByText('fictional-contract.pdf', { exact: true })).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await files.getByRole('button', { name: 'Remove fictional-contract.pdf', exact: true }).click();
  await expect(files.getByText('fictional-contract.pdf', { exact: true })).toHaveCount(0);
  await pickVisibleFile(page, files.getByText('Choose files', { exact: true }), {
    name: 'fictional-contract.pdf', mimeType: 'application/pdf', buffer: PDF_BYTES,
  });
  await expect(files.getByText('fictional-contract.pdf', { exact: true })).toBeVisible();
});

test('P4.2 Supplier files: the vendor page opens and its visible picker attaches, shows and removes a supplier document', async ({ page }) => {
  test.setTimeout(90_000);
  await installSampleWorkspace(page);
  await mockDocumentSave(page);
  await openSample(page);

  const main = page.locator('#main-content');
  await openTool(page, 'Purchases');
  await expect(main.getByRole('heading', { name: 'Purchases', exact: true })).toBeVisible({ timeout: 20_000 });
  await main.getByRole('button', { name: /Vendors/ }).first().click();
  await main.getByRole('button', { name: 'View vendor North צפון', exact: true }).click();
  await expect(main.getByRole('button', { name: 'Back to Vendors', exact: true })).toBeVisible({ timeout: 20_000 });

  const files = main.locator('section[aria-label="Files of North צפון"]');
  await pickVisibleFile(page, files.getByText('Choose files', { exact: true }), {
    name: 'supplier-invoice.pdf', mimeType: 'application/pdf', buffer: PDF_BYTES,
  });
  await expect(files.getByText('supplier-invoice.pdf', { exact: true })).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await files.getByRole('button', { name: 'Remove supplier-invoice.pdf', exact: true }).click();
  await expect(files.getByText('supplier-invoice.pdf', { exact: true })).toHaveCount(0);
  await pickVisibleFile(page, files.getByText('Choose files', { exact: true }), {
    name: 'supplier-invoice.pdf', mimeType: 'application/pdf', buffer: PDF_BYTES,
  });
  await expect(files.getByText('supplier-invoice.pdf', { exact: true })).toBeVisible();
});
