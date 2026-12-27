import { test, expect, type Locator, type Page } from '@playwright/test';
import { mountJourney, type JourneyApiHandler } from './support/journeyFixture';

/**
 * #1333 P4.2 (OPEN-461) payroll and inventory: real clicks, keyboard, touch, validation, failed
 * saves, safe retries, selected controls and table actions, with the real file chooser for both
 * visible pickers. Local fictional fixtures only; no live service or database.
 */
const WS = 'p42-payroll-inventory';
const PAYROLL_CSV = [
  'Pay Date,Employee,Employee ID,Department,Gross Earnings,Employee Taxes,Employee Deductions,Net Pay,Employer Taxes,Employer Contributions',
  '05/15/2026,Ana Ruiz,E1,Repairs,"4,000.00",800.00,200.00,"3,000.00",306.00,120.00',
].join('\n');
const PAYROLL_ACCOUNTS = [
  { id: 'bank', uid: 'journey-user', workspaceId: WS, code: '1000', name: 'Checking', type: 'asset', category: 'Cash' },
  { id: 'clear', uid: 'journey-user', workspaceId: WS, code: '2100', name: 'Payroll clearing', type: 'liability' },
  { id: 'wh', uid: 'journey-user', workspaceId: WS, code: '2110', name: 'Withholdings payable', type: 'liability' },
  { id: 'ded', uid: 'journey-user', workspaceId: WS, code: '2120', name: 'Deductions payable', type: 'liability' },
  { id: 'ertaxdue', uid: 'journey-user', workspaceId: WS, code: '2130', name: 'Payroll taxes payable', type: 'liability' },
  { id: 'erbendue', uid: 'journey-user', workspaceId: WS, code: '2140', name: 'Benefits payable', type: 'liability' },
  { id: 'wages', uid: 'journey-user', workspaceId: WS, code: '6000', name: 'Wages', type: 'expense' },
  { id: 'ertax', uid: 'journey-user', workspaceId: WS, code: '6010', name: 'Payroll taxes', type: 'expense' },
  { id: 'erben', uid: 'journey-user', workspaceId: WS, code: '6020', name: 'Employee benefits', type: 'expense' },
];
const employeeNoa = {
  id: 'emp-noa', uid: 'journey-user', workspaceId: WS, name: 'Noa נועה', role: 'Technician', state: 'CA',
  workerType: 'employee', salaryCents: 6000000, payFrequency: 'Monthly', status: 'Active', filingStatus: 'Single',
};
const runFebruary = {
  id: 'run-feb', uid: 'journey-user', workspaceId: WS, date: '2026-02-20', status: 'processed',
  totalAmountCents: 505000, employeeCount: 1, transactionId: 'tx-run-feb',
  employees: [{ employeeId: employeeNoa.id, name: employeeNoa.name, grossCents: 500000, netCents: 435000, withheldCents: 65000 }],
};
const inventoryItem = {
  id: 'inv-valve', uid: 'journey-user', workspaceId: WS, name: 'Valve ברז', sku: 'V-1', itemType: 'stock',
  quantityAtHand: 8, unitCostCents: 4300, unitPriceCents: 9000, reorderPoint: 2, category: 'Parts',
};
const otherItem = { ...inventoryItem, id: 'inv-washer', name: 'Spare washer', sku: 'W-2', category: 'Tools' };
const restRow = (item: Record<string, unknown>) => ({ id: item.id, workspace_id: WS, updated_at: '2026-02-28T12:00:00Z', data: item });
const PNG_BYTES = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nWQAAAAASUVORK5CYII=', 'base64');
const appMessages = { module: '/src/components/AppMessages.tsx', exportName: 'AppMessages' };
const payrollModule = '/src/components/hr/PayrollView.tsx';
const inventoryModule = '/src/components/inventory/Inventory.tsx';

async function renderWalk(page: Page, modules: string[]) {
  await page.evaluate(async ({ modules }) => {
    const render = (window as unknown as { __journeyRender: (list: unknown[]) => Promise<void> }).__journeyRender;
    await render([{ module: '/src/components/AppMessages.tsx', exportName: 'AppMessages' }, ...modules.map(module => ({ module }))]);
  }, { modules });
}

async function pickVisibleFile(page: Page, trigger: Locator, file: { name: string; mimeType: string; buffer: Buffer }) {
  await expect(trigger).toBeVisible();
  const pending = page.waitForEvent('filechooser');
  await trigger.click();
  const chooser = await pending;
  await chooser.setFiles(file);
}

async function attachShot(page: Page, path: string, fullPage = true) {
  await test.info().attach(path, { body: await page.screenshot({ fullPage }), contentType: 'image/png' });
}

test('P4.2 Payroll: the Payroll screen opens the visible provider picker, shows a refused import, then records the retry', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  const imports: Array<Record<string, unknown>> = [];
  const api: JourneyApiHandler = call => {
    if (call.url.endsWith('/pay-runs/imports')) {
      imports.push((call.body || {}) as Record<string, unknown>);
      if (imports.length === 1) {
        return { status: 409, json: { status: 'error', message: 'The payroll of 2026-05-15 from this file is already in the books. Nothing from this file was posted.', problems: [] } };
      }
      return { status: 200, json: { status: 'success', entries: [{ transactionId: 'payroll-import-1', payDate: '2026-05-15' }] } };
    }
    return null;
  };
  const handle = await mountJourney(page, { workspaceId: WS, role: 'owner', ledger: { accounts: PAYROLL_ACCOUNTS }, mounts: [{ module: payrollModule }, appMessages], api });

  await page.getByRole('heading', { name: 'Payroll', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Import from payroll provider', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Import payroll from a provider' });
  await expect(dialog).toBeVisible();
  await pickVisibleFile(page, dialog.getByLabel('CSV file', { exact: true }), { name: 'gusto-may.csv', mimeType: 'text/csv', buffer: Buffer.from(PAYROLL_CSV) });
  await expect(dialog.getByText('Choose the account for "Wages expense".')).toBeVisible();
  for (const [label, value] of [
    ['Wages expense', 'wages'], ['Employer tax expense', 'ertax'], ['Employer benefits expense', 'erben'],
    ['Withholdings owed', 'wh'], ['Employee deductions owed', 'ded'], ['Employer taxes owed', 'ertaxdue'],
    ['Employer benefits owed', 'erbendue'], ['Payroll clearing (net pay)', 'clear'],
  ] as const) {
    await dialog.getByLabel(label, { exact: true }).selectOption(value);
  }
  await expect(dialog.getByTestId('payroll-import-preview')).toContainText('Pay date May 15, 2026 · 1 person');
  await dialog.getByRole('button', { name: 'Record 1 entry', exact: true }).click();
  await expect(dialog.getByTestId('payroll-import-refused')).toContainText('is already in the books. Nothing from this file was posted.');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('CSV file', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Record 1 entry', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Payroll recorded: 1 entry (2026-05-15)', { exact: true })).toBeVisible();
  expect(imports).toHaveLength(2);
  expect(imports[1]).toMatchObject({ provider: 'gusto', fileName: 'gusto-may.csv', accounts: { wages: 'wages', clearing: 'clear' } });
  await attachShot(page, 'payroll-provider-import-1280.png');
  expect(handle.errors).toEqual([]);
});

test('P4.2 Payroll: keyboard tabs, add-employee validation and failed-save retry, inline edit retry, and pay-run action links', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  let createCalls = 0;
  let fieldCalls = 0;
  const created: Array<Record<string, unknown>> = [];
  let createdRow: Record<string, unknown> | null = null;
  const api: JourneyApiHandler = call => {
    if (call.url.endsWith('/api/v1/commands/employee.create')) {
      createCalls += 1;
      const body = (call.body || {}) as { input?: Record<string, unknown> };
      created.push((call.body || {}) as Record<string, unknown>);
      if (createCalls === 1) return { status: 503, json: { status: 'error', message: 'Fictional roster outage' } };
      createdRow = { ...(body.input || {}), uid: 'journey-user', workspaceId: WS, createdAt: '2026-02-28T12:00:00Z' };
      return { status: 200, json: { status: 'ok', command: 'employee.create', data: {} } };
    }
    if (call.url.endsWith('/api/v1/commands/record.fields')) {
      fieldCalls += 1;
      if (fieldCalls === 1) return { status: 503, json: { status: 'error', message: 'Fictional field outage' } };
      return { status: 200, json: { status: 'ok', command: 'record.fields', data: {} } };
    }
    return null;
  };
  const handle = await mountJourney(page, {
    workspaceId: WS, role: 'owner',
    ledger: { accounts: PAYROLL_ACCOUNTS, employees: [employeeNoa], payRuns: [runFebruary] },
    mounts: [{ module: payrollModule }, appMessages], api,
  });
  await page.route('**/rest/v1/employees**', route => {
    const id = new URL(route.request().url()).searchParams.get('id')?.replace(/^eq\./, '');
    const employee = id === employeeNoa.id ? employeeNoa : createdRow && id === createdRow.id ? createdRow : null;
    return route.fulfill({ json: employee ? [restRow(employee)] : [] });
  });
  await page.getByRole('heading', { name: 'Payroll', exact: true }).waitFor();
  const main = page.locator('#payroll-view');
  const runsTab = main.getByRole('button', { name: 'Pay Runs History (1)', exact: true });
  const employeesTab = main.getByRole('button', { name: 'Employee Directory (1)', exact: true });
  await expect(runsTab).toHaveAttribute('aria-pressed', 'true');
  await employeesTab.focus();
  await page.keyboard.press('Enter');
  await expect(employeesTab).toHaveAttribute('aria-pressed', 'true');
  await expect(runsTab).toHaveAttribute('aria-pressed', 'false');

  await main.getByRole('button', { name: 'Add Employee', exact: true }).first().click();
  const addDialog = page.getByRole('dialog', { name: 'Add Employee to Roster' });
  await expect(addDialog).toBeVisible();
  await addDialog.getByLabel('Full Name', { exact: true }).fill('Dana Cohen');
  await addDialog.getByLabel('Email', { exact: true }).fill('not-an-email');
  await addDialog.getByLabel(/^Annual Salary/).fill('95000');
  await addDialog.getByRole('button', { name: 'Save Employee', exact: true }).click();
  await expect(addDialog.getByRole('alert')).toContainText('Enter a valid email address.');
  expect(createCalls).toBe(0);
  await addDialog.getByLabel('Email', { exact: true }).fill('dana@example.test');
  await addDialog.getByRole('button', { name: 'Save Employee', exact: true }).click();
  await expect.poll(() => createCalls).toBe(1);
  await expect(addDialog.getByRole('alert')).toContainText('Fictional roster outage');
  await expect(addDialog.getByLabel('Full Name', { exact: true })).toHaveValue('Dana Cohen');
  await expect(addDialog.getByLabel('Email', { exact: true })).toHaveValue('dana@example.test');
  await addDialog.getByRole('button', { name: 'Save Employee', exact: true }).click();
  await expect.poll(() => createCalls).toBe(2);
  await expect(addDialog).toBeHidden();
  await expect(main.getByText('Added employee "Dana Cohen" to roster.', { exact: true })).toBeVisible();
  expect(created[0]).toMatchObject({ workspaceId: WS, input: { name: 'Dana Cohen', email: 'dana@example.test' } });

  // Inline edit with the keyboard: a failed save keeps a Retry control; Retry saves the same value.
  const nameEdit = main.getByRole('button', { name: /^Edit Name of Dana Cohen: / });
  await nameEdit.focus();
  await page.keyboard.press('Enter');
  // The name field offers datalist suggestions, so its input role is combobox; its label is the field name.
  const nameInput = main.getByLabel('Name of Dana Cohen', { exact: true });
  await expect(nameInput).toBeVisible();
  await nameInput.fill('Dana Levi');
  await page.keyboard.press('Enter');
  await expect.poll(() => fieldCalls).toBe(1);
  await expect(main.getByRole('alert')).toContainText('Fictional field outage');
  await main.getByRole('button', { name: 'Retry Name of Dana Cohen', exact: true }).click();
  await expect.poll(() => fieldCalls).toBe(2);
  await expect(main.getByRole('button', { name: /^Edit Name of Dana Levi: / })).toBeVisible();

  // Pay-run table actions: Payslips toggles its detail; Direct deposit opens and Escape closes it.
  await runsTab.focus();
  await page.keyboard.press('Enter');
  await expect(runsTab).toHaveAttribute('aria-pressed', 'true');
  const payslips = main.getByRole('button', { name: /^Payslips of the pay run/ });
  await payslips.click();
  await expect(payslips).toHaveAttribute('aria-expanded', 'true');
  await expect(main.getByRole('button', { name: 'Noa נועה: payslip (PDF)', exact: true })).toBeVisible();
  await main.getByRole('button', { name: /^Direct deposit file of the pay run/ }).click();
  const depositDialog = page.getByRole('dialog');
  await expect(depositDialog).toBeVisible();
  await expect(depositDialog).toContainText('Direct deposit');
  await page.keyboard.press('Escape');
  await expect(depositDialog).toBeHidden();
  await attachShot(page, 'payroll-employees-actions-1280.png');
  expect(handle.errors).toEqual([]);
});

test('P4.2 Inventory: selected category filter, stock-history table action, failed edit retains the draft and guarded close, retry saves', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  let saveCalls = 0;
  const api: JourneyApiHandler = call => {
    if (call.url.endsWith('/api/v1/commands/inventoryitem.save')) {
      saveCalls += 1;
      if (saveCalls === 1) return { status: 503, json: { status: 'error', message: 'Fictional save outage' } };
      return { status: 200, json: { status: 'ok', command: 'inventoryitem.save', data: { id: inventoryItem.id } } };
    }
    return null;
  };
  const handle = await mountJourney(page, { workspaceId: WS, role: 'owner', ledger: { accounts: [], transactions: [] }, mounts: [], api });
  await page.route('**/rest/v1/inventory**', route => route.fulfill({ json: [restRow(inventoryItem), restRow(otherItem)] }));
  await renderWalk(page, [inventoryModule]);
  await expect(page.getByRole('heading', { name: 'Inventory', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit item Valve ברז', exact: true })).toBeVisible();

  const categoryGroup = page.getByRole('group', { name: 'Filter by category', exact: true });
  const parts = categoryGroup.getByRole('button', { name: 'Parts', exact: true });
  const all = categoryGroup.getByRole('button', { name: 'All categories', exact: true });
  await expect(parts).toHaveAttribute('aria-pressed', 'false');
  await parts.click();
  await expect(parts).toHaveAttribute('aria-pressed', 'true');
  await expect(all).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByText('Valve ברז', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit item Spare washer', exact: true })).toHaveCount(0);
  await all.click();
  await expect(all).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Edit item Spare washer', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Stock history of Valve ברז', exact: true }).click();
  const history = page.getByRole('dialog');
  await expect(history).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(history).toBeHidden();

  await page.getByRole('button', { name: 'Edit item Valve ברז', exact: true }).click();
  const editDialog = page.getByRole('dialog', { name: 'Edit Inventory Item' });
  await expect(editDialog).toBeVisible();
  await editDialog.getByLabel('Item Name', { exact: true }).fill('Valve A');
  await editDialog.getByRole('button', { name: 'Update Item', exact: true }).click();
  await expect.poll(() => saveCalls).toBe(1);
  await expect(page.getByText('Failed to update item', { exact: true })).toBeVisible();
  await expect(page.getByText('Fictional save outage', { exact: true })).toBeVisible();
  await expect(editDialog).toBeVisible();
  await expect(editDialog.getByLabel('Item Name', { exact: true })).toHaveValue('Valve A');

  // After a failed save the draft is still dirty: Escape asks first, and dismissing keeps it open.
  // (The persistent error toast sits over the close button's pointer target in this tall dialog.)
  let confirmMessage = '';
  page.once('dialog', dialog => {
    confirmMessage = dialog.message();
    void dialog.dismiss();
  });
  await page.keyboard.press('Escape');
  expect(confirmMessage).toMatch(/discard your changes/i);
  await expect(editDialog).toBeVisible();
  await expect(editDialog.getByLabel('Item Name', { exact: true })).toHaveValue('Valve A');

  await editDialog.getByRole('button', { name: 'Update Item', exact: true }).click();
  await expect.poll(() => saveCalls).toBe(2);
  await expect(editDialog).toBeHidden();
  await expect(page.getByText('Inventory item updated', { exact: true })).toBeVisible();
  await attachShot(page, 'inventory-list-1280.png');
  expect(handle.errors).toEqual([]);
});

test.describe('P4.2 touch', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test('P4.2 touch: payroll tabs and pay-run action open by tap on the phone screen', async ({ page }) => {
    test.setTimeout(90_000);
    const handle = await mountJourney(page, {
      workspaceId: WS, role: 'owner',
      ledger: { accounts: PAYROLL_ACCOUNTS, employees: [employeeNoa], payRuns: [runFebruary] },
      mounts: [{ module: payrollModule }], api: () => null,
    });
    await page.getByRole('heading', { name: 'Payroll', exact: true }).waitFor();
    const main = page.locator('#payroll-view');
    const employeesTab = main.getByRole('button', { name: 'Employee Directory (1)', exact: true });
    await employeesTab.tap();
    await expect(employeesTab).toHaveAttribute('aria-pressed', 'true');
    const runsTab = main.getByRole('button', { name: 'Pay Runs History (1)', exact: true });
    await runsTab.tap();
    await expect(runsTab).toHaveAttribute('aria-pressed', 'true');
    const payslips = main.getByRole('button', { name: /^Payslips of the pay run/ });
    await payslips.tap();
    await expect(payslips).toHaveAttribute('aria-expanded', 'true');
    await expect(main.getByRole('button', { name: 'Noa נועה: payslip (PDF)', exact: true })).toBeVisible();
    await attachShot(page, 'payroll-390-touch.png');
    expect(handle.errors).toEqual([]);
  });

  test('P4.2 touch: inventory category filter, edit item, and visible item-image picker work on the phone screen', async ({ page }) => {
    test.setTimeout(120_000);
    let imageSave: Record<string, unknown> | null = null;
    const api: JourneyApiHandler = call => {
      if (call.url.endsWith('/api/v1/commands/document.save')) {
        const body = (call.body || {}) as { input?: Record<string, unknown> };
        imageSave = (body.input || body) as Record<string, unknown>;
        return { status: 200, json: { status: 'ok', command: 'document.save', data: { id: 'doc-item-image' } } };
      }
      return null;
    };
    const handle = await mountJourney(page, { workspaceId: WS, role: 'owner', ledger: { accounts: [], transactions: [] }, mounts: [], api });
    await page.route('**/rest/v1/inventory**', route => route.fulfill({ json: [restRow(inventoryItem)] }));
    await page.route('**/rest/v1/documents**', route => route.fulfill({ json: [] }));
    await renderWalk(page, [inventoryModule]);
    await expect(page.getByRole('heading', { name: 'Inventory', exact: true })).toBeVisible();
    const parts = page.getByRole('group', { name: 'Filter by category', exact: true }).getByRole('button', { name: 'Parts', exact: true });
    await parts.tap();
    await expect(parts).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Edit item Valve ברז', exact: true }).tap();
    const editDialog = page.getByRole('dialog', { name: 'Edit Inventory Item' });
    await expect(editDialog).toBeVisible();
    const imagePanel = editDialog.locator('section[aria-label="Image of Valve ברז"]');
    await imagePanel.scrollIntoViewIfNeeded();
    await pickVisibleFile(page, imagePanel.getByText('Add item image', { exact: true }), { name: 'fictional-valve.png', mimeType: 'image/png', buffer: PNG_BYTES });
    await expect(imagePanel.getByRole('img', { name: 'Valve ברז', exact: true })).toBeVisible();
    await expect.poll(() => imageSave?.name).toBe('fictional-valve.png');
    expect(imageSave?.linkedCollection).toBe('inventory');
    expect(imageSave?.linkedId).toBe(inventoryItem.id);
    await attachShot(page, 'inventory-edit-390-touch.png');
    expect(handle.errors).toEqual([]);
  });
});
