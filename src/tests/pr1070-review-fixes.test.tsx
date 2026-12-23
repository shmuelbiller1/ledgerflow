/**
 * Review fixes on #1070: typed amounts never rounded to fit a currency, blanket CSV amounts in each order's own
 * minor units, half-timed duplicate groups, direction-preserving query bounds, saved-view bounds in the books'
 * currency, three-decimal amounts in typed commands, and the payroll / 1099 notes shown to everyone who sees them.
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { typedMinorUnits } from '../lib/typedMinorUnits';
import { blanketCsvRows, type BlanketOrderReview, type BlanketOrderRow } from '../lib/blanketOrders';
import { scanHistoricExposure, type ExposureRecord } from '../lib/historicExposure';
import { TransactionQueryEngine, type QueryEngineOptions } from '../lib/TransactionQueryEngine';
import type { SavedView } from '../stores/useSavedViewsStore';
import { computeSavedViewMetrics } from '../lib/savedViewMetrics';
import { parseNaturalLanguageEntry } from '../lib/algorithms/nl-parser';
import { PayRunHistory } from '../components/hr/PayRunHistory';
import Us1099PreviewReportView from '../components/reporting/Us1099PreviewReportView';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import type { PayRun, Transaction } from '../types';

afterEach(() => cleanup());

describe('typed amounts in a currency\'s minor units', () => {
  test('never rounded to fit: whole yen, three-decimal dinars, plain numbers only', () => {
    assert.deepEqual(typedMinorUnits('12', 'JPY'), { cents: 12 });
    assert.match(typedMinorUnits('12.5', 'JPY').problem || '', /JPY amounts are whole numbers/);
    assert.deepEqual(typedMinorUnits('1.234', 'KWD'), { cents: 1234 });
    assert.match(typedMinorUnits('1.2345', 'KWD').problem || '', /at most 3 decimal places/);
    assert.deepEqual(typedMinorUnits('10.5', 'USD'), { cents: 1050 });
    assert.match(typedMinorUnits('1e3', 'USD').problem || '', /Enter an amount/);
    assert.match(typedMinorUnits('-5', 'USD').problem || '', /Enter an amount/);
    assert.match(typedMinorUnits('', 'USD').problem || '', /Enter an amount/);
  });
});

describe('blanket orders CSV', () => {
  const row = (currency: string, cents: Partial<BlanketOrderRow>): BlanketOrderRow => ({
    poId: currency, poNumber: `PO-${currency}`, vendorName: 'V', issueDate: '2026-01-01', currency, validUntil: '2026-12-31',
    capCents: 0, receivedCents: 0, billedCents: 0, usedCents: 0, leftCents: 0, daysLeft: 30, state: 'open', receipts: 0, bills: 0, billsOtherCurrency: 0,
    ...cents,
  });
  test('each row in its own currency\'s minor units (0, 2 and 3 decimals), negatives kept, currencies side by side', () => {
    const review = { rows: [
      row('JPY', { capCents: 100000, receivedCents: 25000, billedCents: 30000, usedCents: 30000, leftCents: 70000 }),
      row('USD', { capCents: 1000000, receivedCents: 70000, billedCents: 5000, usedCents: 70000, leftCents: 930000 }),
      row('KWD', { capCents: 1500, receivedCents: 1234, billedCents: 1750, usedCents: 1750, leftCents: -250, state: 'over-drawn' }),
    ], totals: [], skipped: { notBlanket: 0, cancelled: 0, invalidAgreement: 0, draftsBills: 0, billsOtherCurrency: 0, undated: 0 } } as BlanketOrderReview;
    const amounts = blanketCsvRows(review).map(r => [r[4], ...r.slice(5, 10)]);
    assert.deepEqual(amounts, [
      ['JPY', '100000', '25000', '30000', '30000', '70000'],
      ['USD', '10000.00', '700.00', '50.00', '700.00', '9300.00'],
      ['KWD', '1.500', '1.234', '1.750', '1.750', '-0.250'],
    ]);
  });
});

describe('historic exposure: a group with a record that has no creation time', () => {
  const entry = (id: string, createdAt: string | undefined): ExposureRecord => ({
    id, date: '2026-05-01', createdAt, status: 'completed', type: 'journal', currency: 'USD', totalAmountCents: 10000, description: 'Office rent',
    lines: [{ accountId: 'rent', amountCents: 10000 }, { accountId: 'bank', amountCents: -10000 }],
  });
  const dupes = (records: ExposureRecord[]) => scanHistoricExposure({ baseCurrency: 'USD', transactions: records }).filter(f => f.check === 'duplicate-posting');
  test('one timed and one untimed copy are listed for review', () => {
    assert.deepEqual(dupes([entry('t', '2026-05-01T10:00:00Z'), entry('u', undefined)]).map(f => [f.severity, f.ids]), [['review', ['u', 't']]]);
  });
  test('timed copies outside the window, with no untimed copy, are still left out', () => {
    assert.deepEqual(dupes([entry('t1', '2026-05-01T10:00:00Z'), entry('t2', '2026-05-01T14:00:00Z')]), []);
  });
});

describe('query bounds the currency cannot hold exactly', () => {
  const tx = (id: string, yen: number) => ({
    id, date: '2026-05-01', description: id, status: 'completed', type: 'actual', lines: [{ accountId: '501', amountCents: yen }],
    totalAmountCents: yen, _normalized: { absAmount: yen / 100, sanitizedDescription: id },
  }) as unknown as Transaction & { _normalized: { absAmount: number; sanitizedDescription: string } };
  const ids = (searchTerm: string) => TransactionQueryEngine.query({
    normalized: [tx('y5000', 5000), tx('y5001', 5001)], filterCriteria: null, searchTerm, accounts: [], activeView: null,
    dimensionNodes: [], thresholds: { avg: 0, totalVolume: 0, percentiles: { top10: 0, top25: 0, bottom10: 0 } },
    currency: 'JPY',
  } as unknown as QueryEngineOptions).map(t => t.id);
  test('a fractional bound moves to the whole yen inside it, in the direction of the comparison', () => {
    assert.deepEqual(ids('>= 5000.4'), ['y5001']);
    assert.deepEqual(ids('> 5000.4'), ['y5001']);
    assert.deepEqual(ids('<= 5000.4'), ['y5000']);
    assert.deepEqual(ids('< 5000.4'), ['y5000']);
    assert.deepEqual(ids('between 4999.5 and 5000.9'), ['y5000']);
    assert.deepEqual(ids('at least 5000.4'), ['y5001']);
  });
  test('whole bounds are read as before', () => {
    assert.deepEqual(ids('>= 5000'), ['y5000', 'y5001']);
    assert.deepEqual(ids('> 5000'), ['y5001']);
    assert.deepEqual(ids('between 5000 and 5001'), ['y5000', 'y5001']);
  });
});

describe('saved-view bounds are in the books\' currency', () => {
  const euroEntry = { id: 'eur', date: '2026-05-01', description: 'EUR bill', status: 'completed', type: 'actual', currency: 'EUR', exchangeRate: 1.1,
    totalAmountCents: 10000, lines: [{ accountId: 'exp', amountCents: 10000 }, { accountId: 'bank', amountCents: -10000 }] } as unknown as Transaction;
  const view = (minAmountCents: number) => ({ id: 'v', name: 'v', filter: { minAmountCents } }) as unknown as SavedView;
  test('a €100 entry at 1.1 is $110 in USD books: inside a $105 minimum, outside a $115 one', () => {
    const accounts = [{ id: 'exp', type: 'expense' }, { id: 'bank', type: 'asset' }] as never;
    assert.equal(computeSavedViewMetrics(view(10500), [euroEntry], accounts).matchingCount, 1);
    assert.equal(computeSavedViewMetrics(view(11500), [euroEntry], accounts).matchingCount, 0);
  });
  test('a legacy EUR entry is measured in yen minor units for saved-view bounds', () => {
    const accounts = [{ id: 'exp', type: 'expense' }, { id: 'bank', type: 'asset' }] as never;
    const yenEntry = { ...euroEntry, exchangeRate: 160 };
    assert.equal(computeSavedViewMetrics(view(15500), [yenEntry], accounts, [], [], 'JPY').matchingCount, 1);
    assert.equal(computeSavedViewMetrics(view(16500), [yenEntry], accounts, [], [], 'JPY').matchingCount, 0);
  });
});

describe('typed commands in a three-decimal currency', () => {
  test('every decimal the currency has is kept', () => {
    assert.equal(parseNaturalLanguageEntry('paid 1.234 for coffee', 'KWD').amountCents, 1234);
    assert.equal(parseNaturalLanguageEntry('paid 12.34 for coffee', 'USD').amountCents, 1234);
    assert.equal(parseNaturalLanguageEntry('paid 1500 for coffee', 'JPY').amountCents, 1500);
  });
});

describe('notes shown to everyone who sees the figures', () => {
  test('a pay run that left a local tax out says so without payroll access', () => {
    useAuthStore.setState({ isGuest: false, user: { uid: 'u1' } as never, currentWorkspaceId: 'ws1', workspaces: [{ id: 'ws1', uid: 'u1', name: 'T', currency: 'USD' } as never] });
    const run = { id: 'r1', date: '2026-05-15', status: 'processed', totalGrossCents: 100000, totalNetCents: 80000,
      employees: [{ employeeId: 'e1', name: 'Dana', grossCents: 100000, netCents: 80000, localTaxNotCalculated: ['Kings County: the county is not recorded'] }] } as unknown as PayRun;
    render(<PayRunHistory payRuns={[run]} canRunPayroll={false} onDone={() => {}} onError={() => {}} />);
    assert.match(screen.getAllByTestId('local-tax-not-calculated')[0].textContent || '', /Dana: Kings County/);
  });

  test('the 1099 worksheet says the import check covers only the loaded entries, even when none was found', () => {
    useAuthStore.setState({ isGuest: false, user: { uid: 'u1' } as never, currentWorkspaceId: 'ws1', workspaces: [{ id: 'ws1', uid: 'u1', name: 'T', currency: 'USD' } as never] });
    useLedgerStore.setState({ vendors: [], payments: [], transactions: [], truncatedCollections: { transactions: true } as never } as never);
    useDataNeedsStore.setState({ loaded: { vendors: true, payments: true, transactions: true } as never, failed: {} as never, loadedWorkspaceId: 'ws1' } as never);
    render(<Us1099PreviewReportView />);
    assert.equal(screen.queryByTestId('1099-imported-payroll'), null);
    assert.match(screen.getByTestId('1099-imported-payroll-loaded').textContent || '', /covers only the loaded entries/);
  });
});
