import { test, expect, type Page, type Route } from '@playwright/test';
import { installSampleWorkspace } from './support/p42SampleWorkspace';
import { openTool } from './support/openTool';

/**
 * #1333 P4.2 — validation and failed saves on the invoice and estimate forms.
 *
 * Local app with the fictional sample workspace only; every API call is answered in the test.
 * No live site and no database are used.
 */

const customerName = 'Dana דנה';

type PostedJson = Record<string, unknown>;
function postedJson(route: Route): PostedJson {
  const parsed: unknown = route.request().postDataJSON();
  return parsed !== null && typeof parsed === 'object' ? parsed as PostedJson : {};
}

async function openValidationSample(page: Page) {
  const size = { width: 1280, height: 900 };
  await page.setViewportSize(size);
  await page.goto('/#dashboard', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#main-content').getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
}

async function addToStore(page: Page, key: 'invoices' | 'estimates', record: PostedJson) {
  await page.evaluate(async ({ key, record }) => {
    const { useLedgerStore } = await import('/src/stores/useLedgerStore.ts');
    const current = (useLedgerStore.getState() as unknown as Record<string, unknown>)[key] as PostedJson[] || [];
    useLedgerStore.setState({ [key]: [...current, record] } as never);
  }, { key, record });
}

test('P4.2 invoice: required field shows an inline error, valid save adds the invoice, refused save shows the reason and keeps the draft', async ({ page }) => {
  test.setTimeout(90_000);
  const sample = await installSampleWorkspace(page);

  let invoiceCalls = 0;
  let savedInvoice: PostedJson | null = null;
  await page.route('**/api/v1/workspaces/*/next-number', route => {
    const body = postedJson(route);
    return route.fulfill({ json: { number: body.type === 'invoice' ? 'INV-9001' : 'EST-9001' } });
  });
  await page.route('**/api/v1/commands/invoice.create', async route => {
    invoiceCalls += 1;
    if (invoiceCalls === 2) {
      return route.fulfill({
        status: 422,
        json: {
          status: 'error',
          message: 'Period Locked: 2026-06-15 is in a closed period (closed through 2026-06-30).',
          error: 'Period Locked: 2026-06-15 is in a closed period (closed through 2026-06-30).',
        },
      });
    }
    const body = postedJson(route);
    const input = (body.input || {}) as PostedJson;
    const invoice = (input.invoice || {}) as PostedJson;
    savedInvoice = invoice;
    const stored = {
      ...invoice,
      id: String(invoice.id || 'inv-p42-validation'),
      workspaceId: 'monthly-books',
      customerName,
      status: String(invoice.status || 'pending'),
      amountCents: Number(invoice.amountCents) || 0,
      currency: String(invoice.currency || 'USD'),
      createdAt: '2026-06-15T12:00:00Z',
    };
    sample.addRow('invoices', stored);
    await addToStore(page, 'invoices', stored);
    return route.fulfill({
      status: 200,
      json: {
        status: 'success', command: 'invoice.create', replayed: false,
        data: { collection: 'invoices', action: 'create', documentId: stored.id, documentNumber: stored.number, body: { status: 'success' }, transactions: [] },
      },
    });
  });

  await openValidationSample(page);
  const main = page.locator('#main-content');
  await openTool(page, 'Sales');
  await expect(main.getByRole('heading', { name: 'Sales', exact: true })).toBeVisible({ timeout: 20_000 });

  // A new invoice with no customer shows the error beside the customer field, not a vanished toast.
  await main.getByRole('button', { name: 'Add Invoice', exact: true }).click();
  const dialog = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'New invoice', exact: true }) });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Save & Close', exact: true }).click();
  const customer = dialog.locator('#inv-customer');
  const customerError = dialog.locator('#inv-customer-error');
  await expect(customer).toHaveAttribute('aria-invalid', 'true');
  await expect(customerError).toBeVisible();
  await expect(customerError).not.toBeEmpty();
  await expect(customer).toBeFocused();
  expect(await customer.getAttribute('aria-describedby')).toBe('inv-customer-error');
  expect(invoiceCalls).toBe(0);
  await expect(page.getByText('Please select a customer')).toHaveCount(0);

  // Correcting the field and saving succeeds; the invoice then appears in the list.
  await customer.fill(customerName);
  await dialog.locator('#inv-item-desc-0').fill('Fictional design retainer');
  await dialog.locator('#inv-item-rate-0').fill('150');
  await dialog.locator('#inv-item-acc-0').fill('Sales');
  await expect(customerError).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Save & Close', exact: true }).click();
  await expect.poll(() => invoiceCalls).toBe(1);
  await expect(dialog).toBeHidden();
  expect(savedInvoice).toMatchObject({ customerId: 'c', amountCents: 15000, status: 'pending' });
  await expect(main.getByRole('row').filter({ hasText: 'INV-9001' })).toBeVisible();

  // A server refusal (closed period) shows its reason and keeps every typed value in the form.
  await main.getByRole('button', { name: 'Add Invoice', exact: true }).click();
  const refusedDialog = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'New invoice', exact: true }) });
  await expect(refusedDialog).toBeVisible();
  await refusedDialog.locator('#inv-customer').fill(customerName);
  await refusedDialog.locator('#inv-item-desc-0').fill('Fictional quarterly review');
  await refusedDialog.locator('#inv-item-rate-0').fill('95');
  await refusedDialog.locator('#inv-item-acc-0').fill('Sales');
  await refusedDialog.getByRole('button', { name: 'Save & Close', exact: true }).click();
  await expect.poll(() => invoiceCalls).toBe(2);
  await expect(page.getByText('That date is in a closed period').first()).toBeVisible();
  await expect(refusedDialog).toBeVisible();
  await expect(refusedDialog.locator('#inv-customer')).toHaveValue(customerName);
  await expect(refusedDialog.locator('#inv-item-desc-0')).toHaveValue('Fictional quarterly review');
  await expect(refusedDialog.locator('#inv-item-rate-0')).toHaveValue('95');
  await expect(main.getByRole('row').filter({ hasText: 'INV-9001' })).toHaveCount(1);
});

test('P4.2 estimate: missing and invalid fields show inline errors, valid save adds the estimate, refused save shows the reason and keeps the draft', async ({ page }) => {
  test.setTimeout(90_000);
  const sample = await installSampleWorkspace(page);

  let estimateCalls = 0;
  let savedEstimate: PostedJson | null = null;
  await page.route('**/api/v1/workspaces/*/next-number', route => {
    const body = postedJson(route);
    return route.fulfill({ json: { number: body.type === 'estimate' ? 'EST-9001' : 'INV-9001' } });
  });
  await page.route('**/api/v1/commands/estimate.save', async route => {
    estimateCalls += 1;
    const body = postedJson(route);
    const input = (body.input || {}) as PostedJson;
    if (estimateCalls === 2) {
      return route.fulfill({
        status: 422,
        json: {
          status: 'error',
          message: 'Period Locked: 2026-06-15 is in a closed period (closed through 2026-06-30).',
          error: 'Period Locked: 2026-06-15 is in a closed period (closed through 2026-06-30).',
        },
      });
    }
    savedEstimate = input;
    const storedEstimate = {
      ...input,
      id: 'est-p42-validation',
      workspaceId: 'monthly-books',
      uid: 'journey-user',
      customerName,
      status: 'draft',
      createdAt: '2026-06-15T12:00:00Z',
    };
    sample.addRow('estimates', storedEstimate);
    await addToStore(page, 'estimates', storedEstimate);
    return route.fulfill({ status: 200, json: { status: 'success', command: 'estimate.save', replayed: false, data: { id: 'est-p42-validation' } } });
  });

  await openValidationSample(page);
  const main = page.locator('#main-content');
  await openTool(page, 'Sales');
  await expect(main.getByRole('heading', { name: 'Sales', exact: true })).toBeVisible({ timeout: 20_000 });
  await main.getByRole('button', { name: 'Estimates', exact: true }).click();
  await main.getByRole('button', { name: 'New Estimate', exact: true }).click();
  const form = main.locator('form').filter({ hasText: 'Create New Quote / Estimate' });
  await expect(form).toBeVisible();

  // Missing required customer: the error sits beside that field and no save is sent.
  await form.getByRole('button', { name: 'Save Estimate', exact: true }).click();
  const customer = form.locator('#estimate-customer');
  await expect(customer).toHaveAttribute('aria-invalid', 'true');
  await expect(form.locator('#estimate-customer-error')).toBeVisible();
  await expect(form.locator('#estimate-customer-error')).toHaveText('Please select a customer');
  await expect(customer).toBeFocused();
  expect(await customer.getAttribute('aria-describedby')).toBe('estimate-customer-error');
  expect(estimateCalls).toBe(0);

  // Invalid amount: its own error beside the amount field.
  await customer.selectOption({ label: customerName });
  const amount = form.locator('#estimate-amount');
  await amount.fill('0');
  await form.getByRole('button', { name: 'Save Estimate', exact: true }).click();
  await expect(amount).toHaveAttribute('aria-invalid', 'true');
  await expect(form.locator('#estimate-amount-error')).toBeVisible();
  await expect(form.locator('#estimate-amount-error')).toHaveText('Please enter a valid amount');
  await expect(amount).toBeFocused();
  expect(estimateCalls).toBe(0);

  // Corrected values save the estimate, and the list shows it.
  await amount.fill('250');
  await form.getByLabel('Description / Project Scope').fill('Fictional onboarding project');
  await form.getByRole('button', { name: 'Save Estimate', exact: true }).click();
  await expect.poll(() => estimateCalls).toBe(1);
  await expect(form).toBeHidden();
  expect(savedEstimate).toMatchObject({ customerId: 'c', amountCents: 25000, currency: 'USD', status: 'draft' });
  await expect(main.getByRole('row').filter({ hasText: 'EST-9001' })).toBeVisible();

  // A server refusal shows the reason in the form and keeps what was typed.
  await main.getByRole('button', { name: 'New Estimate', exact: true }).click();
  const refusedForm = main.locator('form').filter({ hasText: 'Create New Quote / Estimate' });
  await expect(refusedForm).toBeVisible();
  await refusedForm.locator('#estimate-customer').selectOption({ label: customerName });
  await refusedForm.locator('#estimate-amount').fill('310');
  await refusedForm.getByLabel('Description / Project Scope').fill('Fictional follow-up phase');
  await refusedForm.getByRole('button', { name: 'Save Estimate', exact: true }).click();
  await expect.poll(() => estimateCalls).toBe(2);
  await expect(refusedForm.locator('#estimate-save-error')).toBeVisible();
  await expect(refusedForm.locator('#estimate-save-error')).toContainText(/closed period/i);
  await expect(refusedForm).toBeVisible();
  await expect(refusedForm.locator('#estimate-customer')).toHaveValue('c');
  await expect(refusedForm.locator('#estimate-amount')).toHaveValue('310');
  await expect(refusedForm.getByLabel('Description / Project Scope')).toHaveValue('Fictional follow-up phase');
  await expect(main.getByRole('row').filter({ hasText: 'EST-9001' })).toHaveCount(1);
});
