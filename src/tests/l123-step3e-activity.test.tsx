/**
 * L-123 step 3e: screens that sum a month or a year read the server's activity per account per month
 * (GET /api/v1/balances/activity, src/lib/periodActivity.ts, src/hooks/useServerActivity.ts) for the months the capped
 * loaded list may miss: every month on or before the oldest loaded day's month.
 *
 * Hand-worked case (cents), year Y = this year. Accounts: Cash (asset, Cash), Sales (income), Sales Tax (liability),
 * Rent (expense).
 *   E1 Y-01-10  Cash +1,100 / Sales −1,000 / Sales Tax −100
 *   E2 Y-01-20  Rent +400 / Cash −400
 *   E3 Y-01-25  Rent +50 (one line: unbalanced)
 *   E4 Y-02-05  Cash +2,200 / Sales −2,000 / Sales Tax −200
 *   E5 Y-02-15  Sales +500 / Cash −500 (a refund)
 *   E6 Y-02-25  Rent +400 / Cash −400
 *   E7 Y-03-10  Cash +3,300 / Sales −3,000 / Sales Tax −300
 *   E8 Y-03-20  Rent +600 / Cash −600
 * Loaded (the newest four, capped): E5…E8; oldest loaded day Y-02-15, so January and February come from the server.
 * Every entry, per month:
 *   Jan  Cash net 700 (dr 1,100 cr 400) · Sales −1,000 (cr 1,000) · Tax −100 · Rent 450 (dr 450) · 3 entries, 1 unbalanced
 *   Feb  Cash net 1,300 (dr 2,200 cr 900) · Sales −1,500 (dr 500 cr 2,000) · Tax −200 · Rent 400 · 3 entries
 *   Mar  Cash net 2,700 · Sales −3,000 · Tax −300 · Rent 600 · 2 entries
 * The loaded four alone: Feb Cash −900 · Sales 500 (dr 500) · Rent 400 · 2 entries; Mar as above; no January.
 * Screens:
 *   TaxManager (year Y): income = Sales 1,000 + 2,000 − 500 given back + 3,000 = 5,500 (loaded: 3,000 − 500 = 2,500);
 *     expenses = Rent 450 + 400 + 600 = 1,450 (loaded 1,000); so 4,050 earned (loaded 1,500); sales tax collected 600
 *     (loaded 300)
 *   FiscalPeriodManager, February: 3 entries, net impact −(−1,500 + 400) = 1,100 (loaded: 2 entries, −900); January:
 *     3 entries, net impact −(−1,000 + 450) = 550, 1 unbalanced (loaded: nothing)
 *   CashFlowPredictor trend, February (the oldest loaded month): 1,300 (loaded −900)
 *   BudgetLeft, Rent with a quarterly budget of 2,000 from Y-01: spent 1,450, left 550 (loaded: spent 1,000, left 1,000)
 *   BudgetLeft while editing a document, which is left out on both sides (server months and loaded ones):
 *     E6 (loaded, rent 400): spent 1,450 − 400 = 1,050
 *     E2 (January, not loaded, rent 400): spent 50 + 400 + 600 = 1,050, left 950. Leaving it out only of the loaded
 *     entries (the bug) kept it in the server's January: 1,450, left 550, so the unchanged 400 "would exceed" 550 − …
 */
import { stubFetch } from './helpers/dom';
import test, { after, afterEach, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import React from 'react';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { setComponentWorkspace } from './helpers/componentFixtures';
import TaxManager from '../components/finance/TaxManager';
import { BudgetLeft } from '../components/common/BudgetLeft';
import { useLedgerStore } from '../stores/useLedgerStore';
import { formatCurrency, workspaceYearMonth } from '../lib/utils';
import { resolveAccountRole } from '../lib/accountUtils';
import { reversalDate } from '../services/ledgerPost/postingCore';
import { activityByMonth, addPendingReversals, countActivity, mergedActivity, PENDING_REVERSAL, sumActivity, type ActivityByMonth } from '../lib/periodActivity';
import { availableBudget } from '../lib/availableBudget';
import { openingCutoff } from '../lib/serverBalances';
import type { SavedBudget } from '../lib/budgetActual';
import type { ChartAccount, Transaction } from '../types';
import type { Firestore } from '../server/db/pgFirestore';

const Y = workspaceYearMonth().year;
const from = `${Y}-01-01`, to = `${Y}-12-31`;
const chart = (ws: string): ChartAccount[] => [
  { id: `${ws}_cash`, workspaceId: ws, uid: 'owner-1', code: '1000', name: 'Cash', type: 'asset', category: 'Cash' } as ChartAccount,
  { id: `${ws}_sales`, workspaceId: ws, uid: 'owner-1', code: '4000', name: 'Sales', type: 'income', category: 'Sales' } as ChartAccount,
  { id: `${ws}_tax`, workspaceId: ws, uid: 'owner-1', code: '2200', name: 'Sales Tax Payable', type: 'liability', category: 'Tax' } as ChartAccount,
  { id: `${ws}_rent`, workspaceId: ws, uid: 'owner-1', code: '6000', name: 'Rent', type: 'expense', category: 'Rent' } as ChartAccount,
];
const LINES: Array<[string, Array<[string, number]>]> = [
  ['01-10', [['cash', 1100], ['sales', -1000], ['tax', -100]]],
  ['01-20', [['rent', 400], ['cash', -400]]],
  ['01-25', [['rent', 50]]],
  ['02-05', [['cash', 2200], ['sales', -2000], ['tax', -200]]],
  ['02-15', [['sales', 500], ['cash', -500]]],
  ['02-25', [['rent', 400], ['cash', -400]]],
  ['03-10', [['cash', 3300], ['sales', -3000], ['tax', -300]]],
  ['03-20', [['rent', 600], ['cash', -600]]],
];
const entries = (ws: string): Transaction[] => LINES.map(([day, lines], k) => ({
  id: `${ws}_e${k + 1}`, workspaceId: ws, uid: 'owner-1', date: `${Y}-${day}`, description: `E${k + 1}`,
  totalAmountCents: Math.max(...lines.map(([, c]) => Math.abs(c))), currency: 'USD', status: 'completed', type: 'journal',
  lines: lines.map(([a, amountCents]) => ({ accountId: `${ws}_${a}`, amountCents })),
}) as Transaction);
const loadedOf = (all: Transaction[]) => all.slice(4);

/** the hand-worked months above, for workspace `ws` */
const truth = (ws: string): ActivityByMonth => {
  const a = (net: number, debits: number, credits: number) => ({ net, debits, credits });
  return {
    [`${Y}-01`]: { entries: 3, unbalanced: 1, accounts: { [`${ws}_cash`]: a(700, 1100, 400), [`${ws}_sales`]: a(-1000, 0, 1000), [`${ws}_tax`]: a(-100, 0, 100), [`${ws}_rent`]: a(450, 450, 0) } },
    [`${Y}-02`]: { entries: 3, unbalanced: 0, accounts: { [`${ws}_cash`]: a(1300, 2200, 900), [`${ws}_sales`]: a(-1500, 500, 2000), [`${ws}_tax`]: a(-200, 0, 200), [`${ws}_rent`]: a(400, 400, 0) } },
    [`${Y}-03`]: { entries: 2, unbalanced: 0, accounts: { [`${ws}_cash`]: a(2700, 3300, 600), [`${ws}_sales`]: a(-3000, 0, 3000), [`${ws}_tax`]: a(-300, 0, 300), [`${ws}_rent`]: a(600, 600, 0) } },
  };
};
const answer = (body: unknown, urls: string[] = []) => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const target = String(input);
    urls.push(target);
    if (target.startsWith('/api/v1/balances/activity')) return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    return new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return urls;
};

describe('L-123 step 3e: activity per month (no database)', () => {
  const ws = 'component-workspace';
  const all = entries(ws), loaded = loadedOf(all), accounts = chart(ws);
  const sales = (id: string) => id === `${ws}_sales`, rent = (id: string) => id === `${ws}_rent`;
  afterEach(() => { cleanup(); useLedgerStore.setState({ truncatedCollections: {} }); });

  test('the fold over every entry is the hand-worked figures; over the loaded four it is not', () => {
    assert.equal(openingCutoff(loaded), `${Y}-02-15`);
    assert.deepEqual(activityByMonth(all, from, to, 'USD'), truth(ws));
    const own = activityByMonth(loaded, from, to, 'USD');
    assert.notDeepEqual(own, truth(ws));
    assert.equal(own[`${Y}-01`], undefined);
    assert.deepEqual(own[`${Y}-02`], { entries: 2, unbalanced: 0, accounts: { [`${ws}_cash`]: { net: -900, debits: 0, credits: 900 }, [`${ws}_sales`]: { net: 500, debits: 500, credits: 0 }, [`${ws}_rent`]: { net: 400, debits: 400, credits: 0 } } });
  });

  test('merged: January and February from the server, March from the loaded entries; no answer keeps the loaded fold', () => {
    const server = { workspaceId: ws, from, to, months: truth(ws) };
    const merged = mergedActivity(loaded, server, from, to, openingCutoff(loaded), ws, 'USD');
    assert.deepEqual(merged, truth(ws));
    assert.deepEqual(mergedActivity(loaded, null, from, to, openingCutoff(loaded), ws, 'USD'), activityByMonth(loaded, from, to, 'USD'));
    assert.deepEqual(mergedActivity(loaded, { ...server, workspaceId: 'other' }, from, to, openingCutoff(loaded), ws, 'USD'), activityByMonth(loaded, from, to, 'USD'), 'another workspace\'s answer is not used');
    // the screens' figures from it
    const y = [`${Y}-01`, `${Y}-12`] as const;
    assert.equal(-sumActivity(merged, ...y, sales, a => a.net), 5500, 'TaxManager income');
    assert.equal(-sumActivity(activityByMonth(loaded, from, to, 'USD'), ...y, sales, a => a.net), 2500);
    assert.equal(sumActivity(merged, ...y, rent, a => a.net), 1450, 'TaxManager expenses');
    const profit = (id: string) => sales(id) || rent(id);
    assert.equal(-sumActivity(merged, `${Y}-02`, `${Y}-02`, profit, a => a.net), 1100, 'FiscalPeriodManager February net impact');
    assert.deepEqual(countActivity(merged, `${Y}-01`, `${Y}-01`), { entries: 3, unbalanced: 1 });
    assert.equal(-sumActivity(merged, `${Y}-01`, `${Y}-01`, profit, a => a.net), 550);
    assert.equal(resolveAccountRole(accounts[0]), 'cash');
    assert.equal(sumActivity(merged, `${Y}-02`, `${Y}-02`, id => id === `${ws}_cash`, a => a.net), 1300, 'CashFlowPredictor February');
  });

  const budget: SavedBudget = { id: 'b-rent', uid: 'u', targetId: `${ws}_rent`, targetType: 'account', period: 'quarterly', amountCents: 2000, createdAt: `${Y}-01-01`, name: 'Rent' } as SavedBudget;
  test('BudgetLeft: the quarter from the server (1,450 spent), the loaded entries without it (1,000); the edited entry is left out', () => {
    const base = { homeCurrency: 'USD', budgets: [budget], accounts, transactions: loaded, accountId: `${ws}_rent`, date: `${Y}-02-20` };
    const activity = mergedActivity(loaded, { workspaceId: ws, from, to, months: truth(ws) }, from, to, openingCutoff(loaded), ws, 'USD');
    assert.equal(availableBudget(base)!.spentCents, 1000);
    assert.equal(availableBudget(base)!.leftCents, 1000);
    assert.equal(availableBudget({ ...base, activity })!.spentCents, 1450);
    assert.equal(availableBudget({ ...base, activity })!.leftCents, 550);
    // the activity useServerActivity gives while a document is edited: that document left out on both sides
    const without = (id: string) => {
      const others = (list: Transaction[]) => list.filter(t => t.id !== id);
      const months = activityByMonth(others(entries(ws)), from, to, 'USD');
      return mergedActivity(others(loaded), { workspaceId: ws, from, to, months }, from, to, openingCutoff(others(loaded)), ws, 'USD');
    };
    assert.equal(availableBudget({ ...base, activity: without(`${ws}_e6`), excludeDocumentId: `${ws}_e6` })!.spentCents, 1050, 'E6 (rent 400, loaded) is being edited');
    const e2 = availableBudget({ ...base, activity: without(`${ws}_e2`), excludeDocumentId: `${ws}_e2`, addingCents: 400 })!;
    assert.deepEqual([e2.spentCents, e2.leftCents, e2.wouldExceed], [1050, 950, false], 'E2 (January, not loaded) is being edited: counted once, as its new amount');
  });

  test('BudgetLeft leaves out only the posting the save replaces: a reversal stays', () => {
    // bill B posted P1 on Y-1-12-20 (rent 400); an edit on a locked day reversed it with R1 on Y-02-05 and posted
    // P2 on Y-02-05 (rent 400). Editing B again replaces P2 only: R1 (−400 in this quarter) stays in the books, so
    // the quarter's spent is −400 (natural sign), not 0 as when every entry tagged B was left out.
    const tx = (id: string, date: string, cents: number, metadata: Record<string, unknown>) => ({
      id, workspaceId: ws, uid: 'owner-1', date, description: id, totalAmountCents: 400, currency: 'USD', status: 'completed', type: 'journal',
      metadata: { billId: 'B', ...metadata }, lines: [{ accountId: `${ws}_rent`, amountCents: cents }, { accountId: `${ws}_cash`, amountCents: -cents }],
    }) as unknown as Transaction;
    const book = [tx('P1', `${Number(Y) - 1}-12-20`, 400, {}), tx('R1', `${Y}-02-05`, -400, { isReversal: true, reversesTxId: 'P1' }), tx('P2', `${Y}-02-05`, 400, {})];
    const left = availableBudget({ homeCurrency: 'USD', budgets: [budget], accounts, transactions: book, accountId: `${ws}_rent`, date: `${Y}-02-20`, excludeDocumentId: 'B' })!;
    assert.deepEqual([left.spentCents, left.leftCents], [-400, 2400]);
  });

  test('#444: a posting on a locked day stays in its period; the save reverses it on today', () => {
    // bill L: P1 on Y-01-15 (rent 400), the books locked through Y-01-31. Editing L to Y-02-10 and saving on
    // Y-04-05 keeps P1 in January, posts the new amount in February and reverses P1 on Y-04-05.
    //   Q1 preview (editing, 400 being added): spent 400 (P1, still in the books) → left 2,000 − 400 = 1,600;
    //     with the new 400 the quarter reaches 800, not over. The old exclusion gave spent 0, left 2,000.
    //   Q2 preview: P1's pending reversal (−400) is dated Y-04-05 → spent −400, left 2,400.
    //   An open period (no lock): P1 is replaced on its own day → Q1 spent 0, as before.
    const p1 = { id: 'P1', workspaceId: ws, uid: 'owner-1', date: `${Y}-01-15`, description: 'P1', totalAmountCents: 400, currency: 'USD', status: 'completed', type: 'journal',
      metadata: { billId: 'L' }, lines: [{ accountId: `${ws}_rent`, amountCents: 400 }, { accountId: `${ws}_cash`, amountCents: -400 }] } as unknown as Transaction;
    const lock = { lockDate: `${Y}-01-31`, lockException: null, today: `${Y}-04-05` };
    const base = { homeCurrency: 'USD', budgets: [budget], accounts, transactions: [p1], accountId: `${ws}_rent`, excludeDocumentId: 'L' };
    const q1 = availableBudget({ ...base, date: `${Y}-02-10`, addingCents: 400, lock })!;
    assert.deepEqual([q1.spentCents, q1.leftCents, q1.wouldExceed], [400, 1600, false]);
    const q2 = availableBudget({ ...base, date: `${Y}-04-20`, lock })!;
    assert.deepEqual([q2.spentCents, q2.leftCents], [-400, 2400]);
    const open = availableBudget({ ...base, date: `${Y}-02-10`, lock: { ...lock, lockDate: null } })!;
    assert.equal(open.spentCents, 0, 'an open posting is replaced on its own day, as before');
    const excepted = availableBudget({ ...base, date: `${Y}-02-10`, lock: { ...lock, lockException: { fromDate: `${Y}-01-01`, toDate: `${Y}-01-31` } } as never })!;
    assert.equal(excepted.spentCents, 0, 'a lock exception reopens January: P1 is replaced in place');
  });

  test('#444 (CodeRabbit on #447): the server save dates a reversal as the preview does, lock exception included', () => {
    // lock to Y-01-31; the exception reopens Y-01-01…Y-01-31. A January original is open: reversed on its own day.
    const ctx = { lockDate: `${Y}-01-31`, lockException: { fromDate: `${Y}-01-01`, toDate: `${Y}-01-31` } };
    assert.equal(reversalDate(`${Y}-01-15`, `${Y}-04-05`, ctx), `${Y}-01-15`);
    assert.equal(reversalDate(`${Y}-01-15`, `${Y}-04-05`, { lockDate: ctx.lockDate }), `${Y}-04-05`, 'without the exception: today');
    assert.equal(reversalDate(`${Y}-01-15`, `${Y}-04-05`, { lockDate: ctx.lockDate, lockException: { fromDate: `${Y}-02-01`, toDate: `${Y}-02-28` } }), `${Y}-04-05`, 'an exception elsewhere: today');
  });

  test('#444 (Codex on #447): the server\'s reversal of a posting older than the loaded entries is kept', () => {
    // loaded entries start Y-02-15 (cut-off month February); the server reverses a locked January posting on Y-04-05.
    // mergedActivity keeps the browser's own April, so the −400 comes only from the server's pendingReversal.
    const cutoff = openingCutoff(loaded);
    const reversal = (net: number) => ({ [`${Y}-04`]: { entries: 1, unbalanced: 0, accounts: { [`${ws}_rent`]: { net, debits: 0, credits: -net } } } });
    const server = { workspaceId: ws, from, to, months: truth(ws), pendingReversal: { [`${ws}_p1${PENDING_REVERSAL}`]: reversal(-400) } };
    const merged = mergedActivity(loaded, server, from, to, cutoff, ws, 'USD');
    assert.equal(merged[`${Y}-04`], undefined, 'without the fix the April reversal is lost');
    const fixed = addPendingReversals(merged, server.pendingReversal, new Set(loaded.map(t => t.id)), cutoff.slice(0, 7));
    assert.equal(sumActivity(fixed, `${Y}-04`, `${Y}-04`, id => id === `${ws}_rent`, a => a.net), -400);
    assert.equal(sumActivity(fixed, `${Y}-03`, `${Y}-03`, id => id === `${ws}_rent`, a => a.net), 600, 'other months unchanged');
    assert.deepEqual(addPendingReversals(merged, server.pendingReversal, new Set(), `${Y}-04`), merged, 'a month the server supplied already holds it');
    // CodeRabbit on #447: two locked postings, the browser holding (and reversing) only P2 — P1's reversal still counts
    const two = { [`${ws}_p1${PENDING_REVERSAL}`]: reversal(-400), [`${ws}_p2${PENDING_REVERSAL}`]: reversal(-100) };
    const held = addPendingReversals(merged, two, new Set([`${ws}_p2${PENDING_REVERSAL}`]), cutoff.slice(0, 7));
    assert.equal(sumActivity(held, `${Y}-04`, `${Y}-04`, id => id === `${ws}_rent`, a => a.net), -400, 'P2\'s own reversal is the browser\'s; P1\'s comes from the server');
  });

  test('screens: TaxManager and BudgetLeft ask the server only when capped, and show its figures', async () => {
    setComponentWorkspace('owner');
    useLedgerStore.setState({ accounts, transactions: loaded, taxRates: [], budgets: [budget], truncatedCollections: {} } as never);
    const urls = answer({ status: 'success', workspaceId: ws, from, to, months: truth(ws) });
    render(<TaxManager />);
    const shows = (...cents: number[]) => { for (const c of cents) assert.ok(document.body.textContent!.includes(formatCurrency(c, undefined)), document.body.textContent!); };
    const never = (...cents: number[]) => { for (const c of cents) assert.ok(!document.body.textContent!.includes(formatCurrency(c, undefined)), `${c} is not shown`); };
    await waitFor(() => shows(300, 1500));
    never(-300, 2500);
    assert.ok(!urls.some(u => u.startsWith('/api/v1/balances/activity')), 'not capped: no request, the loaded figures');
    cleanup();

    useLedgerStore.setState({ truncatedCollections: { transactions: true } });
    render(<TaxManager />);
    await waitFor(() => shows(600, 4050), { timeout: 5000 });
    never(-600, 5050); // 6,500 − 1,450: the 500 given back counted as earned
    assert.ok(urls.includes(`/api/v1/balances/activity?workspaceId=${ws}&from=${from}&to=${to}`), urls.join('\n'));
    cleanup();

    // BudgetLeft asks for its 23-month window; this answer holds the quarter's months
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const q = new URL(String(input), 'http://x').searchParams;
      return new Response(JSON.stringify({ status: 'success', workspaceId: ws, from: q.get('from'), to: q.get('to'), months: truth(ws) }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    render(<BudgetLeft accountId={`${ws}_rent`} date={`${Y}-02-20`} />);
    await waitFor(() => { const shown = screen.getByRole('status').textContent || ''; assert.ok(shown.includes(`${formatCurrency(550, undefined)} left`), shown); }, { timeout: 5000 });
    cleanup();
    stubFetch(404);
    render(<BudgetLeft accountId={`${ws}_rent`} date={`${Y}-02-20`} />);
    await waitFor(() => { const shown = screen.getByRole('status').textContent || ''; assert.ok(shown.includes(`${formatCurrency(1000, undefined)} left`), shown); });
  });
});

describe('L-123 step 3e: a loaded entry edited in the cut-off month asks the server again', () => {
  const ws = 'component-workspace';
  afterEach(() => { cleanup(); useLedgerStore.setState({ truncatedCollections: {} }); });

  test('same dates, same number of entries, a new amount: a new request and the new sums', async () => {
    setComponentWorkspace('owner');
    const loaded = loadedOf(entries(ws));
    useLedgerStore.setState({ accounts: chart(ws), transactions: loaded, taxRates: [], truncatedCollections: { transactions: true } } as never);
    // the second answer is the books after E4's sales tax line became −250 (February's tax −250, the year −650)
    const after = truth(ws);
    after[`${Y}-02`].accounts[`${ws}_tax`] = { net: -250, debits: 0, credits: 250 };
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response(JSON.stringify({ status: 'success', months: calls === 1 ? truth(ws) : after }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    render(<TaxManager />);
    await waitFor(() => assert.ok(document.body.textContent!.includes(formatCurrency(600, undefined))), { timeout: 5000 });
    assert.equal(calls, 1);
    // E5 (Y-02-15, the cut-off day) is edited in place: its date and the list's length stay
    const edited = loaded.map(t => t.id === `${ws}_e5` ? { ...t, updatedAt: 'later', lines: [{ accountId: `${ws}_sales`, amountCents: 600 }, { accountId: `${ws}_cash`, amountCents: -600 }] } as Transaction : t);
    useLedgerStore.setState({ transactions: edited });
    await waitFor(() => assert.ok(document.body.textContent!.includes(formatCurrency(650, undefined))), { timeout: 5000 });
    assert.equal(calls, 2);
  });
});

const url = process.env.LF_TEST_DATABASE_URL;
const OWNER = 'owner-1';

describe('L-123 step 3e: GET /api/v1/balances/activity', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let db: Firestore;
  let server: Server;
  let base = '';
  const realFetch = globalThis.fetch;
  const ws = `ws_l123e_${crypto.randomBytes(4).toString('hex')}`;
  const get = async (q: Record<string, string>, uid = OWNER) => {
    const res = await realFetch(`${base}/api/v1/balances/activity?${new URLSearchParams(q)}`, { headers: { 'x-test-uid': uid } });
    return { status: res.status, body: await res.json() as { months: ActivityByMonth; entriesRead: number } };
  };

  before(async () => {
    process.env.DATABASE_URL = url;
    const express = (await import('express')).default;
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
    const app = express();
    app.use((req, _res, next) => { (req as unknown as { user: { uid: string } }).user = { uid: String(req.header('x-test-uid')) }; next(); });
    app.use('/api/v1/balances', (await import('../server/routes/balanceRoutes')).balanceRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await db.collection('workspaces').doc(ws).set({ uid: OWNER, name: 'L-123 step 3e', currency: 'USD', timezone: 'UTC', members: [OWNER] });
    const { withCorruptFixtureAllowed } = await import('./helpers/balanceRouteHarness');
    await withCorruptFixtureAllowed(db.pool, async client => {
      await client.query(`insert into public."chartAccounts" (id, data) select a->>'id', a from jsonb_array_elements($1::jsonb) a`, [JSON.stringify(chart(ws))]);
      await client.query(`insert into public.transactions (id, data) select t->>'id', t from jsonb_array_elements($1::jsonb) t`, [JSON.stringify(entries(ws))]);
    });
  });

  after(async () => {
    server?.close();
    for (const table of ['transactions', 'chartAccounts', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]).catch(() => {});
    }
    const { getSupabase } = await import('../lib/db/client');
    getSupabase().realtime.disconnect();
    await getSupabase().auth.dispose();
    await db.terminate();
  });

  test('every entry of the range, per month: the hand-worked figures, not the loaded four\'s; members only', async () => {
    const all = await get({ workspaceId: ws, from, to });
    assert.equal(all.status, 200);
    assert.equal(all.body.entriesRead, 8);
    assert.deepEqual(all.body.months, truth(ws));
    assert.deepEqual(all.body.months, activityByMonth(entries(ws), from, to, 'USD'), 'a fold over the full history');
    assert.notDeepEqual(all.body.months, activityByMonth(loadedOf(entries(ws)), from, to, 'USD'), 'not a fold over the loaded entries');
    const feb = await get({ workspaceId: ws, from: `${Y}-02-01`, to: `${Y}-02-20` });
    assert.deepEqual(Object.keys(feb.body.months), [`${Y}-02`]);
    assert.equal(feb.body.months[`${Y}-02`].entries, 2, 'E4 and E5: the range ends on the 20th');
    assert.equal((await get({ workspaceId: ws, from, to }, 'stranger')).status, 403);
    assert.equal((await get({ workspaceId: ws, from: to, to: from })).status, 400);
    assert.equal((await get({ workspaceId: ws, from: '2010-01-01', to })).status, 400, 'more than three years');
    assert.equal((await get({ workspaceId: 'ws_missing_l123e', from, to })).status, 404);
  });

  test('excludeDocumentId leaves the edited document out of the server\'s months', async () => {
    const res = await get({ workspaceId: ws, from, to, excludeDocumentId: `${ws}_e2` });
    assert.equal(res.status, 200);
    const jan = res.body.months[`${Y}-01`];
    assert.deepEqual([jan.entries, jan.accounts[`${ws}_rent`].net, jan.accounts[`${ws}_cash`].net], [2, 50, 1100], 'E2 (rent 400 / cash −400) is not counted');
    assert.deepEqual(res.body.months[`${Y}-02`], truth(ws)[`${Y}-02`], 'other months as before');
    assert.equal((await get({ workspaceId: ws, from, to, excludeDocumentId: 'x'.repeat(201) })).status, 400);
  });

  test('#444: with the books locked, the server keeps the edited posting in its month and reverses it today', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date(`${Y}-06-15T12:00:00Z`) }); // after the locked month, also in January
    // E2 (Y-01-20, rent 400 / cash −400) is being edited; the books are locked through Y-01-31.
    // January keeps E2 (rent 450, as every entry); today's month gets its pending reversal (rent −400).
    await db.collection('workspaces').doc(ws).update({ lockDate: `${Y}-01-31` });
    try {
      const res = await get({ workspaceId: ws, from, to, excludeDocumentId: `${ws}_e2` });
      assert.equal(res.status, 200);
      assert.equal(res.body.months[`${Y}-01`].accounts[`${ws}_rent`].net, 450, 'E2 stays in its locked month');
      const month = new Date().toISOString().slice(0, 7);
      const before = truth(ws)[month]?.accounts[`${ws}_rent`]?.net ?? 0;
      assert.equal(res.body.months[month].accounts[`${ws}_rent`].net, before - 400, 'its reversal lands in the month a save posts on');
    } finally {
      await db.collection('workspaces').doc(ws).update({ lockDate: null });
    }
  });

  test('#444 (Codex on #447): a bookkeeper\'s soft close counts; the reversal is returned on its own too', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date(`${Y}-06-15T12:00:00Z`) }); // after the locked month, also in January
    // softLockDate Y-01-31 binds a bookkeeper (not the owner): for them E2 stays in January and is reversed today
    await db.collection('workspaces').doc(ws).update({ softLockDate: `${Y}-01-31`, members: [OWNER, 'keeper-1'], roles: { 'keeper-1': 'bookkeeper' } });
    try {
      const keeper = await get({ workspaceId: ws, from, to, excludeDocumentId: `${ws}_e2` }, 'keeper-1');
      assert.equal(keeper.status, 200);
      assert.equal(keeper.body.months[`${Y}-01`].accounts[`${ws}_rent`].net, 450, 'the soft close keeps E2 in January for a bookkeeper');
      const byPosting = (keeper.body as unknown as { pendingReversal?: Record<string, ActivityByMonth> }).pendingReversal!;
      assert.deepEqual(Object.keys(byPosting), [`${ws}_e2${PENDING_REVERSAL}`], 'one reversal, under its own id');
      const pending = byPosting[`${ws}_e2${PENDING_REVERSAL}`];
      const months = Object.keys(pending);
      assert.equal(months.length, 1);
      assert.equal(pending[months[0]].accounts[`${ws}_rent`].net, -400, 'the reversal, on its own, for the months the browser supplies');
      const owner = await get({ workspaceId: ws, from, to, excludeDocumentId: `${ws}_e2` });
      assert.equal(owner.body.months[`${Y}-01`].accounts[`${ws}_rent`].net, 50, 'the owner may post past a soft close: E2 is replaced in place');
    } finally {
      await db.collection('workspaces').doc(ws).update({ softLockDate: null, roles: {} });
    }
  });

  test('excludeDocumentId reads the document\'s reversals at any date, not only inside the range', async () => {
    // bill B: P1 on Y-1-03-10 (rent 400), reversed by R1 and reposted as P2 on Y-06-01. Over year Y-1 a save of B
    // replaces only P2, so P1 still counts: rent 400. Judged from the range alone (R1 is outside it) P1 looked active.
    const prev = String(Number(Y) - 1);
    const tx = (id: string, date: string, cents: number, metadata: Record<string, unknown>) => ({
      id: `${ws}_${id}`, workspaceId: ws, uid: OWNER, date, description: id, totalAmountCents: 400, currency: 'USD', status: 'completed', type: 'journal',
      metadata: { billId: `${ws}_B`, ...metadata }, lines: [{ accountId: `${ws}_rent`, amountCents: cents }, { accountId: `${ws}_cash`, amountCents: -cents }],
    });
    const book = [tx('P1', `${prev}-03-10`, 400, {}), tx('R1', `${Y}-06-01`, -400, { isReversal: true, reversesTxId: `${ws}_P1` }), tx('P2', `${Y}-06-01`, 400, {})];
    await db.pool.query(`insert into public.transactions (id, data) select t->>'id', t from jsonb_array_elements($1::jsonb) t`, [JSON.stringify(book)]);
    const res = await get({ workspaceId: ws, from: `${prev}-01-01`, to: `${prev}-12-31`, excludeDocumentId: `${ws}_B` });
    assert.equal(res.status, 200);
    assert.equal(res.body.months[`${prev}-03`]?.accounts[`${ws}_rent`]?.net, 400);
    await db.pool.query(`delete from public.transactions where id = any($1)`, [book.map(t => t.id)]);
  });
});
