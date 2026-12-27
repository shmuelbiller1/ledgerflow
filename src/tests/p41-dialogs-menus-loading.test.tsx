/**
 * P4.1 (#1333/#1470): dialogs, menus and loading states follow DESIGN_SYSTEM §9.1 and the shared
 * loading sign. The grid filter popovers are many inline panels, so their shared contract is checked
 * at source level; the Why? popover is rendered to prove focus, Escape and focus return.
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import CategoryWhyPopover from '../components/common/CategoryWhyPopover';
import { TransactionGridBody } from '../components/ledger/TransactionGridBody';
import type { TransactionGridModel } from '../components/ledger/TransactionGrid';
import { useLedgerStore } from '../stores/useLedgerStore';

const source = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');

describe('P4.1 dialogs, menus and loading states', () => {
  afterEach(() => cleanup());

  test('grid column filters use one dialog lifecycle, RTL-safe edge and 44px targets', () => {
    const grid = source('src/components/ledger/TransactionGridBody.tsx');
    assert.equal((grid.match(/<FilterPopover id=/g) ?? []).length, 8, 'all 8 column filters use the shared popover');
    assert.equal((grid.match(/<FilterTrigger\b/g) ?? []).length, 8, 'every filter trigger uses the shared trigger');
    const trigger = grid.slice(grid.indexOf('function FilterTrigger'), grid.indexOf('function FilterOption'));
    assert.match(trigger, /aria-haspopup="dialog"/, 'every filter trigger names its dialog');
    assert.match(trigger, /aria-expanded=\{expanded\}/, 'every filter trigger exposes its expanded state');
    assert.match(trigger, /aria-controls=\{id\}/, 'every filter trigger names its panel');
    assert.doesNotMatch(grid, /role="presentation"/, 'filter panels are labelled dialogs, not presentation blocks');
    assert.doesNotMatch(grid, /\b(?:left|right)-0\b/, 'filter panels use logical start/end edges');
    assert.doesNotMatch(grid, /className="[^"]*text-left[^"]*"[^>]*>\s*\{words\('transactionGridBody\.(?:today|lastMonth|year|starts|ends|contains)'/, 'filter rows use logical text-start');
    const popover = grid.slice(grid.indexOf('function FilterPopover'), grid.indexOf('export function TransactionGridBody'));
    assert.match(popover, /useDialog\(onClose, open\)/, 'the shared useDialog gives focus entry, Escape and return');
    assert.match(popover, /<p id=\{titleId\}/, 'the dialog has a labelled heading');
    assert.match(source('src/components/ledger/TransactionGridBody.tsx'), /inline-flex min-h-11 min-w-11/, 'filter triggers keep a 44px target');
  });

  test('grid filter popover is a labelled dialog: Escape closes it and focus returns to the trigger', () => {
    const sorted: string[] = [];
    const toggled: Array<[string, string]> = [];
    function Harness() {
      const [activeFilterColumn, setActiveFilterColumn] = React.useState<string | null>(null);
      const model = {
        naturalColumnOrder: [], columnLayout: { order: [], widths: {} }, columnOrder: [], stats: { inflowCents: 0, outflowCents: 0, count: 0 }, formId: 'p41-grid',
        filterCriteria: {}, onFilterApplied: () => {}, searchTerm: '', setSearchTerm: () => {}, viewMode: 'grid', selectedIds: new Set<string>(), setSelectedIds: () => {},
        sortConfig: null, handleSort: (field: string) => sorted.push(field), transactionsWithBalance: [], totalBalancedSum: 0, selectedMetricsResult: { sum: 0, mean: 0 },
        activeFilterColumn, setActiveFilterColumn, columnSearchTerms: {}, setColumnSearchTerms: () => {}, show: () => true,
        columnFilterValues: { category: [], project: [] }, toggleColumnFilter: (column: string, value: string) => toggled.push([column, value]), pivotData: [], isMobileGrid: false, isTabletGrid: false, rowHeight: 48,
        gridCols: '1fr', itemData: {}, itemKey: () => 'empty', navigationFields: [], gridAnnouncement: '', onGridFocusChange: () => {},
        onGridEdit: () => {}, focusedCell: null, editingCell: null,
      } as unknown as TransactionGridModel;
      return <TransactionGridBody model={model} />;
    }
    render(<Harness />);
    const trigger = screen.getByRole('button', { name: 'Filter by date' });
    assert.equal(trigger.getAttribute('aria-haspopup'), 'dialog');
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(trigger.className.includes('min-h-11'), true, 'filter trigger keeps a 44px target');
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Date Selection' });
    assert.equal(dialog.id, trigger.getAttribute('aria-controls'));
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    assert.ok(dialog.className.includes('start-0'));
    assert.equal(dialog.className.includes('left-0'), false);
    assert.ok(dialog.contains(document.activeElement), 'focus moves into the dialog');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    assert.equal(screen.queryByRole('dialog'), null);
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(document.activeElement, trigger);

    const statusTrigger = screen.getByRole('button', { name: 'Filter by status' });
    fireEvent.click(statusTrigger);
    const statusDialog = screen.getByRole('dialog', { name: 'Filter Type' });
    const active = screen.getByRole('checkbox', { name: 'Status filter: Active' });
    assert.ok(statusDialog.contains(active));
    assert.ok(active.closest('label')?.className.includes('min-h-11'), 'filter options keep a 44px target');
    fireEvent.click(active);
    assert.deepEqual(toggled, [['status', 'Active']]);

    fireEvent.click(screen.getByRole('button', { name: 'Date' }));
    assert.deepEqual(sorted, ['date']);
  });

  test('grid menu triggers and the selection clear control keep 44px targets', () => {
    const toolbar = source('src/components/ledger/TransactionGridToolbar.tsx');
    assert.match(toolbar, /menuItem = "[^"]*min-h-11/, 'action menu items keep a 44px target');
    assert.match(toolbar, /journal\.clearSelection[^\n]*min-h-11 min-w-11/, 'clear selection is a 44px target');
  });

  test('Why? popover is a labelled dialog: Escape closes it and focus returns to the trigger', () => {
    useLedgerStore.setState({ transactions: [], accounts: [], autoRules: [], truncatedCollections: {} } as never);
    render(<CategoryWhyPopover description="Coffee shop" />);
    const trigger = screen.getByRole('button', { name: 'Why?' });
    assert.equal(trigger.getAttribute('aria-haspopup'), 'dialog');
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog');
    assert.equal(dialog.id, trigger.getAttribute('aria-controls'));
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    assert.ok(dialog.contains(document.activeElement), 'focus moves into the dialog');
    assert.ok(dialog.className.includes('start-0'));
    assert.equal(dialog.className.includes('left-0'), false);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    assert.equal(screen.queryByRole('dialog'), null);
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(document.activeElement, trigger);
  });

  test('Make deposit dialog uses the shared card radius, buttons and loading sign', () => {
    const dialog = source('src/components/banking/MakeDepositDialog.tsx');
    assert.match(dialog, /rounded-xl/, 'dialog uses the shared 12px panel radius');
    assert.equal(dialog.includes('rounded-2xl'), false);
    assert.match(dialog, /className="btn-tonal"/, 'Cancel uses the shared secondary button');
    assert.match(dialog, /<AsyncButton type="submit" variant="primary" loading=\{busy\}/, 'Record deposit shows the shared loading sign');
  });

  test('report refresh buttons expose shared loading signs instead of a bare label change', () => {
    for (const path of ['src/components/reporting/PurchaseItemTrendsView.tsx', 'src/components/reporting/BudgetActualReportView.tsx']) {
      const view = source(path);
      assert.match(view, /<AsyncButton variant="secondary" loading=/, `${path} uses AsyncButton loading`);
      assert.match(view, /loadingText=\{reportText\('r\.loading', 'Loading…'\)\}/, `${path} keeps its loading words`);
    }
    assert.match(source('src/components/reporting/ReportProvenanceNote.tsx'), /aria-busy=\{busy \|\| undefined\}/);
  });
});
