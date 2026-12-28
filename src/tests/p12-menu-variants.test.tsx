/**
 * P1.2 dropdown/menu variants: the shared trigger, panel, field, item and focus contracts
 * from docs/DESIGN_SYSTEM.md §9.1, tested on the real menu components.
 */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React, { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import WorkspaceSwitcher from '../components/layout/WorkspaceSwitcher';
import QuickCreateMenu from '../components/layout/QuickCreateMenu';
import ListSavedFiltersMenu from '../components/ui/ListSavedFiltersMenu';
import CategoryWhyPopover from '../components/common/CategoryWhyPopover';
import { TransactionGridToolbar } from '../components/ledger/TransactionGridToolbar';
import { TransactionGridBody } from '../components/ledger/TransactionGridBody';
import type { TransactionGridModel } from '../components/ledger/TransactionGrid';
import { useAuthStore } from '../stores/useAuthStore';
import { useUIStore } from '../stores/useUIStore';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { stubFetch } from './helpers/dom';

const hasBareClass = (element: Element, name: string) => element.className.split(/\s+/).includes(name);

const switcherWorkspaces = [
  { id: 'w1', name: 'Acme Ltd', uid: 'me', currency: 'USD' },
  { id: 'w2', name: 'Zeta Holdings', uid: 'other', roles: { me: 'viewer' }, currency: 'EUR' },
] as never;

let realFetch: typeof fetch;
beforeEach(() => {
  realFetch = globalThis.fetch;
  stubFetch(200, {});
  localStorage.clear();
  useUIStore.setState({ language: 'en' });
  setComponentWorkspace('owner');
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  globalThis.fetch = realFetch;
});

function GridBodyHarness() {
  const [activeFilterColumn, setActiveFilterColumn] = useState<string | null>(null);
  const concrete: Record<string, unknown> = {
    naturalColumnOrder: [], columnOrder: [], columnLayout: { order: [], widths: {}, own: [] },
    stats: { inflowCents: 0, outflowCents: 0, count: 0 }, formId: 'p12-grid',
    filterCriteria: {}, onFilterApplied: () => {}, searchTerm: '', setSearchTerm: () => {},
    viewMode: 'grid', selectedIds: new Set<string>(), setSelectedIds: () => {}, sortConfig: null, handleSort: () => {},
    transactionsWithBalance: [], totalBalancedSum: 0, selectedMetricsResult: { sum: 0, mean: 0 },
    activeFilterColumn, setActiveFilterColumn, columnSearchTerms: {}, setColumnSearchTerms: () => {},
    show: () => true, columnFilterValues: { category: [], project: [], class: [], location: [] },
    toggleColumnFilter: () => {}, pivotData: [], isMobileGrid: false, isTabletGrid: false, rowHeight: 48,
    gridCols: '1fr', itemData: {}, itemKey: () => 'empty', navigationFields: [], gridAnnouncement: '',
    onGridFocusChange: () => {}, onGridEdit: () => {}, focusedCell: null, editingCell: null,
  };
  const model = new Proxy(concrete, {
    get: (target, key) => (key in target ? target[key as string] : () => {}),
  }) as unknown as TransactionGridModel;
  return <TransactionGridBody model={model} />;
}

function ToolbarHarness() {
  const [activeFilterColumn, setActiveFilterColumn] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'grid' | 'pivot'>('grid');
  const [isCompactMode, setCompactMode] = useState(false);
  const [isProMode, setProMode] = useState(false);
  const concrete: Record<string, unknown> = {
    activeFilterColumn,
    setActiveFilterColumn,
    formId: 'p12-toolbar',
    hiddenColumns: new Set<string>(),
    columnLayout: { order: ['date', 'description'], widths: {}, own: [] },
    setColumnWidth: () => {},
    moveColumn: () => {},
    resetColumnLayout: () => {},
    toggleColumnVisibility: () => {},
    viewMode,
    setViewMode,
    isCompactMode,
    setCompactMode,
    isProMode,
    setProMode,
    selectedIds: new Set<string>(),
    setSelectedIds: () => {},
    toggleSelectAll: () => {},
    transactionsWithBalance: [],
    accounts: [],
    stats: { count: 0, inflowCents: 0, outflowCents: 0, discrepancies: 0 },
    totalBalancedSum: 0,
    searchTerm: '',
    setSearchTerm: () => {},
    handleExportCSV: () => {},
    handleBulkSweep: () => {},
    bulkBusy: false,
    onNewEntry: () => {},
    onAction: () => {},
    filterCriteria: {},
    onFilterApplied: () => {},
  };
  const model = new Proxy(concrete, {
    get: (target, key) => (key in target ? target[key as string] : () => {}),
  }) as unknown as TransactionGridModel;
  return <TransactionGridToolbar model={model} />;
}

describe('P1.2 dropdown and menu variants', () => {
  test('action menu: trigger, panel, RTL-safe edge, arrow keys, Escape and focus return', () => {
    render(<ToolbarHarness />);
    const trigger = screen.getByRole('button', { name: 'More' });
    assert.equal(trigger.getAttribute('aria-haspopup'), 'menu');
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    const menuId = trigger.getAttribute('aria-controls');
    assert.ok(menuId);
    trigger.focus();

    fireEvent.click(trigger);
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    const menu = screen.getByRole('menu', { name: 'More actions' });
    assert.equal(menu.id, menuId);
    assert.ok(menu.className.includes('rounded-xl'));
    assert.ok(menu.className.includes('end-0'));
    assert.equal(menu.className.includes('right-0'), false);
    assert.equal(screen.getAllByRole('separator').length, 2);

    const items = Array.from(menu.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)'));
    assert.ok(items.length >= 4);
    assert.ok(menu.contains(document.activeElement), 'focus is inside the menu');
    items[0].focus();
    assert.ok(items[0].className.includes('text-start'));
    assert.equal(items[0].className.includes('text-left'), false);
    assert.ok(items[0].className.includes('rounded-lg'));
    assert.ok(items[0].className.includes('min-h-11'), 'menu items keep a 44px target');
    assert.equal(items[0].className.includes('rounded-md'), false);

    fireEvent.keyDown(items[0], { key: 'ArrowDown' });
    assert.equal(document.activeElement, items[1]);
    fireEvent.keyDown(items[1], { key: 'End' });
    assert.equal(document.activeElement, items[items.length - 1]);
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    assert.equal(document.activeElement, items[0]);

    const compact = screen.getByRole('menuitemcheckbox', { name: 'Compact rows' });
    compact.focus();
    fireEvent.click(compact);
    assert.ok(screen.getByRole('menu', { name: 'More actions' }), 'a checked toggle stays open');
    assert.equal(compact.getAttribute('aria-checked'), 'true');

    fireEvent.keyDown(compact, { key: 'Escape' });
    assert.equal(screen.queryByRole('menu'), null);
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(document.activeElement, trigger);
  });

  test('filter dialog: Columns uses dialog semantics, focus entry, Escape and focus return', () => {
    render(<ToolbarHarness />);
    const trigger = screen.getByRole('button', { name: 'Columns' });
    assert.equal(trigger.getAttribute('aria-haspopup'), 'dialog');
    assert.equal(trigger.getAttribute('aria-controls'), 'p12-toolbar-columns-panel');
    trigger.focus();

    fireEvent.click(trigger);
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    const dialog = screen.getByRole('dialog', { name: 'Visible columns' });
    assert.equal(dialog.id, 'p12-toolbar-columns-panel');
    assert.ok(dialog.className.includes('rounded-xl'));
    assert.ok(dialog.className.includes('md:end-0'));
    assert.equal(dialog.className.includes('md:right-0'), false);
    assert.ok(document.activeElement && dialog.contains(document.activeElement));

    const widthInput = screen.getAllByRole('spinbutton')[0];
    assert.ok(widthInput.classList.contains('input-field'));
    assert.ok(widthInput.classList.contains('rounded-lg'));
    assert.equal(hasBareClass(widthInput, 'rounded'), false);

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    assert.equal(screen.queryByRole('dialog', { name: 'Visible columns' }), null);
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(document.activeElement, trigger);
  });

  test('selection listbox: shared panel/field classes, Escape and focus return', () => {
    useAuthStore.setState({ user: { uid: 'me' } as never, workspaces: switcherWorkspaces, currentWorkspaceId: 'w1' });
    const chosen: string[] = [];
    render(<WorkspaceSwitcher onSelect={id => chosen.push(id)} />);
    const trigger = screen.getByRole('button', { name: /Acme Ltd/ });
    assert.equal(trigger.getAttribute('aria-haspopup'), 'listbox');
    assert.equal(trigger.getAttribute('aria-controls'), 'workspace-switcher-list');

    fireEvent.click(trigger);
    const input = screen.getByLabelText('Find a workspace');
    const panel = document.getElementById('workspace-switcher-list')!.parentElement!;
    assert.ok(panel.className.includes('rounded-xl'));
    assert.ok(input.classList.contains('input-field'));
    assert.equal(hasBareClass(input, 'rounded'), false);
    const options = screen.getAllByRole('option');
    assert.ok(options.length >= 2);
    assert.ok(options[0].className.includes('text-sm'));
    assert.equal(options[0].className.includes('text-[0.8125rem]'), false);

    fireEvent.keyDown(input, { key: 'Escape' });
    assert.equal(screen.queryByRole('listbox'), null);
    assert.equal(document.activeElement, trigger);

    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByLabelText('Find a workspace'), { key: 'Enter' });
    assert.deepEqual(chosen, ['w1']);
    assert.equal(document.activeElement, trigger);
  });

  test('action launcher: shared dialog, item and close-button treatments, Escape and focus return', () => {
    render(<QuickCreateMenu />);
    const trigger = screen.getByRole('button', { name: 'New' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Create new' });
    const panel = dialog.firstElementChild as HTMLElement;
    assert.ok(panel.className.includes('rounded-xl'));
    assert.equal(panel.className.includes('rounded-2xl'), false);

    const action = screen.getByRole('button', { name: 'Invoice' });
    assert.ok(action.className.includes('rounded-lg'));
    assert.ok(action.className.includes('text-start'));
    assert.equal(action.className.includes('rounded-xl'), false);
    const close = screen.getByRole('button', { name: 'Close create menu' });
    assert.ok(close.classList.contains('btn-quiet'));
    assert.ok(close.classList.contains('btn-icon'));

    fireEvent.keyDown(action, { key: 'Escape' });
    assert.equal(screen.queryByRole('dialog', { name: 'Create new' }), null);
    assert.equal(document.activeElement, trigger);
  });

  test('column filter dialogs: all 8 open as shared dialogs, use logical edges, focus in and return on Escape', () => {
    const filters = [
      ['date', 'Filter by date', 'Date Selection'],
      ['description', 'Filter by description', 'Text Filters'],
      ['category', 'Filter by category', 'Filter Category'],
      ['project', 'Filter by project', 'Filter Projects'],
      ['class', 'Filter by class', 'Filter by Class'],
      ['location', 'Filter by location', 'Filter by Location'],
      ['amount', 'Filter by amount', 'Amount Range Logic'],
      ['status', 'Filter by status', 'Filter Type'],
    ] as const;
    for (const [key, label, title] of filters) {
      render(<GridBodyHarness />);
      const trigger = screen.getByRole('button', { name: label });
      assert.equal(trigger.getAttribute('aria-haspopup'), 'dialog', key);
      assert.equal(trigger.getAttribute('aria-expanded'), 'false', key);
      assert.equal(trigger.getAttribute('aria-controls'), `p12-grid-filter-${key}`, key);
      trigger.focus();
      fireEvent.click(trigger);
      assert.equal(trigger.getAttribute('aria-expanded'), 'true', key);
      const dialog = screen.getByRole('dialog', { name: title });
      assert.equal(dialog.id, `p12-grid-filter-${key}`, key);
      assert.ok(dialog.className.includes('rounded-xl'), key);
      const edge = key === 'amount' || key === 'status' ? 'end-0' : 'start-0';
      const otherEdge = edge === 'end-0' ? 'start-0' : 'end-0';
      assert.ok(dialog.className.includes(edge), key);
      assert.equal(dialog.className.includes(otherEdge), false, key);
      assert.equal(dialog.className.includes('left-0'), false, key);
      assert.equal(dialog.className.includes('right-0'), false, key);
      assert.ok(document.activeElement && dialog.contains(document.activeElement), `${key}: focus enters the dialog`);
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      assert.equal(screen.queryByRole('dialog'), null, key);
      assert.equal(trigger.getAttribute('aria-expanded'), 'false', key);
      assert.equal(document.activeElement, trigger, `${key}: focus returns to the trigger`);
      cleanup();
    }
  });

  test('info popover: Why? is a shared dialog trigger with focus entry, Escape and return', () => {
    render(<CategoryWhyPopover description="Coffee shop" />);
    const trigger = screen.getByRole('button', { name: 'Why?' });
    assert.equal(trigger.getAttribute('aria-haspopup'), 'dialog');
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    const panelId = trigger.getAttribute('aria-controls');
    assert.ok(panelId);
    assert.ok(trigger.className.includes('min-h-11'));
    assert.ok(trigger.className.includes('rounded-lg'));
    trigger.focus();
    fireEvent.click(trigger);
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    const dialog = screen.getByRole('dialog', { name: 'Resolution Audit Trail' });
    assert.equal(dialog.id, panelId);
    assert.ok(dialog.className.includes('rounded-xl'));
    assert.ok(dialog.className.includes('start-0'));
    assert.equal(dialog.className.includes('left-0'), false);
    assert.ok(document.activeElement && dialog.contains(document.activeElement));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    assert.equal(screen.queryByRole('dialog'), null);
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(document.activeElement, trigger);
  });

  test('saved-filters menu: control radii, input field and RTL-safe row text', () => {
    render(<ListSavedFiltersMenu listId="invoices" current={{ search: 'acme' }} onApply={() => {}} />);
    const trigger = screen.getByRole('button', { name: /^Saved filters/ });
    assert.ok(trigger.classList.contains('rounded-lg'));
    assert.equal(trigger.classList.contains('rounded-xl'), false);

    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Saved filters' });
    assert.equal(dialog.id, trigger.getAttribute('aria-controls'), 'the trigger names its panel');
    assert.ok(dialog.className.includes('rounded-xl'));
    const input = screen.getByLabelText('Name these filters');
    assert.ok(input.classList.contains('input-field'));
    assert.ok(input.classList.contains('rounded-lg'));
    assert.equal(input.classList.contains('rounded-xl'), false);
    const save = screen.getByRole('button', { name: /Save current/ });
    assert.ok(save.classList.contains('rounded-lg'));
    assert.equal(save.classList.contains('rounded-xl'), false);

    fireEvent.change(input, { target: { value: 'Acme only' } });
    fireEvent.click(save);
    const saved = screen.getByRole('button', { name: 'Acme only' });
    assert.ok(saved.classList.contains('text-start'));
    assert.equal(saved.classList.contains('text-left'), false);
  });
});
