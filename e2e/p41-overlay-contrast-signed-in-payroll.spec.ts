import { expect, test, type Locator, type Page } from '@playwright/test';
import { clickVisible, goTo, signedInOverlay, signedInOverlayTests } from './helpers/p41OverlayMatrix';

const openAddEmployee = async (page: Page) => {
  await goTo(page, 'payroll');
  await clickVisible(page.getByRole('button', { name: 'Add Employee', exact: true }), 'add employee');
};

const openExecutePayRun = async (page: Page) => {
  await goTo(page, 'payroll');
  await clickVisible(page.getByRole('button', { name: 'Generate Pay Run', exact: true }), 'generate pay run');
};

const openPayrollImport = async (page: Page) => {
  await goTo(page, 'payroll');
  await clickVisible(page.getByRole('button', { name: 'Import from payroll provider', exact: true }), 'payroll import');
};

const openDirectDeposit = async (page: Page) => {
  await goTo(page, 'payroll');
  await clickVisible(page.getByRole('button', { name: /Direct deposit file/ }).first(), 'direct deposit file');
};

const openNewExpenseClaim = async (page: Page) => {
  await goTo(page, 'purchases');
  await clickVisible(page.getByRole('button', { name: /New expense claim/ }), 'new expense claim');
};

const openPaymentRun = async (page: Page) => {
  await goTo(page, 'purchases');
  await clickVisible(page.getByRole('button', { name: 'Payment run', exact: true }), 'payment run');
};

const openRecordDetails = async (page: Page) => {
  await goTo(page, 'sales');
  await page.evaluate(async () => {
    const mod = '/src/stores/useRecordDetailsStore.ts';
    const { useRecordDetailsStore } = await import(/* @vite-ignore */ mod) as typeof import('../src/stores/useRecordDetailsStore');
    useRecordDetailsStore.getState().show({ kind: 'customers', id: 'c' });
  });
};

const expectDisabledButton = async (_page: Page, surface: Locator) => {
  await expect(surface.locator('button:disabled').first()).toBeVisible();
};

const expectExecutePayRunForm = async (page: Page, surface: Locator) => {
  await expectDisabledButton(page, surface);
  const whoPaid = surface.locator('select[aria-describedby$="-who-paid-detail"]');
  await expect(whoPaid).toBeVisible();
  const choice = (await whoPaid.locator('option:checked').textContent())?.trim() ?? '';
  expect(choice.length).toBeGreaterThan(0);
  const detail = surface.locator(`[id="${await whoPaid.getAttribute('aria-describedby')}"]`);
  await expect(detail).toHaveText(choice);
  // The full choice wraps under the field and stays inside the viewport instead of being cut off.
  const box = await detail.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
  expect(await detail.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
};

/** P4.1 (OPEN-460) signed-in seeded local workspace: payroll, claims and record details. */
test.describe('P4.1 overlay contrast: signed-in payroll and claims', () => {
  signedInOverlayTests([
    signedInOverlay('add employee modal', 'payroll-add-employee-modal', 'PayrollModals', openAddEmployee),
    signedInOverlay('execute pay run modal', 'payroll-execute-run-modal', 'PayrollModals', openExecutePayRun, { assertState: expectExecutePayRunForm }),
    signedInOverlay('payroll import dialog', 'payroll-import-dialog', 'PayrollImportDialog', openPayrollImport),
    signedInOverlay('direct deposit dialog', 'direct-deposit-dialog', 'DirectDepositDialog', openDirectDeposit, { assertState: expectDisabledButton }),
    signedInOverlay('new expense claim dialog', 'new-claim-dialog', 'NewClaimDialog', openNewExpenseClaim),
    signedInOverlay('payment run dialog', 'payment-run-dialog', 'PaymentRunDialog', openPaymentRun),
    signedInOverlay('record details drawer', 'record-details-drawer', 'RecordDetailsDrawer', openRecordDetails),
  ]);
});
