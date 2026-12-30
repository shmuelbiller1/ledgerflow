/**
 * AI #3 — P4.2 reconciliation walk: undoing a match made from a bank line must open the
 * invoice or bill again exactly (the payment from the line is voided), and a line in an
 * already reconciled period asks for confirmation before the match is changed.
 */
import { stubBankPageFetch as stubFetchWithBodies } from './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Reconciliation from '../components/ledger/Reconciliation';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import type { BankStatementLine } from '../types';
import { makeChartAccount, makePayment, makeTransaction } from './fixtures';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';

const accounts = [
  makeChartAccount({ id: 'bank', name: 'Business Checking', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'sales', name: 'Sales', type: 'revenue' }),
];
const payment = makeTransaction({
  id: 't1', date: '2026-10-01', description: 'Payment from Acme Corp', totalAmountCents: 10000, status: 'completed',
  lines: [{ id: 'l1', accountId: 'bank', amountCents: 10000 }, { id: 'l2', accountId: 'sales', amountCents: -10000 }],
});
const line = {
  id: 'm1', uid: 'u1', workspaceId: 'component-workspace', date: '2026-10-01', description: 'ACME CORP DEP 4411',
  amountCents: 10000, status: 'matched', accountId: 'bank', matchedTransactionId: 't1', matchedPaymentId: 'pay1',
} as BankStatementLine;
const click = (el: Element) => act(async () => { fireEvent.click(el); });
const origConfirm = window.confirm;

describe('AI #3 — undo a bank line match', () => {
  beforeEach(() => {
    setComponentWorkspace('owner');
    markComponentCollectionsLoaded('bankLines', 'transactions', 'accounts', 'reconciliations');
    useUIStore.setState({ activeTab: 'reconciliation' });
    useLedgerStore.setState({ accounts, transactions: [payment], bankLines: [line], reconciliations: [], autoRules: [], payments: [] });
  });
  afterEach(() => { window.confirm = origConfirm; cleanup(); });

  test('a line that created a payment voids that payment, so its invoice is open again', async () => {
    const calls = stubFetchWithBodies(200, { status: 'ok', data: { paymentId: 'pay1', documents: [{ documentId: 'inv1', amountPaidCents: 0 }] } });
    render(<Reconciliation />);
    await click(screen.getByRole('button', { name: /Matched \(1\)/ }));
    await click(screen.getByText('Undo match'));
    await waitFor(() => assert.equal(calls.length, 1));
    assert.equal(calls[0].url, '/api/v1/commands/payment.void');
    assert.deepEqual(calls[0].body, { workspaceId: 'component-workspace', input: { paymentId: 'pay1', date: '2026-10-01', reason: 'Bank line match undone' } });
  });

  test('a payment that is already void is not voided again: the line is unlinked through reconciliation', async () => {
    stubFetchWithBodies(200, { status: 'ok' });
    const base = globalThis.fetch;
    const calls: Array<{ url: string; body: unknown }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
      if (url.includes('/payment.void')) return Response.json({ status: 'ok', data: { paymentId: 'pay1', replayed: true } });
      return base(input, init);
    }) as typeof fetch;
    render(<Reconciliation />);
    await click(screen.getByRole('button', { name: /Matched \(1\)/ }));
    await click(screen.getByText('Undo match'));
    await waitFor(() => assert.equal(calls.length, 2));
    assert.equal(calls[1].url, '/api/v1/transactions/reconcile');
    assert.deepEqual((calls[1].body as { operations: unknown[] }).operations, [
      { type: 'updateBankLine', id: 'm1', data: { status: 'pending', matchedTransactionId: null } },
      { type: 'updateTransaction', id: 't1', data: { status: 'completed' } },
    ]);
  });

  test('a payment inside a bank deposit is only unlinked, not voided, using its deposit link', async () => {
    useLedgerStore.setState({ payments: [{ ...makePayment({ id: 'pay1', contactId: 'c1' }), depositTransactionId: 'dep1' } as never] });
    const calls = stubFetchWithBodies(200, { status: 'ok' });
    render(<Reconciliation />);
    await click(screen.getByRole('button', { name: /Matched \(1\)/ }));
    await click(screen.getByText('Undo match'));
    await waitFor(() => assert.ok(calls.some(c => c.url === '/api/v1/transactions/reconcile')));
    assert.equal(calls.some(c => c.url.includes('payment.void')), false, 'SF-40: no void attempt for a deposited payment');
    const reconcile = calls.find(c => c.url === '/api/v1/transactions/reconcile')!;
    assert.deepEqual((reconcile.body as { operations: unknown[] }).operations, [
      { type: 'updateBankLine', id: 'm1', data: { status: 'pending', matchedTransactionId: null } },
      { type: 'updateTransaction', id: 't1', data: { status: 'completed' } },
    ]);
  });

  test('undo releases the companion entries kept with the match', async () => {
    const reversal = makeTransaction({
      id: 't1-reversal', date: '2026-10-01', description: 'Reversal of payment', totalAmountCents: 10000, status: 'reconciled',
      metadata: { billId: 'b1', type: 'bill-reversal', reversesTxId: 't1', isReversal: true },
      lines: [{ id: 'r1', accountId: 'bank', amountCents: -10000 }, { id: 'r2', accountId: 'sales', amountCents: 10000 }],
    });
    useLedgerStore.setState({
      transactions: [{ ...payment, status: 'reconciled' }, reversal],
      bankLines: [{ ...line, matchedPaymentId: undefined, matchedCompanionTransactionIds: ['t1-reversal'] } as BankStatementLine],
    });
    const calls = stubFetchWithBodies(200, { status: 'ok' });
    render(<Reconciliation />);
    await click(screen.getByRole('button', { name: /Matched \(1\)/ }));
    await click(screen.getByText('Undo match'));
    await waitFor(() => assert.equal(calls.length, 1));
    assert.equal(calls[0].url, '/api/v1/transactions/reconcile');
    assert.deepEqual((calls[0].body as { operations: unknown[] }).operations, [
      { type: 'updateBankLine', id: 'm1', data: { status: 'pending', matchedTransactionId: null, matchedCompanionTransactionIds: null } },
      { type: 'updateTransaction', id: 't1', data: { status: 'completed' } },
      { type: 'updateTransaction', id: 't1-reversal', data: { status: 'completed' } },
    ]);
  });

  test('a line in an already reconciled period warns first and sends nothing when the person cancels', async () => {
    useLedgerStore.setState({ reconciliations: [{
      id: 'r1', workspaceId: 'component-workspace', accountId: 'bank', accountName: 'Business Checking',
      status: 'completed', statementDate: '2026-10-31', statementBalanceCents: 10000, reconciledTransactionIds: ['t1'],
    } as never] });
    const asked: string[] = [];
    window.confirm = ((message?: string) => { asked.push(String(message)); return false; }) as typeof window.confirm;
    const calls = stubFetchWithBodies(200, { status: 'ok' });
    render(<Reconciliation />);
    await click(screen.getByRole('button', { name: /Matched \(1\)/ }));
    await click(screen.getByText('Undo match'));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    assert.equal(calls.length, 0, 'cancelling the warning changes nothing');
    assert.equal(asked.length, 1);
    assert.match(asked[0], /reconciled period/i);
    window.confirm = (() => true) as typeof window.confirm;
    await click(screen.getByText('Undo match'));
    await waitFor(() => assert.equal(calls.length, 1));
    assert.equal(calls[0].url, '/api/v1/transactions/reconcile');
  });
});
