/**
 * Area walk #10 guard: Dashboard/Home and Search/Navigation real-fault ratchets.
 *
 * Each check keeps today's remaining offenders as an exact set. Fixing one means removing it
 * from the set here; adding a new offender fails. WorkspaceExportDialog's keyboard stop is the
 * one agreed follow-up leftover.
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
 * Files in this walk's scope. InviteAccountantCard is intentionally left to open PR #1999
 * (walk #9), which already changes its waiting state.
 */
const areaFiles = [
  'src/components/Dashboard.tsx',
  ...walk('src/components/dashboard').filter(file => !file.endsWith('/InviteAccountantCard.tsx')),
  'src/areas/work/ui/TasksView.tsx',
  'src/components/layout/CommandPalette.tsx',
  'src/components/layout/FeatureSearchResults.tsx',
  'src/components/layout/Sidebar.tsx',
  'src/components/layout/AllToolsMenu.tsx',
  'src/components/layout/MostUsedGroup.tsx',
  'src/components/layout/BookmarksGroup.tsx',
  'src/components/layout/ModuleSubNav.tsx',
  'src/components/layout/PinnedPagesBar.tsx',
  'src/components/layout/Breadcrumbs.tsx',
  'src/components/layout/MainViewSwitcher.tsx',
  'src/components/layout/QuickCreateMenu.tsx',
  'src/components/layout/CommandPortal.tsx',
  'src/components/layout/BottomNav.tsx',
  'src/components/layout/Header.tsx',
].filter(file => fs.existsSync(path.join(root, file)));

/** Waiting controls in these areas that still lack aria-busy. Only shrinks. */
const WAITING_LEFTOVERS: Record<string, number> = {};

/**
 * Scrollable panels that still lack a keyboard stop. Only shrinks.
 * WorkspaceExportDialog is the agreed follow-up leftover (its scroll panel keeps no tab stop yet).
 */
const SCROLL_LEFTOVERS: Record<string, number> = {
  'src/components/platform/settings/WorkspaceExportDialog.tsx': 1,
};
const scrollFiles = [...areaFiles, 'src/components/platform/settings/WorkspaceExportDialog.tsx'];

test('Walk 10 waiting controls: exact leftovers that can only shrink', () => {
  const leftovers: Record<string, number> = {};
  for (const file of areaFiles) {
    let count = 0;
    for (const match of read(file).matchAll(/<button\b(?:=>|[^>])*>/g)) {
      const tag = match[0];
      if (/disabled=\{[^}]*(busy|saving|loading|submitting|isPaying|working|pending|processing|reading|importing|restoring|exporting)/i.test(tag)
        && !/aria-busy/.test(tag)) count++;
    }
    if (count) leftovers[rel(file)] = count;
  }
  assert.deepEqual(leftovers, WAITING_LEFTOVERS);
});

test('Walk 10 scrollable panels are keyboard reachable: exact leftovers that can only shrink', () => {
  const leftovers: Record<string, number> = {};
  for (const file of scrollFiles) {
    let count = 0;
    for (const line of read(file).split('\n')) {
      if (/overflow-(?:y-)?auto/.test(line) && !/tabIndex=\{?0\}?/.test(line)) count++;
    }
    if (count) leftovers[rel(file)] = count;
  }
  assert.deepEqual(leftovers, SCROLL_LEFTOVERS);
});

test('Walk 10 dialogs use the shared focus owner: exact leftovers that can only shrink', () => {
  const leftovers = areaFiles
    .filter(file => /<[^>]*role=["']dialog["']/.test(read(file)) && !/useDialog\(/.test(read(file)))
    .map(rel);
  assert.deepEqual(leftovers, []);
});

test('Dashboard and home: a viewer is not offered a refused entry action, and waiting controls say so and are busy', () => {
  const dashboard = read('src/components/Dashboard.tsx');
  assert.match(dashboard, /const addEntryRefusal = role === 'viewer' \? accessWords\('pageAccess\.editRefused'\) : '';/);
  assert.match(dashboard, /disabled=\{role === 'viewer'\}/);
  assert.match(dashboard, /title=\{addEntryRefusal \|\| undefined\}/);
  assert.match(dashboard, /aria-label=\{addEntryRefusal \?/);

  const widgets = read('src/components/dashboard/DashboardWidgets.tsx');
  assert.match(widgets, /if \(!workspace \|\| rolePending\.current\) return;/);
  assert.match(widgets, /rolePending\.current = true;/);
  assert.match(widgets, /aria-busy=\{roleSaving \|\| undefined\}/);
  assert.match(widgets, /dashboardWidgets\.savingLayout/);
  assert.match(widgets, /\{role === 'owner' &&/);

  const bank = read('src/components/dashboard/BankFeedHealth.tsx');
  assert.match(bank, /aria-busy=\{busy \|\| undefined\}/);
  assert.match(bank, /onBusy\(true\)/);
  assert.match(bank, /onBusy\(false\)/);
});

test('Tasks list: giving, ticking and removing guard double actions and mark their waiting state', () => {
  const tasks = read('src/areas/work/ui/TasksView.tsx');
  assert.match(tasks, /if \(busy \|\| givePending\.current\) return;/);
  assert.match(tasks, /givePending\.current = true;/);
  assert.match(tasks, /aria-busy=\{busy \|\| undefined\}/);
  assert.match(tasks, /tasksView\.giving/);
  assert.match(tasks, /if \(taskPending\.current\) return;/);
  assert.match(tasks, /aria-busy=\{taskBusy === t\.id \|\| undefined\}/);
  assert.match(tasks, /tasksView\.removing/);
  assert.match(tasks, /role="region" aria-label=\{words\('tasksView\.tasks'\)\} tabIndex=\{0\}/);
});

test('Command palette: a viewer gets no write intent or quick-entry, and close waits for running work', () => {
  const palette = read('src/components/layout/CommandPalette.tsx');
  assert.match(palette, /if \(role === 'viewer' \|\| exactMatches\.length\) return \{ type: 'unknown', displaySummary: '' \};/);
  assert.match(palette, /if \(role === 'viewer' \|\| !parsedIntent \|\| parsedIntent\.type === 'unknown' \|\| executingRef\.current\) return;/);
  assert.match(palette, /SYSTEM_COMMANDS\.filter\(cmd => !\(role === 'viewer' && cmd\.id === 'quick-entry'\)\)/);
  assert.match(palette, /const closePalette = useCallback\(\(\) => \{ if \(executingRef\.current\) return; onClose\(\); \}, \[onClose\]\);/);
  assert.match(palette, /useDialog\(closePalette, isOpen\)/);
  assert.match(palette, /onClick=\{closePalette\}/);
  assert.match(palette, /executingRef\.current = true;/);
  assert.match(palette, /aria-busy=\{isExecuting \|\| undefined\}/);
  assert.match(palette, /commandPalette\.running/);
  assert.match(palette, /role="region" aria-label=\{words\('commandPalette\.results'\)\} tabIndex=\{0\}/);
  assert.match(palette, /<div role="status" className="p-16 text-center text-\[var\(--muted\)\]">/);
});

test('Search and navigation: no-result, missing-record and role-refusal states say so plainly', () => {
  assert.match(read('src/components/layout/FeatureSearchResults.tsx'), /role="status"[^>]*>\{emptyText \|\| t\('search\.noResults'\)\}/);
  assert.match(read('src/components/layout/MainViewSwitcher.tsx'), /role="alert"/);
  assert.match(read('src/components/layout/MainViewSwitcher.tsx'), /pageAccessMessage\(denial, language\)/);
  assert.match(read('src/components/common/LinkedRecordPage.tsx'), /direct\.status === 'missing'[\s\S]*linked\.missing/);
  assert.match(read('src/areas/work/ui/ProjectRecordPage.tsx'), /projectRecordPage\.projectWasNotFoundThese/);
  assert.match(read('src/components/common/PartyDetailView.tsx'), /partyDetailView\.notFound/);
});

test('Back and forward clear a deep-linked record when returning to the same tab', () => {
  const store = read('src/stores/useUIStore.ts');
  assert.match(store, /if \(tab && \(state\.activeTab !== tab \|\| record \|\| create \|\| state\.newRecord \|\| state\.focusRecord \|\| sub\)\) \{/);
});

test('Charts and list panels keep keyboard reach, names and currency per amount', () => {
  const trend = read('src/components/dashboard/DashboardTrendChart.tsx');
  assert.match(trend, /role="img"/);
  assert.match(trend, /aria-label=\{t\('dashboardTrendChart\.last12MonthsValuesAvailable'/);
  assert.match(trend, /role="region" aria-label=\{t\('dashboardTrendChart\.monthlyValues'\)\} tabIndex=\{0\}/);
  assert.match(trend, /<RowTable/);
  assert.match(trend, /formatCurrency\(month\.cents, currency\)/);

  const practice = read('src/components/dashboard/PracticeView.tsx');
  assert.match(practice, /<p role="status" className="text-sm text-\[var\(--muted\)\]">\{t\('dashboardWidgets\.loading2'\)\}<\/p>/);
  assert.match(practice, /<div role="region" aria-label=\{t\('practiceView\.allMyBooks'\)\} tabIndex=\{0\} className="overflow-x-auto">/);

  assert.match(read('src/components/layout/Sidebar.tsx'), /<div role="region" aria-label=\{words\('sidebar\.mainNavigation'\)\} tabIndex=\{0\} className="flex-1 overflow-y-auto custom-scrollbar/);

  const widgets = read('src/components/dashboard/DashboardWidgets.tsx');
  assert.match(widgets, /billsDueThisWeek\(scoped\.bills, getLocalDateISO\(\), currency\)/);
  assert.match(widgets, /formatCurrency\(item\.amountDueCents, item\.currency\)/);
  assert.match(widgets, /baseAbsoluteTotal\(tx, currency\), currency/);
});

test('Customer screens in this walk show no real cost, markup or provider price', () => {
  const bad = areaFiles.filter(file => /unitCostCents|markup|providerPrice|provider_price|purchaseCost/i.test(read(file))).map(rel);
  assert.deepEqual(bad, []);
});
