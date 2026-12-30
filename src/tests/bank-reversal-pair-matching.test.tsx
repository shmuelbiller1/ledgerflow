/**
 * Step 16 (test-month gaps): a bill approval posts a reversal and a new posting. In matching that
 * pair is shown as one entry: the posting that stands, with its reversal. One clear action clears
 * both, after a short review, and a second press does nothing. Nothing here guesses: a reversal is
 * paired only when it names its original and the posting kind and document give one answer.
 */
import { stubBankPageFetch } from './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Reconciliation from '../components/ledger/Reconciliation';
import { buildMatchingLedgerItems } from '../areas/banking/domain/matchingEntries';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import type { BankStatementLine } from '../types';
import { makeChartAccount, makeTransaction } from './fixtures';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';

const accounts = [
  makeChartAccount({ id: 'bank', name: 'Business Checking', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'expense', name: 'Operating Expense', type: 'expense' }),
  makeChartAccount({ id: 'ap', name: 'Accounts Payable', type: 'liability', category: 'Payables' }),
];

const line = (overrides: Partial<BankStatementLine>): BankStatementLine => ({
  id: 'line-1', workspaceId: 'component-workspace', date: '2026-11-08', description: 'CARD PAYMENT', amountCents: -64250, status: 'pending', accountId: 'bank', ...overrides,
} as BankStatementLine);

const click = (el: Element) => act(async () => { fireEvent.click(el); });

describe('a reversal and its new posting in matching', () => {
  beforeEach(() => {
    setComponentWorkspace('owner');
    markComponentCollectionsLoaded('bankLines', 'transactions', 'accounts');
    useUIStore.setState({ activeTab: 'reconciliation' });
  });
  afterEach(() => cleanup());

  test('shows the pair as one entry, reviews before clearing, and clears both once on one press', async () => {
    const calls = stubBankPageFetch(200, { status: 'ok' });
    const original = makeTransaction({
      id: 'old-posting', date: '2026-11-08', description: 'Bill BIL-1 - Northwind', totalAmountCents: 64250, status: 'completed',
      metadata: { billId: 'b1', type: 'bill-accrual' },
      lines: [{ id: 'o1', accountId: 'expense', amountCents: 64250 }, { id: 'o2', accountId: 'ap', amountCents: -64250 }],
    });
    const reversal = makeTransaction({
      id: 'reversal', date: '2026-11-08', description: 'Reversal of prior bill posting (Bill BIL-1)', totalAmountCents: 64250, status: 'completed',
      metadata: { billId: 'b1', type: 'bill-reversal', reversesTxId: 'old-posting', isReversal: true },
      lines: [{ id: 'r1', accountId: 'expense', amountCents: -64250 }, { id: 'r2', accountId: 'ap', amountCents: 64250 }],
    });
    const newPosting = makeTransaction({
      id: 'new-posting', date: '2026-11-08', description: 'Bill BIL-1 - Northwind', totalAmountCents: 64250, status: 'completed',
      metadata: { billId: 'b1', type: 'bill-accrual' },
      lines: [{ id: 'n1', accountId: 'expense', amountCents: 64250 }, { id: 'n2', accountId: 'ap', amountCents: -64250 }],
    });
    useLedgerStore.setState({ accounts, transactions: [original, reversal, newPosting], bankLines: [line({})], autoRules: [] } as never);
    render(<Reconciliation />);

    // one row: the posting that stands, with its reversal; the reversed original and the reversal are not separate rows
    assert.equal(screen.getAllByText('Bill BIL-1 - Northwind').length, 1);
    assert.equal(screen.queryByText('Reversal of prior bill posting (Bill BIL-1)'), null);
    assert.ok(screen.getByText('Reversal + new posting, cleared together'));
    assert.match(screen.getByText(/uncleared items/).textContent || '', /^1 uncleared items$/);
    assert.equal(calls.length, 0, 'nothing is cleared by itself');

    await click(screen.getByRole('button', { name: 'Clear once' }));
    assert.ok(screen.getByText('Clear these two entries together?'));
    assert.ok(screen.getByText('Reversal of prior bill posting (Bill BIL-1)'), 'the review names both entries');
    assert.equal(calls.length, 0, 'the review clears nothing until the person confirms');

    const confirm = screen.getByRole('button', { name: 'Clear 2 entries' });
    act(() => {
      fireEvent.click(confirm);
      fireEvent.click(confirm); // a second press does nothing
    });
    await waitFor(() => assert.equal(calls.length, 1));
    assert.equal(calls[0].url, '/api/v1/transactions/reconciliation/clear');
    assert.equal(calls[0].method, 'POST');
    assert.deepEqual(calls[0].body, { workspaceId: 'component-workspace', transactionIds: ['new-posting', 'reversal'], cleared: true });
    await waitFor(() => {
      const stored = useLedgerStore.getState().transactions;
      assert.equal(stored.find(tx => tx.id === 'new-posting')?.isCleared, true);
      assert.equal(stored.find(tx => tx.id === 'reversal')?.isCleared, true);
      assert.notEqual(stored.find(tx => tx.id === 'old-posting')?.isCleared, true, 'the reversed original is not changed');
    });
    await waitFor(() => assert.equal(screen.queryByText('Bill BIL-1 - Northwind'), null, 'both entries leave the waiting list after one clear'));
  });

  test('matching a bank line to the pair clears both entries in the same request', async () => {
    const calls = stubBankPageFetch(200, { status: 'ok' });
    const oldPayment = makeTransaction({
      id: 'old-payment', date: '2026-11-08', description: 'Payment Sent for Bill BIL-2 - Riverbend', totalAmountCents: 31875, status: 'completed',
      metadata: { billId: 'b2', type: 'bill-payment' },
      lines: [{ id: 'a1', accountId: 'ap', amountCents: 31875 }, { id: 'a2', accountId: 'bank', amountCents: -31875 }],
    });
    const reversal = makeTransaction({
      id: 'payment-reversal', date: '2026-11-08', description: 'Reversal of prior bill posting (Bill BIL-2)', totalAmountCents: 31875, status: 'completed',
      metadata: { billId: 'b2', type: 'bill-reversal', reversesTxId: 'old-payment', isReversal: true },
      lines: [{ id: 'r1', accountId: 'bank', amountCents: 31875 }, { id: 'r2', accountId: 'ap', amountCents: -31875 }],
    });
    const newPayment = makeTransaction({
      id: 'new-payment', date: '2026-11-08', description: 'Payment Sent for Bill BIL-2 - Riverbend', totalAmountCents: 31875, status: 'completed',
      metadata: { billId: 'b2', type: 'bill-payment' },
      lines: [{ id: 'n1', accountId: 'ap', amountCents: 31875 }, { id: 'n2', accountId: 'bank', amountCents: -31875 }],
    });
    const bankLine = line({ description: 'CHECK 1042', amountCents: -31875 });
    useLedgerStore.setState({ accounts, transactions: [oldPayment, reversal, newPayment], bankLines: [bankLine], autoRules: [] } as never);
    render(<Reconciliation />);

    assert.equal(screen.getAllByText('Payment Sent for Bill BIL-2 - Riverbend').length, 1);
    await click(screen.getByText('CHECK 1042'));
    await click(screen.getByText('Payment Sent for Bill BIL-2 - Riverbend'));
    const confirm = screen.getByRole('button', { name: 'Confirm match' });
    act(() => {
      fireEvent.click(confirm);
      fireEvent.click(confirm); // a second press does nothing
    });
    await waitFor(() => assert.equal(calls.length, 1));
    assert.equal(calls[0].url, '/api/v1/transactions/reconcile');
    assert.deepEqual(calls[0].body, { workspaceId: 'component-workspace', operations: [
      { type: 'updateBankLine', id: 'line-1', data: { status: 'matched', matchedTransactionId: 'new-payment', matchedCompanionTransactionIds: ['payment-reversal'] } },
      { type: 'updateTransaction', id: 'new-payment', data: { status: 'reconciled' } },
      { type: 'updateTransaction', id: 'payment-reversal', data: { status: 'reconciled' } },
    ] });
  });

  test('does not guess: a reversal with no explicit link, or two matching new postings, stays unpaired', () => {
    const reversalNoLink = makeTransaction({ id: 'r', description: 'Reversal', metadata: { billId: 'b3', type: 'bill-reversal', isReversal: true } });
    const newPostingA = makeTransaction({ id: 'a', description: 'Bill BIL-3', metadata: { billId: 'b3', type: 'bill-accrual' } });
    const newPostingB = makeTransaction({ id: 'b', description: 'Bill BIL-3 again', metadata: { billId: 'b3', type: 'bill-accrual' } });
    const grouped = buildMatchingLedgerItems([reversalNoLink, newPostingA, newPostingB], [reversalNoLink, newPostingA, newPostingB]);
    assert.deepEqual(grouped.map(item => [item.id, item.paired]), [['r', false], ['a', false], ['b', false]], 'an unpaired reversal stays on its own');

    const original = makeTransaction({ id: 'o', metadata: { billId: 'b4', type: 'bill-accrual' } });
    const linkedReversal = makeTransaction({ id: 'r2', metadata: { billId: 'b4', type: 'bill-reversal', reversesTxId: 'o', isReversal: true } });
    const twoPostings = buildMatchingLedgerItems(
      [linkedReversal, makeTransaction({ id: 'n1', metadata: { billId: 'b4', type: 'bill-accrual' } }), makeTransaction({ id: 'n2', metadata: { billId: 'b4', type: 'bill-accrual' } })],
      [original, linkedReversal, makeTransaction({ id: 'n1', metadata: { billId: 'b4', type: 'bill-accrual' } }), makeTransaction({ id: 'n2', metadata: { billId: 'b4', type: 'bill-accrual' } })],
    );
    assert.deepEqual(twoPostings.map(item => [item.id, item.paired]), [['r2', false], ['n1', false], ['n2', false]], 'with two matching postings the reversal is not hidden');

    const n3 = makeTransaction({ id: 'n3', metadata: { billId: 'b4', type: 'bill-accrual' } });
    const pair = buildMatchingLedgerItems([linkedReversal, n3], [original, linkedReversal, n3]);
    assert.deepEqual(pair.map(item => [item.id, item.paired, item.clearIds]), [['n3', true, ['n3', 'r2']]], 'a clear explicit link still pairs when the reversed original is not waiting');
  });

  test('a standalone reversal with no replacement (a voided payment) stays selectable in matching', () => {
    const payment = makeTransaction({
      id: 'voided-payment', date: '2026-11-08', description: 'Payment Sent for Bill BIL-9 - Riverbend', totalAmountCents: 21000, status: 'void',
      metadata: { billId: 'b9', type: 'bill-payment' },
      lines: [{ id: 'p1', accountId: 'ap', amountCents: 21000 }, { id: 'p2', accountId: 'bank', amountCents: -21000 }],
    });
    const cashReversal = makeTransaction({
      id: 'void-reversal', date: '2026-11-08', description: 'Reversal of payment (Bill BIL-9)', totalAmountCents: 21000, status: 'completed',
      metadata: { billId: 'b9', type: 'bill-payment-reversal', reversesTxId: 'voided-payment', isReversal: true },
      lines: [{ id: 'v1', accountId: 'bank', amountCents: 21000 }, { id: 'v2', accountId: 'ap', amountCents: -21000 }],
    });
    const items = buildMatchingLedgerItems([cashReversal], [payment, cashReversal]);
    assert.deepEqual(items.map(item => [item.id, item.paired, item.clearIds]), [['void-reversal', false, ['void-reversal']]],
      'the standalone cash reversal is shown and can be selected for its bank line');
  });
});
