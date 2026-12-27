import { test, expect, type Page, type Route } from '@playwright/test';
import { installSampleWorkspace } from './support/p42SampleWorkspace';
import { openTool } from './support/openTool';

const CHASE_CSV = [
  'Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #',
  'DEBIT,09/03/2026,ACME SUPPLIES,-420.00,ACH_DEBIT,1000.00,',
  'CREDIT,09/10/2026,CLIENT PAYMENT INV 1001,1180.00,ACH_CREDIT,2180.00,',
  'DEBIT,09/12/2026,OFFICE RENT,-1500.00,ACH_DEBIT,680.00,',
  '',
].join('\n');

const PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n');
const PNG_BYTES = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nWQAAAAASUVORK5CYII=', 'base64');

type JsonBody = Record<string, unknown>;
const jsonBody = (route: Route): JsonBody => {
  const data = route.request().postDataJSON() as unknown;
  return data && typeof data === 'object' ? data as JsonBody : {};
};

async function openSample(page: Page) {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/#dashboard', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#main-content').getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
}

async function pickVisibleFile(page: Page, trigger: ReturnType<Page['locator']>, file: { name: string; mimeType: string; buffer: Buffer }) {
  const pending = page.waitForEvent('filechooser');
  await trigger.click();
  const chooser = await pending;
  await chooser.setFiles(file);
}

test('P4.2 Banking: visible statement picker, shown error, row selection, failed import keeps review, retry succeeds', async ({ page }) => {
  test.setTimeout(90_000);
  await installSampleWorkspace(page);
  let bulkCalls = 0;
  await page.route('**/api/v1/transactions/bulk', async route => {
    bulkCalls += 1;
    if (bulkCalls === 1) return route.fulfill({ status: 500, json: { message: 'Fictional server fault' } });
    return route.fulfill({ json: { skippedDuplicates: 0, transactions: [] } });
  });
  await openSample(page);

  const main = page.locator('#main-content');
  await openTool(page, 'Bank Connections');
  await expect(main.getByRole('heading', { name: 'Bank Connections', exact: true })).toBeVisible({ timeout: 20_000 });
  await main.getByRole('button', { name: 'Import statement', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Import bank statement', exact: true })).toBeVisible();

  await dialog.getByLabel('US bank CSV layout').selectOption('chase-checking');
  const pickerLabel = dialog.getByText('Upload CSV / QIF / BAI2 / OFX / QFX / CAMT.053', { exact: true });

  // A visible picker click chooses a bad file; the question under the picker says why it was refused.
  await pickVisibleFile(page, pickerLabel, {
    name: 'unreadable.csv', mimeType: 'text/csv', buffer: Buffer.from('bad\u0000csv'),
  });
  await expect(dialog.getByRole('alert')).toContainText(/binary data, not text/i);
  await expect(dialog.getByRole('button', { name: 'Import 3 Entries' })).toHaveCount(0);

  // The same visible picker accepts a valid statement and shows its rows for review.
  await pickVisibleFile(page, pickerLabel, {
    name: 'chase-september.csv', mimeType: 'text/csv', buffer: Buffer.from(CHASE_CSV),
  });
  await expect(dialog.getByText('chase-september.csv', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Import 3 Entries', exact: true })).toBeVisible();

  // The chosen file can be removed before importing, and the same file can be chosen again.
  await dialog.getByRole('button', { name: 'Remove file', exact: true }).click();
  await expect(dialog.getByText('chase-september.csv', { exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Import 3 Entries', exact: true })).toHaveCount(0);
  await pickVisibleFile(page, pickerLabel, {
    name: 'chase-september.csv', mimeType: 'text/csv', buffer: Buffer.from(CHASE_CSV),
  });
  await expect(dialog.getByText('chase-september.csv', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Import 3 Entries', exact: true })).toBeVisible();
  const rowToggles = dialog.locator('button[aria-pressed]');
  await expect(rowToggles).toHaveCount(3);
  await expect(rowToggles.nth(0)).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog.getByText('3 Selected', { exact: true })).toBeVisible();

  // A selected row can be turned off; the count and import action follow the selection.
  await rowToggles.nth(1).click();
  await expect(rowToggles.nth(1)).toHaveAttribute('aria-pressed', 'false');
  await expect(dialog.getByText('2 Selected', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Import 2 Entries', exact: true })).toBeVisible();

  // A failed save keeps the dialog and the selection, and says nothing was imported.
  await dialog.getByRole('button', { name: 'Import 2 Entries', exact: true }).click();
  await expect.poll(() => bulkCalls).toBe(1);
  await expect(page.getByText(/Nothing was imported; your selection is kept/i)).toBeVisible();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('2 Selected', { exact: true })).toBeVisible();
  await expect(rowToggles.nth(1)).toHaveAttribute('aria-pressed', 'false');

  // Sending the same selection again succeeds and closes the importer.
  await dialog.getByRole('button', { name: 'Import 2 Entries', exact: true }).click();
  await expect.poll(() => bulkCalls).toBe(2);
  await expect(dialog).toBeHidden();
});

test('P4.2 Purchases: visible bill receipt picker, preview, refused file, required-field error, failed save retry with receipt kept', async ({ page }) => {
  test.setTimeout(90_000);
  await installSampleWorkspace(page);
  let billCalls = 0;
  let firstBillId = '';
  let savedAttachment: JsonBody | null = null;
  await page.route('**/api/v1/commands/bill.create', async route => {
    billCalls += 1;
    const body = jsonBody(route);
    const input = (body.input || {}) as JsonBody;
    const bill = (input.bill || {}) as JsonBody;
    if (billCalls === 1) {
      return route.fulfill({ status: 503, json: { message: 'Fictional server outage' } });
    }
    firstBillId = String(bill.id || '');
    return route.fulfill({ status: 200, json: { status: 'ok', command: 'bill.create', data: { id: bill.id } } });
  });
  await page.route('**/api/v1/commands/document.save', async route => {
    const body = jsonBody(route);
    savedAttachment = (body.input && typeof body.input === 'object' ? body.input : body) as JsonBody;
    return route.fulfill({ status: 200, json: { status: 'ok', command: 'document.save', data: { id: 'doc-bill-receipt' } } });
  });
  await openSample(page);

  const main = page.locator('#main-content');
  await openTool(page, 'Purchases');
  await expect(main.getByRole('heading', { name: 'Purchases', exact: true })).toBeVisible({ timeout: 20_000 });
  await main.getByRole('button', { name: 'Record Bill', exact: true }).click();
  const billDialog = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Record New Bill', exact: true }) });
  await expect(billDialog).toBeVisible();

  const dropzone = billDialog.getByTestId('bill-file-upload-dropzone');

  // An empty file is refused with a visible message and never staged.
  await pickVisibleFile(page, dropzone, { name: 'empty-receipt.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(0) });
  await expect(page.getByText(/empty-receipt\.pdf is empty/i)).toBeVisible();
  await expect(billDialog.getByRole('list', { name: 'Files to keep with the bill' })).toHaveCount(0);

  // The visible dropzone opens the picker; a real receipt file is staged, previewed, removed, then staged again.
  await pickVisibleFile(page, dropzone, { name: 'fictional-receipt.pdf', mimeType: 'application/pdf', buffer: PDF_BYTES });
  const stagedList = billDialog.getByRole('list', { name: 'Files to keep with the bill' });
  await expect(stagedList.getByText('fictional-receipt.pdf', { exact: true })).toBeVisible();
  await billDialog.getByRole('button', { name: 'Preview fictional-receipt.pdf', exact: true }).click();
  const preview = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'fictional-receipt.pdf', exact: true }) });
  await expect(preview.getByTitle('Preview of fictional-receipt.pdf')).toBeVisible();
  await preview.getByRole('button', { name: 'Close preview', exact: true }).click();
  await expect(preview).toBeHidden();
  await billDialog.getByRole('button', { name: "Don't attach fictional-receipt.pdf", exact: true }).click();
  await expect(stagedList).toHaveCount(0);
  await pickVisibleFile(page, dropzone, { name: 'fictional-receipt.pdf', mimeType: 'application/pdf', buffer: PDF_BYTES });
  await expect(stagedList.getByText('fictional-receipt.pdf', { exact: true })).toBeVisible();

  // Saving with no vendor shows the required-field refusal under the vendor field and keeps the form open.
  await billDialog.getByRole('button', { name: 'Save & Close', exact: true }).click();
  await expect(billDialog.locator('#bill-vendor')).toHaveAttribute('aria-invalid', 'true');
  await expect(billDialog.locator('#bill-vendor-error')).toBeVisible();
  await expect(billDialog.locator('#bill-vendor-error')).not.toBeEmpty();

  await billDialog.locator('#bill-vendor').selectOption({ label: 'North צפון' });
  const pickedVendor = await billDialog.locator('#bill-vendor').inputValue();
  await billDialog.locator('#bill-split-desc-0').fill('Fictional office supplies');
  await billDialog.locator('#bill-split-acc-0').selectOption({ label: 'Parts expense' });
  await billDialog.locator('#bill-split-amount-0').fill('12.50');

  // A server failure keeps the typed bill and the staged receipt, and shows Retry.
  await billDialog.getByRole('button', { name: 'Save & Close', exact: true }).click();
  await expect.poll(() => billCalls).toBe(1);
  await expect(billDialog.getByRole('status').filter({ hasText: "The save didn't go through." })).toBeVisible();
  await expect(billDialog.locator('#bill-vendor')).toHaveValue(pickedVendor);
  await expect(billDialog.locator('#bill-split-amount-0')).toHaveValue('12.50');
  await expect(stagedList.getByText('fictional-receipt.pdf', { exact: true })).toBeVisible();

  // Retry saves the same bill, attaches the picked receipt to it, and closes the dialog.
  await billDialog.getByRole('button', { name: 'Retry the save', exact: true }).click();
  await expect.poll(() => billCalls).toBe(2);
  await expect(billDialog).toBeHidden();
  await expect.poll(() => savedAttachment?.name).toBe('fictional-receipt.pdf');
  expect(savedAttachment?.linkedCollection).toBe('bills');
  expect(savedAttachment?.linkedId).toBe(firstBillId);
  expect(String(savedAttachment?.fileUrl || '')).toMatch(/^data:application\/pdf;base64,/);
});

test('P4.2 Inventory: keyboard inline edit with validation and failed save retry, then visible item-image picker refusal and save', async ({ page }) => {
  test.setTimeout(90_000);
  await installSampleWorkspace(page);
  let fieldCalls = 0;
  let imageSave: JsonBody | null = null;
  await page.route('**/api/v1/commands/inventoryitem.field', async route => {
    fieldCalls += 1;
    if (fieldCalls === 1) return route.fulfill({ status: 503, json: { message: 'Fictional save outage' } });
    return route.fulfill({ status: 200, json: { status: 'ok', command: 'inventoryitem.field', data: {} } });
  });
  await page.route('**/api/v1/commands/document.save', async route => {
    const body = jsonBody(route);
    imageSave = (body.input && typeof body.input === 'object' ? body.input : body) as JsonBody;
    return route.fulfill({ status: 200, json: { status: 'ok', command: 'document.save', data: { id: 'doc-item-image' } } });
  });
  await openSample(page);

  const main = page.locator('#main-content');
  await openTool(page, 'Inventory');
  await expect(main.getByRole('heading', { name: 'Inventory', exact: true })).toBeVisible({ timeout: 20_000 });

  // Keyboard: focus the inline name, Enter to edit, Enter with no name shows the field error.
  const nameEdit = main.locator('button[data-inline-edit]').filter({ hasText: 'Valve ברז' }).first();
  await nameEdit.focus();
  await page.keyboard.press('Enter');
  const nameInput = main.getByRole('textbox', { name: 'Name of Valve ברז', exact: true });
  await expect(nameInput).toBeVisible();
  await nameInput.fill('');
  await page.keyboard.press('Enter');
  await expect(main.getByRole('alert')).toContainText('An item needs a name');
  await expect(nameInput).toBeVisible();

  // A failed save reopens the box with the typed value and the reason; Enter again retries and saves.
  await nameInput.fill('Valve A');
  await page.keyboard.press('Enter');
  await expect.poll(() => fieldCalls).toBe(1);
  const retryInput = main.getByRole('textbox', { name: 'Name of Valve ברז', exact: true });
  await expect(retryInput).toHaveValue('Valve A');
  await expect(main.getByRole('alert')).toContainText('Fictional save outage');
  await page.keyboard.press('Enter');
  await expect.poll(() => fieldCalls).toBe(2);
  await expect(main.getByRole('textbox', { name: 'Name of Valve ברז', exact: true })).toHaveCount(0);
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();

  // Table action opens the item; the visible image picker refuses a non-image, then saves a real PNG.
  await main.getByRole('button', { name: 'Edit item Valve ברז', exact: true }).click();
  const itemDialog = page.getByRole('dialog');
  await expect(itemDialog.getByRole('heading', { name: 'Edit Inventory Item', exact: true })).toBeVisible();
  const imagePanel = itemDialog.locator('section[aria-label="Image of Valve ברז"]');
  await imagePanel.scrollIntoViewIfNeeded();
  await expect(imagePanel.getByText('Add item image', { exact: true })).toBeVisible();

  await pickVisibleFile(page, imagePanel.getByText('Add item image', { exact: true }), {
    name: 'not-an-image.txt', mimeType: 'text/plain', buffer: Buffer.from('not an image'),
  });
  await expect(imagePanel.getByRole('alert')).toContainText('not-an-image.txt must be a JPEG, PNG, or WebP image');

  await pickVisibleFile(page, imagePanel.getByText('Add item image', { exact: true }), {
    name: 'fictional-valve.png', mimeType: 'image/png', buffer: PNG_BYTES,
  });
  await expect(imagePanel.getByRole('img', { name: 'Valve ברז', exact: true })).toBeVisible();
  await expect(imagePanel.getByRole('alert')).toHaveCount(0);
  await expect.poll(() => imageSave?.name).toBe('fictional-valve.png');
  expect(imageSave?.linkedCollection).toBe('inventory');
  expect(imageSave?.linkedId).toBe('part');
  expect(String(imageSave?.fileUrl || '')).toMatch(/^data:image\/png;base64,/);
});

test('P4.2 Sales: selected tabs and the visible customer action link open and return to the customer list', async ({ page }) => {
  test.setTimeout(90_000);
  await installSampleWorkspace(page);
  await openSample(page);

  const main = page.locator('#main-content');
  await openTool(page, 'Sales');
  await expect(main.getByRole('heading', { name: 'Sales', exact: true })).toBeVisible({ timeout: 20_000 });
  const invoicesTab = main.getByRole('button', { name: 'Invoices', exact: true });
  const customersTab = main.getByRole('button', { name: 'Customers', exact: true });
  await expect(invoicesTab).toHaveAttribute('aria-pressed', 'true');
  await expect(customersTab).toHaveAttribute('aria-pressed', 'false');

  await customersTab.click();
  await expect(customersTab).toHaveAttribute('aria-pressed', 'true');
  await expect(invoicesTab).toHaveAttribute('aria-pressed', 'false');
  await expect(main.getByRole('columnheader', { name: 'Customer Profile', exact: true })).toBeVisible();

  // The visible underlined "View details" action opens the sampled customer record.
  const viewCustomer = main.getByRole('button', { name: 'View customer Dana דנה', exact: true });
  await expect(viewCustomer).toBeVisible();
  await viewCustomer.click();
  const back = main.getByRole('button', { name: 'Back to Customers', exact: true });
  await expect(back).toBeVisible({ timeout: 20_000 });
  await back.click();
  await expect(customersTab).toHaveAttribute('aria-pressed', 'true');
  await expect(viewCustomer).toBeVisible();
});

test.describe('P4.2 touch', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test('P4.2 touch: tapping a selected tab and a customer action link works on the phone-size sample screen', async ({ page }) => {
    test.setTimeout(90_000);
    await installSampleWorkspace(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/#dashboard', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#main-content').getByRole('heading').first()).toBeVisible({ timeout: 30_000 });

    const main = page.locator('#main-content');
    await openTool(page, 'Sales');
    await expect(main.getByRole('heading', { name: 'Sales', exact: true })).toBeVisible({ timeout: 20_000 });
    const customersTab = main.getByRole('button', { name: 'Customers', exact: true });
    await customersTab.tap();
    await expect(customersTab).toHaveAttribute('aria-pressed', 'true');

    const viewCustomer = main.getByRole('button', { name: 'View customer Dana דנה', exact: true });
    await expect(viewCustomer).toBeVisible();
    await viewCustomer.tap();
    const back = main.getByRole('button', { name: 'Back to Customers', exact: true });
    await expect(back).toBeVisible({ timeout: 20_000 });
    await back.tap();
    await expect(customersTab).toHaveAttribute('aria-pressed', 'true');
  });
});
