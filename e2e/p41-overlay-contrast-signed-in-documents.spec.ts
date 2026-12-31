import { expect, test, type Page } from '@playwright/test';
import { clickVisible, goTo, signedInOverlay, signedInOverlayTests } from './helpers/p41OverlayMatrix';
import { rowAction } from './support/rowActions';

const openOpeningDocuments = async (page: Page) => {
  await goTo(page, 'sales');
  await clickVisible(page.getByRole('button', { name: 'Opening invoices', exact: true }), 'opening invoices');
};

const openBulkPayment = async (page: Page) => {
  await goTo(page, 'sales');
  await clickVisible(page.getByRole('checkbox', { name: 'Select invoice INV-17' }), 'select invoice');
  await clickVisible(page.getByRole('button', { name: 'Record payment', exact: true }), 'record payment');
};

const invoiceRow = (page: Page) => page.getByRole('row').filter({ hasText: 'INV-17' }).first();
const billRow = (page: Page) => page.getByRole('row').filter({ hasText: 'B-12' }).first();

const openReceivePayment = async (page: Page) => {
  await goTo(page, 'sales');
  await clickVisible(await rowAction(page, invoiceRow(page), 'Receive payment for invoice INV-17'), 'receive payment');
};

const openSpreadInvoice = async (page: Page) => {
  await goTo(page, 'sales');
  await clickVisible(await rowAction(page, invoiceRow(page), 'Spread invoice INV-17 over months'), 'spread invoice');
};

const openSpreadBill = async (page: Page) => {
  await goTo(page, 'purchases');
  await clickVisible(await rowAction(page, billRow(page), 'Spread bill B-12 over months'), 'spread bill');
};

const openWriteOff = async (page: Page) => {
  await goTo(page, 'sales');
  await clickVisible(await rowAction(page, invoiceRow(page), 'Write off invoice INV-17'), 'write off invoice');
};

const openInvoiceEmail = async (page: Page) => {
  await goTo(page, 'sales');
  await clickVisible(await rowAction(page, invoiceRow(page), 'Email the invoice'), 'email invoice');
};

const openPdfPreview = async (page: Page) => {
  await goTo(page, 'sales');
  await clickVisible(await rowAction(page, invoiceRow(page), 'Preview PDF'), 'preview pdf');
  await expect(page.locator('[role="dialog"]').last()).toBeVisible({ timeout: 15_000 });
};

/** P4.1 (OPEN-460) signed-in seeded local workspace: document payment, spread and PDF/email dialogs. */
test.describe('P4.1 overlay contrast: signed-in documents', () => {
  signedInOverlayTests([
    signedInOverlay('opening documents dialog', 'opening-documents-dialog', 'OpeningDocumentsDialog', openOpeningDocuments),
    signedInOverlay('bulk payment dialog', 'bulk-payment-dialog', 'BulkPaymentDialog', openBulkPayment),
    signedInOverlay('receive payment modal', 'receive-payment-modal', 'ReceivePaymentModal', openReceivePayment),
    signedInOverlay('spread dialog', 'spread-dialog', 'SpreadDialog', openSpreadInvoice),
    signedInOverlay('spread bill dialog', 'spread-bill-dialog', 'SpreadBillDialog', openSpreadBill),
    signedInOverlay('write off modal', 'write-off-modal', 'WriteOffModal', openWriteOff),
    signedInOverlay('invoice email dialog', 'invoice-email-dialog', 'InvoiceEmailDialog', openInvoiceEmail),
    signedInOverlay('pdf preview modal', 'pdf-preview-modal', 'PdfPreviewModal', openPdfPreview),
  ]);
});
