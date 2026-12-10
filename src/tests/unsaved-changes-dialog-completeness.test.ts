/**
 * F-9 / P2-63 architectural completeness guard:
 * Every standalone `*Modal.tsx` and `*Dialog.tsx` under `src/components/` must either:
 *   1. wire `useGuardedClose(` or `useUnsavedChangesGuard(` directly,
 *   2. delegate to a shared guarded dialog (`PartyModal` or `SpreadDialog`), or
 *   3. be explicitly listed in `READ_ONLY_OR_DEFERRED_DIALOGS` (pure read-only / preview / export /
 *      picker dialogs with no draft form fields to lose, plus `SnapReceiptDialog` owned by AI #7's G-18/G-25).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

function listDialogs(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name).replace(/\\/g, '/');
    if (entry.isDirectory()) return listDialogs(full);
    return /(?:Modal|Dialog)\.tsx$/.test(entry.name) ? [full] : [];
  }).sort();
}

const DELEGATED_WRAPPERS: Record<string, string> = {
  'src/components/purchases/SpreadBillDialog.tsx': 'SpreadDialog',
  'src/components/purchases/VendorModal.tsx': 'PartyModal',
  'src/components/sales/CustomerModal.tsx': 'PartyModal',
};

const READ_ONLY_OR_DEFERRED_DIALOGS = new Set<string>([
  'src/components/inventory/StockHistoryDialog.tsx',
  'src/components/layout/DrillDownModal.tsx',
  'src/components/layout/SnapReceiptDialog.tsx',
  'src/components/ledger/TransactionRecordLoadDialog.tsx',
  'src/components/legal/LegalModal.tsx',
  'src/components/platform/settings/WorkspaceExportDialog.tsx',
  'src/components/purchases/ReceiptEmailInboxModal.tsx',
  'src/components/reporting/reportPack/ReportPackDialog.tsx',
  'src/components/system/HealthCheckModal.tsx',
  'src/components/ui/PdfPreviewModal.tsx',
]);

test('every standalone *Modal.tsx and *Dialog.tsx in src/components guards unsaved edits or is an explicit read-only/wrapper surface', () => {
  const discovered = listDialogs('src/components');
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
