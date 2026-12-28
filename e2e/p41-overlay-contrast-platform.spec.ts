import { expect, test } from '@playwright/test';
import { clickVisible, goTo, overlayTests } from './helpers/p41OverlayMatrix';

/**
 * P4.1 (OPEN-460): code-scan inventory of dialogs and menus.
 * 67 candidates = 24 covered by the first five matrix files + 35 local-workspace overlays covered by the
 * five signed-in matrix files + 1 LegalModal already covered by public-auth-contrast.spec.ts
 * + 7 listed here with the reason they are kept out of this pass.
 */
export const COVERED_NEW_MATRIX = [
  'CommandPalette', 'QuickCreateMenu', 'NotificationDrawer', 'FeedbackWidget', 'SavedViewsManagerModal',
  'WorkspaceSwitcher', 'ShortcutOverlay', 'ScreenHelpDialog', 'SnapReceiptDialog', 'NewWorkspaceDialog',
  'InvoiceModal', 'CustomerModal', 'BillModal', 'VendorModal', 'CreditActionDialog',
  'TransferModal', 'MakeDepositDialog', 'CashMovementDialog', 'HealthCheckModal',
  'ReportPackDialog', 'WorkspaceExportDialog', 'StockHistoryDialog', 'InventoryItemDialog', 'CogsDialog',
  // 35 overlays that need only a seeded local signed-in workspace (signed-in matrix files).
  'BankLineActionDialog', 'BulkPaymentDialog', 'CategoryManagerDialog', 'DirectDepositDialog',
  'DisposeAssetDialog', 'DrillDownModal', 'EstimateDepositDialog', 'InvoiceEmailDialog',
  'JournalEntryModal', 'LedgerInterruptOverlay', 'ListSavedFiltersMenu', 'MergeAccountDialog',
  'MergePartyDialog', 'OpeningDocumentsDialog', 'OrderDeliveryDialog', 'OrderInvoiceDialog',
  'PartyModal', 'PaymentRunDialog', 'PayrollImportDialog', 'PayrollModals',
  'PdfPreviewModal', 'ReceiptEmailInboxModal', 'ReceivePaymentModal', 'RecordDetailsDrawer',
  'SpreadBillDialog', 'SpreadDialog', 'StockAdjustDialog', 'StockCountDialog',
  'StockRevalueDialog', 'TransactionEditModal', 'TransactionRecordLoadDialog', 'TransferAssetDialog',
  'WriteOffModal', 'TransactionGridToolbar More actions menu', 'NewClaimDialog',
];

export const COVERED_ELSEWHERE = [
  { component: 'LegalModal', reason: 'signed-out legal modal, already covered by e2e/public-auth-contrast.spec.ts at 390/1280/1920 in light/dark EN/HE' },
];

export const NOT_COVERED_OVERLAYS: Array<{ component: string; reason: string }> = [
  { component: 'AllToolsMenu', reason: 'inline sidebar tool index, not a dialog/listbox overlay; phase9 geometry matrix covers its layout' },
  { component: 'CategoryWhyPopover', reason: 'inline field-help dialog; P1.2 tests its focus, Escape and shared variant, and P4.1 does not run its overlay contrast check' },
  { component: 'PinnedPagesBar', reason: 'shell navigation bar, not a dialog or menu; phase9 geometry matrix covers it' },
  { component: 'Mobile navigation drawer', reason: 'phone-only shell drawer (not rendered at 1280px); phase9 geometry matrix covers it' },
  { component: 'FloFeedbackDialog', reason: 'needs an AI assistant response (executionId) from the live Flo service, not a seeded local workspace' },
  { component: 'WorkspacePolicyDialog', reason: 'platform System Command Center admin dialog needs live platform data and owner/admin access' },
  { component: 'SandboxStepDialogs', reason: 'assistant sandbox draft/review step dialogs from the sandbox service, not a seeded local workspace dialog' },
];

/** Report pack, export and inventory read-only dialogs and their disabled states. */
test.describe('P4.1 overlay contrast: report, export and inventory dialogs', () => {
  overlayTests('report pack dialog: disabled state', {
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
  });

  overlayTests('workspace export dialog: disabled state', {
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
  });

  overlayTests('stock history dialog', {
    id: 'stock-history-dialog',
    component: 'StockHistoryDialog',
    selector: '[role="dialog"]',
    open: async page => {
      await goTo(page, 'inventory');
      await clickVisible(page.getByRole('button', { name: /Stock history of / }), 'stock history');
    },
  });

  overlayTests('inventory item dialog', {
    id: 'inventory-item-dialog',
    component: 'InventoryItemDialog',
    selector: '[role="dialog"]',
    guestIsOwner: true,
    open: async page => {
      await goTo(page, 'inventory');
      await clickVisible(page.getByRole('button', { name: /^Edit item / }), 'edit item');
    },
  });

  overlayTests('cogs dialog', {
    id: 'cogs-dialog',
    component: 'CogsDialog',
    selector: '[role="dialog"]',
    guestIsOwner: true,
    open: async page => {
      await goTo(page, 'inventory');
      await clickVisible(page.getByRole('button', { name: /^COGS$/ }), 'cogs');
    },
  });
});
