/**
 * Architectural contract for the consolidated LedgerFlow design system (docs/DESIGN_SYSTEM.md).
 *
 * These are source-level guards against recreating competing systems: a second selected-state
 * treatment, a second expandable-section treatment, forced card heights, physical-direction
 * classes in the RTL dashboard drawer, or the old split dashboard refresh. Rendered behaviour is
 * covered by the focused component tests (dashboard-refresh-snapshot, widget-refresh,
 * record-details-launcher, business-menu, d25-component-gallery, theme-contrast-pairs).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readScreenSource } from './helpers/screenSource';
import { allScreenFiles } from '../../scripts/source-sets.mjs';

const read = (path: string) => readScreenSource(path);
const css = read('src/index.css');
const widgets = read('src/components/dashboard/DashboardWidgets.tsx');
const trend = read('src/components/dashboard/DashboardTrendChart.tsx');
const dashboard = read('src/components/Dashboard.tsx');
const checklist = read('src/components/dashboard/FirstWeekChecklist.tsx');
const savedViews = read('src/components/ui/SavedViewsBar.tsx');
const quickCreate = read('src/components/layout/QuickCreateMenu.tsx');
const expandable = read('src/components/ui/ExpandableSection.tsx');
const asyncButton = read('src/components/ui/AsyncButton.tsx');

test('authoritative tokens define the reference scale and are used by shared classes', () => {
  for (const token of [
    '--lf-space-1: 0.25rem', '--lf-space-2: 0.5rem', '--lf-space-3: 0.75rem', '--lf-space-4: 1rem',
    '--lf-space-6: 1.5rem', '--lf-space-8: 2rem', '--lf-space-12: 3rem',
    '--lf-control-height: 2.75rem', '--lf-control-height-compact: 2.25rem',
    '--lf-control-radius: 0.5rem', '--lf-card-radius: 0.75rem',
    '--lf-button-text: 0.875rem', '--lf-body-text: 0.875rem',
    '--lf-icon-sm: 1rem', '--lf-icon-md: 1.125rem',
    '--lf-border-width: 1px', '--lf-transition-fast: 150ms',
  ]) {
    assert.ok(css.includes(token), `missing design token ${token}`);
  }
  // One button family: 44px standard height, 8px radius, 14px text, 500 weight, 8px gap, 150ms.
  const family = css.match(/\.btn-primary, \.btn-tonal, \.btn-quiet, \.btn-danger, \.btn-icon\s*\{([^}]*)\}/s);
  assert.ok(family, 'all button variants share one base rule');
  for (const expected of ['min-h-11', 'rounded-lg', 'text-[0.875rem]', 'font-medium', 'gap-2', 'duration-150']) {
    assert.ok(family[1].includes(expected), `button base rule must keep ${expected}`);
  }
  for (const variant of ['.btn-primary', '.btn-tonal', '.btn-quiet', '.btn-danger']) {
    assert.ok(css.includes(variant), `${variant} is an approved button variant`);
  }
  const input = css.match(/\.input-field\s*\{([^}]*)\}/s);
  assert.ok(input && input[1].includes('min-h-11') && input[1].includes('rounded-lg') && input[1].includes('text-[0.875rem]'),
    'inputs share the 44px height, 8px radius and 14px text');
});

test('selected states use one balanced treatment: no heavy underline, inset border, side rail or scale', () => {
  const selected = css.match(/\.option-state:where\(\[aria-pressed="true"\][^{]*\{([^}]*)\}/s);
  assert.ok(selected, 'the shared selected rule exists');
  assert.match(selected[1], /background-color:\s*var\(--brass-soft\)/);
  assert.match(selected[1], /border-color:\s*var\(--brass\)/);
  assert.match(selected[1], /font-weight:\s*600/);
  assert.match(selected[1], /text-decoration-line:\s*none/);
  assert.match(selected[1], /box-shadow:\s*none/);
  assert.doesNotMatch(css, /\.option-state[^{]*\{[^}]*(?:inset\s+0\s+0\s+0\s+1px|scale\()/s);
  assert.doesNotMatch(savedViews, /scale-\[1\.02\]/, 'saved views must not change size on selection');
  assert.doesNotMatch(savedViews, /text-white/, 'selected navigation uses theme foreground tokens');
  assert.match(savedViews, /option-state/, 'saved views use the shared selected-state class');
});

test('expandable sections share one primitive with a visible chevron and native disclosure', () => {
  assert.match(expandable, /<details/);
  assert.match(expandable, /<summary/);
  assert.match(expandable, /DisclosureChevron/);
  assert.match(expandable, /ChevronRight/);
  assert.match(expandable, /rtl:rotate-180/);
  assert.match(expandable, /lf-expandable-summary/);
  assert.match(expandable, /aria-hidden="true"/);
  assert.match(css, /\.lf-expandable-summary\s*\{[^}]*min-h-11/s);
  assert.match(css, /\.lf-expandable-summary\s*\{[^}]*hover:bg-\[var\(--elevated\)\]/s);
  // The dashboard's guide, planner, More, Customize widgets and first-week checklist use it.
  assert.ok(dashboard.includes('<ExpandableSection'), 'dashboard guide/planner use ExpandableSection');
  assert.doesNotMatch(dashboard, /<details className="group border-t/, 'no bespoke dashboard expandable sections');
  assert.ok(checklist.includes('ExpandableSection'), 'first-week checklist uses ExpandableSection');
  assert.ok(widgets.includes('<ExpandableSection title="More"'), 'More uses ExpandableSection');
  assert.ok(widgets.includes('<ExpandableSection title="Customize widgets"'), 'Customize widgets uses ExpandableSection');
});

test('disclosure arrows share one rule: closed points right (left in Hebrew), open points down', () => {
  assert.match(expandable, /open\s*\?\s*<ChevronDown[\s\S]*?:\s*<ChevronRight[\s\S]*?rtl:rotate-180/);
  for (const file of [
    'src/components/ui/ExpandableSection.tsx', 'src/components/layout/AllToolsMenu.tsx',
    'src/components/purchases/PurchaseOrdersView.tsx', 'src/components/reporting/StatementChangePanel.tsx',
    'src/components/common/CommandForm.tsx', 'src/components/ledger/JournalView.tsx',
    'src/components/ledger/PivotSheetView.tsx', 'src/components/ledger/AccountGroupControls.tsx',
    'src/components/forensics/AuditTrail.tsx', 'src/components/support/SupportView.tsx',
    'src/components/ui/SavedViewsBar.tsx', 'src/components/admin/AuditLogViewer.tsx',
  ]) {
    assert.match(read(file), /DisclosureChevron|ExpandableSection/, `${file} uses the shared disclosure arrow rule`);
  }
});

test('dashboard refresh is one atomic snapshot shared by summary cards and widgets', () => {
  assert.doesNotMatch(widgets, /widgetSnapshots/, 'the per-widget refresh map is retired');
  assert.match(widgets, /interface DashboardSnapshot/);
  assert.match(widgets, /freshSnapshotValue/);
  assert.match(widgets, /SNAPSHOT_REFS/);
  assert.doesNotMatch(widgets, /activeSnapshot|sameRefs\(/, 'per-collection freshness replaces whole-snapshot invalidation');
  assert.match(widgets, /SUMMARY_KEYS/);
  const summaryStart = widgets.indexOf('aria-label="Dashboard at a glance"');
  const summaryBlock = widgets.slice(summaryStart, widgets.indexOf('{viewsBar}', summaryStart));
  assert.ok(summaryBlock.includes('summaryReady ? formatCurrency(item.cents ?? 0, currency)'));
  assert.doesNotMatch(summaryBlock, /state\.transactions|useLedgerStore\.getState\(\)\.transactions/, 'summary does not bypass the effective snapshot');
  // Failed or partial refresh: report and stop before committing any snapshot.
  assert.match(widgets, /if \(failedKeys\.length\)[\s\S]*?setRefreshError[\s\S]*?return;/);
  assert.doesNotMatch(widgets, /Object\.keys\(updates\)/);
  // One serializable server snapshot, with separate reads only as a fallback.
  assert.match(widgets, /\/api\/v1\/balances\/dashboard-snapshot/);
  assert.match(widgets, /liveRefs: startedRefs/);
  assert.match(widgets, /snapshot\.liveRefs\[SNAPSHOT_REFS\[key\]\] === liveRefs\[SNAPSHOT_REFS\[key\]\]/);
  // Opening balances apply to the effective (snapshot) transactions and the cut-off day fingerprint.
  assert.match(widgets, /foldServerOpening\(scoped\.transactions, effectiveOpening\)/);
  assert.match(widgets, /openingDayFingerprint\(scoped\.transactions, opening\.asOf\)/);
  assert.match(widgets, /openingMismatch/);
  // A successful refresh recovers from the initial loading state; Refresh stays available when every widget is hidden.
  assert.match(widgets, /const summaryReady = valid && data && !partial\.length && \(isGuest \|\| PARTIAL_KEYS\.every\(key => loaded\[key\] \|\| freshFromSnapshot\(key\)\)\)/);
  assert.match(widgets, /disabled=\{isGuest \|\| refreshing\}/);
  assert.match(widgets, /data-testid="dashboard-refresh-error"/);
});

test('dashboard layout follows proportion and hierarchy without forced equal heights or physical-direction styles', () => {
  assert.doesNotMatch(widgets, /items-stretch/, 'no forced equal-height card rows for unrelated widgets');
  assert.doesNotMatch(widgets, /h-full border border-\[var\(--line\)\]/, 'cards size to their content');
  assert.ok(widgets.includes('items-start'), 'widget rows align at the top and keep natural heights');
  assert.ok(widgets.includes('Open ${LABELS[id]} details'), 'KPI chart details have a visible opener');
  // Drawer uses logical RTL-safe classes and readable chart labels.
  assert.doesNotMatch(trend, /right-0|border-l\b|text-left/, 'dashboard chart drawer uses logical start/end direction');
  assert.ok(trend.includes('end-0') && trend.includes('border-s'));
  assert.ok(trend.includes('text-start'));
  assert.doesNotMatch(trend, /fontSize=\{8\}/, 'chart labels stay readable');
  assert.ok(trend.includes('fontSize={10}') && trend.includes('fontSize={11}'));
});

test('legacy conventions stay retired across all components', () => {
  const files = [...allScreenFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => /\.(ts|tsx)$/.test(f)), 'src/components/ui/LoadingState.tsx'].filter((file, index, all) => all.indexOf(file) === index);
  const sources = files.map(file => ({ file, text: read(file) }));
  assert.deepEqual(sources.filter(({ text }) => /\bbtn-secondary\b/.test(text)).map(({ file }) => file), [],
    'btn-secondary is undefined; secondary buttons use btn-tonal');
  assert.deepEqual(sources.filter(({ text }) => /rounded-\[32px\]/.test(text)).map(({ file }) => file), [],
    'legacy 32px radius is retired; use rounded-lg (controls) or rounded-xl (cards)');
  assert.deepEqual(sources.filter(({ file, text }) => !file.endsWith('src/components/ui/ExpandableSection.tsx') && /<details\b/.test(text)).map(({ file }) => file), [],
    'section disclosures use the shared ExpandableSection primitive');
  assert.match(css, /\.btn-danger\s*\{[^}]*var\(--neg\)/s, 'destructive buttons use the semantic negative token');
});

test('shell overlays and navigation use logical RTL-safe utilities and semantic action tokens', () => {
  const shellFiles = [
    'src/components/layout/CommandPalette.tsx', 'src/components/layout/NotificationDrawer.tsx',
    'src/components/layout/WorkspaceSwitcher.tsx', 'src/components/layout/BookmarksGroup.tsx',
    'src/components/layout/Header.tsx', 'src/components/layout/PinnedPagesBar.tsx', 'src/core/layout/RootLayout.tsx',
  ];
  const physical = /\b(?:ml|mr|pl|pr)-[0-9]|\bleft-[0-9]|\bright-[0-9]|\btext-left\b|\btext-right\b|\bborder-l\b|\bborder-r\b/;
  for (const file of shellFiles) {
    const source = read(file);
    assert.doesNotMatch(source, physical, `${file} uses logical start/end utilities for RTL`);
    assert.doesNotMatch(source, /\bbg-white\b|\bbg-black\b/, `${file} uses semantic surface/ink tokens, not white/black literals`);
    assert.doesNotMatch(source, /\brounded-2xl\b/, `${file} uses approved control/card radii`);
  }
  const palette = read('src/components/layout/CommandPalette.tsx');
  assert.ok(palette.includes('bg-[var(--on-brass)]/20'), 'command palette badge tints the on-brass foreground');
  assert.doesNotMatch(palette, /text-\[var\(--brass-text\)\]">Instant Command Execution/, 'typed-entry copy on brass uses --on-brass');
  assert.match(css, /html\.high-contrast :where\([^)]*\):focus-visible\s*\{[^}]*outline-width:\s*3px/s,
    'high contrast thickens the shared keyboard focus ring');
});

test('financial figures keep tabular alignment and shared report rules', () => {
  assert.match(css, /td, th, input, output, \.font-mono\s*\{[^}]*font-variant-numeric:\s*tabular-nums/s);
  assert.match(css, /\.report-schedule td\.text-right, \.report-schedule tfoot td\s*\{[^}]*font-variant-numeric:\s*tabular-nums/s);
  assert.match(css, /\.report-schedule tfoot\s*\{[^}]*font-weight:\s*600/s);
});

test('phone quick-create keeps the primary accent and shared controls keep semantic foregrounds', () => {
  const phoneBranch = quickCreate.slice(quickCreate.indexOf('phone\n            ?'), quickCreate.indexOf('hidden md:flex', quickCreate.indexOf('phone\n            ?')));
  assert.ok(phoneBranch.includes('bg-[var(--brass)]'), 'phone + New uses the accent fill');
  assert.ok(phoneBranch.includes('text-[var(--on-brass)]'), 'phone + New uses the semantic foreground pair');
  assert.match(asyncButton, /min-h-11 px-4 py-2 text-sm/);
  assert.match(asyncButton, /rounded-lg font-medium/);
  assert.doesNotMatch(asyncButton, /rounded-xl|text-white|text-black/);
});

test('filled semantic badges keep paired foregrounds and saved-view swatches stay distinct', () => {
  const why = read('src/components/common/CategoryWhyPopover.tsx');
  const pnl = read('src/components/ledger/ProfitAndLossView.tsx');
  const barcode = read('src/areas/assets/ui/AssetBarcode.tsx');
  const manager = read('src/components/ui/SavedViewsManagerModal.tsx');
  const grid = read('src/components/ledger/TransactionGrid.tsx');
  const rowHeightLib = read('src/lib/transactionColumns.ts');
  assert.ok(why.includes('bg-[var(--pos)] text-[var(--on-pos)]'));
  assert.ok(why.includes('bg-[var(--warn)] text-[var(--on-warn)]'));
  assert.doesNotMatch(why, /bg-\[var\(--(pos|warn)\)\]\s+text-\[var\(--\1\)\]/);
  assert.ok(pnl.includes('"bg-[var(--pos)] text-[var(--on-pos)]"'));
  assert.ok(pnl.includes('"bg-[var(--neg)] text-[var(--on-neg)]"'));
  assert.doesNotMatch(pnl, /bg-\[var\(--(pos|neg)\)\]\s+text-\[var\(--\1\)\]/);
  assert.ok(barcode.includes('fill="var(--paper)"') && barcode.includes('fill="var(--paper-ink)"'));
  const presets = manager.match(/const PRESET_COLORS = \[([\s\S]*?)\];/)?.[1] ?? '';
  const colors = [...presets.matchAll(/'(#[0-9a-f]{6})'/g)].map(m => m[1]);
  assert.equal(colors.length, 9, 'all nine saved-view colour presets stay selectable');
  assert.equal(new Set(colors).size, 9, 'saved-view colour presets stay distinct');
  assert.ok(rowHeightLib.includes('return (isCompactMode || isProMode) ? 44 : 52;'), 'compact/Pro row height is 44px for the inline editor');
  assert.ok(grid.includes('const rowHeight = transactionRowHeight(isCompactMode, isProMode)'), 'the virtual list uses the tested row-height helper');
  for (const source of [savedViews, manager]) {
    assert.ok(source.includes('bg-[var(--brass)]/20 text-[var(--brass-text)]'), 'Default badges pair the brass tint with --brass-text');
    assert.doesNotMatch(source, /bg-\[var\(--brass\)\]\/20\s+text-\[var\(--brass\)\]/, 'Default badges must not use --brass on a 20% brass tint');
  }
});
