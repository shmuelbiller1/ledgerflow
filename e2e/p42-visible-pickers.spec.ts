import { createHash } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { mountJourney } from './support/journeyFixture';

/**
 * P4.2 (OPEN-461) visible picker states that had no browser test at all before this spec:
 * these four uploads were only ever exercised through programmatic `setInputFiles`, never by
 * clicking the control a person sees and taking the file from the browser's file chooser.
 * Each state has one test per viewport width (390px and 1280px), like the P4.1 overlay matrix,
 * so no single test runs both widths. Local fictional fixtures only; no database or live site.
 */

const WIDTHS = [390, 1280] as const;

async function pickVisibleFile(
  page: Page,
  trigger: ReturnType<Page['locator']>,
  file: { name: string; mimeType: string; buffer: Buffer },
) {
  await expect(trigger).toBeVisible();
  const pending = page.waitForEvent('filechooser');
  await trigger.click();
  const chooser = await pending;
  await chooser.setFiles(file);
}

const PAYROLL_CSV = [
  'Pay Date,Employee,Employee ID,Department,Gross Earnings,Employee Taxes,Employee Deductions,Net Pay,Employer Taxes,Employer Contributions',
  '05/15/2026,Ana Ruiz,E1,Maple House,"4,000.00",800.00,200.00,"3,000.00",306.00,120.00',
].join('\n');

const RESTORE_WORKSPACE = 'p42-restore';
const sha256 = (text: string) => createHash('sha256').update(new TextEncoder().encode(text)).digest('hex');

function restoreFileText() {
  const body = {
    schemaVersion: 1,
    exportedAt: '2026-02-01T00:00:00.000Z',
    workspace: { id: RESTORE_WORKSPACE, name: 'Journey Books', currency: 'USD', lockDate: null },
    transactions: [],
    accounts: [],
    metadata: {
      transactionCount: 0,
      counts: { transactions: 0, accounts: 0 },
      currency: 'USD',
      serverAuthoritative: true,
    },
  };
  return JSON.stringify({ ...body, metadata: { ...body.metadata, checksum: sha256(JSON.stringify(body)) } });
}

const MAINTENANCE_WORKSPACE = 'p42-maintenance';
const maintenanceAsset = {
  id: 'van',
  uid: 'journey-user',
  workspaceId: MAINTENANCE_WORKSPACE,
  name: 'Delivery van',
  assetTag: 'AT-0001',
  purchaseDate: '2026-01-01',
  purchasePriceCents: 1200000,
  salvageValueCents: 10000,
  usefulLifeYears: 5,
  depreciationMethod: 'straight-line',
  accumulatedDepreciationCents: 20000,
  status: 'active',
  createdAt: '2026-01-01',
  maintenance: [],
};

async function mountPayrollImport(page: Page) {
  const account = (id: string, code: string, name: string, type: string, category?: string) => ({
    id, code, name, type, ...(category ? { category } : {}),
  });
  return mountJourney(page, {
    workspaceId: 'ws-five',
    ledger: {},
    mounts: [{
      module: '/src/components/hr/PayrollImportDialog.tsx',
      props: {
        workspaceId: 'ws-five',
        accounts: [
          account('bank', '1000', 'Checking', 'asset', 'Bank'),
          account('clear', '2100', 'Payroll clearing', 'liability'),
          account('wh', '2110', 'Withholdings payable', 'liability'),
          account('ded', '2120', 'Deductions payable', 'liability'),
          account('ertaxdue', '2130', 'Payroll taxes payable', 'liability'),
          account('erbendue', '2140', 'Benefits payable', 'liability'),
          account('wages', '6000', 'Wages', 'expense'),
          account('ertax', '6010', 'Payroll taxes', 'expense'),
          account('erben', '6020', 'Employee benefits', 'expense'),
        ],
        dimensions: [{ id: 'property', name: 'Facility' }],
        currency: 'USD',
      },
    }],
  });
}

async function mountListImport(page: Page) {
  return mountJourney(page, {
    workspaceId: 'p42-list-import',
    ledger: {},
    mounts: [{ module: '/src/components/platform/settings/ImportSettings.tsx' }],
  });
}

async function mountRestore(page: Page) {
  return mountJourney(page, {
    workspaceId: RESTORE_WORKSPACE,
    ledger: {},
    mounts: [{ module: '/src/components/platform/settings/BackupExportSettings.tsx' }],
  });
}

async function mountMaintenance(page: Page) {
  return mountJourney(page, {
    workspaceId: MAINTENANCE_WORKSPACE,
    ledger: { assets: [maintenanceAsset] },
    mounts: [{
      module: '/src/components/assets/MaintenanceLog.tsx',
      exportName: 'MaintenanceLog',
      props: { asset: maintenanceAsset, currency: 'USD' },
    }],
  });
}

for (const width of WIDTHS) {
  test(`P4.2 payroll provider import: visible CSV picker loads a provider file at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const { errors } = await mountPayrollImport(page);
    const dialog = page.getByRole('dialog', { name: 'Import payroll from a provider' });
    await expect(dialog).toBeVisible();

    await pickVisibleFile(page, dialog.getByLabel('CSV file', { exact: true }), {
      name: 'gusto-may.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(PAYROLL_CSV),
    });

    await expect(dialog.getByText('Choose the account for "Wages expense".')).toBeVisible();
    await expect(dialog.getByRole('group', { name: 'Accounts' })).toBeVisible();
    await expect(dialog.getByLabel('Wages expense', { exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test(`P4.2 list import: visible file picker previews a CSV before import at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const { requests, errors } = await mountListImport(page);
    const panel = page.getByRole('region', { name: 'Import data', exact: true });
    await expect(panel).toBeVisible();

    await pickVisibleFile(page, panel.getByLabel(/choose the file/i), {
      name: 'customers.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('Name,Email\nFictional House,hello@example.test'),
    });

    const table = panel.getByRole('table', { name: 'First rows to import' });
    await expect(table).toContainText('Fictional House');
    await expect(panel.getByRole('button', { name: 'Import 1 customers' })).toBeEnabled();
    expect(requests).toHaveLength(0);
    expect(errors).toEqual([]);
  });

  test(`P4.2 backup restore: visible restore button opens the picker and stages a backup at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const { errors } = await mountRestore(page);
    const restoreButton = page.getByRole('button', { name: 'Restore Workspace', exact: true });

    await pickVisibleFile(page, restoreButton, {
      name: 'fictional-backup.json',
      mimeType: 'application/json',
      buffer: Buffer.from(restoreFileText()),
    });

    const dialog = page.getByRole('dialog', { name: 'Restore backup?' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('fictional-backup.json');
    await expect(dialog).toContainText('Journey Books');
    expect(errors).toEqual([]);
  });

  test(`P4.2 asset maintenance: visible Choose files control attaches a receipt at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const { errors } = await mountMaintenance(page);
    await page.locator('summary').click();
    const region = page.getByRole('region', { name: 'Files of Asset maintenance: Delivery van' });
    await expect(region).toBeVisible();

    await pickVisibleFile(page, region.getByText('Choose files', { exact: true }), {
      name: 'receipt.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('fictional service receipt'),
    });

    await expect(page.getByRole('link', { name: 'Download receipt.txt' })).toBeVisible();
    expect(errors).toEqual([]);
  });
}
