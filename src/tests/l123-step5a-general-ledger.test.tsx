/**
 * L-123 step 5a: "General Ledger" (GeneralLedgerView) reads its ledger from the server
 * (GET /api/v1/balances/general-ledger, useServerGeneralLedger) when the loaded entries are capped and the period
 * reaches the oldest loaded day: each opening line is summed by the server through the day before the period.
 *
 * Hand-worked case (cents), the seven entries of helpers/l123RangeLedger (year Y = this year), period Y-02-01…Y-03-31:
 *   Cash opening = E1 −900 + E2 +1,500 = 600; period E3 −300, E4 −700, E5 +800, E6 −200
 *     → debits 800, credits 1,200, ending 200 (E7 is in April, after the period)
 *   Rent opening 900 (E1); period E4 +700 → ending 1,600
 * The loaded four (E4…E7, capped, oldest loaded day Y-02-10) alone: Cash opening 0, debits 800, credits 900, ending −100;
 * Rent opening 0, ending 700.
 */
import './helpers/dom';
import test, { after, afterEach, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { Y, chart, entries, loadedOf, balanceRouteHarness } from './helpers/l123RangeLedger';
import { setComponentWorkspace } from './helpers/componentFixtures';
import GeneralLedgerView from '../components/ledger/GeneralLedgerView';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { formatCurrency } from '../lib/utils';
import { computeGeneralLedger } from '../server/reports/computeReports';
import type { Transaction } from '../types';

const from = `${Y}-02-01`, to = `${Y}-03-31`;
type Ledger = ReturnType<typeof computeGeneralLedger>;
const brief = (gl: Ledger, ...names: string[]) => gl.accounts.filter(a => names.includes(a.accountName))
  .map(a => `${a.accountName} ${a.openingBalanceCents} ${a.periodDebitsCents}/${a.periodCreditsCents} ${a.endingBalanceCents} ${a.entries.length}`);
const TRUTH = ['Cash 600 800/1200 200 4', 'Rent 900 700/0 1600 1'];

describe('L-123 step 5a: general ledger (no database)', () => {
  const ws = 'component-workspace';
  const all = entries(ws), loaded = loadedOf(all), accounts = chart(ws);
  afterEach(() => { cleanup(); useLedgerStore.setState({ truncatedCollections: {} }); });

  test('every entry gives the hand-worked ledger; the loaded four do not', () => {
    assert.deepEqual(brief(computeGeneralLedger(accounts, all, from, to, undefined, undefined, 'USD'), 'Cash', 'Rent'), TRUTH);
    assert.deepEqual(brief(computeGeneralLedger(accounts, loaded, from, to, undefined, undefined, 'USD'), 'Cash', 'Rent'), ['Cash 0 800/900 -100 3', 'Rent 0 700/0 700 1']);
  });

  test('TB-10: a journal entry saved with a reference shows it in the Reference column', () => {
    const journal = {
      id: `${ws}_journal_ref`, workspaceId: ws, uid: 'owner-1', date: `${Y}-02-15`, description: 'Owner adjustment',
      reference: 'JRN-42', status: 'completed', type: 'journal', currency: 'USD', totalAmountCents: 100,
      lines: [{ accountId: `${ws}_cash`, amountCents: 100 }, { accountId: `${ws}_sales`, amountCents: -100 }],
    } as Transaction;
    const ledger = computeGeneralLedger(accounts, [...all, journal], from, to, undefined, undefined, 'USD');
    const cash = ledger.accounts.find(a => a.accountName === 'Cash')!;
    assert.equal(cash.entries.find(e => e.transactionId === journal.id)?.reference, 'JRN-42');

    setComponentWorkspace('owner');
    useLedgerStore.setState({ accounts, transactions: [...all, journal], truncatedCollections: {} } as never);
    render(<GeneralLedgerView startDate={from} endDate={to} />);
    const cashTable = screen.getByRole('region', { name: 'General Ledger: Cash' });
    assert.ok(within(cashTable).getByText('JRN-42'), 'the Reference column shows JRN-42');
  });

  test('screen: capped entries give the server\'s ledger with a note; not capped, nothing is asked', async () => {
    setComponentWorkspace('owner');
    useLedgerStore.setState({ accounts, transactions: loaded, truncatedCollections: {} } as never);
    const asked: string[] = [];
    globalThis.fetch = (async (u: RequestInfo | URL) => { asked.push(String(u)); return Response.json({ status: 'success', ledger: computeGeneralLedger(accounts, all, from, to, undefined, undefined, 'USD') }); }) as typeof fetch;
    const view = render(<GeneralLedgerView startDate={from} endDate={to} />);
    assert.equal(screen.queryByTestId('general-ledger-source'), null);
    assert.equal(asked.length, 0);
    view.unmount();
    useLedgerStore.setState({ truncatedCollections: { transactions: true } });
    render(<GeneralLedgerView startDate={from} endDate={to} />);
    await waitFor(() => assert.match(screen.getByTestId('general-ledger-source').textContent || '', /read from every entry on the server/), { timeout: 5000 });
    assert.ok(document.body.textContent!.includes(formatCurrency(1600, undefined)), 'Rent ending 1,600 (opening from E1)');
    assert.ok(asked.some(u => u.includes(`/api/v1/balances/general-ledger?workspaceId=${ws}&from=${from}&to=${to}`)), asked.join('\n'));
  });

  test('screen: an own field of entries is a column of the accounts whose lines fill it in, also from the server (OR-3)', async () => {
    setComponentWorkspace('owner');
    const books = useAuthStore.getState().workspaces.map(w => ({ ...w, customFields: [
      { id: 'f1', entityType: 'journal', key: 'permit', label: 'Permit', type: 'text' }, { id: 'f2', entityType: 'journal', key: 'crew', label: 'Crew', type: 'number' }] }));
    useAuthStore.setState({ workspaces: books } as never);
    const withField = all.map(t => (t.id === `${ws}_e4` ? { ...t, metadata: { customFields: { permit: 'P-7' } } } : t));
    useLedgerStore.setState({ accounts, transactions: loaded, truncatedCollections: { transactions: true } } as never);
    globalThis.fetch = (async () => Response.json({ status: 'success', ledger: computeGeneralLedger(accounts, withField, from, to, undefined, undefined, 'USD') })) as typeof fetch;
    render(<GeneralLedgerView startDate={from} endDate={to} />);
    // E4 is on Cash and Rent; nobody filled in "Crew"
    await waitFor(() => assert.equal(screen.getAllByRole('columnheader', { name: 'Permit' }).length, 2), { timeout: 5000 });
    assert.equal(screen.getAllByText('P-7').length, 2);
    assert.equal(screen.queryByRole('columnheader', { name: 'Crew' }), null);
  });

  test('screen: a period after the oldest loaded day still asks the server, since the opening lines need older entries (CodeRabbit on #511)', async () => {
    setComponentWorkspace('owner');
    useLedgerStore.setState({ accounts, transactions: loaded, truncatedCollections: { transactions: true } } as never);
    const later = `${Y}-03-01`;
    const asked: string[] = [];
    globalThis.fetch = (async (u: RequestInfo | URL) => { asked.push(String(u)); return Response.json({ status: 'success', ledger: computeGeneralLedger(accounts, all, later, to, undefined, undefined, 'USD') }); }) as typeof fetch;
    render(<GeneralLedgerView startDate={later} endDate={to} />);
    await waitFor(() => assert.match(screen.getByTestId('general-ledger-source').textContent || '', /read from every entry on the server/), { timeout: 5000 });
    assert.ok(asked.some(u => u.includes(`from=${later}&to=${to}`)), asked.join('\n'));
  });

  test('screen: a change to a loaded entry before the period asks the server again (its opening lines move; CodeRabbit on #511)', async () => {
    setComponentWorkspace('owner');
    useLedgerStore.setState({ accounts, transactions: loaded, truncatedCollections: { transactions: true } } as never);
    const later = `${Y}-03-01`;
    let asked = 0;
    globalThis.fetch = (async () => { asked++; return Response.json({ status: 'success', ledger: computeGeneralLedger(accounts, all, later, to, undefined, undefined, 'USD') }); }) as typeof fetch;
    render(<GeneralLedgerView startDate={later} endDate={to} />);
    await waitFor(() => assert.equal(asked, 1), { timeout: 5000 });
    // E4 (Y-02-10, before the period) is edited
    useLedgerStore.setState({ transactions: loaded.map(t => (t.id === `${ws}_e4` ? { ...t, description: 'E4 edited' } : t)) });
    await waitFor(() => assert.equal(asked, 2), { timeout: 5000 });
  });

  test('screen: the server cannot be asked: the loaded ledger, with a note that it may be incomplete', async () => {
    setComponentWorkspace('owner');
    useLedgerStore.setState({ accounts, transactions: loaded, truncatedCollections: { transactions: true } } as never);
    globalThis.fetch = (async () => new Response('{}', { status: 500 })) as typeof fetch;
    render(<GeneralLedgerView startDate={from} endDate={to} />);
    await waitFor(() => assert.match(screen.getByTestId('general-ledger-source').textContent || '', /server could not be asked: .* may be incomplete/), { timeout: 5000 });
    assert.ok(!document.body.textContent!.includes(formatCurrency(1600, undefined)));
  });
});

const url = process.env.LF_TEST_DATABASE_URL;

describe('L-123 step 5a: GET /api/v1/balances/general-ledger', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const db = balanceRouteHarness(url, 'l123gl', w => ({ accounts: chart(w), entries: entries(w) }));
  const ws = db.ws;
  const get = (q: Record<string, string>, uid?: string) => db.get<{ ledger: Ledger; entriesRead: number }>('general-ledger', q, uid);
  before(() => db.start());
  after(() => db.stop());

  test('the hand-worked ledger: opening lines from the entries before the period; members only; bad ranges', async () => {
    const r = await get({ workspaceId: ws, from, to });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(brief(r.body.ledger, 'Cash', 'Rent'), TRUTH);
    assert.equal(r.body.entriesRead, 6, 'E3…E6 in the period, E1 and E2 for the opening');
    assert.equal(r.cacheControl, 'no-store');
    assert.equal((await get({ workspaceId: ws, from, to }, 'stranger')).status, 403);
    assert.equal((await get({ workspaceId: ws, from: to, to: from })).status, 400);
    assert.equal((await get({ workspaceId: ws, from: '2010-01-01', to })).status, 400, 'more than three years');
  });
});
