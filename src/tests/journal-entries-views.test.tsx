/**
 * Journal Entries In/Out totals: Effective activity (default) cancels active reversal pairs and restores an entry
 * when its reversal is undone; All activity keeps every posted entry. The screen and the report/API path share one
 * rule, work on period-filtered fictional data in a foreign-currency book, and show zero rather than blank.
 */
import './helpers/dom';
import test, { after, afterEach, before, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, within } from '@testing-library/react';
import TransactionGrid from '../components/ledger/TransactionGrid';
import { calculateFilteredTotals, effectiveTransactionIds, type JournalTotalsView } from '../lib/txFilters';
import { listStateFromParams, listStateToParams } from '../lib/listPermalink';
import { formatCurrency } from '../lib/utils';
import { forgetKeptLists } from '../lib/keptLists';
import { balanceRouteHarness } from './helpers/balanceRouteHarness';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount, makeTransaction } from './fixtures';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import type { ChartAccount, Transaction } from '../types';

const accounts: ChartAccount[] = [
  makeChartAccount({ id: 'bank', code: '1000', name: 'Checking', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'sales', code: '4000', name: 'Sales', type: 'income', category: 'Revenue' }),
  makeChartAccount({ id: 'rent', code: '6000', name: 'Rent', type: 'expense', category: 'Expense' }),
];
const entry = (id: string, date: string, lines: Array<[string, number]>, extra: Partial<Transaction> = {}) => makeTransaction({
  id, date, description: `Fictional ${id}`, status: 'completed', type: 'journal', currency: 'USD',
  totalAmountCents: Math.max(...lines.map(([, cents]) => Math.abs(cents))),
  lines: lines.map(([accountId, amountCents]) => ({ accountId, accountName: accountId, amountCents })), ...extra,
});

// USD entries in EUR books at 0.9: every cent here converts to exact euro cents.
const plain = entry('plain-sale', '2026-04-02', [['bank', 20000], ['sales', -20000]], { exchangeRate: 0.9 });
const reversedOriginal = entry('reversed-sale', '2026-04-03', [['bank', 500000], ['sales', -500000]], {
  exchangeRate: 0.9, reversalEventId: 'reversed-sale-back',
});
const reversal = entry('reversed-sale-back', '2026-04-04', [['bank', -500000], ['sales', 500000]], {
  exchangeRate: 0.9, type: 'reversal', metadata: { isReversal: true, reversesTxId: 'reversed-sale' },
});
const undoneOriginal = entry('undone-expense', '2026-04-05', [['rent', 10000], ['bank', -10000]], {
  exchangeRate: 0.9, reversalEventId: 'undone-expense-back',
});
const undoneReversal = entry('undone-expense-back', '2026-04-06', [['rent', -10000], ['bank', 10000]], {
  exchangeRate: 0.9, metadata: { isReversal: true, reversesTxId: 'undone-expense' },
});
const undoOfReversal = entry('undone-expense-back-back', '2026-04-07', [['rent', 10000], ['bank', -10000]], {
  exchangeRate: 0.9, metadata: { isReversal: true, reversesTxId: 'undone-expense-back' },
});
const earlierPeriod = entry('march-sale', '2026-03-15', [['bank', 50000], ['sales', -50000]], { exchangeRate: 0.9 });
const aprilEntries = [plain, reversedOriginal, reversal, undoneOriginal, undoneReversal, undoOfReversal];

const EUR = 'EUR';
const allExpected = { inflowCents: 18000 + 450000 + 9000, outflowCents: 450000 + 9000 + 9000 };
const effectiveExpected = { inflowCents: 18000, outflowCents: 9000 };

const totalsOf = (transactions: Transaction[], view: JournalTotalsView) => calculateFilteredTotals(transactions, accounts, EUR, { view });

test('one rule for both views: active reversals cancel, an undone reversal restores the original, and periods stay separate', () => {
  assert.deepEqual([...effectiveTransactionIds(aprilEntries)].sort(), ['plain-sale', 'undone-expense']);
  const effective = totalsOf(aprilEntries, 'effective');
  const all = totalsOf(aprilEntries, 'all');
  assert.deepEqual([effective.inflowCents, effective.outflowCents], [effectiveExpected.inflowCents, effectiveExpected.outflowCents]);
  assert.deepEqual([all.inflowCents, all.outflowCents], [allExpected.inflowCents, allExpected.outflowCents]);
  // the earlier record is not part of the April list for either view; it only counts when its own period is chosen
  const march = entry('march-only', '2026-03-15', [['bank', 50000], ['sales', -50000]], { exchangeRate: 0.9 });
  for (const view of ['effective', 'all'] as const) {
    assert.equal(totalsOf(aprilEntries, view).inflowCents, totalsOf([...aprilEntries, march].filter(t => t.date >= '2026-04-01'), view).inflowCents);
    assert.equal(totalsOf([march], view).inflowCents, 45000);
  }
  // an empty period is zero, never blank or NaN
  for (const view of ['effective', 'all'] as const) {
    assert.deepEqual([totalsOf([], view).inflowCents, totalsOf([], view).outflowCents, totalsOf([], view).postableCount], [0, 0, 0]);
  }
});

describe('Journal Entries screen totals', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/');
    forgetKeptLists();
    useUIStore.setState({ language: 'en', activeTab: 'transactions', filterCriteria: { startDate: '2026-04-01', endDate: '2026-04-30' } });
    setComponentWorkspace('owner', EUR);
    useLedgerStore.setState({ transactions: [...aprilEntries, earlierPeriod], accounts });
    markComponentCollectionsLoaded('accounts', 'transactions');
  });
  afterEach(() => {
    cleanup();
    window.history.replaceState({}, '', '/');
    forgetKeptLists();
    useUIStore.setState({ filterCriteria: null });
    useLedgerStore.setState({ transactions: [], accounts: [] });
  });

  test('default Effective activity reconciles; All activity includes reversed pairs; the explanation is visible and the choice survives paging', () => {
    const view = render(<TransactionGrid />);
    const bar = view.getByTestId('filtered-totals-bar');
    const effective = within(bar).getByRole('radio', { name: 'Effective activity' });
    const all = within(bar).getByRole('radio', { name: 'All activity' });
    assert.equal(effective.getAttribute('aria-checked'), 'true');
    const inflow = () => bar.querySelector('[data-testid="filtered-inflow"]')!.textContent || '';
    const outflow = () => bar.querySelector('[data-testid="filtered-outflow"]')!.textContent || '';
    assert.ok(inflow().includes(formatCurrency(effectiveExpected.inflowCents, EUR)));
    assert.ok(outflow().includes(formatCurrency(effectiveExpected.outflowCents, EUR)));
    assert.match(within(bar).getByTestId('totals-view-explanation').textContent || '', /affect the books now.*undone reversal puts the original back/i);

    fireEvent.click(all);
    assert.equal(all.getAttribute('aria-checked'), 'true');
    assert.ok(inflow().includes(formatCurrency(allExpected.inflowCents, EUR)));
    assert.ok(outflow().includes(formatCurrency(allExpected.outflowCents, EUR)));
    assert.match(within(bar).getByTestId('totals-view-explanation').textContent || '', /every entry posted in the period.*including reversed/i);
    assert.equal(new URLSearchParams(window.location.search).get('view'), 'all');

    // paging away and back (unmount/remount) keeps All activity selected and the same totals
    view.unmount();
    const again = render(<TransactionGrid />);
    const barAgain = again.getByTestId('filtered-totals-bar');
    assert.equal(within(barAgain).getByRole('radio', { name: 'All activity' }).getAttribute('aria-checked'), 'true');
    assert.ok((barAgain.querySelector('[data-testid="filtered-inflow"]')!.textContent || '').includes(formatCurrency(allExpected.inflowCents, EUR)));
    assert.ok((barAgain.querySelector('[data-testid="filtered-outflow"]')!.textContent || '').includes(formatCurrency(allExpected.outflowCents, EUR)));
  });

  test('a period with no entries shows zero, not blank, and a shared link keeps the chosen view', () => {
    useUIStore.setState({ filterCriteria: { startDate: '2026-05-01', endDate: '2026-05-31' } });
    const view = render(<TransactionGrid />);
    const bar = view.getByTestId('filtered-totals-bar');
    assert.match(bar.querySelector('[data-testid="filtered-inflow"]')!.textContent || '', new RegExp(formatCurrency(0, EUR).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(bar.querySelector('[data-testid="filtered-outflow"]')!.textContent || '', new RegExp(formatCurrency(0, EUR).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    view.unmount();

    const params = listStateToParams({ search: '', totalsView: 'all' }, new URLSearchParams('report=pnl'));
    assert.equal(params.get('view'), 'all');
    assert.equal(listStateFromParams(params).totalsView, 'all');
    window.history.replaceState({}, '', `/?${params.toString()}`);
    useUIStore.setState({ filterCriteria: { startDate: '2026-04-01', endDate: '2026-04-30' } });
    const shared = render(<TransactionGrid />);
    const sharedBar = shared.getByTestId('filtered-totals-bar');
    assert.equal(within(sharedBar).getByRole('radio', { name: 'All activity' }).getAttribute('aria-checked'), 'true');
    assert.ok((sharedBar.querySelector('[data-testid="filtered-inflow"]')!.textContent || '').includes(formatCurrency(allExpected.inflowCents, EUR)));
  });
});

const url = process.env.LF_TEST_DATABASE_URL;
const seededTransaction = (ws: string, tx: Transaction): Transaction => ({ ...tx, workspaceId: ws, uid: 'journal-owner', currency: 'USD', exchangeRate: 0.9 });
const seededAccount = (ws: string, a: ChartAccount): ChartAccount => ({ ...a, workspaceId: ws, uid: 'journal-owner' });

describe('Journal Entries totals API', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const db = balanceRouteHarness('journalviews', 'Journal views');
  const ws = db.ws;
  before(async () => {
    await db.start({
      chartAccounts: accounts.map(a => seededAccount(ws, a)),
      transactions: [...aprilEntries, earlierPeriod].map(t => seededTransaction(ws, t)),
    }, { currency: EUR, timezone: 'UTC', name: 'Fictional euro books' });
  });
  after(() => db.stop());

  test('the same effective and all-activity totals come back for the period, with the earlier record excluded and empty periods at zero', async () => {
    const from = '2026-04-01', to = '2026-04-30';
    const effective = await db.get<{ view: string; totals: { inflowCents: number; outflowCents: number }; effective: { inflowCents: number; outflowCents: number }; all: { inflowCents: number; outflowCents: number }; entriesRead: number }>('journal-totals', { workspaceId: ws, from, to });
    assert.equal(effective.status, 200, JSON.stringify(effective.body));
    assert.equal(effective.body.view, 'effective');
    assert.deepEqual([effective.body.totals.inflowCents, effective.body.totals.outflowCents], [effectiveExpected.inflowCents, effectiveExpected.outflowCents]);
    assert.deepEqual([effective.body.all.inflowCents, effective.body.all.outflowCents], [allExpected.inflowCents, allExpected.outflowCents]);
    assert.equal(effective.body.entriesRead, aprilEntries.length);
    assert.equal(effective.headers.get('cache-control'), 'no-store');

    const all = await db.get<{ view: string; totals: { inflowCents: number; outflowCents: number } }>('journal-totals', { workspaceId: ws, from, to, view: 'all' });
    assert.equal(all.status, 200, JSON.stringify(all.body));
    assert.equal(all.body.view, 'all');
    assert.deepEqual([all.body.totals.inflowCents, all.body.totals.outflowCents], [allExpected.inflowCents, allExpected.outflowCents]);

    const entryQueryEffective = await db.get<{ view: string; totals: { inflowCents: number; outflowCents: number }; journalTotals: { effective: { inflowCents: number; outflowCents: number }; all: { inflowCents: number; outflowCents: number } } }>('entry-query', { workspaceId: ws, from, to });
    assert.equal(entryQueryEffective.status, 200, JSON.stringify(entryQueryEffective.body));
    assert.deepEqual([entryQueryEffective.body.totals.inflowCents, entryQueryEffective.body.totals.outflowCents], [effectiveExpected.inflowCents, effectiveExpected.outflowCents]);
    assert.deepEqual([entryQueryEffective.body.journalTotals.all.inflowCents, entryQueryEffective.body.journalTotals.all.outflowCents], [allExpected.inflowCents, allExpected.outflowCents]);

    const entryQueryAll = await db.get<{ totals: { inflowCents: number; outflowCents: number } }>('entry-query', { workspaceId: ws, from, to, view: 'all' });
    assert.deepEqual([entryQueryAll.body.totals.inflowCents, entryQueryAll.body.totals.outflowCents], [allExpected.inflowCents, allExpected.outflowCents]);

    const empty = await db.get<{ effective: { inflowCents: number; outflowCents: number; count: number }; all: { inflowCents: number; outflowCents: number; count: number } }>('journal-totals', { workspaceId: ws, from: '2026-05-01', to: '2026-05-31' });
    assert.equal(empty.status, 200, JSON.stringify(empty.body));
    for (const totals of [empty.body.effective, empty.body.all]) assert.deepEqual([totals.inflowCents, totals.outflowCents, totals.count], [0, 0, 0]);
    assert.equal((await db.get('journal-totals', { workspaceId: ws, from, to, view: 'recent' })).status, 400);
  });
});
