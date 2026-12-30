/**
 * F-5: add a fixed asset that is not yet in service, place it in service on a day, and depreciate
 * it for a part month (straight line only). Worked figure:
 *   cost 1,200.00, salvage 0, life 1 year = 12 months -> 100.00 a month.
 *   placed in service on 11 March 2026: 21 of 31 days in service -> round(10,000 * 21 / 31) = 6,774 cents.
 *   April takes the full 10,000; the last month takes the rounding difference so the total is 1,200.00.
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { depreciationSchedule, depreciationThrough } from '../areas/assets/domain/depreciationEngine';
import { placeInService } from '../areas/assets/server/placeInServiceService';
import { runDepreciation } from '../areas/assets/server/depreciationService';
import FixedAssetsView from '../areas/assets/ui/FixedAssetsView';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { MemoryDb, owner, seedWorkspace } from './helpers/commandTestUtils';
import { makeChartAccount } from './fixtures';
import type { FixedAsset, Transaction } from '../types';

const waitingAsset = (overrides: Partial<FixedAsset> = {}): FixedAsset => ({
  id: 'van', uid: 'u', workspaceId: 'component-workspace', name: 'Delivery van', kind: 'Vehicle',
  purchaseDate: '2026-02-01', purchasePriceCents: 120_000, salvageValueCents: 0, usefulLifeYears: 1,
  depreciationMethod: 'straight-line', accumulatedDepreciationCents: 0, status: 'in_progress', awaitingService: true,
  createdAt: '2026-02-01', assetAccountId: 'equip', expenseAccountId: 'depexp', accumulatedAccountId: 'accum', ...overrides,
});

const accounts = [
  makeChartAccount({ id: 'equip', code: '1500', name: 'Equipment', type: 'asset', category: 'Fixed Assets', workspaceId: 'component-workspace' }),
  makeChartAccount({ id: 'accum', code: '1590', name: 'Accumulated Depreciation', type: 'asset', category: 'Fixed Assets', workspaceId: 'component-workspace' }),
  makeChartAccount({ id: 'depexp', code: '6400', name: 'Depreciation Expense', type: 'expense', category: 'Operating', workspaceId: 'component-workspace' }),
];

describe('F-5 depreciation engine: part month and no life', () => {
  test('nothing depreciates while waiting; the placement month takes 21/31 of a month; the last takes the rounding difference', () => {
    const waiting = waitingAsset();
    assert.equal(depreciationThrough(waiting, '2026-03'), 0);
    assert.deepEqual(depreciationSchedule(waiting), []);

    const placed: FixedAsset = {
      ...waiting, status: 'active', awaitingService: undefined,
      placedInService: { date: '2026-03-11', startedOn: '2026-02-01', partMonth: true },
    };
    assert.equal(depreciationThrough(placed, '2026-02'), 0, 'the month before placement');
    assert.equal(depreciationThrough(placed, '2026-03'), 6774, 'round(10000 * 21 / 31)');
    assert.equal(depreciationThrough(placed, '2026-04'), 16_774);
    assert.equal(depreciationThrough(placed, '2027-02'), 120_000, 'the total is exactly cost less salvage');
    assert.equal(depreciationThrough(placed, '2027-03'), 120_000, 'nothing after the life ends');

    const months = depreciationSchedule(placed);
    assert.equal(months.length, 12);
    assert.deepEqual([months[0].month, months[0].amountCents], ['2026-03', 6774]);
    assert.deepEqual([months[1].month, months[1].amountCents], ['2026-04', 10_000]);
    assert.deepEqual([months.at(-1)!.month, months.at(-1)!.amountCents], ['2027-02', 13_226]);
    assert.equal(months.at(-1)!.accumulatedCents, 120_000);
  });

  test('no useful life means no schedule and no depreciation, with a note on the screen', () => {
    const placed: FixedAsset = {
      ...waitingAsset({ usefulLifeYears: 0 }), status: 'active', awaitingService: undefined,
      placedInService: { date: '2026-03-11', startedOn: '2026-02-01', partMonth: true },
    };
    assert.equal(depreciationThrough(placed, '2026-03'), 0);
    assert.deepEqual(depreciationSchedule(placed), []);
    setComponentWorkspace('owner', 'USD');
    useUIStore.setState({ language: 'en' });
    useLedgerStore.setState({ assets: [placed], accounts, bills: [], transactions: [] } as never);
    markComponentCollectionsLoaded('assets', 'bills');
    render(<FixedAssetsView />);
    assert.ok(screen.getByText('No depreciation (no useful life)'));
    fireEvent.click(screen.getByRole('button', { name: 'Details of Delivery van' }));
    assert.ok(screen.getByTestId('asset-detail-no-life').textContent!.includes('No useful life set'));
    cleanup();
  });
});

describe('F-5 server: place in service starts the part-month schedule and the month-end run posts one entry', () => {
  test('a bought waiting asset becomes active without a transfer entry; one monthly run posts the part month', async () => {
    const ws = 'ws-f5';
    const db = new MemoryDb();
    seedWorkspace(db, ws, { name: 'F-5 Books', timezone: 'UTC', currency: 'USD' });
    for (const [id, name, type] of [['equip', 'Equipment', 'asset'], ['accum', 'Accumulated Depreciation', 'asset'], ['depexp', 'Depreciation Expense', 'expense']] as const) {
      db.seed(`chartAccounts/${id}`, { id, workspaceId: ws, uid: owner.uid, name, type, code: id, isActive: true, balanceCents: 0 });
    }
    db.seed('assets/van', { ...waitingAsset({ workspaceId: ws, assetAccountId: 'equip', expenseAccountId: 'depexp', accumulatedAccountId: 'accum' }) });

    const placed = await placeInService(db as never, {
      workspaceId: ws, uid: owner.uid, email: owner.email, assetId: 'van', date: '2026-03-11', assetAccountId: 'equip', usefulLifeYears: 1, salvageValueCents: 0,
    });
    assert.match(String(placed.description), /placed in service on 2026-03-11/);
    const row = db.read('assets/van')!;
    assert.deepEqual([row.status, row.awaitingService, row.purchaseDate, row.assetAccountId], ['active', undefined, '2026-02-01', 'equip']);
    assert.deepEqual(row.placedInService, { date: '2026-03-11', startedOn: '2026-02-01', partMonth: true });
    assert.equal(db.entries('transactions').length, 0, 'no transfer entry: the cost is already in the asset account');

    const march = await runDepreciation(db as never, { workspaceId: ws, uid: owner.uid, email: owner.email, month: '2026-03' });
    assert.equal(march.assets, 1);
    assert.equal(march.totalCents, 6774);
    const entries = db.entries('transactions');
    assert.equal(entries.length, 1, 'one depreciation entry for the month');
    const entry = entries[0].data as unknown as Transaction;
    assert.deepEqual(entry.metadata?.assets, [{ assetId: 'van', amountCents: 6774 }]);
    assert.equal(db.read('assets/van')!.accumulatedDepreciationCents, 6774);

    const april = await runDepreciation(db as never, { workspaceId: ws, uid: owner.uid, email: owner.email, month: '2026-04' });
    assert.equal(april.totalCents, 10_000);
    assert.equal(db.read('assets/van')!.accumulatedDepreciationCents, 16_774);
  });
});

describe('F-5 screens: add not yet in service, then place in service, and read one asset', () => {
  afterEach(() => { cleanup(); });
  const calls: Array<{ url: string; method: string; body: unknown }> = [];

  const show = (assetList: FixedAsset[], transactions: Transaction[] = []) => {
    setComponentWorkspace('owner', 'USD');
    useUIStore.setState({ language: 'en' });
    calls.length = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ url, method: init?.method || 'GET', body });
      if (url.includes('/in-service')) return Response.json({ status: 'success', description: 'Delivery van placed in service on 2026-03-11' });
      return new Response('null', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    useLedgerStore.setState({ assets: assetList, accounts, bills: [], transactions } as never);
    markComponentCollectionsLoaded('assets', 'bills');
    render(<FixedAssetsView />);
  };

  test('Add asset creates a bought asset not yet in service with its kind and straight line only', async () => {
    show([]);
    fireEvent.click(screen.getByRole('button', { name: 'Add your first asset' }));
    const dialog = screen.getByRole('dialog', { name: 'Add a fixed asset' });
    assert.equal((within(dialog).getByLabelText('Status') as HTMLSelectElement).value, 'not_yet');
    assert.equal(within(dialog).queryByLabelText('Method'), null, 'no method choice: straight line only');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Delivery van' } });
    fireEvent.change(within(dialog).getByLabelText('Kind'), { target: { value: 'Vehicle' } });
    fireEvent.change(within(dialog).getByLabelText('Cost'), { target: { value: '1200.00' } });
    fireEvent.change(within(dialog).getByLabelText('Useful life (years)'), { target: { value: '1' } });
    fireEvent.change(within(dialog).getByLabelText('Asset account (optional)'), { target: { value: 'equip' } });
    fireEvent.change(within(dialog).getByLabelText('Depreciation expense account'), { target: { value: 'depexp' } });
    fireEvent.change(within(dialog).getByLabelText('Accumulated depreciation account'), { target: { value: 'accum' } });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Save' })); });
    await waitFor(() => assert.ok(calls.some(c => c.url.includes('/commands/record.save'))));
    const saved = (calls.find(c => c.url.includes('/commands/record.save'))!.body as { input: { collection: string; data: Record<string, unknown> } }).input.data;
    assert.deepEqual(
      [saved.name, saved.kind, saved.status, saved.awaitingService, saved.assetAccountId, saved.usefulLifeYears, saved.depreciationMethod],
      ['Delivery van', 'Vehicle', 'in_progress', true, 'equip', 1, 'straight-line'],
    );
  });

  test('the list places a waiting asset in service on a day, and the asset screen shows its history', async () => {
    const waiting = waitingAsset();
    show([waiting]);
    assert.match(screen.getByRole('row', { name: /Delivery van/ }).textContent || '', /Not yet in service/);
    fireEvent.click(screen.getByRole('button', { name: 'Place in service Delivery van' }));
    const dialog = screen.getByRole('dialog', { name: 'Place Delivery van in service' });
    assert.equal((within(dialog).getByLabelText('Ready to use on') as HTMLInputElement).value.length, 10);
    fireEvent.change(within(dialog).getByLabelText('Ready to use on'), { target: { value: '2026-03-11' } });
    assert.match(dialog.textContent || '', /cost stays in Equipment/i);
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Place in service' })); });
    await waitFor(() => assert.ok(calls.some(c => c.url.endsWith('/assets/van/in-service'))));
    const sent = calls.find(c => c.url.endsWith('/assets/van/in-service'))!.body as Record<string, unknown>;
    assert.deepEqual([sent.date, sent.assetAccountId, sent.usefulLifeYears], ['2026-03-11', 'equip', 1]);
    cleanup();

    const run: Transaction = {
      id: 'run-mar', workspaceId: 'component-workspace', uid: 'u', date: '2026-03-31', description: 'Depreciation for 2026-03',
      totalAmountCents: 6774, currency: 'USD', status: 'completed', type: 'actual', createdAt: '2026-03-31', lines: [],
      metadata: { type: 'depreciation-run', month: '2026-03', assets: [{ assetId: 'van', amountCents: 6774 }] },
    } as Transaction;
    const placed: FixedAsset = {
      ...waiting, status: 'active', awaitingService: undefined, accumulatedDepreciationCents: 6774, depreciatedThrough: '2026-03',
      placedInService: { date: '2026-03-11', startedOn: '2026-02-01', partMonth: true },
    };
    show([placed], [run]);
    fireEvent.click(screen.getByRole('button', { name: 'Details of Delivery van' }));
    const detail = screen.getByTestId('asset-detail');
    assert.match(detail.textContent || '', /Asset details: Delivery van/);
    assert.match(detail.textContent || '', /Vehicle/);
    assert.match(detail.textContent || '', /In service onMar 11, 2026|In service on\s*Mar 11, 2026/);
    const history = screen.getByTestId('asset-depreciation-history');
    assert.match(history.textContent || '', /Mar 31, 2026/);
    assert.match(history.textContent || '', /2026-03/);
    assert.match(history.textContent || '', /Monthly run/);
    assert.match(history.textContent || '', /\$67\.74/);
    cleanup();

    show([waiting]);
    useUIStore.setState({ language: 'he' });
    assert.ok((await screen.findAllByText('עדיין לא בשימוש')).length > 0);
    useUIStore.setState({ language: 'en' });
  });
});
