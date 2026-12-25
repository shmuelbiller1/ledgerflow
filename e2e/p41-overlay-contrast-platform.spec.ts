import { expect, test } from '@playwright/test';
import { clickVisible, goTo, P41_WIDTHS, runOverlayCase } from './helpers/p41OverlayMatrix';

/**
 * P4.1 (OPEN-460): code-scan inventory of dialogs and menus.
 * 67 candidates = 24 covered by the five new matrix files + 1 LegalModal already covered by
 * public-auth-contrast.spec.ts + 42 listed here with the reason they are kept out of this pass.
 */
export const COVERED_NEW_MATRIX = [
  'CommandPalette', 'QuickCreateMenu', 'NotificationDrawer', 'FeedbackWidget', 'SavedViewsManagerModal',
  'WorkspaceSwitcher', 'ShortcutOverlay', 'ScreenHelpDialog', 'SnapReceiptDialog', 'NewWorkspaceDialog',
  'InvoiceModal', 'CustomerModal', 'BillModal', 'VendorModal', 'CreditActionDialog',
  'TransferModal', 'MakeDepositDialog', 'CashMovementDialog', 'HealthCheckModal',
  'ReportPackDialog', 'WorkspaceExportDialog', 'StockHistoryDialog', 'InventoryItemDialog', 'CogsDialog',
];

export const COVERED_ELSEWHERE = [
  { component: 'LegalModal', reason: 'signed-out legal modal, already covered by e2e/public-auth-contrast.spec.ts at 390/1280/1920 in light/dark EN/HE' },
];

export const NOT_COVERED_OVERLAYS: Array<{ component: string; reason: string }> = [
  { component: 'AllToolsMenu', reason: 'inline sidebar tool index, not a dialog/listbox overlay; phase9 geometry matrix covers its layout' },
  { component: 'BankLineActionDialog', reason: 'needs a selected bank line action in Banking' },
  { component: 'BulkPaymentDialog', reason: 'needs selected unpaid bills and a payment batch' },
  { component: 'CategoryManagerDialog', reason: 'guest sample is a viewer; Manage categories requires an owner or accountant' },
  { component: 'CategoryWhyPopover', reason: 'inline field-help popover, not a dialog or menu' },
  { component: 'DirectDepositDialog', reason: 'payroll direct-deposit setup needs a signed-in owner and saved employee bank data' },
  { component: 'DisposeAssetDialog', reason: 'needs an asset selected for disposal and a posting date' },
  { component: 'DrillDownModal', reason: 'opened from a chosen report row drill-down' },
  { component: 'EstimateDepositDialog', reason: 'needs an accepted estimate/order row and deposit workflow' },
  { component: 'FloFeedbackDialog', reason: 'needs an AI assistant response (executionId) from the live service' },
  { component: 'InvoiceEmailDialog', reason: 'needs a live email provider connection and an invoice recipient' },
  { component: 'JournalEntryModal', reason: 'Ledger mounts it only for a signed-in user; the guest sample has no user' },
  { component: 'LedgerInterruptOverlay', reason: 'needs a ledger interruption/forensic state reached from ledger workflows' },
  { component: 'ListSavedFiltersMenu', reason: 'needs a saved filter list in Transactions' },
  { component: 'MergeAccountDialog', reason: 'needs two selected chart accounts' },
  { component: 'MergePartyDialog', reason: 'needs two selected customers or vendors' },
  { component: 'OpeningDocumentsDialog', reason: 'needs opening-document import data and a signed-in workspace' },
  { component: 'OrderDeliveryDialog', reason: 'needs an order row and delivery workflow' },
  { component: 'OrderInvoiceDialog', reason: 'needs an order row ready for invoicing' },
  { component: 'PartyModal', reason: 'generic party editor reached from party-detail flows, not the guest sample list' },
  { component: 'PaymentRunDialog', reason: 'needs selected bills/vendors and a payment run' },
  { component: 'PayrollImportDialog', reason: 'needs signed-in payroll access and a provider CSV' },
  { component: 'PayrollModals', reason: 'employee and pay-run dialogs need signed-in payroll access' },
  { component: 'PdfPreviewModal', reason: 'needs a generated document PDF/blob from a document workflow' },
  { component: 'ReceiptEmailInboxModal', reason: 'needs a live connected email inbox service' },
  { component: 'ReceivePaymentModal', reason: 'needs an open invoice and payment allocation' },
  { component: 'RecordDetailsDrawer', reason: 'needs a focused record from a record-detail drawer/deep-link workflow' },
  { component: 'SandboxStepDialogs', reason: 'developer sandbox step dialogs, not a guest screen overlay' },
  { component: 'SpreadBillDialog', reason: 'needs a bill spread across periods' },
  { component: 'SpreadDialog', reason: 'needs a transaction spread across periods' },
  { component: 'StockAdjustDialog', reason: 'guest sample blocks stock posting; needs a signed-in workspace' },
  { component: 'StockCountDialog', reason: 'guest sample blocks stock counts; needs a signed-in workspace' },
  { component: 'StockRevalueDialog', reason: 'guest sample blocks revaluation; needs a signed-in owner or accountant' },
  { component: 'TransactionEditModal', reason: 'needs a selected transaction row edit state' },
  { component: 'TransactionRecordLoadDialog', reason: 'needs a deep-linked record still loading from the live service' },
  { component: 'TransferAssetDialog', reason: 'needs an asset selected for transfer' },
  { component: 'WorkspacePolicyDialog', reason: 'platform System Command Center admin dialog needs live platform data and owner access' },
  { component: 'WriteOffModal', reason: 'needs an open invoice and write-off workflow' },
  { component: 'PinnedPagesBar', reason: 'shell navigation bar, not a dialog or menu; phase9 geometry matrix covers it' },
  { component: 'Mobile navigation drawer', reason: 'phone-only shell drawer (not rendered at 1280px); phase9 geometry matrix covers it' },
  { component: 'TransactionGridToolbar More actions menu', reason: 'inline toolbar overflow menu in Transactions; needs selected transaction rows' },
  { component: 'NewClaimDialog', reason: 'expense-claim creation needs an expense-claim workflow/record' },
];

/** Report pack, export and inventory read-only dialogs and their disabled states. */
test.describe('P4.1 overlay contrast: report, export and inventory dialogs', () => {
  for (const width of P41_WIDTHS) test(`report pack dialog: disabled state (${width}px)`, async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'report-pack-dialog',
      component: 'ReportPackDialog',
      selector: '[role="dialog"]',
      open: async page => {
        await goTo(page, 'reports');
        await clickVisible(page.getByRole('button', { name: 'Report pack', exact: true }), 'report pack');
        await expect(page.locator('[role="dialog"]').last()).toBeVisible({ timeout: 15_000 });
      },
      assertState: async (_page, surface) => {
        // Guest has no signed-in user, so both prepare and print controls stay inactive.
        await expect(surface.locator('button:disabled')).toHaveCount(2);
      },
    }, width);
  });

  for (const width of P41_WIDTHS) test(`workspace export dialog: disabled state (${width}px)`, async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'workspace-export-dialog',
      component: 'WorkspaceExportDialog',
      selector: '[role="dialog"]',
      open: async page => {
        await page.keyboard.press('Control+k');
        const search = page.getByRole('textbox', { name: 'Search commands or enter a transaction' });
        await expect(search).toBeVisible();
        await search.fill('Export workspace data');
        await clickVisible(page.getByRole('button', { name: /Export workspace data/ }), 'export workspace data');
        const dialog = page.locator('[role="dialog"]').last();
        await expect(dialog).toBeVisible();
        await dialog.getByLabel('From', { exact: false }).fill('2024-03-01');
        await dialog.getByLabel('Through', { exact: false }).fill('2024-02-29');
        await expect(dialog.getByRole('button', { name: /Download export/ })).toBeDisabled();
      },
      assertState: async (_page, surface) => {
        await expect(surface.locator('button:disabled').first()).toBeVisible();
      },
    }, width);
  });

  for (const width of P41_WIDTHS) test(`stock history dialog (${width}px)`, async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'stock-history-dialog',
      component: 'StockHistoryDialog',
      selector: '[role="dialog"]',
      open: async page => {
        await goTo(page, 'inventory');
        await clickVisible(page.getByRole('button', { name: /Stock history of / }), 'stock history');
      },
    }, width);
  });

  for (const width of P41_WIDTHS) test(`inventory item dialog (${width}px)`, async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'inventory-item-dialog',
      component: 'InventoryItemDialog',
      selector: '[role="dialog"]',
      open: async page => {
        await goTo(page, 'inventory');
        await clickVisible(page.getByRole('button', { name: /^Edit item / }), 'edit item');
      },
    }, width);
  });

  for (const width of P41_WIDTHS) test(`cogs dialog (${width}px)`, async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'cogs-dialog',
      component: 'CogsDialog',
      selector: '[role="dialog"]',
      open: async page => {
        await goTo(page, 'inventory');
        await clickVisible(page.getByRole('button', { name: /^COGS$/ }), 'cogs');
      },
    }, width);
  });
});
