import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  eliminationAccount, eliminationEntryId, eliminationJournalEntry, eliminationReconciliationConflict,
  indexPriorEliminations, priorEliminationOf, resolveConsolidationRates, resolveReportingCurrency,
  validateConsolidationPostDate,
} from '../server/commands/consolidation';
import { buildSelfProvingEliminations } from '../lib/selfBalancingDimensions';
import { isPostable } from '../lib/txFilters';
import { computeBalanceSheet } from '../server/reports/computeReports';
import { ledgerExportTable, trialBalanceExportTable } from '../lib/workspaceExports';
import type { ChartAccount, Transaction } from '../types';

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

test('generated elimination accounts avoid expense names, archived accounts and the clearing account', () => {
  const workspaceId = 'ws_a';
  const expense = { id: 'pest', workspaceId, name: 'Pest Elimination Services', type: 'expense' };
  const generated = eliminationAccount([expense], workspaceId, 'u', 'clearing');
  assert.notEqual(generated.id, 'pest');
  assert.equal(generated.type, 'equity');
  const tagged = { id: 'elim', workspaceId, name: 'Elimination', type: 'equity', role: 'elimination', isActive: true };
  assert.equal(eliminationAccount([tagged], workspaceId, 'u', 'clearing').id, 'elim');
  assert.throws(() => eliminationAccount([{ ...tagged, id: 'archived', archived: true }], workspaceId, 'u', 'clearing'), (err: Error & { code?: string }) => err.code === 'CONFLICT');
  assert.throws(() => eliminationAccount([{ ...tagged, id: 'wrong-type', type: 'expense' }], workspaceId, 'u', 'clearing'), (err: Error & { code?: string }) => err.code === 'CONFLICT');
  assert.throws(() => eliminationAccount([tagged], workspaceId, 'u', 'elim'), (err: Error & { code?: string }) => err.code === 'CONFLICT');
  assert.throws(() => eliminationAccount([{ id: 'old', workspaceId, name: 'Intercompany Elimination', type: 'equity', isActive: false }], workspaceId, 'u', 'clearing'), (err: Error & { code?: string }) => err.code === 'CONFLICT');
});

test('elimination journals stay out of standalone balances, trial balance and ledger export while the group eliminates once', () => {
  const accounts = [
    { id: 'due', workspaceId: 'ws_a', name: 'Intercompany Receivable', type: 'asset', category: 'Receivables', code: '1200' },
    { id: 'cash', workspaceId: 'ws_a', name: 'Cash', type: 'asset', category: 'Cash', code: '1000' },
    { id: 'elim', workspaceId: 'ws_a', name: 'Intercompany Elimination', type: 'equity', category: 'Equity', code: '3900' },
  ] as unknown as ChartAccount[];
  const source: Transaction = {
    id: 'a1', uid: 'u', workspaceId: 'ws_a', date: '2026-10-12', description: 'Intercompany transfer',
    totalAmountCents: 1000, currency: 'USD', status: 'completed', type: 'actual',
    metadata: { isIntercompany: true, targetTxId: 'b1' },
    lines: [
      { accountId: 'due', accountName: 'Intercompany Receivable', amountCents: 1000 },
      { accountId: 'cash', accountName: 'Cash', amountCents: -1000 },
    ],
  };
  const partner: Transaction = {
    ...source, id: 'b1', workspaceId: 'ws_b', metadata: { isIntercompany: true, targetTxId: 'a1' },
    lines: [
      { accountId: 'cash', accountName: 'Cash', amountCents: 1000 },
      { accountId: 'due', accountName: 'Intercompany Payable', amountCents: -1000 },
    ],
  };
  const elimination = eliminationJournalEntry({
    entryId: 'elim_x', workspaceId: 'ws_a', uid: 'u', postDate: '2026-10-31', effectiveDate: '2026-10-31',
    currency: 'USD', reportingCurrency: 'USD', reportingAmountCents: -1000,
    line: { accountId: 'due', accountName: 'Intercompany Receivable', amountCents: -1000, memo: 'Eliminate pair' },
    contra: { id: 'elim', name: 'Intercompany Elimination' },
    pair: { pairKey: 'a1:b1', sourceTxId: 'a1', targetTxId: 'b1', sharedIdentityHash: null },
    entityWorkspaceIds: ['ws_a', 'ws_b'],
  }) as unknown as Transaction;
  assert.equal(elimination.status, 'completed');
  assert.equal(isPostable(elimination), false);
  assert.equal(elimination.metadata?.consolidationOnly, true);
  assert.equal(elimination.metadata?.consolidationScope, 'group');
  assert.deepEqual(elimination.metadata?.consolidationEntityWorkspaceIds, ['ws_a', 'ws_b']);
  const standaloneBefore = computeBalanceSheet(accounts, [source], '2026-10-31', undefined, 'USD');
  const standaloneAfter = computeBalanceSheet(accounts, [source, elimination], '2026-10-31', undefined, 'USD');
  assert.deepEqual(standaloneAfter, standaloneBefore, 'standalone company balances do not include the consolidation journal');
  const period = { startDate: '2026-10-01', endDate: '2026-10-31' };
  assert.deepEqual(trialBalanceExportTable([source, elimination], accounts, '2026-10-31', 'debit-credit', 'USD'), trialBalanceExportTable([source], accounts, '2026-10-31', 'debit-credit', 'USD'));
  assert.deepEqual(ledgerExportTable([source, elimination], accounts, period, 'USD'), ledgerExportTable([source], accounts, period, 'USD'));
  const reportBefore = buildSelfProvingEliminations([
    { workspaceId: 'ws_a', currency: 'USD', transactions: [source] },
    { workspaceId: 'ws_b', currency: 'USD', transactions: [partner] },
  ], '2026-10-31');
  const reportAfter = buildSelfProvingEliminations([
    { workspaceId: 'ws_a', currency: 'USD', transactions: [source, elimination] },
    { workspaceId: 'ws_b', currency: 'USD', transactions: [partner] },
  ], '2026-10-31');
  assert.equal(reportBefore.matchedCount, 1);
  assert.deepEqual([reportAfter.matchedCount, reportAfter.totalEliminatedCents, reportAfter.pairs[0].eliminationLines.length], [1, 1000, 2]);
});

test('posting date cannot precede the underlying intercompany transfer', () => {
  const transfer: Transaction = {
    id: 'a1', uid: 'u', workspaceId: 'ws_a', date: '2026-10-12', description: 'Intercompany transfer',
    totalAmountCents: 1000, currency: 'USD', status: 'completed', type: 'actual', metadata: { isIntercompany: true, targetTxId: 'b1' },
    lines: [{ accountId: 'due', accountName: 'Intercompany Clearing', amountCents: 1000 }, { accountId: 'cash', accountName: 'Cash', amountCents: -1000 }],
  };
  const partner: Transaction = {
    ...transfer, id: 'b1', workspaceId: 'ws_b', metadata: { isIntercompany: true, targetTxId: 'a1' },
    lines: [{ accountId: 'due', accountName: 'Intercompany Clearing', amountCents: -1000 }, { accountId: 'cash', accountName: 'Cash', amountCents: 1000 }],
  };
  const report = buildSelfProvingEliminations([
    { workspaceId: 'ws_a', currency: 'USD', transactions: [transfer] },
    { workspaceId: 'ws_b', currency: 'USD', transactions: [partner] },
  ], '2026-10-31');
  assert.throws(() => validateConsolidationPostDate('2026-09-30', report, [transfer, partner]), (err: Error & { code?: string; status?: number }) => err.status === 400 && err.code === 'INVALID_INPUT');
  assert.doesNotThrow(() => validateConsolidationPostDate('2026-10-31', report, [transfer, partner]));
  assert.doesNotThrow(() => validateConsolidationPostDate('2026-11-15', report, [transfer, partner]));
});

test('reversed intercompany legs are not matched as of the cutoff, but stay matched before the reversal date', () => {
  const transfer = (id: string, workspaceId: string, amountCents: number, partnerId: string, reversalEventId?: string): Transaction => ({
    id, uid: 'u', workspaceId, date: '2026-10-12', description: 'Intercompany transfer',
    totalAmountCents: 1000, currency: 'USD', status: 'completed', type: 'actual', ...(reversalEventId ? { reversalEventId } : {}),
    metadata: { isIntercompany: true, targetTxId: partnerId },
    lines: [{ accountId: 'ic', accountName: 'Intercompany Clearing', amountCents }, { accountId: 'cash', accountName: 'Cash', amountCents: -amountCents }],
  });
  const reversal = (id: string, workspaceId: string, targetId: string): Transaction => ({
    id, uid: 'u', workspaceId, date: '2026-10-20', description: `Reversal of ${targetId}`,
    totalAmountCents: 1000, currency: 'USD', status: 'completed', type: 'reversal',
    metadata: { isReversal: true, reversesTxId: targetId },
    lines: [{ accountId: 'ic', accountName: 'Intercompany Clearing', amountCents: -1000 }, { accountId: 'cash', accountName: 'Cash', amountCents: 1000 }],
  });
  const a = transfer('a1', 'ws_a', 1000, 'b1', 'rev_a');
  const b = transfer('b1', 'ws_b', -1000, 'a1', 'rev_b');
  const bActive = transfer('b1', 'ws_b', -1000, 'a1');
  const reversedBoth = [
    { workspaceId: 'ws_a', currency: 'USD', transactions: [a, reversal('rev_a', 'ws_a', 'a1')] },
    { workspaceId: 'ws_b', currency: 'USD', transactions: [b, reversal('rev_b', 'ws_b', 'b1')] },
  ];
  const preReversal = [
    { workspaceId: 'ws_a', currency: 'USD', transactions: [a, reversal('rev_a', 'ws_a', 'a1')] },
    { workspaceId: 'ws_b', currency: 'USD', transactions: [b, reversal('rev_b', 'ws_b', 'b1')] },
  ];
  assert.equal(buildSelfProvingEliminations(preReversal, '2026-10-15').matchedCount, 1, 'historical report before the reversal date keeps the pair');
  const after = buildSelfProvingEliminations(reversedBoth, '2026-10-31');
  assert.equal(after.matchedCount, 0, 'both legs reversed: nothing left to eliminate');
  assert.equal(after.pairs.length, 0);
  const oneSided = [
    { workspaceId: 'ws_a', currency: 'USD', transactions: [a, reversal('rev_a', 'ws_a', 'a1')] },
    { workspaceId: 'ws_b', currency: 'USD', transactions: [bActive] },
  ];
  const partial = buildSelfProvingEliminations(oneSided, '2026-10-31');
  assert.equal(partial.matchedCount, 0);
  assert.equal(partial.pairs[0]?.status, 'unmatched_counterparty');
  assert.equal(partial.pairs[0]?.eliminationLines.length, 0);
});

test('prior elimination state distinguishes reversed journals and reports side conflicts', () => {
  const elimination = (workspaceId: string, id: string, reversalEventId?: string): Transaction => ({
    id, uid: 'u', workspaceId, date: '2026-10-31', description: 'Consolidation elimination',
    totalAmountCents: 1000, currency: 'USD', status: 'draft', type: 'actual', ...(reversalEventId ? { reversalEventId } : {}),
    metadata: { isElimination: true, pairKey: 'a1:b1', consolidationAsOf: '2026-10-31' },
    lines: [{ accountId: 'ic', amountCents: -1000 }, { accountId: 'elim', amountCents: 1000 }],
  });
  const reversal: Transaction = {
    id: 'rev_a', uid: 'u', workspaceId: 'ws_a', date: '2026-11-15', description: 'Reversal',
    totalAmountCents: 1000, currency: 'USD', status: 'completed', type: 'reversal',
    metadata: { isReversal: true, reversesTxId: 'elim_a' },
    lines: [],
  };
  const entities = [
    { workspaceId: 'ws_a', transactions: [elimination('ws_a', 'elim_a', 'rev_a'), reversal] },
    { workspaceId: 'ws_b', transactions: [elimination('ws_b', 'elim_b')] },
  ];
  const beforeReversal = indexPriorEliminations(entities, '2026-10-31');
  assert.equal(priorEliminationOf(beforeReversal, 'ws_a', 'a1:b1')?.reversed, undefined);
  assert.equal(priorEliminationOf(beforeReversal, 'ws_b', 'a1:b1')?.reversed, undefined);
  assert.equal(eliminationReconciliationConflict(['ws_a', 'ws_b'], 'a1:b1', beforeReversal), undefined);
  const afterReversal = indexPriorEliminations(entities, '2026-11-30');
  assert.equal(priorEliminationOf(afterReversal, 'ws_a', 'a1:b1')?.reversed, true);
  assert.equal(priorEliminationOf(afterReversal, 'ws_b', 'a1:b1')?.reversed, undefined);
  const conflict = eliminationReconciliationConflict(['ws_a', 'ws_b'], 'a1:b1', afterReversal);
  assert.match(conflict || '', /reconciliation_conflict: elimination state differs across entity books \(ws_a:reversed, ws_b:active\)/);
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
