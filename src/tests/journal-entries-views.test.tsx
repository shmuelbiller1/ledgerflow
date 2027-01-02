/**
 * Journal Entries In/Out totals: Effective activity (default) cancels active reversal pairs and restores an entry
 * when its reversal is undone; All activity keeps every posted entry. The screen and the report/API path share one
 * rule, work on period-filtered fictional data in a foreign-currency book, and show zero rather than blank.
 */
import './helpers/dom';
import test, { after, afterEach, before, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import TransactionGrid from '../components/ledger/TransactionGrid';
import { calculateFilteredTotals, effectiveTransactionIds, type JournalTotalsView } from '../lib/txFilters';
import { listStateFromParams, listStateToParams } from '../lib/listPermalink';
import { formatCurrency } from '../lib/utils';
import { forgetKeptLists } from '../lib/keptLists';
import { balanceRouteHarness } from './helpers/balanceRouteHarness';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount, makeTransaction } from './fixtures';
import type { AnyCommandDefinition } from '../server/commands/types';
import { journalCreateCommand } from '../server/commands/ledger';
import { journalDeleteCommand, journalEditCommand } from '../server/commands/journalEdit';
import { journalReverseCommand } from '../server/commands/journalReverse';
import { commandHarness, MemoryDb } from './helpers/commandTestUtils';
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

test('API create, edit, remove and reverse keep both totals from the stored entries', async () => {
  const OWNER = 'owner-1';
  const WS = 'ws-journal-views-flow';
  const id = (name: string) => `${WS}_${name}`;
  const flowAccounts: ChartAccount[] = [
    makeChartAccount({ id: id('bank'), code: '1000', name: 'Checking', type: 'asset', category: 'Cash' }),
    makeChartAccount({ id: id('sales'), code: '4000', name: 'Sales', type: 'income', category: 'Revenue' }),
    makeChartAccount({ id: id('rent'), code: '6000', name: 'Rent', type: 'expense', category: 'Expense' }),
  ];
  const commands: AnyCommandDefinition[] = [journalCreateCommand, journalEditCommand, journalDeleteCommand, journalReverseCommand];
  const h = await commandHarness({
    commands, workspaceId: WS,
    seed(db: MemoryDb) {
      db.seed(`workspaces/${WS}`, { uid: OWNER, name: 'Fictional euro books', currency: EUR, members: [OWNER], roles: { [OWNER]: 'owner' } });
      for (const account of flowAccounts) db.seed(`chartAccounts/${account.id}`, { ...account, workspaceId: WS, uid: OWNER });
    },
  });
  const totals = (view: JournalTotalsView) => calculateFilteredTotals(
    h.db.entries('transactions').map(row => ({ ...row.data, id: row.id } as Transaction)), flowAccounts, EUR, { view },
  );
  const run = async (name: string, input: Record<string, unknown>) => {
    const answer = await h.run(OWNER, name, input);
    assert.equal(answer.status, 200, await answer.clone().text());
    return await answer.json() as { data: { transaction?: { id: string }; reversal?: { id: string } } };
  };
  const journal = (extra: Record<string, unknown> = {}) => ({ transaction: {
    workspaceId: WS, date: '2026-04-10', description: 'Foreign sale', currency: 'USD', exchangeRate: 0.9,
    totalAmountCents: 20000, status: 'completed', type: 'income',
    lines: [{ accountId: id('bank'), amountCents: 20000 }, { accountId: id('sales'), amountCents: -20000 }], ...extra,
  } });

  const created = await run('journal.create', journal());
  const originalId = created.data.transaction!.id;
  assert.deepEqual([totals('effective').inflowCents, totals('effective').outflowCents], [18000, 0], 'the foreign sale converts at 0.9');

  const draft = await run('journal.create', journal({ status: 'draft', description: 'Draft', date: '2026-04-11', totalAmountCents: 5000, lines: [{ accountId: id('rent'), amountCents: 5000 }, { accountId: id('bank'), amountCents: -5000 }] }));
  const draftId = draft.data.transaction!.id;
  assert.deepEqual([totals('effective').inflowCents, totals('effective').outflowCents], [18000, 0], 'a draft adds nothing');
  await run('journal.edit', { id: draftId, transaction: { date: '2026-04-11', description: 'Edited draft', status: 'draft', type: 'expense', currency: 'USD', exchangeRate: 0.9, totalAmountCents: 10000, lines: [{ accountId: id('rent'), amountCents: 10000 }, { accountId: id('bank'), amountCents: -10000 }] } });
  await run('journal.delete', { id: draftId });
  assert.deepEqual([totals('effective').inflowCents, totals('effective').outflowCents], [18000, 0], 'editing and removing a draft leaves the totals');

  const reversed = await run('journal.reverse', { id: originalId, reversalDate: '2026-04-12', reason: 'Correction' });
  assert.ok(reversed.data.reversal!.id);
  assert.deepEqual([totals('effective').inflowCents, totals('effective').outflowCents, totals('effective').postableCount], [0, 0, 0]);
  assert.deepEqual([totals('all').inflowCents, totals('all').outflowCents, totals('all').postableCount], [18000, 18000, 2]);
});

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

  test('screen totals follow create, edit, reverse, undo and remove', () => {
    useLedgerStore.setState({ transactions: [], accounts });
    markComponentCollectionsLoaded('accounts', 'transactions');
    const view = render(<TransactionGrid />);
    const bar = () => view.getByTestId('filtered-totals-bar');
    const inflow = () => bar().querySelector('[data-testid="filtered-inflow"]')!.textContent || '';
    const outflow = () => bar().querySelector('[data-testid="filtered-outflow"]')!.textContent || '';
    const shows = (cents: number) => formatCurrency(cents, EUR).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const expectTotals = (inCents: number, outCents: number) => {
      assert.match(inflow(), new RegExp(shows(inCents)), `in ${inCents}`);
      assert.match(outflow(), new RegExp(shows(outCents)), `out ${outCents}`);
    };
    const sale = entry('live-sale', '2026-04-10', [['bank', 20000], ['sales', -20000]], { exchangeRate: 0.9 });
    const reversal = entry('live-reversal', '2026-04-11', [['bank', -20000], ['sales', 20000]], { exchangeRate: 0.9, type: 'reversal', metadata: { isReversal: true, reversesTxId: 'live-sale' } });
    const undo = entry('live-undo', '2026-04-12', [['bank', 20000], ['sales', -20000]], { exchangeRate: 0.9, type: 'reversal', metadata: { isReversal: true, reversesTxId: 'live-reversal' } });
    expectTotals(0, 0);
    act(() => useLedgerStore.setState({ transactions: [sale] }));
    expectTotals(18000, 0);
    const edited = entry('live-sale', '2026-04-10', [['bank', 30000], ['sales', -30000]], { exchangeRate: 0.9 });
    act(() => useLedgerStore.setState({ transactions: [edited] }));
    expectTotals(27000, 0);
    act(() => useLedgerStore.setState({ transactions: [{ ...edited, reversalEventId: 'live-reversal' }, reversal] }));
    expectTotals(0, 0);
    act(() => useLedgerStore.setState({ transactions: [{ ...edited, reversalEventId: 'live-reversal' }, { ...reversal, reversalEventId: 'live-undo' }, undo] }));
    expectTotals(27000, 0);
    act(() => useLedgerStore.setState({ transactions: [{ ...edited, reversalEventId: 'live-reversal' }, reversal] }));
    expectTotals(0, 0);
    act(() => useLedgerStore.setState({ transactions: [] }));
    expectTotals(0, 0);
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
