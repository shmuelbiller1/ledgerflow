/**
 * #1319 month-end close automation measurement: same no-touch rule as the close screen, month
 * scoping, exclusions and pending reported separately, aggregate null on empty data, and a
 * read-only service run over a synthetic workspace. These are fixture figures proving arithmetic,
 * not a market or customer automation claim.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateCloseAutomation,
  assertCloseAutomationMonth,
  measureCloseAutomationWorkspace,
} from '../lib/closeAutomationMeasurement';
import { measureCloseAutomation, measureWorkspaceCloseAutomation } from '../server/services/closeAutomationService';
import { measureCloseAutomationFromExport, parseCloseAutomationExport } from '../lib/closeAutomationExport';
import type { Transaction } from '../types';
import { MemoryDb } from './helpers/commandTestUtils';

const tx = (id: string, accountId = 'acct-sales'): Transaction => ({
  id, uid: 'owner', workspaceId: 'ws_measure', date: '2026-11-05', description: id, totalAmountCents: 10_000,
  currency: 'USD', status: 'completed', type: 'actual',
  metadata: { autoPosted: true },
  verification: { status: 'verified', method: 'bank', hash: 'test', timestamp: '2026-11-05T00:00:00.000Z' },
  lines: [
    { accountId, accountName: 'Sales', amountCents: -10_000 },
    { accountId: 'acct-bank', accountName: 'Bank', amountCents: 10_000 },
  ],
});

test('close automation month is YYYY-MM only', () => {
  assert.equal(assertCloseAutomationMonth('2026-11'), '2026-11');
  for (const bad of ['2026-13', '2026-00', '2026-1', '26-11', '']) {
    assert.throws(() => assertCloseAutomationMonth(bad), /YYYY-MM/);
  }
});

test('one workspace month: 1 of 2 lines no-touch = 50%, edited and pending and excluded are separate', () => {
  const lines = [
    // matched from a rule, suggestion kept, not human edited: no-touch
    { id: 'b1', date: '2026-11-03', status: 'matched', matchedTransactionId: 't1', ruleIdsApplied: ['r1'], suggestion: { accountId: 'acct-sales' } },
    // posted elsewhere than suggested: edited, not no-touch
    { id: 'b2', date: '2026-11-04', status: 'matched', matchedTransactionId: 't2', ruleIdsApplied: ['r1'], suggestion: { accountId: 'acct-sales' } },
    // pending: stays in denominator, counted as pending, not no-touch
    { id: 'b3', date: '2026-11-05', status: 'pending', matchedTransactionId: null },
    // ignored: stays in denominator (documented definition), counted excluded
    { id: 'b4', date: '2026-11-06', status: 'ignored', matchedTransactionId: null },
    // another month is out of scope
    { id: 'b5', date: '2026-12-01', status: 'matched', matchedTransactionId: 't1', ruleIdsApplied: ['r1'], suggestion: { accountId: 'acct-sales' } },
  ];
  const transactions = [tx('t1'), tx('t2', 'acct-other')];
  const result = measureCloseAutomationWorkspace({ workspaceId: 'ws-1', workspaceName: 'Alpha', bankLines: lines, transactions }, '2026-11');
  assert.equal(result.month, '2026-11');
  assert.equal(result.noTouchCount, 1);
  assert.equal(result.totalBankLines, 4, 'ignored and pending remain in the documented denominator');
  assert.equal(result.ratePercent, 25);
  assert.equal(result.editedAfterRuleCount, 1);
  assert.equal(result.pendingCount, 1);
  assert.equal(result.excludedCount, 1);
});

test('empty month reports null rate, never 0% or 100%', () => {
  const empty = measureCloseAutomationWorkspace({ workspaceId: 'ws-empty', bankLines: [], transactions: [] }, '2026-11');
  assert.equal(empty.ratePercent, null);
  assert.equal(empty.totalBankLines, 0);
  const onlyOutside = measureCloseAutomationWorkspace({
    workspaceId: 'ws-out', bankLines: [{ id: 'b', date: '2026-10-31', status: 'matched', matchedTransactionId: 't1', ruleIdsApplied: ['r'] }], transactions: [tx('t1')],
  }, '2026-11');
  assert.equal(onlyOutside.ratePercent, null);
  const summary = aggregateCloseAutomation('2026-11', [empty, onlyOutside]);
  assert.equal(summary.ratePercent, null);
  assert.equal(summary.withDataWorkspaces, 0);
  assert.equal(summary.workspaceCount, 2);
});

test('aggregate adds numerator and denominator first, then computes the rate', () => {
  const a = measureCloseAutomationWorkspace({
    workspaceId: 'a', bankLines: [
      { id: 'a1', date: '2026-11-01', status: 'matched', matchedTransactionId: 'ta1', ruleIdsApplied: ['r'] },
      { id: 'a2', date: '2026-11-02', status: 'matched', matchedTransactionId: 'ta2', ruleIdsApplied: ['r'] },
    ], transactions: [tx('ta1'), tx('ta2')],
  }, '2026-11');
  const b = measureCloseAutomationWorkspace({
    workspaceId: 'b', bankLines: [
      { id: 'b1', date: '2026-11-01', status: 'matched', matchedTransactionId: 'tb1', ruleIdsApplied: ['r'] },
      { id: 'b2', date: '2026-11-02', status: 'pending', matchedTransactionId: null },
      { id: 'b3', date: '2026-11-03', status: 'pending', matchedTransactionId: null },
    ], transactions: [tx('tb1')],
  }, '2026-11');
  const summary = aggregateCloseAutomation('2026-11', [a, b]);
  assert.equal(summary.noTouchCount, 3);
  assert.equal(summary.totalBankLines, 5);
  assert.equal(summary.ratePercent, 60, '3/5 = 60%, not an average of 100% and 33.3%');
  assert.equal(summary.withDataWorkspaces, 2);
});

test('service reads only the requested workspace and month and writes nothing', async () => {
  const db = new MemoryDb();
  db.seed('workspaces/ws_measure', { uid: 'owner', name: 'Measure Books', currency: 'USD' });
  db.seed('bankLines/b1', { workspaceId: 'ws_measure', date: '2026-11-03', status: 'matched', matchedTransactionId: 't1', ruleIdsApplied: ['r1'], suggestion: { accountId: 'acct-sales' } });
  db.seed('bankLines/b2', { workspaceId: 'ws_other', date: '2026-11-03', status: 'pending' });
  db.seed('transactions/t1', tx('t1') as unknown as Record<string, unknown>);
  const before = db.directWriteCount;
  const one = await measureWorkspaceCloseAutomation(db as never, 'ws_measure', '2026-11');
  assert.equal(one.workspaceName, 'Measure Books');
  assert.equal(one.noTouchCount, 1);
  assert.equal(one.totalBankLines, 1);
  assert.equal(one.ratePercent, 100);
  const all = await measureCloseAutomation(db as never, { month: '2026-11', workspaceIds: ['ws_measure', 'ws_other'] });
  assert.equal(all.workspaceCount, 2, 'both seeded workspaces are measured');
  assert.equal(all.totalBankLines, 2);
  assert.equal(all.ratePercent, 50);
  assert.equal(db.directWriteCount, before, 'measurement is read-only');
});

test('real workspace backup export: same arithmetic, multi-workspace aggregate and filter', () => {
  const line = (id: string, status = 'matched') => status === 'matched'
    ? { id, date: '2026-11-03', status, matchedTransactionId: 't1', ruleIdsApplied: ['r1'], suggestion: { accountId: 'acct-sales' } }
    : { id, date: '2026-11-04', status, matchedTransactionId: null };
  const backup = {
    schemaVersion: 1,
    workspace: { id: 'ws_real', name: 'Real Books' },
    bankLines: [line('b1'), line('b2', 'ignored')],
    transactions: [tx('t1')],
  };
  const one = measureCloseAutomationFromExport(backup, '2026-11');
  assert.equal(one.workspaceCount, 1);
  assert.equal(one.totalBankLines, 2);
  assert.equal(one.noTouchCount, 1);
  assert.equal(one.ratePercent, 50);
  assert.equal(one.excludedCount, 1);

  const multi = { workspaces: [backup, { workspaceId: 'ws_second', workspaceName: 'Second', bankLines: [line('c1'), line('c2', 'pending'), line('c3', 'pending')], transactions: [tx('t1')] }] };
  const both = measureCloseAutomationFromExport(multi, '2026-11');
  assert.equal(both.workspaceCount, 2);
  assert.equal(both.noTouchCount, 2);
  assert.equal(both.totalBankLines, 5);
  assert.equal(both.ratePercent, 40);
  const onlySecond = measureCloseAutomationFromExport(multi, '2026-11', ['ws_second']);
  assert.equal(onlySecond.workspaceCount, 1);
  assert.equal(onlySecond.workspaces[0]?.workspaceId, 'ws_second');
  assert.equal(onlySecond.ratePercent, 33.3);
});

test('export parser refuses incomplete input and empty months report null, not a guessed rate', () => {
  assert.throws(() => parseCloseAutomationExport({ workspace: { id: 'ws_x' }, bankLines: [] }), /transactions array/);
  assert.throws(() => parseCloseAutomationExport({ bankLines: [], transactions: [] }), /workspace id/);
  assert.throws(() => parseCloseAutomationExport({ workspaces: [] }), /no workspaces/);
  const empty = measureCloseAutomationFromExport({ workspaceId: 'ws_empty', bankLines: [], transactions: [] }, '2026-11');
  assert.equal(empty.ratePercent, null);
  assert.equal(empty.workspaceCount, 1);
  assert.throws(() => measureCloseAutomationFromExport({ workspaceId: 'ws_a', bankLines: [], transactions: [] }, '2026-11', ['ws_missing']), /matches --workspaces/);
});
