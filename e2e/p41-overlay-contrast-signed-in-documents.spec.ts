import { expect, test, type Page } from '@playwright/test';
import { clickVisible, goTo, signedInOverlay, signedInOverlayTests } from './helpers/p41OverlayMatrix';
import { installSignedInWorkspace } from './helpers/p41SignedInWorkspace';

const openInvoiceMenu = async (page: Page) => {
  await goTo(page, 'sales');
  const trigger = page.getByRole('button', { name: 'More actions for invoice INV-17', exact: true });
  // Bring the wide table's action cell into view and let that scroll settle before clicking:
  // the menu closes on page scroll, so a scroll still in flight from this step would close it.
  await trigger.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await clickVisible(trigger, 'invoice actions menu');
  await expect(page.getByRole('menu', { name: 'More actions for invoice INV-17', exact: true })).toBeVisible({ timeout: 5_000 });
};

const openOpeningDocuments = async (page: Page) => {
  await goTo(page, 'sales');
  await clickVisible(page.getByRole('button', { name: 'Opening invoices', exact: true }), 'opening invoices');
};

const openBulkPayment = async (page: Page) => {
  await goTo(page, 'sales');
  await clickVisible(page.getByRole('checkbox', { name: 'Select invoice INV-17' }), 'select invoice');
  await clickVisible(page.getByRole('button', { name: 'Record payment', exact: true }), 'record payment');
};

const openReceivePayment = async (page: Page) => {
  await goTo(page, 'sales');
  await clickVisible(page.getByRole('button', { name: /Receive payment for invoice INV-17/ }), 'receive payment');
};

const openSpreadInvoice = async (page: Page) => {
  await openInvoiceMenu(page);
  await clickVisible(page.getByRole('menuitem', { name: 'Spread', exact: true }), 'spread invoice');
};

const openSpreadBill = async (page: Page) => {
  await goTo(page, 'purchases');
  await clickVisible(page.getByRole('button', { name: /Spread bill B-12 over months/ }), 'spread bill');
};

const openWriteOff = async (page: Page) => {
  await goTo(page, 'sales');
  await clickVisible(page.getByRole('button', { name: /Write off invoice INV-17/ }), 'write off invoice');
};

const openInvoiceEmail = async (page: Page) => {
  await openInvoiceMenu(page);
  await clickVisible(page.getByRole('menuitem', { name: 'Email the invoice', exact: true }), 'email invoice');
};

const openPdfPreview = async (page: Page) => {
  await openInvoiceMenu(page);
  await clickVisible(page.getByRole('menuitem', { name: 'Preview PDF', exact: true }), 'preview pdf');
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

  test('read-only PDF preview stays open through a language remount', async ({ page }) => {
    await installSignedInWorkspace(page);
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.goto('/#dashboard', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#main-content').getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
    await openPdfPreview(page);
    const dialog = page.locator('[role="dialog"]').last();
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    await page.evaluate(() => document.querySelector('#main-content h1')?.setAttribute('data-p41-remount-probe', '1'));
    await page.evaluate(async () => {
      const mod = '/src/stores/useUIStore.ts';
      const { useUIStore } = await import(/* @vite-ignore */ mod) as typeof import('../src/stores/useUIStore');
      useUIStore.getState().setLanguage('he');
    });
    await expect(page.locator('#main-content [data-p41-remount-probe]')).toHaveCount(0, { timeout: 15_000 });
    await expect(dialog).toBeVisible({ timeout: 15_000 });
  });
});
