import { createHash } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { mountJourney, type JourneyHandle, type JourneyMount } from './support/journeyFixture';

/**
 * P4.2 (OPEN-461) visible picker states that had no browser test at all before this spec:
 * these four uploads were only ever exercised through programmatic `setInputFiles`, never by
 * clicking the control a person sees and taking the file from the browser's file chooser.
 * Each state has one test per viewport width (390px and 1280px), like the P4.1 overlay matrix,
 * so no single test runs both widths. Local fictional fixtures only; no database or live site.
 */

const WIDTHS = [390, 1280] as const;

type PickerFile = { name: string; mimeType: string; buffer: Buffer };

interface PickerCheck {
  page: Page;
  container: Locator;
  handle: JourneyHandle;
}

interface PickerState {
  title: string;
  file: PickerFile;
  mount: (page: Page) => Promise<JourneyHandle>;
  open?: (page: Page) => Promise<void>;
  container: (page: Page) => Locator;
  trigger: (container: Locator) => Locator;
  check: (context: PickerCheck) => Promise<void>;
}

function payload(name: string, mimeType: string, text: string): PickerFile {
  return { name, mimeType, buffer: Buffer.from(text) };
}

async function pickVisibleFile(page: Page, trigger: Locator, file: PickerFile) {
  await expect(trigger).toBeVisible();
  const pending = page.waitForEvent('filechooser');
  await trigger.click();
  const chooser = await pending;
  await chooser.setFiles(file);
}

function mountSingle(page: Page, workspaceId: string, mount: JourneyMount, ledger: Record<string, unknown[]> = {}) {
  return mountJourney(page, { workspaceId, ledger, mounts: [mount] });
}

const PAYROLL_CSV = [
  'Pay Date,Employee,Employee ID,Department,Gross Earnings,Employee Taxes,Employee Deductions,Net Pay,Employer Taxes,Employer Contributions',
  '05/15/2026,Ana Ruiz,E1,Maple House,"4,000.00",800.00,200.00,"3,000.00",306.00,120.00',
].join('\n');

const PAYROLL_ACCOUNTS = [
  { id: 'bank', code: '1000', name: 'Checking', type: 'asset', category: 'Bank' },
  { id: 'clear', code: '2100', name: 'Payroll clearing', type: 'liability' },
  { id: 'wh', code: '2110', name: 'Withholdings payable', type: 'liability' },
  { id: 'ded', code: '2120', name: 'Deductions payable', type: 'liability' },
  { id: 'ertaxdue', code: '2130', name: 'Payroll taxes payable', type: 'liability' },
  { id: 'erbendue', code: '2140', name: 'Benefits payable', type: 'liability' },
  { id: 'wages', code: '6000', name: 'Wages', type: 'expense' },
  { id: 'ertax', code: '6010', name: 'Payroll taxes', type: 'expense' },
  { id: 'erben', code: '6020', name: 'Employee benefits', type: 'expense' },
];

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

const PICKER_STATES: PickerState[] = [
  {
    title: 'payroll provider import: visible CSV picker loads a provider file',
    file: payload('gusto-may.csv', 'text/csv', PAYROLL_CSV),
    mount: page => mountSingle(page, 'ws-five', {
      module: '/src/components/hr/PayrollImportDialog.tsx',
      props: {
        workspaceId: 'ws-five',
        accounts: PAYROLL_ACCOUNTS,
        dimensions: [{ id: 'property', name: 'Facility' }],
        currency: 'USD',
      },
    }),
    container: page => page.getByRole('dialog', { name: 'Import payroll from a provider' }),
    trigger: dialog => dialog.getByLabel('CSV file', { exact: true }),
    check: async ({ container }) => {
      await expect(container.getByText('Choose the account for "Wages expense".')).toBeVisible();
      await expect(container.getByRole('group', { name: 'Accounts' })).toBeVisible();
      await expect(container.getByLabel('Wages expense', { exact: true })).toBeVisible();
    },
  },
  {
    title: 'list import: visible file picker previews a CSV before import',
    file: payload('customers.csv', 'text/csv', 'Name,Email\nFictional House,hello@example.test'),
    mount: page => mountSingle(page, 'p42-list-import', { module: '/src/components/platform/settings/ImportSettings.tsx' }),
    container: page => page.getByRole('region', { name: 'Import data', exact: true }),
    trigger: panel => panel.getByLabel(/choose the file/i),
    check: async ({ container, handle }) => {
      await expect(container.getByRole('table', { name: 'First rows to import' })).toContainText('Fictional House');
      await expect(container.getByRole('button', { name: 'Import 1 customers' })).toBeEnabled();
      expect(handle.requests).toHaveLength(0);
    },
  },
  {
    title: 'backup restore: visible restore button opens the picker and stages a backup',
    file: payload('fictional-backup.json', 'application/json', restoreFileText()),
    mount: page => mountSingle(page, RESTORE_WORKSPACE, { module: '/src/components/platform/settings/BackupExportSettings.tsx' }),
    container: page => page.getByRole('button', { name: 'Restore Workspace', exact: true }),
    trigger: button => button,
    check: async ({ page }) => {
      const dialog = page.getByRole('dialog', { name: 'Restore backup?' });
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText('fictional-backup.json');
      await expect(dialog).toContainText('Journey Books');
    },
  },
  {
    title: 'asset maintenance: visible Choose files control attaches a receipt',
    file: payload('receipt.txt', 'text/plain', 'fictional service receipt'),
    mount: page => mountSingle(page, MAINTENANCE_WORKSPACE, {
      module: '/src/components/assets/MaintenanceLog.tsx',
      exportName: 'MaintenanceLog',
      props: { asset: maintenanceAsset, currency: 'USD' },
    }, { assets: [maintenanceAsset] }),
    open: async page => {
      await page.locator('summary').click();
    },
    container: page => page.getByRole('region', { name: 'Files of Asset maintenance: Delivery van' }),
    trigger: region => region.getByText('Choose files', { exact: true }),
    check: async ({ page }) => {
      await expect(page.getByRole('link', { name: 'Download receipt.txt' })).toBeVisible();
    },
  },
];

for (const width of WIDTHS) {
  for (const state of PICKER_STATES) {
    test(`P4.2 ${state.title} at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      const handle = await state.mount(page);
      if (state.open) await state.open(page);
      const container = state.container(page);
      await expect(container).toBeVisible();
      await pickVisibleFile(page, state.trigger(container), state.file);
      await state.check({ page, container, handle });
      expect(handle.errors).toEqual([]);
    });
  }
}
