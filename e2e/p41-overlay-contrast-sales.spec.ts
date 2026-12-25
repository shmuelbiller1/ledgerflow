import { test } from '@playwright/test';
import { clickVisible, goTo, P41_WIDTHS, runOverlayCase } from './helpers/p41OverlayMatrix';

/** P4.1 (OPEN-460): the record dialogs opened from the Sales and Purchases screens. */
test.describe('P4.1 overlay contrast: sales and purchases dialogs', () => {
  for (const width of P41_WIDTHS) test(`new invoice dialog (${width}px)`, async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'invoice-modal',
      component: 'InvoiceModal',
      selector: '[role="dialog"]',
      useSmallSample: true,
      open: async page => {
        await goTo(page, 'sales');
        await clickVisible(page.getByRole('button', { name: /Add Invoice/ }), 'add invoice');
      },
    }, width);
  });

  for (const width of P41_WIDTHS) test(`add customer dialog (${width}px)`, async ({ page }, testInfo) => {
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
    }, width);
  });

  for (const width of P41_WIDTHS) test(`record bill dialog (${width}px)`, async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'bill-modal',
      component: 'BillModal',
      selector: '[role="dialog"]',
      useSmallSample: true,
      open: async page => {
        await goTo(page, 'purchases');
        await clickVisible(page.getByRole('button', { name: /Record Bill/ }), 'record bill');
      },
    }, width);
  });

  for (const width of P41_WIDTHS) test(`add vendor dialog (${width}px)`, async ({ page }, testInfo) => {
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
    }, width);
  });

  for (const width of P41_WIDTHS) test(`new credit note dialog (${width}px)`, async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'credit-action-dialog',
      component: 'CreditActionDialog',
      selector: '[role="dialog"]',
      useSmallSample: true,
      open: async page => {
        await goTo(page, 'credit-notes');
        await clickVisible(page.getByRole('button', { name: /New Credit Note/ }), 'new credit note');
      },
    }, width);
  });
});
