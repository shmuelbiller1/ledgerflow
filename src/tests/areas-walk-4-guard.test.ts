/**
 * Area walk #4 guard: Settings and Access real-fault ratchets.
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

const areaFiles = [
  ...walk('src/components/platform/settings'),
  ...walk('src/components/admin'),
  'src/components/platform/GrantManagementPanel.tsx',
  'src/components/platform/AdminOperationsPanel.tsx',
  'src/components/platform/SystemUsersPanel.tsx',
  'src/components/platform/SystemCommandCenter.tsx',
  'src/components/platform/SellerBillingPanel.tsx',
  'src/components/platform/WorkspacePolicyDialog.tsx',
  'src/components/platform/Settings.tsx',
  'src/components/auth/AcceptInviteView.tsx',
  'src/areas/platform/ui/PlatformAdmins.tsx',
].filter(file => fs.existsSync(path.join(root, file)));

/** Waiting controls in Settings and Access that still lack aria-busy. Only shrinks. */
const WAITING_LEFTOVERS: Record<string, number> = {
  'src/components/platform/settings/AccountArchive.tsx': 2,
  'src/components/platform/settings/AlertsSettings.tsx': 1,
  'src/components/platform/settings/AllocationRulesSettings.tsx': 2,
  'src/components/platform/settings/BrandingProfilesSettings.tsx': 1,
  'src/components/platform/settings/BrandingSettings.tsx': 2,
  'src/components/platform/settings/ConnectionKeyCard.tsx': 2,
  'src/components/platform/settings/CorrectHomeCurrency.tsx': 2,
  'src/components/platform/settings/CustomFieldsSettings.tsx': 3,
  'src/components/platform/settings/CustomerGroupsSettings.tsx': 1,
  'src/components/platform/settings/EmailSettings.tsx': 3,
  'src/components/platform/settings/EntityProfileSettings.tsx': 1,
  'src/components/platform/settings/FactsSettings.tsx': 5,
  'src/components/platform/settings/GroupsSettings.tsx': 5,
  'src/components/platform/settings/IifListExport.tsx': 1,
  'src/components/platform/settings/ImportIifClasses.tsx': 1,
  'src/components/platform/settings/ImportIifTransactions.tsx': 1,
  'src/components/platform/settings/ImportSettings.tsx': 4,
  'src/components/platform/settings/MigrationTrialBalanceProof.tsx': 1,
  'src/components/platform/settings/MoveHomeCurrency.tsx': 3,
  'src/components/platform/settings/NumberingSettings.tsx': 1,
  'src/components/platform/settings/OnlinePaymentsSettings.tsx': 3,
  'src/components/platform/settings/PaymentTermsSettings.tsx': 1,
  'src/components/platform/settings/PaymentTypesSettings.tsx': 1,
  'src/components/platform/settings/PriceListImportView.tsx': 3,
  'src/components/platform/settings/PriceListsSettings.tsx': 2,
  'src/components/platform/settings/RememberedChoices.tsx': 3,
  'src/components/platform/settings/RequiredLabelRules.tsx': 1,
  'src/components/platform/settings/ResetLayoutPanel.tsx': 2,
  'src/components/platform/settings/RuleRecordAlone.tsx': 3,
  'src/components/platform/settings/SaftLedgerExport.tsx': 1,
  'src/components/platform/settings/SalesRepsSettings.tsx': 2,
  'src/components/platform/settings/ScheduledReportsSettings.tsx': 4,
  'src/components/platform/settings/StagesSettings.tsx': 1,
  'src/components/platform/settings/TagsSettings.tsx': 2,
  'src/components/platform/settings/TaxProfilesSettings.tsx': 1,
  'src/components/platform/settings/WorkspaceArchiveExport.tsx': 1,
  'src/components/platform/settings/WorkspaceDimensionName.tsx': 1,
  'src/components/platform/settings/XeroDocumentsImport.tsx': 2,
  'src/components/platform/settings/YearEndArchiveExport.tsx': 2,
  'src/components/platform/AdminOperationsPanel.tsx': 14,
  'src/components/platform/SystemUsersPanel.tsx': 4,
  'src/areas/platform/ui/PlatformAdmins.tsx': 2,
};

/** Scrollable panels in Settings and Access that still lack a keyboard stop. Only shrinks. */
const SCROLL_LEFTOVERS: Record<string, number> = {
  'src/components/platform/settings/BackupExportSettings.tsx': 1,
  'src/components/platform/settings/BlueprintSettings.tsx': 3,
  'src/components/platform/settings/DeveloperSettings.tsx': 1,
  'src/components/platform/settings/PriceListsSettings.tsx': 1,
  'src/components/platform/settings/RuleRecordAlone.tsx': 1,
  'src/components/platform/settings/RulesSettingsView.tsx': 3,
  'src/components/platform/settings/SalesRepsSettings.tsx': 1,
  'src/components/platform/settings/WorkspaceExportDialog.tsx': 1,
  'src/components/platform/WorkspacePolicyDialog.tsx': 1,
};

/**
 * Customer screens that still show real AI provider cost or model details. The owner's 27 Dec
 * answer for #1810 is already implemented on the standalone branch ai3/1470-d14-ai-cost-rule;
 * this ratchet only stops the set from growing here.
 */
const AI_COST_LEFTOVERS = [
  'src/components/platform/settings/RecentAssistantTurns.tsx',
  'src/components/platform/settings/UsagePanel.tsx',
];

test('Settings and Access waiting controls: exact leftovers that can only shrink', () => {
  const leftovers: Record<string, number> = {};
  for (const file of areaFiles) {
    let count = 0;
    for (const match of read(file).matchAll(/<button\b(?:=>|[^>])*>/g)) {
      const tag = match[0];
      if (/disabled=\{[^}]*(busy|saving|loading|submitting|isPaying|working|pending)/i.test(tag) && !/aria-busy/.test(tag)) count++;
    }
    if (count) leftovers[rel(file)] = count;
  }
  assert.deepEqual(leftovers, WAITING_LEFTOVERS);
});

test('Settings and Access scrollable panels are keyboard reachable: exact leftovers that can only shrink', () => {
  const leftovers: Record<string, number> = {};
  for (const file of areaFiles) {
    let count = 0;
    for (const line of read(file).split('\n')) {
      if (/overflow-y-auto/.test(line) && !/tabIndex=\{?0\}?/.test(line)) count++;
    }
    if (count) leftovers[rel(file)] = count;
  }
  assert.deepEqual(leftovers, SCROLL_LEFTOVERS);
});

test('Settings and Access dialogs use the shared focus owner', () => {
  const leftovers = areaFiles
    .filter(file => /role=["']dialog["']/.test(read(file)) && !/useDialog\(/.test(read(file)))
    .map(rel);
  assert.deepEqual(leftovers, []);
  const hook = read('src/hooks/useDialog.ts');
  assert.match(hook, /e\.key !== 'Tab'/, 'useDialog handles Tab');
  assert.match(hook, /document\.activeElement === last[\s\S]*first\.focus\(\)/, 'Tab at the last control returns to the first');
  assert.match(hook, /document\.activeElement === first[\s\S]*last\.focus\(\)/, 'Shift+Tab at the first control returns to the last');
});

test('Settings and Access money inputs have no hard-coded 0.00 placeholder', () => {
  const leftovers = areaFiles.filter(file => /placeholder="0\.00"/.test(read(file))).map(rel);
  assert.deepEqual(leftovers, []);
});

test('Settings and Access customer screens show no real AI provider cost: exact leftovers that can only shrink', () => {
  const leftovers = areaFiles
    .filter(file => /assistantAiCostMonth|Cost \(US cents\)|formatCurrency\(cents, 'USD'\)/.test(read(file)))
    .map(rel)
    .sort();
  assert.deepEqual(leftovers, AI_COST_LEFTOVERS);
});

test('Settings and Access role gates match what the server allows', () => {
  const billing = read('src/components/platform/settings/BillingSettings.tsx');
  assert.match(billing, /RequireRole requiredRole="owner" disableOnly tooltip=\{t\('billingSettings\.onlyWorkspaceOwnerCanManage'\)\}>[\s\S]*billingSettings\.updatePaymentMethod/);
  assert.match(billing, /const canSeeSellerBilling = role === 'owner' \|\| role === 'accountant'/);
  assert.match(billing, /aria-busy=\{billingBusy \|\| undefined\}/);

  const seller = read('src/components/platform/SellerBillingPanel.tsx');
  assert.match(seller, /const canManage = role === 'owner'/);
  assert.match(seller, /if \(!canRead\) return null/);
  assert.match(seller, /hidden=\{!canManage\}/);
  assert.match(seller, /sellerBillingPanel\.onlyOwnerCanChangeSettings/);

  const developer = read('src/components/platform/settings/DeveloperSettings.tsx');
  assert.match(developer, /<RequireRole requiredRole="owner">\s*<ConnectedAppsPanel/);

  const security = read('src/components/platform/settings/SecuritySettings.tsx');
  assert.match(security, /const canClosePeriods = hasRoleAtLeast\(useCurrentRole\(\), 'accountant'\)/);
  assert.match(security, /RequireRole requiredRole="accountant" disableOnly tooltip=\{t\('roleDescriptions\.cannotLockPeriodsManageUsers'\)\}/);
  assert.match(security, /disabled=\{!canClosePeriods\}/);

  const grant = read('src/components/platform/GrantManagementPanel.tsx');
  assert.match(grant, /const \{ dialogProps: extendDialogProps, titleId: extendTitleId \} = useDialog\(/);
  assert.match(grant, /\{\.\.\.extendDialogProps\}/);
  assert.match(grant, /const extendSaving = Boolean\(extending && busyGrantId === extending\.grantId\)/);
  assert.match(grant, /if \(!extending \|\| busyGrantId === extending\.grantId\) return/);

  const invite = read('src/components/auth/AcceptInviteView.tsx');
  assert.match(invite, /if \(!token \|\| accepting\) return/);
  assert.match(invite, /aria-busy=\{accepting \|\| undefined\}/);
});
