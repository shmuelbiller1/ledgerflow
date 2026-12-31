/**
 * MU-01 remainder: money typed on the screens that still multiplied by 100 is read in the currency's own
 * minor units — whole yen, three-decimal dinars — and two-decimal currencies keep their old behaviour.
 */
import './helpers/dom';
import { inlineEditName } from './helpers/inlineEditName';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import InlineEdit from '../components/ui/InlineEdit';
import { TransactionGridBody } from '../components/ledger/TransactionGridBody';
import type { TransactionGridModel } from '../components/ledger/TransactionGrid';
import { inlineEditText, parseInlineValue } from '../lib/inlineEdit';
import { lastOrderLines } from '../lib/purchaseOrders';
import { typedAmountCents } from '../lib/entryQuery';
import { thresholdFromInput } from '../lib/closeComparison';
import { parseNaturalLanguageEntry } from '../lib/algorithms/nl-parser';
import { parseOpeningRows } from '../lib/partyOpeningBalance';
import { parseCorporateCardCsv } from '../lib/corporateCardImport';
import { TransactionQueryEngine, type QueryEngineOptions } from '../lib/TransactionQueryEngine';
import type { FilterCriteria, PurchaseOrder } from '../types';
import { useLedgerStore } from '../stores/useLedgerStore';

type NormalizedTransaction = QueryEngineOptions['normalized'][number];

describe('MU-01: typed money in the currency\'s minor units', () => {
  test('edit in place: yen whole, dinars to three places, dollars unchanged', () => {
    assert.equal(parseInlineValue('money', '5000', 'JPY'), 5000);
    assert.equal(parseInlineValue('money', '1.250', 'KWD'), 1250);
    assert.equal(parseInlineValue('money', '12.50', 'USD'), 1250);
    assert.equal(parseInlineValue('money', '12.50'), 1250, 'no currency: cents, as before');
    assert.equal(inlineEditText('money', 5000, 'JPY'), '5000');
    assert.equal(inlineEditText('money', 1250, 'KWD'), '1.250');
    assert.equal(inlineEditText('money', 1250, 'USD'), '12.50');
  });

  test('"same as last order" keeps the order currency\'s decimals', () => {
    const order = { id: 'p1', poNumber: 'PO-1', vendorId: 'v1', currency: 'JPY', issueDate: '2026-11-01', items: [{ description: 'Bolts', quantity: 3, unitPriceCents: 1200 }] } as unknown as PurchaseOrder;
    assert.equal(lastOrderLines([order], 'v1')?.lines[0].unitPrice, '1200');
    assert.equal(lastOrderLines([{ ...order, currency: 'KWD' }], 'v1')?.lines[0].unitPrice, '1.200');
    assert.equal(lastOrderLines([{ ...order, currency: 'USD' }], 'v1')?.lines[0].unitPrice, '12.00');
  });

  test('query minimum and close-comparison threshold', () => {
    assert.equal(typedAmountCents('5000', 'JPY'), 5000);
    assert.equal(typedAmountCents('5000.5', 'JPY'), 5000.5, 'a part yen is kept as a half for the caller to round');
    assert.equal(typedAmountCents('1.25', 'KWD'), 1250);
    assert.equal(typedAmountCents('1.2345', 'KWD'), 1234.5);
    assert.equal(typedAmountCents('19.99'), 1999, 'no currency: cents, as before');
    assert.equal(thresholdFromInput('1,000', 'JPY'), 1000);
    assert.equal(thresholdFromInput('1.5', 'KWD'), 1500);
    assert.equal(thresholdFromInput('1,000'), 100000);
  });

  test('the command palette reads "spent 5000" in the books\' currency', () => {
    assert.equal(parseNaturalLanguageEntry('spent 5000 on lunch', 'JPY').amountCents, 5000);
    assert.equal(parseNaturalLanguageEntry('spent 12.5 on lunch', 'KWD').amountCents, 12500);
    assert.equal(parseNaturalLanguageEntry('spent 12.5 on lunch').amountCents, 1250);
  });

  test('pasted opening balances and corporate card rows', () => {
    const rows = 'Acme,INV-1,2026-01-05,1.250\nBeta,INV-2,2026-01-06,1.2345';
    const kwd = parseOpeningRows(rows, undefined, 'KWD');
    assert.equal(kwd[0].amountCents, 1250);
    assert.ok(kwd[1].problem, 'more decimals than the currency has: refused');
    assert.equal(parseOpeningRows('Acme,INV-1,2026-01-05,5000', undefined, 'JPY')[0].amountCents, 5000);
    assert.ok(parseOpeningRows('Acme,INV-1,2026-01-05,50.5', undefined, 'JPY')[0].problem, 'a part yen: refused');
    assert.equal(parseOpeningRows('Acme,INV-1,2026-01-05,12.50')[0].amountCents, 1250);

    const csv = 'date,description,amount\n2026-11-01,Taxi,5000\n';
    assert.equal(parseCorporateCardCsv(csv, { claimCurrency: 'JPY' }).charges[0].amountCents, 5000);
    assert.equal(parseCorporateCardCsv(csv, { claimCurrency: 'USD' }).charges[0].amountCents, 500000);
  });

  test('the search box compares a typed amount on the books\' scale', () => {
    // absAmount is base minor units over 100, so ¥4,000 is 40 and ¥6,000 is 60
    const tx = (id: string, yen: number) => ({ id, date: '2026-11-01', description: id, status: 'completed', type: 'actual', lines: [], totalAmountCents: yen,
      _normalized: { absAmount: yen / 100, sanitizedDescription: id } } as unknown as NormalizedTransaction);
    const options = { normalized: [tx('small', 4000), tx('large', 6000)], filterCriteria: null, accounts: [], activeView: null, dimensionNodes: [],
      thresholds: { avg: 0, totalVolume: 0, percentiles: { top10: 0, top25: 0, bottom10: 0 } } };
    const ids = (searchTerm: string, currency?: string) => TransactionQueryEngine.query({ ...options, searchTerm, currency }).map(t => t.id);
    assert.deepEqual(ids('> 5000', 'JPY'), ['large']);
    assert.deepEqual(ids('between 3000 and 5000', 'JPY'), ['small']);
    assert.deepEqual(ids('min:5000', 'JPY'), ['large']);
    assert.deepEqual(ids('> 50', 'USD'), ['large'], 'USD is explicit for this legacy cents example');
  });
});

describe('MU-01: edit in place on screen', () => {
  afterEach(() => cleanup());
  const edit = (label: string) => fireEvent.click(screen.getByRole('button', { name: inlineEditName(`Edit ${label}`) }));

  test('a yen price shows and saves whole yen; a dinar price three places', async () => {
    const saved: unknown[] = [];
    render(<>
      <InlineEdit kind="money" currency="JPY" value={1200} display="¥1,200" label="Price in yen" onSave={v => { saved.push(v); }} />
      <InlineEdit kind="money" currency="KWD" value={1250} display="KWD 1.250" label="Price in dinars" onSave={v => { saved.push(v); }} />
    </>);
    edit('Price in yen');
    const yen = screen.getByLabelText('Price in yen') as HTMLInputElement;
    assert.equal(yen.value, '1200');
    fireEvent.change(yen, { target: { value: '1500' } });
    await act(async () => { fireEvent.keyDown(yen, { key: 'Enter' }); });
    edit('Price in dinars');
    const kwd = screen.getByLabelText('Price in dinars') as HTMLInputElement;
    assert.equal(kwd.value, '1.250');
    fireEvent.change(kwd, { target: { value: '2.5' } });
    await act(async () => { fireEvent.keyDown(kwd, { key: 'Enter' }); });
    assert.deepEqual(saved, [1500, 2500]);
  });
});

describe('OPEN-357: register Min/Max inputs keep currency display while using query scale', () => {
  afterEach(() => cleanup());
  const gridModel = (filterCriteria: FilterCriteria, onFilterApplied: (next: FilterCriteria) => void): TransactionGridModel => ({
    naturalColumnOrder: [], columnLayout: { order: [], widths: {} }, columnOrder: [], stats: { inflowCents: 0, outflowCents: 0, count: 0 }, formId: 'register-filter',
    filterCriteria, onFilterApplied, searchTerm: '', setSearchTerm: () => {}, viewMode: 'grid', selectedIds: new Set<string>(), setSelectedIds: () => {},
    sortConfig: null, handleSort: () => {}, transactionsWithBalance: [], totalBalancedSum: 0, selectedMetricsResult: { sum: 0, mean: 0 },
    activeFilterColumn: 'amount', setActiveFilterColumn: () => {}, columnSearchTerms: {}, setColumnSearchTerms: () => {}, show: () => false,
    columnFilterValues: {}, toggleColumnFilter: () => {}, pivotData: [], isMobileGrid: false, isTabletGrid: false, rowHeight: 48,
    gridCols: '1fr', itemData: {}, itemKey: () => 'empty', navigationFields: [], gridAnnouncement: '', onGridFocusChange: () => {},
    onGridEdit: () => {}, focusedCell: null, editingCell: null,
  } as unknown as TransactionGridModel);

  test('JPY and KWD bounds compare at the engine scale and still display in the typed currency', () => {
    const fixtures = [
      { currency: 'JPY', min: '5000', max: '250000', minFilter: 50, maxFilter: 2500 },
      { currency: 'KWD', min: '5.000', max: '250.000', minFilter: 50, maxFilter: 2500 },
    ];
    for (const fixture of fixtures) {
      useLedgerStore.setState({ baseCurrency: fixture.currency });
      function Probe() {
        const [filterCriteria, onFilterApplied] = React.useState<FilterCriteria>({});
        return <>
          <TransactionGridBody model={gridModel(filterCriteria, onFilterApplied)} />
          <output data-testid="min-filter-value">{String(filterCriteria.minAmount ?? '')}</output>
          <output data-testid="max-filter-value">{String(filterCriteria.maxAmount ?? '')}</output>
        </>;
      }
      render(<Probe />);
      const min = screen.getByLabelText('Min Value') as HTMLInputElement;
      const max = screen.getByLabelText('Max Value') as HTMLInputElement;
      fireEvent.change(min, { target: { value: fixture.min } });
      fireEvent.change(max, { target: { value: fixture.max } });

      assert.equal((screen.getByLabelText('Min Value') as HTMLInputElement).value, fixture.min);
      assert.equal((screen.getByLabelText('Max Value') as HTMLInputElement).value, fixture.max);
      assert.equal(screen.getByTestId('min-filter-value').textContent, String(fixture.minFilter));
      assert.equal(screen.getByTestId('max-filter-value').textContent, String(fixture.maxFilter));
      cleanup();
    }
  });
});
