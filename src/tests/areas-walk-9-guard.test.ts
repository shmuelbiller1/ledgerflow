/**
 * Area walk #9 guard: Sign-in, Onboarding, Import and Backup real-fault ratchets.
 *
 * Each check keeps today's remaining offenders as an exact set. Fixing one means removing it
 * from the set here; adding a new offender fails.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const rel = (file: string) => path.relative(root, file).split(path.sep).join('/');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
function walk(dir: string): string[] {
  const full = path.join(root, dir);
  if (!fs.existsSync(full)) return [];
  return fs.readdirSync(full, { withFileTypes: true }).flatMap(entry => {
    const child = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(child) : /\.(tsx|ts)$/.test(entry.name) ? [child] : [];
  });
}

/**
 * Files in this walk's scope. AcceptInviteView, TeamSettings, SecuritySettings, RecoveryCodesPanel
 * and WorkspaceExportDialog are intentionally left to open PR #1992 (walk #4), which changes them.
 */
const areaFiles = [
  'src/core/auth/AuthScreen.tsx',
  'src/core/auth/NewPasswordScreen.tsx',
  'src/core/auth/SecondFactorScreen.tsx',
  'src/core/auth/TwoStepSetupScreen.tsx',
  'src/core/auth/InitializationScreen.tsx',
  'src/components/legal/PolicyAcceptanceScreen.tsx',
  'src/components/legal/LegalModal.tsx',
  ...walk('src/components/onboarding'),
  'src/components/layout/NewWorkspaceDialog.tsx',
  'src/components/layout/WorkspaceSwitcher.tsx',
  'src/components/dashboard/InviteAccountantCard.tsx',
  'src/components/migration/QBOMigrationWizard.tsx',
  'src/components/migration/QBOMigrationWizardView.tsx',
  'src/components/ledger/StatementImporter.tsx',
  'src/components/platform/settings/ImportSettings.tsx',
  'src/components/platform/settings/BackupExportSettings.tsx',
  'src/components/platform/settings/WorkspaceArchiveExport.tsx',
  'src/components/platform/settings/YearEndArchiveExport.tsx',
  'src/components/platform/settings/AccountArchive.tsx',
  'src/components/platform/settings/PriceListImportView.tsx',
  'src/components/platform/settings/XeroDocumentsImport.tsx',
  'src/components/platform/settings/ImportIifClasses.tsx',
  'src/components/platform/settings/ImportIifTransactions.tsx',
  'src/components/platform/settings/LabelImportExport.tsx',
].filter(file => fs.existsSync(path.join(root, file)));

/** Waiting controls in these areas that still lack aria-busy. Only shrinks. */
const WAITING_LEFTOVERS: Record<string, number> = {};

/** Scrollable vertical panels in these areas that still lack a keyboard stop. Only shrinks. */
const SCROLL_LEFTOVERS: Record<string, number> = {};

test('Walk 9 waiting controls: exact leftovers that can only shrink', () => {
  const leftovers: Record<string, number> = {};
  for (const file of areaFiles) {
    let count = 0;
    for (const match of read(file).matchAll(/<button\b(?:=>|[^>])*>/g)) {
      const tag = match[0];
      if (/disabled=\{[^}]*(busy|saving|loading|submitting|isPaying|working|pending|processing|reading|importing|restoring|exporting)/i.test(tag)
        && !/aria-busy/.test(tag)
        && !/disabled=\{\s*codesPending\s*\}/.test(tag)) count++;
    }
    if (count) leftovers[rel(file)] = count;
  }
  assert.deepEqual(leftovers, WAITING_LEFTOVERS);
});

test('Walk 9 scrollable panels are keyboard reachable: exact leftovers that can only shrink', () => {
  const leftovers: Record<string, number> = {};
  for (const file of areaFiles) {
    let count = 0;
    for (const line of read(file).split('\n')) {
      if (/overflow-(?:y-)?auto/.test(line) && !/tabIndex=\{?0\}?/.test(line)) count++;
    }
    if (count) leftovers[rel(file)] = count;
  }
  assert.deepEqual(leftovers, SCROLL_LEFTOVERS);
});

test('Walk 9 dialogs use the shared focus owner: exact leftovers that can only shrink', () => {
  const leftovers = areaFiles
    .filter(file => /role=["']dialog["']/.test(read(file)) && !/useDialog\(/.test(read(file)))
    .map(rel);
  assert.deepEqual(leftovers, []);
});

test('Sign-in and policy screens guard double submit and name their waiting state', () => {
  const auth = read('src/core/auth/AuthScreen.tsx');
  assert.match(auth, /if \(isSubmitting\) return;/);
  assert.match(auth, /aria-busy=\{isSubmitting \|\| undefined\}/);
  assert.match(auth, /auth\.loading\.reset/);

  const password = read('src/core/auth/NewPasswordScreen.tsx');
  assert.match(password, /e\.preventDefault\(\);\s*if \(busy\) return;/);
  assert.match(password, /type="submit" disabled=\{busy\} aria-busy=\{busy \|\| undefined\}/);

  const policy = read('src/components/legal/PolicyAcceptanceScreen.tsx');
  assert.match(policy, /if \(saving\) return;/);
  assert.match(policy, /aria-busy=\{saving \|\| undefined\}/);
  assert.match(policy, /policy\.gate\.saving/);
});

test('Invites, imports and restores cannot send twice from a double click', () => {
  const invite = read('src/components/dashboard/InviteAccountantCard.tsx');
  assert.match(invite, /if \(busy \|\| pending\.current\) return;/);
  assert.match(invite, /pending\.current = true/);
  assert.match(invite, /aria-busy=\{busy \|\| undefined\}/);

  const account = read('src/components/platform/settings/AccountArchive.tsx');
  assert.match(account, /if \(busy \|\| importPending\.current\) return failed/);
  assert.match(account, /importPending\.current = true/);
  assert.match(account, /busy === 'import'/);

  const price = read('src/components/platform/settings/PriceListImportView.tsx');
  assert.match(price, /if \(savePending\.current\) return;/);
  assert.match(price, /savePending\.current = true/);

  const xero = read('src/components/platform/settings/XeroDocumentsImport.tsx');
  assert.match(xero, /if \(!preview\.payloads\.length \|\| !canImport \|\| savingRef\.current\) return;/);
  assert.match(xero, /savingRef\.current = true/);
  assert.match(xero, /aria-busy=\{saving \|\| undefined\}/);

  const iif = read('src/components/platform/settings/ImportIifTransactions.tsx');
  assert.match(iif, /if \(pending === 0 \|\| importing \|\| runRef\.current\) return failed/);
  assert.match(iif, /aria-busy=\{importing \|\| idsLoading \|\| undefined\}/);

  const iifClasses = read('src/components/platform/settings/ImportIifClasses.tsx');
  assert.match(iifClasses, /if \(busy \|\| pending\.current \|\| !preview/);
  assert.match(iifClasses, /pending\.current = true/);
  assert.match(iifClasses, /aria-busy=\{busy \|\| undefined\}/);

  const importSettings = read('src/components/platform/settings/ImportSettings.tsx');
  assert.match(importSettings, /aria-busy=\{busyAction === 'check' \|\| undefined\}/);
  assert.match(importSettings, /aria-busy=\{busyAction === 'import' \|\| undefined\}/);
  assert.match(importSettings, /aria-busy=\{busyAction === 'undo' \|\| undefined\}/);
});

test('Dialogs cannot close while saving and keep focus in their panels', () => {
  const statement = read('src/components/ledger/StatementImporter.tsx');
  assert.match(statement, /const closeImporter = \(\) => \{ if \(importPending\.current\) return; onClose\(\); \};/);
  assert.match(statement, /importPending\.current = true/);
  assert.match(statement, /tabIndex=\{0\}/);

  const qbo = read('src/components/migration/QBOMigrationWizard.tsx');
  assert.match(qbo, /if \(processingRef\.current\) return;/);
  assert.match(qbo, /const closeWizard = \(\) => \{ if \(processingRef\.current\) return; onClose\(\); \};/);
  assert.match(qbo, /onClose: closeWizard/);

  const newWorkspace = read('src/components/layout/NewWorkspaceDialog.tsx');
  assert.match(newWorkspace, /const close = \(\) => \{ if \(busy \|\| saving\.current\) return; guardedClose\(\); \};/);

  const backup = read('src/components/platform/settings/BackupExportSettings.tsx');
  assert.match(backup, /disabled=\{!canRestore \|\| reading\} loading=\{reading\}/);
  assert.match(backup, /const closeRestore = \(\) => \{ if \(!restorePending\.current\) setRestoreFile\(null\); \};/);
  assert.match(backup, /tabIndex=\{0\}/);
});

test('Low roles see the refusal before any refused action is offered', () => {
  assert.match(read('src/components/onboarding/SetupWizard.tsx'), /if \(role !== 'owner' && role !== 'accountant'\)/);
  assert.match(read('src/components/onboarding/OpeningBalancesSetup.tsx'), /if \(!workspace \|\| \(role !== 'owner' && role !== 'accountant'\)\) return null/);
  assert.match(read('src/components/platform/settings/ImportSettings.tsx'), /if \(role === 'viewer'\)/);
  assert.match(read('src/components/platform/settings/PriceListImportView.tsx'), /const canChange = role === 'owner' \|\| role === 'accountant'/);
  assert.match(read('src/components/platform/settings/XeroDocumentsImport.tsx'), /const canImport = role !== 'viewer'/);
  assert.match(read('src/components/platform/settings/BackupExportSettings.tsx'), /role === 'owner'/);
});

test('Sign-in failures never log the raw credential error', () => {
  const app = read('src/App.tsx');
  assert.doesNotMatch(app, /console\.error\(["'](?:Google Sign-In failed|Signup failed|Passkey sign-in failed|Login failed):["'],\s*e\)/);
  assert.match(app, /console\.error\("Login failed:", \(e as \{ code\?: string \}\)\?\.code \|\| 'unknown'\)/);
  const auth = read('src/core/auth/AuthScreen.tsx');
  assert.doesNotMatch(auth, /console\.(?:log|error|warn)\(/);
  assert.doesNotMatch(auth, /searchParams\.(?:set|append)\([^)]*(?:password|code)/i);
});
