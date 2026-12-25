import { test } from '@playwright/test';
import { clickVisible, goTo, runOverlayCase } from './helpers/p41OverlayMatrix';

/** P4.1 (OPEN-460): the record dialogs opened from the Sales and Purchases screens. */
test.describe('P4.1 overlay contrast: sales and purchases dialogs', () => {
  test('new invoice dialog', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'invoice-modal',
      component: 'InvoiceModal',
      selector: '[role="dialog"]',
      useSmallSample: true,
      open: async page => {
        await goTo(page, 'sales');
        await clickVisible(page.getByRole('button', { name: /Add Invoice/ }), 'add invoice');
      },
    });
  });

  test('add customer dialog', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'customer-modal',
      component: 'CustomerModal',
      selector: '[role="dialog"]',
      useSmallSample: true,
      open: async page => {
        await goTo(page, 'sales');
        await clickVisible(page.getByRole('button', { name: /Customers/ }), 'customers');
        await clickVisible(page.getByRole('button', { name: /Add Customer/ }), 'add customer');
      },
    });
  });

  test('record bill dialog', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'bill-modal',
      component: 'BillModal',
      selector: '[role="dialog"]',
      useSmallSample: true,
      open: async page => {
        await goTo(page, 'purchases');
        await clickVisible(page.getByRole('button', { name: /Record Bill/ }), 'record bill');
      },
    });
  });

  test('add vendor dialog', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'vendor-modal',
      component: 'VendorModal',
      selector: '[role="dialog"]',
      useSmallSample: true,
      open: async page => {
        await goTo(page, 'purchases');
        await clickVisible(page.getByRole('button', { name: /Vendors/ }), 'vendors');
        await clickVisible(page.getByRole('button', { name: /Add Vendor|New Vendor/ }), 'add vendor');
      },
    });
  });

  test('new credit note dialog', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'credit-action-dialog',
      component: 'CreditActionDialog',
      selector: '[role="dialog"]',
      useSmallSample: true,
      open: async page => {
        await goTo(page, 'credit-notes');
        await clickVisible(page.getByRole('button', { name: /New Credit Note/ }), 'new credit note');
      },
    });
  });
});
