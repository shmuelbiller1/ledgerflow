import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eliminationAccount, eliminationEntryId, resolveConsolidationRates } from '../server/commands/consolidation';

test('consolidation elimination entry IDs are deterministic and scoped to pair, book and as-of date', () => {
  const id = eliminationEntryId('pair-1', 'workspace-a', '2026-10-31');
  assert.match(id, /^elim_[a-f0-9]{24}$/);
  assert.equal(eliminationEntryId('pair-1', 'workspace-a', '2026-10-31'), id);
  assert.notEqual(eliminationEntryId('pair-1', 'workspace-b', '2026-10-31'), id);
  assert.notEqual(eliminationEntryId('pair-1', 'workspace-a', '2026-11-30'), id);
  assert.notEqual(eliminationEntryId('pair-2', 'workspace-a', '2026-10-31'), id);
});

test('generated elimination accounts are deterministic per workspace for safe concurrent retries', () => {
  const first = eliminationAccount([], 'workspace-a', 'owner-a');
  const retry = eliminationAccount([], 'workspace-a', 'owner-b');
  const other = eliminationAccount([], 'workspace-b', 'owner-a');
  assert.equal(first.id, retry.id);
  assert.notEqual(first.id, other.id);
  assert.equal(first.uid, 'owner-a');
});

test('consolidation rate resolution quarantines a currency code that the free rate service cannot resolve', async () => {
  const result = await resolveConsolidationRates({ asOfDate: '2026-10-31' }, 'USD', ['US']);
  assert.deepEqual(result.missing, ['US']);
  assert.deepEqual(result.fetched, []);
});

test('consolidation rate resolution respects supplied rates and explicitly leaves unfetched pairs missing', async () => {
  const resolved = await resolveConsolidationRates(
    { exchangeRates: { eur: 1.08 }, fetchRates: false },
    'USD',
    ['EUR', 'JPY', 'USD'],
  );
  assert.deepEqual(resolved.exchangeRates, { EUR: 1.08 });
  assert.deepEqual(resolved.fetched, []);
  assert.deepEqual(resolved.missing, ['JPY']);
});
