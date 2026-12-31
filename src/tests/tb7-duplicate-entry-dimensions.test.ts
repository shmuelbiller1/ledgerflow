import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ChartAccount, DimensionDefinition, Transaction } from '../types';
import { DATA_CHECKS, runDataChecks } from '../lib/dataChecks';

const dimensions = [{ id: 'location', name: 'Location' }] as DimensionDefinition[];
const accounts = [
  { id: 'stock', name: 'Stock', type: 'asset', category: 'Current Assets', code: '1300' },
  { id: 'cogs', name: 'Cost of goods sold', type: 'cost_of_goods', category: 'COGS', code: '5000' },
] as unknown as ChartAccount[];
const checks = DATA_CHECKS.filter(check => check.id === 'duplicate-entry');
const context = (transactions: Transaction[]) => ({
  transactions, accounts, invoices: [], bills: [], recurring: [], today: '2026-12-31', baseCurrency: 'USD', dimensions,
});
const line = (accountId: string, amountCents: number, location?: string) => ({
  accountId, amountCents, ...(location ? { dimensions: { location } } : {}),
});
const tx = (id: string, lines: Transaction['lines'], extra: Partial<Transaction> = {}) => ({
  id, workspaceId: 'ws', date: '2026-11-05', description: 'Cost of goods sold: Pot × 10 (Invoice I-1)',
  status: 'posted', currency: 'USD', lines, ...extra,
}) as Transaction;

describe('TB-7 duplicate entry keeps labels apart', () => {
  test('two shops with the same cost and quantity are not duplicates', () => {
    const north = tx('north', [line('cogs', 5_000, 'North'), line('stock', -5_000, 'North')]);
    const south = tx('south', [line('cogs', 5_000, 'South'), line('stock', -5_000, 'South')]);
    assert.deepEqual(runDataChecks(context([north, south]), checks), []);
  });

  test('a transaction label difference keeps two entries apart', () => {
    const north = tx('north', [line('cogs', 5_000), line('stock', -5_000)], { dimensions: { location: 'North' } } as Partial<Transaction>);
    const south = tx('south', [line('cogs', 5_000), line('stock', -5_000)], { dimensions: { location: 'South' } } as Partial<Transaction>);
    assert.deepEqual(runDataChecks(context([north, south]), checks), []);
  });

  test('the same lines in another order are still one duplicate entry', () => {
    const first = tx('first', [line('cogs', 5_000, 'North'), line('stock', -5_000, 'North')]);
    const second = tx('second', [line('stock', -5_000, 'North'), line('cogs', 5_000, 'North')]);
    const found = runDataChecks(context([first, second]), checks);
    assert.equal(found.length, 1);
    assert.equal(found[0].checkId, 'duplicate-entry');
    assert.ok(found[0].record && found[0].record.id === 'second', 'the later entry is named');
  });
});
