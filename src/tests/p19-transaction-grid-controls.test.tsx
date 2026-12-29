/**
 * #1333 P1.9 (OPEN-044) final batch: Transaction grid column filters.
 *
 * Filter popovers keep their keyboard-region focus boundary through the shared grid control
 * attribute instead of a click handler on every panel. Their action buttons use the shared
 * .btn-* variants, while the rendered amount filter still applies and clears its criteria.
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React, { useState } from 'react';
import fs from 'node:fs';
import { join } from 'node:path';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { TransactionGridBody } from '../components/ledger/TransactionGridBody';
import type { TransactionGridModel } from '../components/ledger/TransactionGrid';
import type { FilterCriteria } from '../types';

const source = (relativePath: string) => fs.readFileSync(join(process.cwd(), relativePath), 'utf8');

afterEach(() => cleanup());

function gridModel(
  filterCriteria: FilterCriteria,
  onFilterApplied: (next: FilterCriteria) => void,
  activeFilterColumn: string | null,
  setActiveFilterColumn: (next: string | null) => void,
  searchTerm: string,
  setSearchTerm: (next: string) => void,
): TransactionGridModel {
  return {
    naturalColumnOrder: [], columnLayout: { order: [], widths: {} }, columnOrder: [],
    stats: { inflowCents: 0, outflowCents: 0, count: 0 }, formId: 'register-filter',
    filterCriteria, onFilterApplied, searchTerm, setSearchTerm, viewMode: 'grid',
    selectedIds: new Set<string>(), setSelectedIds: () => {}, sortConfig: null, handleSort: () => {},
    transactionsWithBalance: [], totalBalancedSum: 0, selectedMetricsResult: { sum: 0, mean: 0 },
    activeFilterColumn, setActiveFilterColumn, columnSearchTerms: {}, setColumnSearchTerms: () => {},
    show: () => false, columnFilterValues: {}, toggleColumnFilter: () => {}, pivotData: [],
    isMobileGrid: false, isTabletGrid: false, rowHeight: 48, gridCols: '1fr', itemData: {},
    itemKey: () => 'empty', navigationFields: [], gridAnnouncement: '',
    onGridFocusChange: () => {}, onGridEdit: () => {}, focusedCell: null, editingCell: null,
  } as unknown as TransactionGridModel;
}

describe('P1.9 final batch: transaction grid filter controls', () => {
  test('filter popovers use the shared popover boundary and button variants', () => {
    const body = source('src/components/ledger/TransactionGridBody.tsx');
    assert.equal((body.match(/<FilterPopover id=/g) || []).length, 8);
    assert.match(body, /data-grid-popover/);
    assert.equal(body.includes('role="presentation" className="absolute top-full'), false);
    assert.equal(body.includes('cursor-default" onClick={e => e.stopPropagation()}'), false);
    assert.match(body, /\bbtn-primary\b/);
    assert.match(body, /\bbtn-tonal\b/);
    assert.match(body, /\bbtn-quiet\b/);
    assert.equal((body.match(/\bbtn-primary\b/g) || []).length, 1);
    assert.equal(body.includes('bg-[var(--contrast-bg)] text-[var(--contrast-fg)] text-xs font-medium uppercase'), false);
    const keyboard = source('src/components/ledger/TransactionGridKeyboardRegion.tsx');
    assert.match(keyboard, /\[role="listbox"\], \[data-grid-popover\]/);
  });

  test('amount filter renders shared actions, applies a segment, and resets the range', () => {
    function Probe() {
      const [filters, setFilters] = useState<FilterCriteria>({ minAmount: 50, maxAmount: 250 });
      const [active, setActive] = useState<string | null>('amount');
      const [search, setSearch] = useState('');
      return <>
        <TransactionGridBody model={gridModel(filters, setFilters, active, setActive, search, setSearch)} />
        <output data-testid="search">{search}</output>
        <output data-testid="active">{active ?? ''}</output>
        <output data-testid="min">{String(filters.minAmount ?? '')}</output>
      </>;
    }
    render(<Probe />);
    assert.ok(document.querySelector('[data-grid-popover]'));
    assert.ok(screen.getByRole('button', { name: 'Apply' }).className.includes('btn-primary'));
    fireEvent.click(screen.getByRole('button', { name: 'Above Average' }));
    assert.equal(screen.getByTestId('search').textContent, 'above average');
    assert.equal(screen.getByTestId('active').textContent, '');

    cleanup();
    render(<Probe />);
    assert.ok(screen.getByRole('button', { name: 'Reset' }).className.includes('btn-tonal'));
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    assert.equal(screen.getByTestId('min').textContent, '');
    assert.equal(screen.getByTestId('active').textContent, '');
  });
});
