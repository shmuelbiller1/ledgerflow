/**
 * #1333 P1.9 (OPEN-044) batch 3: Reports and Settings controls.
 *
 * Settings panels and report chrome move their one-off button styles to the shared .btn-*
 * variants, and selected toggles pair .option-state with a shared button variant. Compact report
 * controls (table scroll, export templates and the report period Generate control) stay as they are
 * until the 44px spacing decision. Behavior, submit types, disabled gates, roles and tests remain.
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import fs from 'node:fs';
import { join } from 'node:path';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import ReportEmptyState from '../components/reporting/ReportEmptyState';
import ReportPackDialog from '../components/reporting/reportPack/ReportPackDialog';
import ReportViewsControls from '../components/reporting/ReportViewsControls';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { getSupabase } from '../lib/db/client';
import type { ReportUrlState } from '../lib/reportPermalink';

const source = (relativePath: string) => fs.readFileSync(join(process.cwd(), relativePath), 'utf8');
const hasShared = (relativePath: string, ...classes: string[]) => {
  const text = source(relativePath);
  for (const cls of classes) assert.match(text, new RegExp(`\\b${cls}\\b`), `${relativePath} must render ${cls}`);
  return text;
};
const noOld = (relativePath: string, ...fragments: string[]) => {
  const text = source(relativePath);
  for (const fragment of fragments) assert.equal(text.includes(fragment), false, `${relativePath} still contains ${fragment}`);
};
const selectedPair = (relativePath: string) => {
  const text = hasShared(relativePath, 'option-state');
  assert.match(text, /option-state btn-(primary|tonal|quiet|danger|icon)\b/,
    `${relativePath} must pair .option-state with a shared button variant`);
};

test('P1.9 source: Settings navigation, appearance and email selected controls use shared variants', () => {
  hasShared('src/components/platform/Settings.tsx', 'btn-quiet');
  noOld('src/components/platform/Settings.tsx', 'min-h-11 px-3 underline');
  hasShared('src/components/platform/settings/AppearanceSettings.tsx', 'btn-quiet');
  noOld('src/components/platform/settings/AppearanceSettings.tsx', '"option-state p-3.5 rounded-xl', '"option-state p-5 rounded-xl');
  const emailControls = hasShared('src/components/platform/settings/EmailSettings.tsx', 'btn-primary', 'btn-tonal');
  assert.doesNotMatch(emailControls, /className="btn-(?:primary|tonal|quiet|danger)\b[^"]*\bborder-0\b/,
    'shared buttons in Email settings keep their shared border edge');
  noOld('src/components/platform/settings/EmailSettings.tsx', 'px-4 py-2 rounded-lg bg-[var(--brass)]', 'min-h-11 px-4 py-2 rounded-lg bg-[var(--brass)]');
  for (const file of [
    'src/components/platform/Settings.tsx',
    'src/components/platform/settings/AppearanceSettings.tsx',
    'src/components/platform/settings/EmailSettings.tsx',
    'src/components/platform/settings/BlueprintSettings.tsx',
  ]) selectedPair(file);
});

test('P1.9 source: Settings action panels use shared buttons and keep their gates', () => {
  hasShared('src/components/platform/settings/AccessReviewPanel.tsx', 'btn-tonal');
  noOld('src/components/platform/settings/AccessReviewPanel.tsx', 'min-h-11 px-4 border border-[var(--line)] rounded-xl');
  hasShared('src/components/platform/settings/ActiveSessionsSection.tsx', 'btn-tonal', 'btn-danger', 'btn-quiet');
  noOld('src/components/platform/settings/ActiveSessionsSection.tsx', 'min-h-11 px-4 bg-[var(--surface)]', 'min-h-11 px-5 py-3 bg-[var(--surface)]');
  hasShared('src/components/platform/settings/AllocationRulesSettings.tsx', 'btn-primary', 'btn-tonal', 'btn-quiet');
  noOld('src/components/platform/settings/AllocationRulesSettings.tsx', 'rounded-lg bg-[var(--brass)] px-3 py-1.5', 'hover:underline');
  hasShared('src/components/platform/settings/PriceListsSettings.tsx', 'btn-primary', 'btn-tonal', 'btn-quiet');
  noOld('src/components/platform/settings/PriceListsSettings.tsx', 'rounded-lg bg-[var(--brass)] px-3 py-1.5', 'hover:underline');
  hasShared('src/components/platform/settings/BlueprintSettings.tsx', 'btn-primary', 'btn-tonal', 'btn-quiet', 'btn-icon');
  noOld('src/components/platform/settings/BlueprintSettings.tsx', 'px-6 bg-[var(--contrast-bg)]', 'bg-[var(--pos)] hover:bg-[var(--pos)]');
  hasShared('src/components/platform/settings/AISettings.tsx', 'btn-primary');
  noOld('src/components/platform/settings/AISettings.tsx', 'min-h-11 rounded-lg bg-[var(--brass)]', 'min-h-11 rounded-lg border border-[var(--line)] px-4');

  const allocation = source('src/components/platform/settings/AllocationRulesSettings.tsx');
  assert.match(allocation, /canChange &&/);
  assert.match(allocation, /<fieldset disabled=\{busy\}/);
  const priceLists = source('src/components/platform/settings/PriceListsSettings.tsx');
  assert.match(priceLists, /canChange &&/);
  assert.match(priceLists, /<fieldset disabled=\{busy\}/);
  const email = source('src/components/platform/settings/EmailSettings.tsx');
  assert.match(email, /type="button" disabled=\{saving\}/);
  assert.match(email, /canEdit &&/);
});

test('P1.9 source: Reports chrome and selected period use shared variants while compact controls stay put', () => {
  hasShared('src/components/reporting/Reports.tsx', 'btn-tonal', 'option-state btn-quiet');
  noOld('src/components/reporting/Reports.tsx', 'min-h-11 px-3 flex items-center gap-2 text-sm');
  const reports = source('src/components/reporting/Reports.tsx');
  assert.match(reports, /px-3\.5 py-1\.5 rounded-lg text-sm font-medium bg-\[var\(--surface\)\]/,
    'the compact Generate control stays unchanged');
  const scroll = source('src/components/reporting/ReportTableScroll.tsx');
  assert.doesNotMatch(scroll, /\bbtn-(primary|tonal|quiet|danger|icon)\b/, 'compact table controls stay unchanged');
  assert.match(scroll, /min-h-11 px-3 border rounded/);
  const templates = source('src/components/reporting/ExportTemplateControls.tsx');
  assert.doesNotMatch(templates, /\bbtn-(primary|tonal|quiet|danger|icon)\b/, 'compact export templates stay unchanged');
  assert.match(templates, /min-h-11 border rounded px-3/);
});

test('P1.9 source: report dialogs, pickers and saved-view controls use shared variants', () => {
  hasShared('src/components/reporting/reportPack/ReportPackDialog.tsx', 'btn-primary', 'btn-tonal');
  noOld('src/components/reporting/reportPack/ReportPackDialog.tsx', "const control = 'min-h-11 px-3 py-2", 'className={control}');
  hasShared('src/components/reporting/ownPages/OwnPageEditor.tsx', 'btn-primary', 'btn-tonal', 'btn-quiet', 'btn-icon');
  assert.match(source('src/components/reporting/ownPages/OwnPageEditor.tsx'), /const icon = 'btn-quiet btn-icon';/);
  noOld('src/components/reporting/ownPages/OwnPageEditor.tsx', 'const icon = \'inline-flex min-h-11', 'btn-primary min-h-11 px-4');
  hasShared('src/components/reporting/ReportViewsControls.tsx', 'btn-tonal', 'btn-quiet');
  noOld('src/components/reporting/ReportViewsControls.tsx', 'min-h-11 rounded border px-3');
  hasShared('src/components/reporting/ReportPicker.tsx', 'btn-tonal');
  noOld('src/components/reporting/ReportPicker.tsx', 'min-h-11 px-3 border border-[var(--line)] rounded text-start');
  hasShared('src/components/reporting/AccountReportResult.tsx', 'btn-tonal');
  noOld('src/components/reporting/AccountReportResult.tsx', 'min-h-11 rounded border border-[var(--line)] px-3 font-semibold');

  const pack = source('src/components/reporting/reportPack/ReportPackDialog.tsx');
  assert.match(pack, /<button className="btn-tonal" onClick=\{onClose\}/);
  assert.match(pack, /<button className="btn-primary" disabled=\{busy \|\| !selected\.length/);
  assert.match(pack, /<button className="btn-tonal" disabled=\{!snapshot \|\| busy\}/);
  const editor = source('src/components/reporting/ownPages/OwnPageEditor.tsx');
  assert.match(editor, /<button type="submit" disabled=\{badDates\} className="btn-primary">/);
  assert.match(editor, /onClick=\{onCancel\} className="btn-tonal"/);
  const views = source('src/components/reporting/ReportViewsControls.tsx');
  assert.match(views, /onKeyDown=\{sendOnEnter\(saveView\)\}/);
});

test('P1.9 source: report empty states, notices, exports and drill-down row actions use shared variants', () => {
  hasShared('src/components/reporting/ReportEmptyState.tsx', 'btn-tonal');
  noOld('src/components/reporting/ReportEmptyState.tsx', 'mt-3 min-h-11 rounded border px-3');
  hasShared('src/components/reporting/TaxCapabilityNotice.tsx', 'btn-tonal');
  noOld('src/components/reporting/TaxCapabilityNotice.tsx', 'min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3');
  hasShared('src/components/reporting/PartyReportLayout.tsx', 'btn-primary');
  noOld('src/components/reporting/PartyReportLayout.tsx', 'px-3.5 py-2 bg-[var(--brass)]');
  hasShared('src/components/reporting/PartyAgingReportView.tsx', 'btn-tonal', 'btn-quiet');
  noOld('src/components/reporting/PartyAgingReportView.tsx', 'min-h-11 px-4 py-2 bg-[var(--surface)]', 'px-3 py-1.5 bg-[var(--elevated)]');

  const aging = source('src/components/reporting/PartyAgingReportView.tsx');
  assert.match(aging, /disabled=\{partial \|\| !canShowFigures\}/);
  assert.match(aging, /onClick=\{closeDrillDown\}/);
  assert.match(aging, /openRecord\(\{ type: isCustomer \? 'invoice' : 'bill', id: doc\.id \}\)/);
  assert.match(aging, /<span className="sr-only"> \{isCustomer/);
});

describe('P1.9 rendered Reports shared controls', () => {
  afterEach(async () => {
    cleanup();
    localStorage.clear();
    await getSupabase().auth.dispose();
  });

  test('ReportEmptyState renders its action with the shared tonal style and keeps its status role', () => {
    let opened = 0;
    const view = render(<ReportEmptyState title="No saved budgets" actionLabel="Open budgets" onAction={() => { opened++; }} />);
    const button = view.getByRole('button', { name: 'Open budgets' });
    assert.match(button.className, /\bbtn-tonal\b/);
    fireEvent.click(button);
    assert.equal(opened, 1);
    assert.equal(view.container.querySelector('[data-report-empty-state]')?.getAttribute('role'), 'status');
  });

  test('ReportViewsControls renders shared save, use and remove buttons', () => {
    setComponentWorkspace();
    const state: ReportUrlState = {
      report: 'pnl', year: 2026, timeframe: 'quarter', quarter: 2, month: 0,
      compare: 'previous', startDate: '2026-04-01', endDate: '2026-06-30',
    };
    let used: ReportUrlState | undefined;
    const view = render(<ReportViewsControls state={state} onUse={next => { used = next; }} />);
    fireEvent.click(view.getByText('Saved report views', { exact: true }));
    const save = view.getByRole('button', { name: 'Save this report view' });
    assert.match(save.className, /\bbtn-tonal\b/);
    fireEvent.change(view.getByLabelText('View name'), { target: { value: 'Quarter view' } });
    fireEvent.click(save);
    const use = view.getByRole('button', { name: 'Use report view Quarter view' });
    const remove = view.getByRole('button', { name: 'Remove report view Quarter view' });
    assert.match(use.className, /\bbtn-tonal\b/);
    assert.match(remove.className, /\bbtn-quiet\b/);
    fireEvent.click(use);
    assert.deepEqual(used, state);
    fireEvent.click(remove);
    assert.equal(view.queryByRole('button', { name: 'Use report view Quarter view' }), null);
  });

  test('ReportPackDialog renders shared close, prepare and print buttons and keeps print disabled until prepared', () => {
    setComponentWorkspace();
    const user = useAuthStore.getState().user!;
    useAuthStore.setState({ user: { ...user, getIdToken: async () => 'token' } });
    globalThis.fetch = (async () => new Response(JSON.stringify([]), { status: 200 })) as typeof fetch;
    let closed = 0;
    const view = render(<ReportPackDialog startDate="2024-01-01" endDate="2024-01-31" onClose={() => { closed++; }} />);
    const close = view.getByRole('button', { name: 'Close' });
    const prepare = view.getByRole('button', { name: 'Prepare pack' });
    const print = view.getByRole('button', { name: 'Print pack / PDF' }) as HTMLButtonElement;
    assert.match(close.className, /\bbtn-tonal\b/);
    assert.match(prepare.className, /\bbtn-primary\b/);
    assert.match(print.className, /\bbtn-tonal\b/);
    assert.ok(print.disabled);
    fireEvent.click(close);
    assert.equal(closed, 1);
    void waitFor(() => assert.ok(view.getByRole('dialog')));
  });
});
