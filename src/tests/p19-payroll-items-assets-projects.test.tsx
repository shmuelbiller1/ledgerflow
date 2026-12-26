/**
 * #1333 P1.9 (OPEN-044) batch 5: Payroll, Items and Inventory, Fixed Assets and Projects controls.
 *
 * Their screens, dialogs, lists and row actions use the shared .btn-* variants, selected controls
 * pair .option-state with a shared variant, and the item dialog backdrop is a real button. Open-PR
 * files (#1818/#1849), Documents, Inbox, Support and the inventory baseline are not part of this
 * batch.
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import PayrollView from '../components/hr/PayrollView';
import InventoryItemDialog from '../areas/stock/ui/InventoryItemDialog';
import AssetLabels from '../components/assets/AssetLabels';
import ProjectRecordPage from '../components/projects/ProjectRecordPage';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { hasShared, noOld, source } from './helpers/p19SourceControls';
import type { InventoryItem } from '../types';

const selectedPair = (relativePath: string) => {
  const text = hasShared(relativePath, 'option-state');
  assert.match(text, /option-state btn-(primary|tonal|quiet|danger|icon)\b/,
    `${relativePath} must pair .option-state with a shared button variant`);
};
const atMostOnePrimary = (relativePath: string) => {
  const count = (source(relativePath).match(/\bbtn-primary\b/g) || []).length;
  assert.ok(count <= 1, `${relativePath} must keep at most one primary button, found ${count}`);
};

afterEach(async () => {
  cleanup();
  document.body.innerHTML = '';
});

describe('P1.9 batch 5 source contracts', () => {
  test('Payroll controls use shared variants, selected tabs and keep their submit and role gates', () => {
    for (const file of [
      'src/components/hr/DeductionsCell.tsx',
      'src/components/hr/DirectDepositDialog.tsx',
      'src/components/hr/EmployeeLabelsCell.tsx',
      'src/components/hr/HourlyPayCell.tsx',
      'src/components/hr/IsraelForm102Review.tsx',
      'src/components/hr/PayRunApprovals.tsx',
      'src/components/hr/PayRunHistory.tsx',
      'src/components/hr/PayrollImportDialog.tsx',
      'src/components/hr/PayrollView.tsx',
      'src/components/hr/TimeOffCell.tsx',
      'src/components/hr/UsW2Review.tsx',
    ]) atMostOnePrimary(file);

    hasShared('src/components/hr/DeductionsCell.tsx', 'btn-quiet', 'btn-danger', 'btn-primary');
    noOld('src/components/hr/DeductionsCell.tsx', 'min-h-9 px-3 rounded-lg bg-[var(--contrast-bg)]');
    hasShared('src/components/hr/DirectDepositDialog.tsx', 'btn-quiet', 'btn-tonal', 'btn-primary');
    noOld('src/components/hr/DirectDepositDialog.tsx', 'px-2.5 py-1 rounded-md bg-[var(--contrast-bg)]', 'className="text-[var(--text)] underline"');
    hasShared('src/components/hr/EmployeeLabelsCell.tsx', 'btn-quiet', 'btn-primary');
    hasShared('src/components/hr/HourlyPayCell.tsx', 'btn-quiet', 'btn-primary');
    hasShared('src/components/hr/IsraelForm102Review.tsx', 'btn-tonal');
    hasShared('src/components/hr/PayRunApprovals.tsx', 'btn-primary', 'btn-tonal', 'btn-quiet', 'btn-danger');
    hasShared('src/components/hr/PayRunHistory.tsx', 'btn-tonal', 'btn-quiet');
    hasShared('src/components/hr/UsW2Review.tsx', 'btn-tonal');
    hasShared('src/components/hr/PayrollImportDialog.tsx', 'btn-quiet', 'btn-icon', 'btn-primary');
    noOld('src/components/hr/PayrollImportDialog.tsx', 'bg-[var(--contrast-bg)] text-[var(--contrast-fg)]');
    assert.match(source('src/components/hr/PayrollImportDialog.tsx'), /<button type="submit"[^>]*className="btn-primary/,
      'the import dialog submit keeps type=submit and the primary variant');
    const payroll = source('src/components/hr/PayrollView.tsx');
    hasShared('src/components/hr/PayrollView.tsx', 'btn-tonal', 'btn-primary', 'btn-quiet', 'btn-icon');
    noOld('src/components/hr/PayrollView.tsx', 'bg-[var(--contrast-bg)] hover:brightness-95', 'bg-[var(--surface)] text-[var(--text)] shadow-xs');
    selectedPair('src/components/hr/PayrollView.tsx');
    assert.match(payroll, /aria-pressed=\{activeTab === 'runs'\}/);
    assert.match(payroll, /aria-pressed=\{activeTab === 'employees'\}/);
    assert.match(payroll, /disabled=\{!canWrite\}/);
    assert.match(payroll, /disabled=\{employees\.length === 0\}/);
    assert.match(payroll, /\{canRunPayroll && \(/);
  });

  test('Inventory controls use shared variants, pair selected filters and remove the custom backdrop', () => {
    for (const file of [
      'src/areas/stock/ui/ConsignmentStockPanel.tsx',
      'src/areas/stock/ui/ConsignorSupplierSection.tsx',
      'src/components/inventory/Inventory.tsx',
      'src/areas/stock/ui/InventoryItemDialog.tsx',
      'src/areas/stock/ui/ItemImagePanel.tsx',
      'src/areas/stock/ui/StockRevalueDialog.tsx',
      'src/areas/stock/ui/inventoryColumns.tsx',
    ]) atMostOnePrimary(file);

    hasShared('src/components/inventory/Inventory.tsx', 'option-state', 'btn-quiet', 'btn-tonal', 'btn-primary', 'btn-icon');
    noOld('src/components/inventory/Inventory.tsx', 'bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-2xl', 'px-4 py-2.5 bg-[var(--contrast-bg)]');
    selectedPair('src/components/inventory/Inventory.tsx');
    assert.match(source('src/components/inventory/Inventory.tsx'), /aria-pressed=\{showRuleIntel\}/);
    assert.match(source('src/components/inventory/Inventory.tsx'), /aria-pressed=\{taxCategoryFilter === id\}/);
    assert.match(source('src/components/inventory/Inventory.tsx'), /aria-pressed=\{categoryFilter === c\}/);
    const dialog = source('src/areas/stock/ui/InventoryItemDialog.tsx');
    hasShared('src/areas/stock/ui/InventoryItemDialog.tsx', 'btn-primary', 'btn-tonal', 'btn-quiet', 'btn-icon');
    noOld('src/areas/stock/ui/InventoryItemDialog.tsx', 'bg-[var(--surface)]/60 backdrop-blur-md\n            />', 'bg-[var(--text)] text-[var(--surface)]');
    assert.match(dialog, /<motion\.button[\s\S]*?type="button"[\s\S]*?aria-hidden="true"[\s\S]*?tabIndex=\{-1\}[\s\S]*?onClick=\{requestClose\}[\s\S]*?className="absolute inset-0 bg-\[var\(--surface\)\]\/60 backdrop-blur-md"/,
      'the item dialog backdrop is a native button, out of the tab order, and still closes the dialog');
    assert.match(dialog, /<AsyncButton[\s\S]*?type="submit"[\s\S]*?variant="primary"[\s\S]*?btn-primary/,
      'the item dialog submit keeps type=submit and the primary variant');
    hasShared('src/areas/stock/ui/StockRevalueDialog.tsx', 'btn-quiet', 'btn-icon', 'btn-primary');
    assert.match(source('src/areas/stock/ui/StockRevalueDialog.tsx'), /<button type="submit"[^>]*className="btn-primary/);
    hasShared('src/areas/stock/ui/inventoryColumns.tsx', 'btn-tonal', 'btn-quiet', 'btn-icon', 'btn-danger');
    hasShared('src/areas/stock/ui/ConsignmentStockPanel.tsx', 'btn-tonal', 'btn-danger');
    hasShared('src/areas/stock/ui/ConsignorSupplierSection.tsx', 'btn-tonal');
    hasShared('src/areas/stock/ui/ItemImagePanel.tsx', 'btn-tonal');
  });

  test('Fixed Assets controls use shared variants and keep their disabled and busy gates', () => {
    for (const file of [
      'src/components/assets/AssetLabels.tsx',
      'src/components/assets/ConstructionActions.tsx',
      'src/components/assets/DepreciationScheduleTable.tsx',
      'src/components/assets/MaintenanceLog.tsx',
    ]) atMostOnePrimary(file);

    hasShared('src/components/assets/AssetLabels.tsx', 'btn-primary', 'btn-tonal');
    noOld('src/components/assets/AssetLabels.tsx', 'bg-[var(--brass)] px-3 py-1.5 text-sm font-semibold');
    assert.match(source('src/components/assets/AssetLabels.tsx'), /disabled=\{tagged\.length === 0\}/);
    hasShared('src/components/assets/ConstructionActions.tsx', 'btn-quiet', 'btn-primary');
    noOld('src/components/assets/ConstructionActions.tsx', 'bg-[var(--brass)] text-[var(--ink)]');
    assert.match(source('src/components/assets/ConstructionActions.tsx'), /disabled=\{busy \|\| \(mode === 'service' && !accountId\)\}/);
    hasShared('src/components/assets/DepreciationScheduleTable.tsx', 'btn-quiet');
    noOld('src/components/assets/DepreciationScheduleTable.tsx', 'inline-flex items-center gap-1 text-xs font-semibold text-[var(--brass-text)]');
    hasShared('src/components/assets/MaintenanceLog.tsx', 'btn-danger', 'btn-primary');
    noOld('src/components/assets/MaintenanceLog.tsx', 'min-h-11 px-2 text-[var(--neg)] hover:underline');
    assert.match(source('src/components/assets/MaintenanceLog.tsx'), /disabled=\{busy\}/);
  });

  test('Projects controls use shared variants and keep clear and retry behavior', () => {
    atMostOnePrimary('src/components/projects/ProjectRecordPage.tsx');
    hasShared('src/components/projects/ProjectRecordPage.tsx', 'btn-tonal', 'btn-quiet');
    noOld('src/components/projects/ProjectRecordPage.tsx', 'min-h-11 rounded-lg border border-[var(--line)] px-4 text-sm font-semibold');
    const page = source('src/components/projects/ProjectRecordPage.tsx');
    assert.match(page, /onClick=\{clear\} className="btn-tonal font-semibold"/);
    assert.match(page, /onClick=\{direct\.retry\} className="btn-quiet underline"/);
  });
});

describe('P1.9 batch 5 rendered controls', () => {
  test('Payroll header and tabs render shared buttons, selected state and role gates', () => {
    setComponentWorkspace('owner');
    useLedgerStore.setState({ employees: [], payRuns: [], accounts: [] } as never);
    markComponentCollectionsLoaded('employees', 'payRuns');
    render(<PayrollView />);
    const generate = document.querySelector('#create-pay-run-btn') as HTMLButtonElement;
    assert.ok(generate, 'the generate button is rendered');
    assert.match(generate.className, /\bbtn-primary\b/);
    assert.equal(generate.disabled, true, 'no employees means no pay run');
    const tabs = Array.from(document.querySelectorAll('button[aria-pressed]')) as HTMLButtonElement[];
    assert.equal(tabs.length, 2, 'the two payroll tabs expose aria-pressed');
    assert.ok(tabs.every(tab => /\boption-state\b/.test(tab.className) && /\bbtn-quiet\b/.test(tab.className)));
    assert.deepEqual(tabs.map(tab => tab.getAttribute('aria-pressed')), ['true', 'false']);
    fireEvent.click(tabs[1]);
    assert.deepEqual(tabs.map(tab => tab.getAttribute('aria-pressed')), ['false', 'true']);
    assert.match((document.querySelector('#add-employee-btn') as HTMLButtonElement).className, /\bbtn-tonal\b/);

    cleanup();
    setComponentWorkspace('viewer');
    useLedgerStore.setState({ employees: [], payRuns: [], accounts: [] } as never);
    markComponentCollectionsLoaded('employees', 'payRuns');
    render(<PayrollView />);
    assert.equal(document.querySelector('#add-employee-btn'), null, 'viewers keep the restricted Payroll screen');
  });

  test('the item dialog backdrop is a button that closes, and its submit stays type=submit', () => {
    setComponentWorkspace();
    const item: InventoryItem = { id: 'kit', uid: 'test-user', workspaceId: 'component-workspace', name: 'Kit', sku: 'KIT', unitPriceCents: 1000, unitCostCents: 500, quantityAtHand: 0, reorderPoint: 0, createdAt: '2026-10-01' };
    let closed = 0;
    render(<InventoryItemDialog open currency="USD" editingItem={item} allItems={[item]} categories={[]} canChangeStock={false} onAdjust={() => {}} onClose={() => { closed++; }} onSubmit={event => event.preventDefault()} />);
    const backdrop = document.querySelector('button.absolute.inset-0') as HTMLButtonElement | null;
    assert.ok(backdrop, 'the backdrop is a button');
    assert.equal(backdrop!.tabIndex, -1);
    assert.equal(backdrop!.getAttribute('aria-hidden'), 'true');
    fireEvent.click(backdrop!);
    assert.equal(closed, 1, 'clicking the backdrop still closes the dialog');
    const submit = screen.getByRole('button', { name: 'Update Item' }) as HTMLButtonElement;
    assert.equal(submit.getAttribute('type'), 'submit');
    assert.match(submit.className, /\bbtn-primary\b/);
  });

  test('the item dialog backdrop stays out of the focus trap and Tab wraps inside the dialog', () => {
    setComponentWorkspace();
    const originalRects = HTMLElement.prototype.getClientRects;
    HTMLElement.prototype.getClientRects = function () { return [{}] as unknown as DOMRectList; };
    try {
      const item: InventoryItem = { id: 'kit', uid: 'test-user', workspaceId: 'component-workspace', name: 'Kit', sku: 'KIT', unitPriceCents: 1000, unitCostCents: 500, quantityAtHand: 0, reorderPoint: 0, createdAt: '2026-10-01' };
      render(<InventoryItemDialog open currency="USD" editingItem={item} allItems={[item]} categories={[]} canChangeStock={false} onAdjust={() => {}} onClose={() => {}} onSubmit={event => event.preventDefault()} />);
      const dialog = screen.getByRole('dialog');
      const backdrop = document.querySelector('button.absolute.inset-0') as HTMLButtonElement;
      assert.equal(dialog.contains(backdrop), false, 'the backdrop is outside the dialog focus trap');
      const focusables = Array.from(dialog.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'));
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      last.focus();
      fireEvent.keyDown(last, { key: 'Tab' });
      assert.equal(document.activeElement, first, 'Tab from the last control wraps to the first control');
      fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
      assert.equal(document.activeElement, last, 'Shift+Tab from the first control wraps to the last control');
    } finally {
      HTMLElement.prototype.getClientRects = originalRects;
    }
  });

  test('asset labels header uses one primary Print and a tonal Close', async () => {
    let closed = 0;
    await act(async () => {
      render(<AssetLabels assets={[]} company="Test Co" onClose={() => { closed++; }} />);
      await Promise.resolve();
    });
    const buttons = Array.from(document.querySelectorAll('button')) as HTMLButtonElement[];
    const print = buttons.find(button => /\bbtn-primary\b/.test(button.className));
    const close = buttons.find(button => /\bbtn-tonal\b/.test(button.className));
    assert.ok(print && close, 'the label dialog has shared primary and tonal actions');
    assert.equal(print!.disabled, true, 'no tagged assets disables Print');
    assert.equal(print!.className.includes('border-0'), false, 'Print keeps the shared button edge');
    fireEvent.click(close!);
    assert.equal(closed, 1);
  });

  test('the project record page All projects button uses the shared tonal variant', () => {
    setComponentWorkspace();
    render(<ProjectRecordPage id="p1" />);
    const all = screen.getAllByRole('button')[0] as HTMLButtonElement;
    assert.match(all.className, /\bbtn-tonal\b/);
    fireEvent.click(all);
    assert.equal(typeof useUIStore.getState().clearFocusRecord, 'function');
  });
});
