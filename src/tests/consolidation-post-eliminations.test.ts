import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  eliminationAccount, eliminationEntryId, eliminationJournalEntry, indexPriorEliminations,
  priorEliminationOf, resolveConsolidationRates, resolveReportingCurrency,
} from '../server/commands/consolidation';
import { buildSelfProvingEliminations } from '../lib/selfBalancingDimensions';
import type { Transaction } from '../types';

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

test('reporting currency resolves from explicit input or the primary book, and is refused instead of guessing USD', () => {
  assert.equal(resolveReportingCurrency({ reportingCurrency: 'eur' }, [{ workspace: { currency: 'USD' } }]), 'EUR');
  assert.equal(resolveReportingCurrency({}, [{ workspace: { currency: 'ILS' } }, { workspace: { currency: 'USD' } }]), 'ILS');
  assert.throws(
    () => resolveReportingCurrency({}, [{ workspace: {} as { currency: string } }]),
    (err: Error & { status?: number; code?: string }) => err.status === 400 && err.code === 'INVALID_INPUT',
  );
});

test('elimination journals keep native book-currency lines and keep reporting translation in metadata only', () => {
  const entry = eliminationJournalEntry({
    entryId: 'elim_x', workspaceId: 'ws_eur', uid: 'u', postDate: '2026-10-31', effectiveDate: '2026-10-31',
    currency: 'EUR', reportingCurrency: 'USD', reportingAmountCents: -110_000, exchangeRateToReporting: 1.1,
    line: { accountId: 'ic', accountName: 'Intercompany Clearing', amountCents: -100_000, memo: 'Eliminate pair' },
    contra: { id: 'elim', name: 'Intercompany Elimination' },
    pair: { pairKey: 'pair-1', sourceTxId: 'a', targetTxId: 'b', sharedIdentityHash: null },
  }) as { currency: string; lines: Array<Record<string, unknown>>; metadata: Record<string, unknown> };
  assert.equal(entry.currency, 'EUR');
  assert.equal(entry.lines.length, 2);
  assert.deepEqual(entry.lines.map(l => l.amountCents), [-100_000, 100_000]);
  assert.ok(entry.lines.every(l => !('baseAmountCents' in l)), 'reporting amounts never enter the entity ledger as base amounts');
  assert.equal(entry.metadata.reportingAmountCents, -110_000);
  assert.deepEqual(entry.metadata.reportingLines, [
    { accountId: 'ic', reportingAmountCents: -110_000 },
    { accountId: 'elim', reportingAmountCents: 110_000 },
  ]);
  assert.equal(entry.metadata.reportingCurrency, 'USD');
  assert.equal(entry.metadata.consolidationRateToReporting, 1.1);
});

test('a source pair already eliminated for an earlier date is found again for a later as-of date', () => {
  const posted = {
    id: 'elim_oct', workspaceId: 'ws_a',
    metadata: { isElimination: true, pairKey: 'tx-1:tx-2', consolidationAsOf: '2026-10-31' },
  } as unknown as Transaction;
  const index = indexPriorEliminations([{ workspaceId: 'ws_a', transactions: [posted] }]);
  assert.deepEqual(priorEliminationOf(index, 'ws_a', 'tx-1:tx-2'), { entryId: 'elim_oct', effectiveDate: '2026-10-31' });
  assert.equal(priorEliminationOf(index, 'ws_b', 'tx-1:tx-2'), undefined);
  assert.equal(priorEliminationOf(index, 'ws_a', 'tx-1:tx-3'), undefined);
});

test('JPY pairs translate fetched per-major-unit rates with currency-aware minor-unit scaling', () => {
  const jpy = (id: string, workspaceId: string, amountCents: number, partnerId: string): Transaction => ({
    id, uid: 'u', workspaceId, date: '2026-10-15', description: 'Intercompany transfer',
    totalAmountCents: Math.abs(amountCents), currency: 'JPY', status: 'completed', type: 'actual',
    metadata: { isIntercompany: true, targetTxId: partnerId },
    lines: [
      { accountId: 'ic', accountName: 'Intercompany Clearing', amountCents },
      { accountId: 'cash', accountName: 'Cash', amountCents: -amountCents },
    ],
  });
  const report = buildSelfProvingEliminations(
    [
      { workspaceId: 'ws_a', currency: 'JPY', transactions: [jpy('a1', 'ws_a', 1_000_000, 'b1')] },
      { workspaceId: 'ws_b', currency: 'JPY', transactions: [jpy('b1', 'ws_b', -1_000_000, 'a1')] },
    ],
    '2026-10-31',
    { reportingCurrency: 'USD', exchangeRates: { JPY: 0.0067 } },
  );
  assert.equal(report.pairs[0].status, 'matched_balanced');
  assert.equal(report.totalEliminatedCents, 670_000, '¥1,000,000 at 0.0067 USD/JPY is $6,700 = 670,000 cents');
  assert.equal(report.totalDiscrepancyCents, 0);
  assert.deepEqual(report.pairs[0].eliminationLines.map(l => l.currency), ['JPY', 'JPY']);
});
