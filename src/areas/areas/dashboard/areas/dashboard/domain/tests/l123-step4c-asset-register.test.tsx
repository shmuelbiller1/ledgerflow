/**
 * L-123 step 4c: the fixed-asset register reads every asset and posted depreciation run from the server
 * (GET /api/v1/balances/asset-register) when the browser's assets or entries are capped.
 *
 * Hand-worked case (cents), as of 2026-03-31. Assets: A Equipment cost 30,000; B Vehicles cost 14,000; both bought
 * 2026-01-01, nothing brought in. Depreciation runs:
 *   R1 2026-01-31  A 500, B 200   — in force
 *   R2 2026-02-28  A 500, B 200   — reversed by R2R (metadata.reversesTxId)
 *   R3 2026-03-31  A 500          — reversed by R3R on 2026-04-02 (metadata.reversedTransactionId): after the
 *                                   date, so it still counts as of 2026-03-31
 *   R4 2026-04-30  A 500          — after the date
 * Every run:   A depreciation 500 + 500 = 1,000, book 29,000; B 200, book 13,800;
 *              totals cost 44,000, depreciation 1,200, book 42,800
 * The browser holds the newest entries only (R2R, R3, R3R, R4), so R1 is missing:
 *              A 500 (R3), B 0; book 43,500
 * As of 2026-04-30 R3R has happened and R4 counts: A 500 + 500 = 1,000 (R1, R4)
 * Route test only, two more entries: R5 2026-01-31 B 300, naming its reversal RX (2026-04-15) by reversalEventId alone.
 *   As of 2026-03-31 RX has not happened: B 200 + 300 = 500, book 13,500; totals depreciation 1,500, book 42,500
 *   As of 2026-04-30 R5 is reversed: B 200 again
 */
import { stubFetch } from './helpers/dom';
import { balanceRouteHarness } from './helpers/balanceRouteHarness';
import test, { after, afterEach, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { setComponentWorkspace } from './helpers/componentFixtures';
import AssetRegisterReportView from '../components/reporting/AssetRegisterReportView';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { formatCurrency } from '../lib/utils';
import { assetRegisterReport, type AssetRegisterReport } from '../areas/assets/reads/assetRegisterReport';
import type { ChartAccount, FixedAsset, Transaction } from '../types';

const asOf = '2026-03-31';
const chart = (ws: string): ChartAccount[] => [
  { id: `${ws}_eq`, workspaceId: ws, uid: 'owner-1', code: '1500', name: 'Equipment', type: 'asset', category: 'Fixed Assets' } as ChartAccount,
  { id: `${ws}_veh`, workspaceId: ws, uid: 'owner-1', code: '1510', name: 'Vehicles', type: 'asset', category: 'Fixed Assets' } as ChartAccount,
];
const asset = (ws: string, id: string, cost: number, account: string): FixedAsset => ({
  id: `${ws}_${id}`, uid: 'owner-1', workspaceId: ws, name: id, purchaseDate: '2026-01-01', purchasePriceCents: cost, salvageValueCents: 0,
  usefulLifeYears: 5, depreciationMethod: 'straight-line', accumulatedDepreciationCents: 0, status: 'active', createdAt: '2026-01-01',
  assetAccountId: `${ws}_${account}`,
}) as FixedAsset;
const assets = (ws: string) => [asset(ws, 'A', 30000, 'eq'), asset(ws, 'B', 14000, 'veh')];
const entry = (ws: string, id: string, date: string, metadata: Record<string, unknown>) => ({
  id: `${ws}_${id}`, workspaceId: ws, uid: 'owner-1', date, description: id, totalAmountCents: 0, currency: 'USD', status: 'completed', type: 'journal',
  metadata, lines: [],
}) as unknown as Transaction;
const run = (ws: string, id: string, date: string, parts: Array<[string, number]>) =>
  entry(ws, id, date, { type: 'depreciation-run', month: date.slice(0, 7), assets: parts.map(([a, amountCents]) => ({ assetId: `${ws}_${a}`, amountCents })) });
const entries = (ws: string): Transaction[] => [
  run(ws, 'R1', '2026-01-31', [['A', 500], ['B', 200]]),
  run(ws, 'R2', '2026-02-28', [['A', 500], ['B', 200]]),
  entry(ws, 'R2R', '2026-03-02', { isReversal: true, reversesTxId: `${ws}_R2` }),
  run(ws, 'R3', '2026-03-31', [['A', 500]]),
  entry(ws, 'R3R', '2026-04-02', { isReversal: true, reversedTransactionId: `${ws}_R3` }),
  run(ws, 'R4', '2026-04-30', [['A', 500]]),
];
const brief = (r: Pick<AssetRegisterReport, 'rows'>) => r.rows.map(x => `${x.name} ${x.costCents} ${x.depreciationCents} ${x.bookValueCents}`);
const TRUTH = ['A 30000 1000 29000', 'B 14000 200 13800'];

describe('L-123 step 4c: asset register (no database)', () => {
  const ws = 'component-workspace';
  const accounts = chart(ws), all = entries(ws), loaded = all.slice(2);
  afterEach(() => { cleanup(); useLedgerStore.setState({ truncatedCollections: {} }); });

  test('every run gives the hand-worked register; the loaded entries do not', () => {
    const full = assetRegisterReport(assets(ws), accounts, all, asOf);
    assert.deepEqual(brief(full), TRUTH);
    assert.deepEqual([full.totals.costCents, full.totals.depreciationCents, full.totals.bookValueCents], [44000, 1200, 42800]);
    assert.deepEqual(brief(assetRegisterReport(assets(ws), accounts, loaded, asOf)), ['A 30000 500 29500', 'B 14000 0 14000']);
  });

  test('a reversal counts from its own date, by either link (CodeRabbit on #449)', () => {
    // R1 (A 500) carries reversalEventId → X, dated 2026-02-10: in force through 2026-02-09, reversed from 2026-02-10
    const r1 = { ...run(ws, 'R1', '2026-01-31', [['A', 500]]), reversalEventId: `${ws}_X` } as Transaction;
    const txs = [r1, entry(ws, 'X', '2026-02-10', {})];
    assert.deepEqual(brief(assetRegisterReport([asset(ws, 'A', 30000, 'eq')], accounts, txs, '2026-02-09')), ['A 30000 500 29500']);
    assert.deepEqual(brief(assetRegisterReport([asset(ws, 'A', 30000, 'eq')], accounts, txs, '2026-02-10')), ['A 30000 0 30000']);
  });

  test('screen: no request when not capped; the server\'s register when capped; the loaded one with a note when it fails', async () => {
    setComponentWorkspace('owner');
    useDataNeedsStore.setState(s => ({ loadedWorkspaceId: 'component-workspace', failed: {}, loaded: { ...s.loaded, assets: true, transactions: true, accounts: true } }) as never);
    useLedgerStore.setState({ accounts, assets: assets(ws), transactions: loaded, truncatedCollections: {} } as never);
    const urls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return new Response(JSON.stringify({ status: 'success', ...assetRegisterReport(assets(ws), accounts, all, asOf) }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    render(<AssetRegisterReportView endDate={asOf} />);
    await waitFor(() => assert.ok(document.body.textContent!.includes(formatCurrency(43500, undefined)), document.body.textContent!));
    assert.ok(!document.body.textContent!.includes(formatCurrency(42800, undefined)));
    assert.equal(screen.queryByTestId('asset-register-source'), null);
    assert.equal(screen.queryByTestId('asset-register-partial'), null);
    assert.equal(urls.filter(u => u.includes('asset-register')).length, 0, 'not capped: no request');
    cleanup();

    // a capped chart alone (assets' categories may be missing) also asks the server
    useLedgerStore.setState({ truncatedCollections: { chartAccounts: true } } as never);
    render(<AssetRegisterReportView endDate={asOf} />);
    await waitFor(() => assert.ok(urls.some(u => u.includes('asset-register'))));
    cleanup();
    urls.length = 0;

    useLedgerStore.setState({ truncatedCollections: { transactions: true } });
    render(<AssetRegisterReportView endDate={asOf} />);
    await waitFor(() => assert.ok(document.body.textContent!.includes(formatCurrency(42800, undefined)), document.body.textContent!), { timeout: 5000 });
    assert.ok(urls.includes(`/api/v1/balances/asset-register?workspaceId=${ws}&asOf=${asOf}`), urls.join('\n'));
    assert.ok(screen.getByTestId('asset-register-source'));
    assert.equal(screen.queryByTestId('asset-register-partial'), null);
    // renaming an account renames a category: the server is asked again
    const asked = urls.length;
    useLedgerStore.setState({ accounts: accounts.map(a => (a.name === 'Vehicles' ? { ...a, name: 'Fleet' } : a)) } as never);
    await waitFor(() => assert.equal(urls.length, asked + 1));
    cleanup();

    stubFetch(500);
    render(<AssetRegisterReportView endDate={asOf} />);
    await waitFor(() => assert.ok(screen.getByTestId('asset-register-partial')));
    assert.ok(!document.body.textContent!.includes(formatCurrency(42800, undefined)));
  });
});


test('R-8 register hides stale books and failed or loading collections, and exposes retry', () => {
  const needs = useDataNeedsStore.getState();
  try {
    setComponentWorkspace('owner');
    useLedgerStore.setState({ accounts: chart('component-workspace'), assets: assets('component-workspace'), transactions: [], truncatedCollections: {} });
    useDataNeedsStore.setState({ loadedWorkspaceId: 'component-workspace', loaded: { assets: false, accounts: true, transactions: true }, failed: {} });
    render(<AssetRegisterReportView endDate={asOf} />);
    assert.equal(screen.queryByRole('table'), null);
    assert.equal(screen.queryByText('No assets acquired and held through this date.'), null);
    assert.equal((screen.getByRole('button', { name: 'Export CSV' }) as HTMLButtonElement).disabled, true);
    const retried: string[] = [];
    act(() => useDataNeedsStore.setState({ failed: { assets: 'Offline' }, retry: key => { retried.push(key); } }));
    assert.match(screen.getByText(/Couldn't load/).textContent || '', /assets/);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    assert.deepEqual(retried, ['assets']);
    assert.equal(screen.queryByRole('table'), null);
    act(() => useDataNeedsStore.setState({ loadedWorkspaceId: 'different-books', loaded: { assets: true, transactions: true, accounts: true }, failed: {} }));
    assert.equal(screen.queryByRole('table'), null);
    assert.equal(screen.queryByText('No assets acquired and held through this date.'), null);
  } finally { cleanup(); useDataNeedsStore.setState(needs); }
});

test('R-8 register waits for capped server data and never declares an incomplete empty result complete', async () => {
  const originalFetch = globalThis.fetch;
  const needs = useDataNeedsStore.getState();
  let respond!: (response: Response) => void;
  try {
    setComponentWorkspace('owner');
    useDataNeedsStore.setState({ loadedWorkspaceId: 'component-workspace', loaded: { assets: true, transactions: true, accounts: true }, failed: {} });
    useLedgerStore.setState({ assets: [], accounts: [], transactions: [], truncatedCollections: { assets: true } });
    globalThis.fetch = (() => new Promise<Response>(resolve => { respond = resolve; })) as typeof fetch;
    render(<AssetRegisterReportView endDate={asOf} />);
    await waitFor(() => assert.ok(respond));
    assert.equal(screen.queryByTestId('asset-register-partial'), null);
    assert.equal(screen.queryByRole('table'), null);
    assert.equal(screen.queryByText('No assets acquired and held through this date.'), null);
    assert.equal((screen.getByRole('button', { name: 'Export CSV' }) as HTMLButtonElement).disabled, true);
    await act(async () => respond(new Response('{}', { status: 403 })));
    await screen.findByTestId('asset-register-partial');
    assert.equal(screen.queryByRole('table'), null);
    assert.equal(screen.queryByText('No assets acquired and held through this date.'), null);
    cleanup();
    globalThis.fetch = (async () => Response.json({ ...assetRegisterReport([], [], [], asOf) })) as typeof fetch;
    render(<AssetRegisterReportView endDate={asOf} />);
    await screen.findByText('No assets acquired and held through this date.');
    assert.ok(screen.getByTestId('asset-register-source'));
    assert.equal((screen.getByRole('button', { name: 'Export CSV' }) as HTMLButtonElement).disabled, false);
  } finally { cleanup(); globalThis.fetch = originalFetch; useDataNeedsStore.setState(needs); useLedgerStore.setState({ truncatedCollections: {} }); }
});

const url = process.env.LF_TEST_DATABASE_URL;

describe('L-123 step 4c: GET /api/v1/balances/asset-register', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const api = balanceRouteHarness('ws_l123h', 'L-123 step 4c');
  const ws = api.ws;
  const get = (q: Record<string, string>, uid?: string) => api.get<AssetRegisterReport & { runsRead: number }>('asset-register', q, uid);
  const r5 = { ...run(ws, 'R5', '2026-01-31', [['B', 300]]), reversalEventId: `${ws}_RX` } as Transaction;
  before(() => api.start({ chartAccounts: chart(ws), assets: assets(ws), transactions: [...entries(ws), r5, entry(ws, 'RX', '2026-04-15', {})] }));
  after(() => api.stop());

  test('every asset and run, with every reversal link honoured; members only', async () => {
    const r = await get({ workspaceId: ws, asOf });
    assert.equal(r.status, 200);
    assert.equal(r.body.runsRead, 5);
    assert.deepEqual(brief(r.body), ['A 30000 1000 29000', 'B 14000 500 13500']);
    assert.deepEqual([r.body.totals.costCents, r.body.totals.depreciationCents, r.body.totals.bookValueCents], [44000, 1500, 42500]);
    // as of 2026-04-30 R3R has happened and R4 counts: A 1,000 (R1 + R4); RX has reversed R5: B 200
    assert.deepEqual(brief(await get({ workspaceId: ws, asOf: '2026-04-30' }).then(x => x.body)), ['A 30000 1000 29000', 'B 14000 200 13800']);
    assert.equal((await get({ workspaceId: ws, asOf }, 'stranger')).status, 403);
    assert.equal((await get({ workspaceId: ws, asOf: '2026-13-01' })).status, 400);
    assert.equal((await get({ workspaceId: ws, asOf: '1899-01-01' })).status, 400, 'before 1900: the report refuses it');
    assert.equal((await get({ workspaceId: 'ws_missing_l123h', asOf })).status, 404);
  });
});
