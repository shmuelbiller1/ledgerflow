import { expect, test } from '@playwright/test';
import { clickVisible, goTo, runOverlayCase } from './helpers/p41OverlayMatrix';

/** P4.1 (OPEN-460) signed-in seeded local workspace: payroll, claims and record details. */
test.describe('P4.1 overlay contrast: signed-in payroll and claims', () => {
  test('add employee modal', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'payroll-add-employee-modal',
      component: 'PayrollModals',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await goTo(page, 'payroll');
        await clickVisible(page.getByRole('button', { name: 'Add Employee', exact: true }), 'add employee');
      },
    });
  });

  test('execute pay run modal', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'payroll-execute-run-modal',
      component: 'PayrollModals',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await goTo(page, 'payroll');
        await clickVisible(page.getByRole('button', { name: 'Generate Pay Run', exact: true }), 'generate pay run');
      },
      assertState: async (_page, surface) => {
        await expect(surface.locator('button:disabled').first()).toBeVisible();
      },
    });
  });

  test('payroll import dialog', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'payroll-import-dialog',
      component: 'PayrollImportDialog',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await goTo(page, 'payroll');
        await clickVisible(page.getByRole('button', { name: 'Import from payroll provider', exact: true }), 'payroll import');
      },
    });
  });

  test('direct deposit dialog', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'direct-deposit-dialog',
      component: 'DirectDepositDialog',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await goTo(page, 'payroll');
        await clickVisible(page.getByRole('button', { name: /Direct deposit file/ }).first(), 'direct deposit file');
      },
      assertState: async (_page, surface) => {
        await expect(surface.locator('button:disabled').first()).toBeVisible();
      },
    });
  });

  test('new expense claim dialog', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'new-claim-dialog',
      component: 'NewClaimDialog',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await goTo(page, 'purchases');
        await clickVisible(page.getByRole('button', { name: /New expense claim/ }), 'new expense claim');
      },
    });
  });

  test('payment run dialog', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'payment-run-dialog',
      component: 'PaymentRunDialog',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await goTo(page, 'purchases');
        await clickVisible(page.getByRole('button', { name: 'Payment run', exact: true }), 'payment run');
      },
    });
  });

  test('record details drawer', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'record-details-drawer',
      component: 'RecordDetailsDrawer',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await goTo(page, 'sales');
        await page.evaluate(async () => {
          const mod = '/src/stores/useRecordDetailsStore.ts';
          const { useRecordDetailsStore } = await import(/* @vite-ignore */ mod) as typeof import('../src/stores/useRecordDetailsStore');
          useRecordDetailsStore.getState().show({ kind: 'customers', id: 'c' });
        });
      },
    });
  });
});
