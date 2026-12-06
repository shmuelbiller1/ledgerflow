/**
 * C-55: every screen in TAX_CAPABILITY_TABLE must show its capability level
 * (Calculation only / Reviewed by an accountant / Filing-ready), from the one shared table.
 *
 * The badge is rendered by the two shell hosts — Reports.tsx for report tabs, MainViewSwitcher
 * for app tabs — except the report screens whose TaxReportFrame already prints its own notice.
 * This is a source-scan guard: it sees every registered screen without booting the whole app,
 * and it fails when a screen joins the capability table without a host that shows the badge
 * (or when a frame screen is added without updating the shell's exclusion set).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TAX_CAPABILITY_TABLE } from '../lib/tax/capability';
import { REPORT_TABS_REGISTRY, VIEW_COMPONENTS } from '../config/registry';

const root = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
const registrySource = read('src/config/registry.tsx');

const reportIds = new Set(REPORT_TABS_REGISTRY.map(tab => tab.id));
const viewIds = new Set(Object.keys(VIEW_COMPONENTS));

test('C-55: every capability screen is registered in a host that shows the badge', () => {
  for (const screenId of Object.keys(TAX_CAPABILITY_TABLE)) {
    assert.ok(
      reportIds.has(screenId) || viewIds.has(screenId),
      `${screenId} must be a REPORT_TABS_REGISTRY or VIEW_COMPONENTS entry so a shell can render its badge`,
    );
  }
});

test('C-55: both shell hosts render the shared TaxCapabilityNotice from the table', () => {
  const reports = read('src/components/reporting/Reports.tsx');
  assert.match(reports, /TAX_CAPABILITY_TABLE\[tab\.id\]/, 'Reports.tsx must gate the badge on the table');
  assert.match(reports, /<TaxCapabilityNotice screenId=\{tab\.id\}/, 'Reports.tsx must render TaxCapabilityNotice');
  const switcher = read('src/components/layout/MainViewSwitcher.tsx');
  assert.match(switcher, /TAX_CAPABILITY_TABLE\[activeTab\]/, 'MainViewSwitcher must gate the badge on the table');
  assert.match(switcher, /<TaxCapabilityNotice screenId=\{activeTab\}/, 'MainViewSwitcher must render TaxCapabilityNotice');
});

test('C-55: the shell skips exactly the screens whose TaxReportFrame prints its own badge', () => {
  const reports = read('src/components/reporting/Reports.tsx');
  const setBlock = reports.match(/FRAME_CAPABILITY_SCREENS[^=]*=\s*new Set\(\[([\s\S]*?)\]\)/);
  assert.ok(setBlock, 'Reports.tsx must declare FRAME_CAPABILITY_SCREENS');
  const shellIds = [...setBlock[1].matchAll(/'([\w-]+)'/g)].map(match => match[1]).sort();

  // Every capability screen whose component renders <TaxReportFrame screenId="…"> must be in the set.
  const byComponent = new Map(REPORT_TABS_REGISTRY.map(tab => [tab.id, tab.componentName]));
  const selfRendered: string[] = [];
  for (const screenId of Object.keys(TAX_CAPABILITY_TABLE)) {
    const componentName = byComponent.get(screenId);
    if (!componentName) continue; // app tabs (VIEW_COMPONENTS) have no report frame
    const lazy = registrySource.match(
      new RegExp(`'${componentName}': lazy\\(\\(\\) => import\\('([^']+)'\\)\\)`),
    );
    assert.ok(lazy, `REPORT_COMPONENTS must lazy-import ${componentName} for ${screenId}`);
    const base = path.resolve(root, 'src/config', lazy[1]);
    const componentPath = [base, `${base}.tsx`, `${base}.ts`].find(candidate => fs.existsSync(candidate));
    assert.ok(componentPath, `component file for ${screenId} (${componentName}) must exist`);
    const componentSource = fs.readFileSync(componentPath, 'utf8');
    if (componentSource.includes('<TaxReportFrame') && componentSource.includes(`screenId="${screenId}"`)) {
      selfRendered.push(screenId);
    }
  }
  assert.deepEqual(
    shellIds,
    selfRendered.sort(),
    'FRAME_CAPABILITY_SCREENS must equal the screens whose component renders TaxReportFrame itself',
  );
});

test('C-55: every tax screen that exports CSV carries the Capability column', () => {
  const byComponent = new Map(REPORT_TABS_REGISTRY.map(tab => [tab.id, tab.componentName]));
  for (const screenId of Object.keys(TAX_CAPABILITY_TABLE)) {
    const componentName = byComponent.get(screenId);
    if (!componentName) continue; // app tabs (Tax Manager, Tax return) have no CSV export here
    const lazy = registrySource.match(
      new RegExp(`'${componentName}': lazy\\(\\(\\) => import\\('([^']+)'\\)\\)`),
    );
    assert.ok(lazy, `REPORT_COMPONENTS must lazy-import ${componentName} for ${screenId}`);
    const base = path.resolve(root, 'src/config', lazy[1]);
    const componentPath = [base, `${base}.tsx`, `${base}.ts`].find(candidate => fs.existsSync(candidate));
    assert.ok(componentPath, `component file for ${screenId} (${componentName}) must exist`);
    const componentSource = fs.readFileSync(componentPath, 'utf8');
    if (!componentSource.includes('downloadCsv(')) continue; // this screen exports nothing
    assert.match(
      componentSource,
      /'Capability'/,
      `${componentName} exports CSV without the C-55 Capability column`,
    );
    assert.match(
      componentSource,
      /taxCapabilityCsvValue\('/,
      `${componentName} exports CSV without a taxCapabilityCsvValue(...) row value`,
    );
  }
});
