import { expect, test } from '@playwright/test';
import { clickVisible, goTo, runOverlayCase } from './helpers/p41OverlayMatrix';

/** P4.1 (OPEN-460) signed-in seeded local workspace: document payment, spread and PDF/email dialogs. */
test.describe('P4.1 overlay contrast: signed-in documents', () => {
  test('opening documents dialog', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'opening-documents-dialog',
      component: 'OpeningDocumentsDialog',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await goTo(page, 'sales');
        await clickVisible(page.getByRole('button', { name: 'Opening invoices', exact: true }), 'opening invoices');
      },
    });
  });

  test('bulk payment dialog', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'bulk-payment-dialog',
      component: 'BulkPaymentDialog',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await goTo(page, 'sales');
        await clickVisible(page.getByRole('checkbox', { name: 'Select invoice INV-17' }), 'select invoice');
        await clickVisible(page.getByRole('button', { name: 'Record payment', exact: true }), 'record payment');
      },
    });
  });

  test('receive payment modal', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'receive-payment-modal',
      component: 'ReceivePaymentModal',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await goTo(page, 'sales');
        await clickVisible(page.getByRole('button', { name: /Receive payment for invoice INV-17/ }), 'receive payment');
      },
    });
  });

  test('spread dialog', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'spread-dialog',
      component: 'SpreadDialog',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await goTo(page, 'sales');
        await clickVisible(page.getByRole('button', { name: /Spread invoice INV-17 over months/ }), 'spread invoice');
      },
    });
  });

  test('spread bill dialog', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'spread-bill-dialog',
      component: 'SpreadBillDialog',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await goTo(page, 'purchases');
        await clickVisible(page.getByRole('button', { name: /Spread bill B-12 over months/ }), 'spread bill');
      },
    });
  });

  test('write off modal', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'write-off-modal',
      component: 'WriteOffModal',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await goTo(page, 'sales');
        await clickVisible(page.getByRole('button', { name: /Write off invoice INV-17/ }), 'write off invoice');
      },
    });
  });

  test('invoice email dialog', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'invoice-email-dialog',
      component: 'InvoiceEmailDialog',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await goTo(page, 'sales');
        await clickVisible(page.getByRole('button', { name: 'Email the invoice', exact: true }).first(), 'email invoice');
      },
    });
  });

  test('pdf preview modal', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'pdf-preview-modal',
      component: 'PdfPreviewModal',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await goTo(page, 'sales');
        await clickVisible(page.getByRole('button', { name: 'Preview PDF', exact: true }).first(), 'preview pdf');
        await expect(page.locator('[role="dialog"]').last()).toBeVisible({ timeout: 15_000 });
      },
    });
  });
});
