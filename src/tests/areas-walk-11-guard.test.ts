/**
 * Area walk #11 guard: Fixed Assets and Multi-company real-fault ratchets.
 *
 * Each check keeps today's remaining offenders as an exact set. Fixing one means removing it
 * from the set here; adding a new offender fails.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');

const assetFiles = [
  'src/areas/assets/ui/FixedAssetsView.tsx',
  'src/areas/assets/ui/DisposeAssetDialog.tsx',
  'src/areas/assets/ui/TransferAssetDialog.tsx',
  'src/areas/assets/ui/ConstructionActions.tsx',
  'src/areas/assets/ui/MaintenanceLog.tsx',
  'src/areas/assets/ui/AssetLabels.tsx',
  'src/areas/assets/ui/DepreciationScheduleTable.tsx',
  'src/components/reporting/AssetRegisterReportView.tsx',
  'src/components/reporting/DepreciationLedgerReportView.tsx',
  'src/components/common/AttachmentsPanel.tsx',
];
const multiCompanyFiles = [
  'src/components/layout/WorkspaceSwitcher.tsx',
  'src/components/layout/NewWorkspaceDialog.tsx',
  'src/components/reporting/GroupDashboardView.tsx',
  'src/components/reporting/GroupSummaryReportView.tsx',
  'src/components/reporting/Reports.tsx',
  'src/components/finance/Consolidation.tsx',
  'src/components/platform/settings/GroupsSettings.tsx',
];
const areaFiles = [...assetFiles, ...multiCompanyFiles];

/** Waiting controls in the walked areas that still lack aria-busy. Only shrinks. */
const WAITING_LEFTOVERS: Record<string, number> = {};

/** Scrollable lists without keyboard reach. Only shrinks. */
const SCROLL_LEFTOVERS: Record<string, number> = {};

test('Fixed Assets and Multi-company waiting controls: exact leftovers that can only shrink', () => {
  const leftovers: Record<string, number> = {};
  for (const file of areaFiles) {
    let count = 0;
    for (const match of read(file).matchAll(/<button\b[^>]*>/g)) {
      const tag = match[0];
      if (/disabled=\{[^}]*(busy|saving|loading|submitting|working|pending|sending|processing|posting|creating|deleting|exporting|running|tagging|filling|undoing)/i.test(tag) && !/aria-busy/.test(tag)) count++;
    }
    if (count) leftovers[file] = count;
  }
  assert.deepEqual(leftovers, WAITING_LEFTOVERS);
});

test('Fixed Assets and Multi-company scrollable lists are keyboard reachable: exact leftovers that can only shrink', () => {
  const leftovers: Record<string, number> = {};
  for (const file of areaFiles) {
    let count = 0;
    for (const match of read(file).matchAll(/<[a-zA-Z][^>]*\boverflow-(?:x|y)-auto\b[^>]*>/g)) {
      if (!/tabIndex=\{?0\}?/.test(match[0])) count++;
    }
    if (count) leftovers[file] = count;
  }
  assert.deepEqual(leftovers, SCROLL_LEFTOVERS);
});

test('Refused actions are not shown as available', () => {
  const construction = read('src/areas/assets/ui/ConstructionActions.tsx');
  assert.match(construction, /const canAddCost = role === 'owner' \|\| role === 'accountant'/);
  assert.match(construction, /\{canAddCost && \(\s*<button[\s\S]*?addCost'\)/);
  assert.match(read('src/areas/assets/commands/assets.ts'), /name: 'asset\.costaddition'[\s\S]*?roles: ACCOUNTANTS/);
  assert.match(construction, /\{canWrite && \(\s*<button[\s\S]*?placeService'\)/);
});

test('Dialogs cannot close or submit twice while saving', () => {
  const fixed = read('src/areas/assets/ui/FixedAssetsView.tsx');
  assert.match(fixed, /const requestCloseAddAsset = \(\) => \{ if \(saving \|\| savingRef\.current\) return; closeAddAsset\(\); \}/);
  assert.match(fixed, /if \(savingRef\.current\) return;/);
  assert.match(fixed, /useDialog\(requestCloseAddAsset, isAdding\)/);
  for (const file of ['src/areas/assets/ui/DisposeAssetDialog.tsx', 'src/areas/assets/ui/TransferAssetDialog.tsx']) {
    const source = read(file);
    assert.match(source, /const requestClose = \(\) => \{ if \(saving \|\| savingRef\.current\) return; guardedClose\(\); \}/);
    assert.match(source, /if \(savingRef\.current \|\| validation\) return;/);
    assert.match(source, /useDialog\(requestClose, true\)/);
  }
  const construction = read('src/areas/assets/ui/ConstructionActions.tsx');
  assert.match(construction, /const closeDialog = \(\) => \{ if \(busy \|\| pending\.current\) return; guardedClose\(\); \}/);
  assert.match(construction, /useDialog\(closeDialog, mode !== ''\)/);
  const newBooks = read('src/components/layout/NewWorkspaceDialog.tsx');
  assert.match(newBooks, /const close = \(\) => \{ if \(busy \|\| busyRef\.current\) return; guardedClose\(\); \}/);
  assert.match(newBooks, /if \(busyRef\.current \|\| !name\.trim\(\)\) return;/);
  assert.match(newBooks, /useDialog\(close, true\)/);
});

test('A depreciation run cannot post twice from one click, and future months are blocked', () => {
  const fixed = read('src/areas/assets/ui/FixedAssetsView.tsx');
  assert.match(fixed, /if \(!workspace\?\.id \|\| runningRef\.current \|\| !monthHasEnded\(runMonth, today\)\) return;/);
  assert.match(fixed, /runningRef\.current = true;/);
  assert.match(fixed, /function monthHasEnded\(month: string, today: string\): boolean/);
  assert.match(fixed, /disabled=\{running \|\| dueForRun\.length === 0 \|\| !monthHasEnded\(runMonth, today\)\} aria-busy=\{running\}/);
});

test('After a workspace switch no old company figures stay and late answers do not paint them', () => {
  const dashboard = read('src/components/reporting/GroupDashboardView.tsx');
  assert.match(dashboard, /const invalidate = \(\) => \{\s*requestSeq\.current \+= 1;\s*setDashboard\(null\);\s*setError\(''\);/);
  assert.match(dashboard, /if \(seq !== requestSeq\.current\) return;/);
  const summary = read('src/components/reporting/GroupSummaryReportView.tsx');
  assert.match(summary, /const clearSummary = \(clearMembers = false\) => \{\s*setSummary\(null\);/);
  assert.match(summary, /onChange=\{e => \{ setGroupId\(e\.target\.value\); clearSummary\(true\); \}\}/);
  assert.match(read('src/areas/assets/ui/useServerAssetRegister.ts'), /depreciationLedger\(inWorkspace\(assets, workspaceId\), inWorkspace\(transactions, workspaceId\), from, to\)/);
  const reports = read('src/components/reporting/Reports.tsx');
  assert.match(reports, /const workspaceName = useAuthStore\(s => s\.getCurrentWorkspace\(\)\?\.name \|\| ''\);/);
  assert.match(reports, /\{workspaceName && <p className="text-sm font-semibold"><bdi>\{workspaceName\}<\/bdi><\/p>\}/);
  assert.match(reports, /\{workspaceName && <><bdi>\{workspaceName\}<\/bdi>\{' · '\}<\/>\}/);
});

test('Every amount input in Fixed Assets shows its own currency, and labels are translated', () => {
  const fixed = read('src/areas/assets/ui/FixedAssetsView.tsx');
  assert.match(fixed, /\{workspace\?\.currency \|\| bookCurrency\}<\/span>/);
  assert.match(fixed, /words\(p\.gainLossCents > 0 \? 'fixedAssetsView\.gain' : 'fixedAssetsView\.loss'\)/);
  assert.match(fixed, /words\(asset\.disposalGainLossCents > 0 \? 'fixedAssetsView\.gain' : 'fixedAssetsView\.loss'\)/);
  assert.match(read('src/areas/assets/ui/DisposeAssetDialog.tsx'), /<span className="text-xs text-\[var\(--muted\)\]">\{currency\}<\/span>/);
  assert.match(read('src/areas/assets/ui/ConstructionActions.tsx'), /<span className="text-xs text-\[var\(--muted\)\]">\{currency\}<\/span>/);
  assert.match(read('src/areas/assets/ui/MaintenanceLog.tsx'), /<span className="text-xs text-\[var\(--muted\)\]">\{currency\}<\/span>/);
  assert.match(read('src/areas/assets/ui/DepreciationScheduleTable.tsx'), /y\.posted \? t\('depreciationScheduleTable\.posted'\) : t\('depreciationScheduleTable\.notYet'\)/);
});

test('Group actions are guarded and marked busy, and report share controls name the currency context', () => {
  const groups = read('src/components/platform/settings/GroupsSettings.tsx');
  assert.match(groups, /const run = async \(what: \(\) => Promise<unknown>, done: string, action: string\) => \{\s*if \(busy\) return;/);
  assert.match(groups, /aria-busy=\{working === 'share' \|\| undefined\}/);
  assert.match(groups, /aria-busy=\{working === `leave:\$\{g\.id\}` \|\| undefined\}/);
  assert.match(groups, /aria-busy=\{working === `remove:\$\{g\.id\}` \|\| undefined\}/);
  assert.match(groups, /onClick=\{\(\) => void save\(\)\}[^>]*aria-busy=\{working === 'save' \|\| undefined\}/);
  const summary = read('src/components/reporting/GroupSummaryReportView.tsx');
  assert.match(summary, /aria-busy=\{filling === currency\}/);
  assert.match(summary, /\{filling === currency \? reportText\('r\.loading', 'Loading…'\)/);
  assert.match(summary, /<legend[^>]*>\{reportText\('r\.1', '1'\)\} \{currency\} \{reportText\('r\.in', 'in'\)\} \{reportCurrency\}<\/legend>/);
});

test('No customer screen shows a real cost, markup or provider price', () => {
  const customerFiles = ['src/components/customers/CustomersView.tsx', 'src/components/sales/CustomerDetailsPanel.tsx']
    .filter(file => fs.existsSync(path.join(root, file)));
  const leftovers = customerFiles.filter(file => /providerPrice|\bmarkup\b|realCost|providerCost|purchaseCost/.test(read(file)));
  assert.deepEqual(leftovers, []);
});
