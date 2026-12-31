/**
 * BL1d (#1329): the health check counts every bank line still waiting to be matched, including a pending
 * line that carries an AI draft as its suggestion (BL1b stores it in matchedTransactionId).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHealthCheckReport } from '../lib/ledgerHealthCheck';
import type { BankStatementLine } from '../types';

const line = (id: string, status: BankStatementLine['status'], matchedTransactionId?: string): BankStatementLine =>
  ({ id, date: '2026-10-20', description: id, amountCents: -5000, status, matchedTransactionId }) as BankStatementLine;

test('BL1d: a pending line with a suggested draft is still waiting; a matched line is not', () => {
  const report = buildHealthCheckReport([], [
    line('suggested', 'pending', 'tx_draft'),
    line('bare', 'pending'),
    line('matched', 'matched', 'tx_posted'),
  ], 'USD');
  const reconciliation = report.results.find(result => result.id === 'reconciliation')!;
  assert.equal(reconciliation.status, 'warn');
  assert.equal(reconciliation.message, '2 bank lines are still waiting to be matched.');
});

test('BL1d: with every line matched the check passes', () => {
  const report = buildHealthCheckReport([], [line('matched', 'matched', 'tx_posted')], 'USD');
  assert.equal(report.results.find(result => result.id === 'reconciliation')!.status, 'pass');
});
