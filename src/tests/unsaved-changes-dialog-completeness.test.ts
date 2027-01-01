/**
 * F-9 / P2-63 architectural completeness guard:
 * 1. Every standalone `*Modal.tsx` and `*Dialog.tsx` under `src/components/` must either wire
 *    `useGuardedClose(` / `useUnsavedChangesGuard(` directly, delegate to a shared guarded dialog,
 *    or be explicitly classified in `READ_ONLY_OR_DEFERRED_DIALOGS`.
 * 2. Every `useDialog(` caller across `src/components/` (standalone modals and inline view modals
 *    alike) must either wire `useGuardedClose(` / `useUnsavedChangesGuard(` or be explicitly
 *    classified in `CLASSIFIED_UNGUARDED_USE_DIALOG_CALLERS` with a documented rationale.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { allScreenFiles } from '../../scripts/source-sets.mjs';

function listComponentFiles(): string[] {
  return allScreenFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false })
    .filter(file => /\.(?:ts|tsx)$/.test(file))
    .sort();
}

function listDialogs(): string[] {
  return listComponentFiles().filter(file => /(?:Modal|Dialog)\.tsx$/.test(file));
}

const DELEGATED_WRAPPERS: Record<string, string> = {
  'src/components/purchases/SpreadBillDialog.tsx': 'SpreadDialog',
  'src/components/purchases/VendorModal.tsx': 'PartyModal',
  'src/components/sales/CustomerModal.tsx': 'PartyModal',
};

const READ_ONLY_OR_DEFERRED_DIALOGS = new Set<string>([
  'src/areas/platform/ui/AskDialog.tsx',
  'src/areas/stock/ui/StockHistoryDialog.tsx',
  'src/components/layout/DrillDownModal.tsx',
  'src/components/layout/SnapReceiptDialog.tsx',
  'src/components/ledger/TransactionRecordLoadDialog.tsx',
  'src/components/legal/LegalModal.tsx',
  'src/components/platform/settings/WorkspaceExportDialog.tsx',
  'src/components/reporting/reportPack/ReportPackDialog.tsx',
  'src/components/system/HealthCheckModal.tsx',
  'src/components/ui/PdfPreviewModal.tsx',
]);

const CLASSIFIED_UNGUARDED_USE_DIALOG_CALLERS: Record<string, string> = {
  'src/areas/crm/ui/CrmView.tsx': 'lost-reason confirmation dialog; closing it leaves the deal on its current stage and discards the reason text',
  'src/areas/crm/ui/DealPage.tsx': 'lost-reason confirmation dialog; closing it leaves the deal on its current stage and discards the reason text',
  'src/areas/platform/ui/AskDialog.tsx': 'one short question with one field; closing it is an answer too',
  'src/areas/assets/ui/AssetLabels.tsx': 'read-only printable QR/barcode label sheet preview',
  'src/components/common/AttachmentsPanel.tsx': 'attachment list / file upload drawer without text draft state',
  'src/components/common/CategoryWhyPopover.tsx': 'read-only category resolution audit trail popover with no editable draft',
  'src/components/common/RecordDetailsDrawer.tsx': 'read-only record inspector drawer',
  'src/components/common/StagedAttachmentsField.tsx': 'staged attachment preview modal',
  'src/components/dashboard/DashboardTrendChart.tsx': 'read-only chart details drawer with no editable draft',
  'src/components/finance/CurrencyConverter.tsx': 'stateless live FX rate calculator utility',
  'src/components/finance/PaymentsView.tsx': 'single-field destructive void-reason confirmation prompt',
  'src/components/forensics/DocumentEntanglement.tsx': 'read-only forensic entanglement graph modal',
  'src/components/forensics/LedgerInterruptOverlay.tsx': 'read-only forensic anomaly interrupt alert',
  'src/components/forensics/Vault.tsx': 'vault document preview / upload trigger dialog',
  'src/components/intelligence/AICommandCenter.tsx': 'AI assistant command drawer with persistent chat session store',
  'src/components/intelligence/AICustomBlueprint.tsx': 'multi-step AI blueprint generator wizard',
  'src/components/intelligence/FloDraftSteps.tsx': 'AI step-approval review modal',
  'src/areas/search/ui/SearchResultsPage.tsx': 'ephemeral search results palette; closing loses no saved draft',
  'src/areas/stock/ui/StockHistoryDialog.tsx': 'read-only stock movement history dialog',
  'src/components/layout/CommandPalette.tsx': 'ephemeral command/search navigation palette',
  'src/components/layout/DrillDownModal.tsx': 'read-only report drill-down ledger modal',
  'src/components/layout/NotificationDrawer.tsx': 'read-only notification feed drawer',
  'src/components/layout/QuickCreateMenu.tsx': 'ephemeral quick-create navigation launcher',
  'src/components/layout/ShortcutOverlay.tsx': 'read-only keyboard shortcut cheat-sheet overlay',
  'src/components/layout/SnapReceiptDialog.tsx': 'owned by AI #7 (G-18/G-25 OCR capture flow)',
  'src/components/layout/TemplateSelector.tsx': 'workspace template picker launcher',
  'src/areas/banking/ui/BankFeedImport.tsx': 'multi-step bank feed import wizard with server-persisted staging',
  'src/areas/banking/ui/ReconciliationWizard.tsx': 'reconciliation wizard with server-persisted session state',
  'src/components/ledger/CashFlowView.tsx': 'read-only report drill-down ledger modal; closing loses no draft',
  'src/components/ledger/SandboxStepDialogs.tsx': 'read-only sandbox diff inspection modal',
  'src/components/ledger/TransactionGridBody.tsx': 'column filter popovers apply filters immediately and hold no saved document draft',
  'src/components/ledger/StatementImporter.tsx': 'multi-step statement file import wizard',
  'src/components/ledger/TransactionRecordLoadDialog.tsx': 'ephemeral record-loader search picker',
  'src/components/legal/LegalModal.tsx': 'read-only legal terms / privacy viewer',
  'src/components/migration/QBOMigrationWizard.tsx': 'multi-step external QBO file import wizard',
  'src/components/onboarding/tour/ProductTour.tsx': 'read-only guided product tour popover',
  'src/components/platform/SystemCommandCenter.tsx': 'read-only / operational command center modal',
  'src/components/platform/ToolSandbox.tsx': 'interactive developer tool sandbox runner',
  'src/components/platform/settings/BackupExportSettings.tsx': 'backup download / confirmation dialog',
  'src/components/platform/settings/RuleRecordAlone.tsx': 'a yes or no question about one rule, nothing to type',
  'src/components/platform/settings/WorkspaceExportDialog.tsx': 'read-only export format downloader',
  'src/components/platform/useApiHubModel.ts': 'model hook superseded by guarded useDialog in ApiHubKeys.tsx',
  'src/components/purchases/ReceiptFollowUpInbox.tsx': 'read-only receipt-to-bill follow-up inbox & CSV export dialog',
  'src/components/purchases/VendorTaxRecordsButton.tsx': 'tax record list / upload drawer',
  'src/components/reporting/PartyAgingReportView.tsx': 'read-only statement preview / print dialog',
  'src/components/reporting/reportPack/ReportPackDialog.tsx': 'report pack export configuration downloader',
  'src/components/sales/CustomerTaxCertificatesButton.tsx': 'customer tax certificate list / upload drawer',
  'src/components/support/ScreenHelpHeader.tsx': 'read-only contextual screen help drawer',
  'src/components/system/HealthCheckModal.tsx': 'read-only system health diagnostic modal',
  'src/components/ui/PdfPreviewModal.tsx': 'read-only PDF preview modal',
};

test('every standalone *Modal.tsx and *Dialog.tsx in src/components guards unsaved edits or is an explicit read-only/wrapper surface', () => {
  const discovered = listDialogs();
  assert.ok(discovered.length >= 45, 'sanity floor on discovered modal/dialog files');

  const unguarded: string[] = [];
  for (const file of discovered) {
    const source = fs.readFileSync(file, 'utf8');
    const directlyGuarded = /\buseGuardedClose\s*\(|\buseUnsavedChangesGuard\s*\(/.test(source);
    if (directlyGuarded) {
      assert.ok(
        !READ_ONLY_OR_DEFERRED_DIALOGS.has(file),
        `${file} now guards unsaved edits — remove it from READ_ONLY_OR_DEFERRED_DIALOGS`,
      );
      continue;
    }

    const expectedTarget = DELEGATED_WRAPPERS[file];
    if (expectedTarget) {
      assert.match(source, new RegExp(`\\b${expectedTarget}\\b`), `${file} must delegate to guarded ${expectedTarget}`);
      continue;
    }

    if (!READ_ONLY_OR_DEFERRED_DIALOGS.has(file)) {
      unguarded.push(file);
    }
  }

  assert.deepEqual(
    unguarded,
    [],
    `Standalone modal/dialog missing useGuardedClose / useUnsavedChangesGuard: ${unguarded.join(', ')}`,
  );

  for (const allowlisted of READ_ONLY_OR_DEFERRED_DIALOGS) {
    assert.ok(fs.existsSync(allowlisted), `Stale allowlist entry: ${allowlisted}`);
  }
});

test('every useDialog( caller in src/components either wires useGuardedClose/useUnsavedChangesGuard or has an explicit classification', () => {
  const callers = listComponentFiles().filter(file =>
    /\buseDialog\s*\(/.test(fs.readFileSync(file, 'utf8')),
  );
  assert.ok(callers.length >= 95, `expected >= 95 useDialog callers, found ${callers.length}`);

  const unclassified: string[] = [];
  let guardedCount = 0;

  for (const file of callers) {
    const source = fs.readFileSync(file, 'utf8');
    const guarded = /\buseGuardedClose\s*\(|\buseUnsavedChangesGuard\s*\(/.test(source);
    if (guarded) {
      guardedCount += 1;
      assert.ok(
        !(file in CLASSIFIED_UNGUARDED_USE_DIALOG_CALLERS),
        `${file} now wires useGuardedClose / useUnsavedChangesGuard — remove it from CLASSIFIED_UNGUARDED_USE_DIALOG_CALLERS`,
      );
      continue;
    }
    if (!(file in CLASSIFIED_UNGUARDED_USE_DIALOG_CALLERS)) {
      unclassified.push(file);
    }
  }

  assert.ok(guardedCount >= 57, `expected >= 57 guarded useDialog callers, found ${guardedCount}`);
  assert.deepEqual(
    unclassified,
    [],
    `Unclassified useDialog caller(s) missing useGuardedClose / useUnsavedChangesGuard: ${unclassified.join(', ')}`,
  );

  for (const [file, reason] of Object.entries(CLASSIFIED_UNGUARDED_USE_DIALOG_CALLERS)) {
    assert.ok(fs.existsSync(file), `Stale CLASSIFIED_UNGUARDED_USE_DIALOG_CALLERS path: ${file}`);
    assert.ok(reason.trim().length >= 10, `Missing rationale for ${file}`);
    assert.match(
      fs.readFileSync(file, 'utf8'),
      /\buseDialog\s*\(/,
      `${file} no longer calls useDialog( — remove it from CLASSIFIED_UNGUARDED_USE_DIALOG_CALLERS`,
    );
  }
});
