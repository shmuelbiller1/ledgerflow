/**
 * L-123 step 5c: the Query screen (QueryView) reads its matches from the server (GET /api/v1/balances/entry-query,
 * useServerEntryQuery) when the loaded entries are capped and the dates reach the oldest loaded day; the Reports year
 * list adds the server's years (GET /api/v1/balances/entry-years, useServerEntryYears) when capped.
 *
 * Hand-worked case, the seven entries of helpers/l123RangeLedger (year Y), totals E1 900 · E2 1,500 · E3 300 · E4 700 ·
 * E5 800 · E6 200 · E7 300. Query "at least 500" over the year: E5, E4, E2, E1 (newest first), 4 matches.
 * The loaded four (E4…E7, capped) alone: E5, E4 — E1 and E2 are missing.
 * Years: the seven entries are in Y, plus one entry E8 dated 2021-06-30: the server's years are Y and 2021.
 */
import './helpers/dom';
import { currencyBookCases } from './helpers/currencyBookCases';
import test, { after, afterEach, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import QueryView from '../components/ledger/QueryView';
import { Y, from, to, chart, entries, loadedOf, balanceRouteHarness } from './helpers/l123RangeLedger';
import { setComponentWorkspace, markComponentCollectionsLoaded } from './helpers/componentFixtures';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useServerEntryQuery } from '../hooks/useServerEntryQuery';
import { useServerEntryYears } from '../hooks/useServerEntryYears';
import { entryMatches, typedAmountCents, type EntryQuery } from '../lib/entryQuery';
import { entryQueryOver } from '../server/services/balanceService';
import type { Transaction } from '../types';

const FILTER: EntryQuery = { startDate: from, endDate: to, minAmountCents: 500 };
const names = (list: Transaction[]) => list.map(t => t.description).join(' ');
const newestFirst = (list: Transaction[]) => [...list].sort((a, b) => (b.date || '').localeCompare(a.date || ''));

function QueryProbe({ filter }: { filter: EntryQuery }) {
  const { results, total, source } = useServerEntryQuery(filter);
  return <p data-testid="probe">{`${source}|${total}|${names(results)}`}</p>;
}
function YearsProbe() {
  const { years, failed } = useServerEntryYears();
  return <p data-testid="years">{`${years.join(',')}${failed ? ' failed' : ''}`}</p>;
}

describe('L-123 step 5c: query and years (no database)', () => {
  const ws = 'component-workspace';
  const all = entries(ws), loaded = loadedOf(all);
  afterEach(() => { cleanup(); useLedgerStore.setState({ truncatedCollections: {} }); });

  test('every entry gives the hand-worked matches; the loaded four do not', () => {
    assert.equal(names(newestFirst(all.filter(t => entryMatches(t, FILTER, 'USD')))), 'E5 E4 E2 E1');
    assert.equal(names(newestFirst(loaded.filter(t => entryMatches(t, FILTER, 'USD')))), 'E5 E4');
  });

  test('query: capped entries give the server\'s matches; not capped, the loaded ones and nothing is asked', async () => {
    setComponentWorkspace('owner');
    markComponentCollectionsLoaded('transactions');
    useLedgerStore.setState({ accounts: chart(ws), transactions: loaded, truncatedCollections: {} } as never);
    const asked: string[] = [];
    globalThis.fetch = (async (u: RequestInfo | URL) => { asked.push(String(u)); return Response.json({ status: 'success', entries: newestFirst(all.filter(t => entryMatches(t, FILTER, 'USD'))), total: 4 }); }) as typeof fetch;
    const first = render(<QueryProbe filter={FILTER} />);
    assert.equal(screen.getByTestId('probe').textContent, 'loaded|2|E4 E5');
    assert.equal(asked.length, 0);
    first.unmount();
    useLedgerStore.setState({ truncatedCollections: { transactions: true } });
    render(<QueryProbe filter={FILTER} />);
    await waitFor(() => assert.equal(screen.getByTestId('probe').textContent, 'server|4|E5 E4 E2 E1'), { timeout: 5000 });
    assert.ok(asked.some(u => u.includes(`/api/v1/balances/entry-query?workspaceId=${ws}&from=${from}&to=${to}&min=500`)), asked.join('\n'));
  });

  test('query: an amount typed with cents (19.99 → 1998.9999…) is sent as whole cents (Codex on #516)', async () => {
    setComponentWorkspace('owner');
    markComponentCollectionsLoaded('transactions');
    useLedgerStore.setState({ accounts: chart(ws), transactions: loaded, truncatedCollections: { transactions: true } } as never);
    const asked: string[] = [];
    globalThis.fetch = (async (u: RequestInfo | URL) => { asked.push(String(u)); return Response.json({ status: 'success', entries: [], total: 0 }); }) as typeof fetch;
    render(<QueryProbe filter={{ startDate: from, endDate: to, minAmountCents: 19.99 * 100 } /* a caller passing the float product */} />);
    await waitFor(() => assert.ok(asked.some(u => u.includes('&min=1999')), asked.join('\n')), { timeout: 5000 });
  });

  test('query: a part cent never widens the range: 19.994 → min 2000, 1.1 → min 110, max 19.996 → 1999 (CodeRabbit on #516)', async () => {
    setComponentWorkspace('owner');
    markComponentCollectionsLoaded('transactions');
    useLedgerStore.setState({ accounts: chart(ws), transactions: loaded, truncatedCollections: { transactions: true } } as never);
    const asked: string[] = [];
    globalThis.fetch = (async (u: RequestInfo | URL) => { asked.push(String(u)); return Response.json({ status: 'success', entries: [], total: 0 }); }) as typeof fetch;
    render(<QueryProbe filter={{ startDate: from, endDate: to, minAmountCents: typedAmountCents('19.994'), maxAmountCents: typedAmountCents('19.996') }} />);
    await waitFor(() => assert.ok(asked.some(u => u.includes('&min=2000&max=1999')), asked.join('\n')), { timeout: 5000 });
    cleanup();
    render(<QueryProbe filter={{ startDate: from, endDate: to, minAmountCents: typedAmountCents('1.1') }} />);
    await waitFor(() => assert.ok(asked.some(u => u.includes('&min=110') && !u.includes('&min=1100')), asked.join('\n')), { timeout: 5000 });
    cleanup();
    // the typed text is converted exactly: 67,108,864.01 is 6,710,886,401 cents (× 100 would give 6710886401.000001)
    render(<QueryProbe filter={{ startDate: from, endDate: to, minAmountCents: typedAmountCents('67108864.01') }} />);
    await waitFor(() => assert.ok(asked.some(u => u.includes('&min=6710886401')), asked.join('\n')), { timeout: 5000 });
    cleanup();
    // a part cent too small for a float beside a large whole still lifts the minimum (CodeRabbit on #516)
    render(<QueryProbe filter={{ startDate: from, endDate: to, minAmountCents: typedAmountCents('5000000000.0000001') }} />);
    await waitFor(() => assert.ok(asked.some(u => u.includes('&min=500000000001')), asked.join('\n')), { timeout: 5000 });
  });

  test('query: the loaded entries are found by the same names of today', async () => {
    setComponentWorkspace('owner');
    markComponentCollectionsLoaded('transactions', 'customers', 'vendors', 'invoices', 'bills', 'payments', 'creditNotes', 'vendorCredits');
    const withCustomer = all.map((t, k) => (k === 1 ? { ...t, metadata: { customerId: 'c1' } } : t));
    useLedgerStore.setState({ accounts: chart(ws), transactions: withCustomer, customers: [{ id: 'c1', name: 'Orchard Bakery' }], truncatedCollections: {} } as never);
    for (const [searchTerm, want] of [['orchard ', 'E2'], ['6000', 'E1 E4'], ['nobody', '']]) {
      render(<QueryProbe filter={{ searchTerm }} />);
      await waitFor(() => assert.equal(screen.getByTestId('probe').textContent!.split('|').slice(2).join(), want), { timeout: 5000 });
      cleanup();
    }
  });

  test('years: asked only when capped; the server\'s years are given', async () => {
    setComponentWorkspace('owner');
    let asked = 0;
    globalThis.fetch = (async () => { asked++; return Response.json({ status: 'success', years: [Y, 2021] }); }) as typeof fetch;
    const first = render(<YearsProbe />);
    assert.equal(screen.getByTestId('years').textContent, '');
    first.unmount();
    assert.equal(asked, 0);
    useLedgerStore.setState({ truncatedCollections: { transactions: true } });
    render(<YearsProbe />);
    await waitFor(() => assert.equal(screen.getByTestId('years').textContent, `${Y},2021`), { timeout: 5000 });
  });

  test('years: a failed answer says so and is asked again when the loaded entries change (CodeRabbit on #516)', async () => {
    setComponentWorkspace('owner');
    useLedgerStore.setState({ transactions: loadedOf(entries(ws)), truncatedCollections: { transactions: true } } as never);
    let ok = false;
    let calls = 0;
    globalThis.fetch = (async () => (++calls, ok ? Response.json({ status: 'success', years: [Y, 2021] }) : new Response('{}', { status: 500 }))) as typeof fetch;
    render(<YearsProbe />);
    await waitFor(() => assert.equal(screen.getByTestId('years').textContent, ' failed'), { timeout: 5000 });
    // the failure alone asks nothing more: only a later entries snapshot does (CodeRabbit on #516)
    await new Promise(r => setTimeout(r, 100));
    assert.equal(calls, 1);
    ok = true;
    // a capped list keeps its length as new entries replace old ones (Codex on #516)
    useLedgerStore.setState({ transactions: [...loadedOf(entries(ws))] });
    await waitFor(() => assert.equal(screen.getByTestId('years').textContent, `${Y},2021`), { timeout: 5000 });
    // and the success that follows does not ask again
    await new Promise(r => setTimeout(r, 100));
    assert.equal(calls, 2);
  });

  test('typed amounts convert to cents from the text: no float noise, part cents kept (CodeRabbit on #516)', () => {
    assert.equal(typedAmountCents('19.99'), 1999);
    assert.equal(typedAmountCents('1.1'), 110);
    assert.equal(typedAmountCents('0.29'), 29);
    assert.equal(typedAmountCents('67108864.01'), 6710886401);
    assert.equal(typedAmountCents('5000000000.004'), 500000000000.5);
    // however small the part cent, it is kept: the minimum then rounds up past it
    assert.equal(typedAmountCents('5000000000.0000001'), 500000000000.5);
    assert.equal(Math.ceil(typedAmountCents('5000000000.0000001')!), 500000000001);
    assert.equal(typedAmountCents('19.990'), 1999);
    // at and above 2^52 cents a half cent is no longer exact in a float: refused, not rounded wrong
    assert.equal(typedAmountCents('45035996273704.9600001'), undefined);
    assert.equal(Math.ceil(typedAmountCents('45035996273704.9500001')!), 2 ** 52);
    assert.equal(typedAmountCents('.5'), 50);
    assert.equal(typedAmountCents('abc'), undefined);
    assert.equal(typedAmountCents(''), undefined);
  });

  test('QueryView: a minimum too large to hold exactly is refused visibly and the last good minimum stays (CodeRabbit on #516)', async () => {
    setComponentWorkspace('owner', 'USD');
    markComponentCollectionsLoaded('transactions');
    useLedgerStore.setState({ accounts: chart(ws), transactions: loaded, truncatedCollections: {} } as never);
    render(<QueryView />);
    const min = screen.getByLabelText('Min Amount (USD)') as HTMLInputElement;
    fireEvent.change(min, { target: { value: '5' } });
    assert.equal(screen.queryByTestId('query-min-refused'), null);
    fireEvent.change(min, { target: { value: '45035996273704.9600001' } });
    assert.ok(screen.getByTestId('query-min-refused'));
    assert.equal(min.getAttribute('aria-invalid'), 'true');
    // the typed text stays for the user to correct
    assert.equal(min.value, '45035996273704.9600001');
    assert.match(screen.getByTestId('query-min-refused').textContent ?? '', /last valid minimum still applies/);
    fireEvent.change(min, { target: { value: '' } });
    assert.equal(screen.queryByTestId('query-min-refused'), null);
    // refused with no earlier minimum: the message says no minimum applies, not that an earlier one does
    fireEvent.change(min, { target: { value: '45035996273704.9600001' } });
    assert.match(screen.getByTestId('query-min-refused').textContent ?? '', /no minimum applies until a valid amount is entered/);
  });

  test('query text ignores Hebrew vowel marks (CodeRabbit on #516)', () => {
    const tx = { ...entries(ws)[0], description: 'שָׁלוֹם' } as Transaction;
    assert.ok(entryMatches(tx, { searchTerm: 'שלום' }, 'USD'));
  });

  test('entry-query totals use only the matching entries, and nothing gives zero rows and zero totals', async () => {
    const fakeDb = {
      collection(name: string) {
        const docs = name === 'chartAccounts'
          ? chart(ws).map(a => ({ id: a.id, data: () => a }))
          : name === 'transactions'
            ? entries(ws).map(t => ({ id: t.id, data: () => t }))
            : [];
        return {
          where() { return this; },
          async get() { return { docs }; },
          doc() { return { async get() { return { data: () => ({ currency: 'USD' }) }; } }; },
        };
      },
    };
    const run = (query: Parameters<typeof entryQueryOver>[4]) => entryQueryOver(fakeDb as never, ws, from, to, query);
    const min = await run({ minAmountCents: 500 });
    assert.equal(names(min.entries), 'E5 E4 E2 E1');
    assert.equal(min.total, 4);
    for (const view of ['effective', 'all'] as const) {
      const totals = min.journalTotals[view];
      assert.deepEqual([totals.inflowCents, totals.outflowCents, totals.count], [2_300, 1_600, 4], `${view} totals use only the filtered entries`);
    }
    const fuel = await run({ accountIds: [`${ws}_fuel`] });
    assert.equal(names(fuel.entries), 'E7 E6 E3');
    assert.equal(fuel.total, 3);
    assert.deepEqual([fuel.journalTotals.effective.inflowCents, fuel.journalTotals.effective.outflowCents, fuel.journalTotals.effective.postableCount], [0, 200, 1]);
    assert.deepEqual([fuel.journalTotals.all.inflowCents, fuel.journalTotals.all.outflowCents, fuel.journalTotals.all.postableCount], [300, 500, 3]);
    assert.equal(fuel.journalTotals.effective.count, 3, 'count matches the matched rows');
    const none = await run({ minAmountCents: 1_000_000 });
    assert.deepEqual([none.entries.length, none.total], [0, 0]);
    for (const view of ['effective', 'all'] as const) {
      const totals = none.journalTotals[view];
      assert.deepEqual([totals.inflowCents, totals.outflowCents, totals.totalExposure, totals.postableCount, totals.count], [0, 0, 0, 0, 0], `${view} totals are zero when nothing matches`);
    }
  });
});

const url = process.env.LF_TEST_DATABASE_URL;

describe('L-123 step 5c: GET /api/v1/balances/entry-query and /entry-years', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const withOld = (w: string): Transaction[] => [...entries(w), { ...entries(w)[0], id: `${w}_e8`, description: 'E8', date: '2021-06-30' }];
  const db = balanceRouteHarness(url, 'l123q', w => ({ accounts: chart(w), entries: withOld(w) }));
  const ws = db.ws;
  before(() => db.start());
  after(() => db.stop());

  test('the hand-worked matches over every entry of the range; text, account and bad input; members only', async () => {
    const r = await db.get<{ entries: Transaction[]; total: number }>('entry-query', { workspaceId: ws, from, to, min: '500' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(names(r.body.entries), 'E5 E4 E2 E1');
    assert.equal(r.body.total, 4);
    assert.equal(r.cacheControl, 'no-store');
    assert.equal(names((await db.get<{ entries: Transaction[] }>('entry-query', { workspaceId: ws, from, to, accounts: `${ws}_fuel` })).body.entries), 'E7 E6 E3');
    assert.equal(names((await db.get<{ entries: Transaction[] }>('entry-query', { workspaceId: ws, from, to, q: 'e2' })).body.entries), 'E2');
    assert.equal((await db.get('entry-query', { workspaceId: ws, from, to, min: '1.5' })).status, 400);
    assert.equal((await db.get('entry-query', { workspaceId: ws, from, to }, 'stranger')).status, 403);
  });

  test('text finds the name and code an account has today, and who an entry is with by its document or payment', async () => {
    const { getDb } = await import('../server/db/firestore');
    const store = getDb(), made = [
      ['customers', 'c1', { name: 'Orchard Bakery' }], ['vendors', 'v1', { name: 'Harbour Fuel' }], ['customers', 'c2', { name: 'Orchard Elsewhere' }],
      ['invoices', 'i1', { customerId: `${ws}_c1` }], ['payments', 'p1', { vendorId: `${ws}_v1` }],
    ] as const;
    for (const [table, id, data] of made) await store.collection(table).doc(`${ws}_${id}`).set({ ...data, workspaceId: ws });
    const pointed = { e2: { invoiceId: `${ws}_i1` }, e3: { paymentId: `${ws}_p1` }, e6: { vendorId: `${ws}_v1` } };
    try {
      for (const [id, metadata] of Object.entries(pointed)) await store.collection('transactions').doc(`${ws}_${id}`).update({ metadata });
      const asked = async (q: string) => names((await db.get<{ entries: Transaction[] }>('entry-query', { workspaceId: ws, from, to, q })).body.entries);
      assert.equal(await asked('orchard'), 'E2');
      // E7 takes E3 back, so it is with the same supplier
      assert.equal(await asked('harbour fuel'), 'E7 E6 E3');
      assert.equal(await asked('6000'), 'E4 E1', 'the code of Rent, which no entry holds');
      assert.equal(await asked('sales'), 'E5 E2', 'no line keeps a name');
      assert.equal(await asked('elsewhere'), '');
    } finally {
      for (const [table, id] of made) await store.collection(table).doc(`${ws}_${id}`).delete();
      for (const id of Object.keys(pointed)) await store.collection('transactions').doc(`${ws}_${id}`).update({ metadata: {} });
    }
  });

  test('years: every year with an entry, newest first; members only', async () => {
    const r = await db.get<{ years: number[] }>('entry-years', { workspaceId: ws });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.years, [Y, 2021]);
    assert.equal((await db.get('entry-years', { workspaceId: ws }, 'stranger')).status, 403);
    assert.equal((await db.get('entry-years', {})).status, 400);
  });
});


// Additional books coverage; the historical USD worked examples above remain unchanged.
for (const { currency, input } of currencyBookCases) {
  test(`${currency} query minimum uses its currency's input precision`, () => {
    setComponentWorkspace('owner', currency); markComponentCollectionsLoaded('transactions');
    useLedgerStore.setState({ transactions: [], accounts: [], truncatedCollections: {} });
    try {
      render(<QueryView />);
      const minimum = screen.getByLabelText(`Min Amount (${currency})`) as HTMLInputElement;
      fireEvent.change(minimum, { target: { value: input } });
      assert.equal(minimum.value, input);
      assert.equal(minimum.getAttribute('aria-invalid'), 'false');
      assert.equal(typedAmountCents(input, currency), 12345);
    } finally { cleanup(); }
  });
}
