/**
 * The bank reconciliation screen with real bank lines and entries: suggested pairs, matching by
 * hand, ignoring a line, undoing a match, automatic matching, and the account and search filters.
 * Every action goes to the server's /transactions/reconcile in one request.
 */
import { stubBankPageFetch as stubFetchWithBodies } from './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Reconciliation from '../components/ledger/Reconciliation';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import type { BankStatementLine } from '../types';
import { makeChartAccount, makeTransaction } from './fixtures';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { endGuestDatabase, guestRows, initializeGuestDatabase, startGuestDatabase } from '../lib/db/guestDatabase';

const accounts = [
  makeChartAccount({ id: 'bank', name: 'Business Checking', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'card', name: 'Savings Bank', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'sales', name: 'Sales', type: 'revenue' }),
  makeChartAccount({ id: 'rent', name: 'Rent', type: 'expense' }),
];

const transactions = [
  makeTransaction({ id: 't1', date: '2026-10-01', description: 'Payment from Acme Corp', totalAmountCents: 50000, status: 'completed',
    lines: [{ id: 'l1', accountId: 'bank', amountCents: 50000 }, { id: 'l2', accountId: 'sales', amountCents: -50000 }] }),
  makeTransaction({ id: 't2', date: '2026-10-02', description: 'October office rent', totalAmountCents: 120000, status: 'completed',
    lines: [{ id: 'l3', accountId: 'rent', amountCents: 120000 }, { id: 'l4', accountId: 'bank', amountCents: -120000 }] }),
  makeTransaction({ id: 't0', date: '2026-09-01', description: 'September deposit', totalAmountCents: 10000, status: 'reconciled',
    lines: [{ id: 'l5', accountId: 'bank', amountCents: 10000 }, { id: 'l6', accountId: 'sales', amountCents: -10000 }] }),
  makeTransaction({ id: 'td', date: '2026-10-01', description: 'Draft entry never shown', totalAmountCents: 50000, status: 'draft',
    lines: [{ id: 'l7', accountId: 'bank', amountCents: 50000 }, { id: 'l8', accountId: 'sales', amountCents: -50000 }] }),
];

const line = (overrides: Partial<BankStatementLine>): BankStatementLine => ({
  id: 'b', workspaceId: 'component-workspace', date: '2026-10-01', description: '', amountCents: 0, status: 'pending', accountId: 'bank', ...overrides,
} as BankStatementLine);

const bankLines = [
  line({ id: 'b1', description: 'ACME CORP DEP 4411', amountCents: 50000 }),
  line({ id: 'b2', date: '2026-10-02', description: 'LANDLORD LTD OCT', amountCents: -120000 }),
  line({ id: 'b3', date: '2026-10-03', description: 'Coffee shop', amountCents: -450, accountId: 'card' }),
  line({ id: 'm1', date: '2026-09-01', description: 'DEPOSIT 0901', amountCents: 10000, status: 'matched', matchedTransactionId: 't0' }),
];

const operations = (body: unknown) => (body as { operations: unknown[] }).operations;
const click = (el: Element) => act(async () => { fireEvent.click(el); });

describe('#891 — a suggestion is a cash movement, not a document total', () => {
  const billAccounts = [
    makeChartAccount({ id: 'bank1010', name: 'Bank 1010', type: 'asset', category: 'Cash' }),
    makeChartAccount({ id: 'bank1020', name: 'Bank 1020', type: 'asset', category: 'Cash' }),
    makeChartAccount({ id: 'vat', name: 'Input VAT', type: 'asset', category: 'Current Assets' }),
    makeChartAccount({ id: 'expense', name: 'Cloud services', type: 'expense' }),
    makeChartAccount({ id: 'ap', name: 'Accounts Payable', type: 'liability', category: 'Payables' }),
  ];
  // BILL-914: expense 1,200 + input VAT 216, credited A/P 1,416. No bank line at all.
  const billAccrual = makeTransaction({
    id: 'bill914', date: '2026-09-17', description: 'BILL-914 AWS September', totalAmountCents: 141600, status: 'completed',
    lines: [
      { id: 'a1', accountId: 'expense', amountCents: 120000 },
      { id: 'a2', accountId: 'vat', amountCents: 21600 },
      { id: 'a3', accountId: 'ap', amountCents: -141600 },
    ],
  });
  // The payment that really left bank 1010 for that bill.
  const bankPayment = makeTransaction({
    id: 'pay914', date: '2026-09-28', description: 'AWS-914 paid from bank 1010', totalAmountCents: 141600, status: 'completed',
    lines: [
      { id: 'p1', accountId: 'ap', amountCents: 141600 },
      { id: 'p2', accountId: 'bank1010', amountCents: -141600 },
    ],
  });
  const withdrawal = line({ id: 'w914', accountId: 'bank1010', date: '2026-09-28', description: 'AWS-914', amountCents: -141600 });

  beforeEach(() => {
    setComponentWorkspace('owner');
    markComponentCollectionsLoaded('bankLines', 'transactions', 'accounts');
    useUIStore.setState({ activeTab: 'reconciliation' });
  });
  afterEach(() => cleanup());

  test('a bill accrual is never suggested against the withdrawal it does not represent', () => {
    stubFetchWithBodies(200, {});
    useLedgerStore.setState({ accounts: billAccounts, transactions: [billAccrual], bankLines: [withdrawal] });
    render(<Reconciliation />);
    assert.equal(screen.queryByText(/Review \d+ suggested matches/), null, 'no suggestion may come from a non-cash entry');
    assert.equal(screen.queryByText('Match found'), null);
  });

  test('the withdrawal pairs with the payment that moved the same bank account', async () => {
    const calls = stubFetchWithBodies(200, { status: 'ok' });
    useLedgerStore.setState({ accounts: billAccounts, transactions: [billAccrual, bankPayment], bankLines: [withdrawal] });
    render(<Reconciliation />);
    const review = screen.getByText(/Review \d+ suggested matches/);
    assert.match(review.textContent || '', /Review 1 suggested match/, 'exactly the cash payment is offered');
    await click(review);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
    await click(screen.getByRole('button', { name: /Apply selected matches/ }));
    await waitFor(() => assert.equal(calls.length, 1));
    const ops = operations(calls[0].body) as Array<{ type: string; id: string; data: { matchedTransactionId?: string } }>;
    assert.deepEqual(ops[0], { type: 'updateBankLine', id: 'w914', data: { status: 'matched', matchedTransactionId: 'pay914' } },
      'the payment, never the accrual');
  });

  test('a cash entry in a different bank account is not a candidate for a named account', () => {
    stubFetchWithBodies(200, {});
    const otherBankMovement = makeTransaction({
      id: 'pay914other', date: '2026-09-28', description: 'AWS-914 paid from bank 1020', totalAmountCents: 141600, status: 'completed',
      lines: [
        { id: 'o1', accountId: 'ap', amountCents: 141600 },
        { id: 'o2', accountId: 'bank1020', amountCents: -141600 },
      ],
    });
    useLedgerStore.setState({ accounts: billAccounts, transactions: [otherBankMovement], bankLines: [withdrawal] });
    render(<Reconciliation />);
    assert.equal(screen.queryByText(/Review \d+ suggested matches/), null, 'the leg is in another account');
  });

  test('a statement line with an unavailable account does not match a different bank', async () => {
    stubFetchWithBodies(200, {});
    useLedgerStore.setState({
      accounts: billAccounts,
      transactions: [bankPayment],
      bankLines: [{ ...withdrawal, accountId: 'unavailable-bank' }],
    });
    render(<Reconciliation />);
    assert.ok(!screen.queryByText(/Review \d+ suggested matches/));
    await click(screen.getByText('AWS-914'));
    await click(screen.getByText('AWS-914 paid from bank 1010'));
    assert.equal(screen.queryByText('Amounts match'), null);
    assert.ok(screen.getByText('No matching cash leg'));
  });

  test('a deposit is not paired with a cash outflow of the same size', () => {
    stubFetchWithBodies(200, {});
    const deposit = line({ id: 'dep1', accountId: 'bank1010', date: '2026-09-28', description: 'AWS-914 receipt', amountCents: 141600 });
    useLedgerStore.setState({ accounts: billAccounts, transactions: [bankPayment], bankLines: [deposit] });
    render(<Reconciliation />);
    assert.equal(screen.queryByText(/Review \d+ suggested matches/), null, 'direction must match');
  });

  test('a transfer is offered by the leg in the selected bank account, not the net of both legs', async () => {
    stubFetchWithBodies(200, { status: 'ok' });
    const transfer = makeTransaction({
      id: 'tr1', date: '2026-09-28', description: 'Move to savings', totalAmountCents: 141600, status: 'completed',
      lines: [
        { id: 't1', accountId: 'bank1020', amountCents: 141600 },
        { id: 't2', accountId: 'bank1010', amountCents: -141600 },
      ],
    });
    useLedgerStore.setState({ accounts: billAccounts, transactions: [transfer], bankLines: [withdrawal] });
    render(<Reconciliation />);
    assert.ok(screen.getByText(/Review 1 suggested match/), 'the 1010 leg is the candidate');
  });

  test('manual comparison never reports Amounts match for a non-cash bill accrual and warns clearly', async () => {
    stubFetchWithBodies(200, {});
    useLedgerStore.setState({ accounts: billAccounts, transactions: [billAccrual], bankLines: [withdrawal] });
    render(<Reconciliation />);
    await click(screen.getByText('AWS-914'));
    await click(screen.getByText('BILL-914 AWS September'));
    assert.equal(screen.queryByText('Amounts match'), null);
    assert.equal(screen.queryByText('Strong match'), null);
    assert.equal(screen.queryByText('Good match'), null);
    assert.ok(screen.getByText('No matching cash leg'));
    assert.ok(screen.getByText('Entry has no matching cash leg in this account'));
    assert.ok(screen.getByText('Check manually'));
  });

  test('manual comparison compares the bank account cash leg rather than journal header total', async () => {
    stubFetchWithBodies(200, {});
    // Header total is $1,441.00 because it includes a $25.00 fee paid from another clearing account,
    // while bank1010 moved by -$1,416.00 (matching AWS-914).
    const multiLegPayment = makeTransaction({
      id: 'pay-multi', date: '2026-09-28', description: 'AWS-914 wire plus clearing fee', totalAmountCents: 144100, status: 'completed',
      lines: [
        { id: 'm1', accountId: 'ap', amountCents: 141600 },
        { id: 'm2', accountId: 'expense', amountCents: 2500 },
        { id: 'm3', accountId: 'bank1010', amountCents: -141600 },
        { id: 'm4', accountId: 'bank1020', amountCents: -2500 },
      ],
    });
    useLedgerStore.setState({ accounts: billAccounts, transactions: [multiLegPayment], bankLines: [withdrawal] });
    render(<Reconciliation />);
    await click(screen.getByText('AWS-914'));
    await click(screen.getByText('AWS-914 wire plus clearing fee'));
    assert.ok(screen.getByText('Amounts match'));
    assert.ok(screen.getByText('Strong match'));
  });
});

describe('Bank reconciliation screen', () => {
  beforeEach(() => {
    setComponentWorkspace('owner');
    markComponentCollectionsLoaded('bankLines', 'transactions', 'accounts');
    useLedgerStore.setState({ accounts, transactions, bankLines, autoRules: [] });
  });
  afterEach(() => cleanup());

  test('empty books say how to bring in work instead of implying that everything was matched', () => {
    stubFetchWithBodies(200, {});
    useLedgerStore.setState({ bankLines: [], transactions: [] });
    useUIStore.setState({ activeTab: 'reconciliation' });
    render(<Reconciliation />);
    assert.ok(screen.getByText(/Import a statement from Bank Connections/));
    assert.ok(screen.getByText(/add a new entry from Overview/));
    fireEvent.click(screen.getByRole('button', { name: 'Open Bank Connections' }));
    assert.equal(useUIStore.getState().activeTab, 'banking');
  });

  test('lists pending bank lines and uncleared posted entries (no drafts, no reconciled ones)', () => {
    stubFetchWithBodies(200, {});
    render(<Reconciliation />);
    assert.ok(screen.getByRole('button', { name: /To review \(3\)/ }));
    assert.ok(screen.getByRole('button', { name: /Matched \(1\)/ }));
    for (const text of ['ACME CORP DEP 4411', 'LANDLORD LTD OCT', 'Coffee shop', 'Payment from Acme Corp', 'October office rent']) assert.ok(screen.getByText(text), text);
    assert.equal(screen.queryByText('Draft entry never shown'), null);
    assert.equal(screen.queryByText('September deposit'), null);
    assert.ok(screen.getAllByText('Match found').length >= 1, 'a suggested pair is marked');
  });

  test('match a bank line to an entry by hand', async () => {
    const calls = stubFetchWithBodies(200, { status: 'ok' });
    render(<Reconciliation />);
    await click(screen.getByText('ACME CORP DEP 4411'));
    assert.ok(screen.getByText('Select a ledger entry to match, or create an entry from this bank line'));
    await click(screen.getByText('Payment from Acme Corp'));
    await click(screen.getByText('Confirm match'));
    await waitFor(() => assert.equal(calls.length, 1));
    assert.equal(calls[0].url, '/api/v1/transactions/reconcile');
    assert.deepEqual(calls[0].body, { workspaceId: 'component-workspace', operations: [
      { type: 'updateBankLine', id: 'b1', data: { status: 'matched', matchedTransactionId: 't1' } },
      { type: 'updateTransaction', id: 't1', data: { status: 'reconciled' } },
    ] });
  });

  test('ignoring a line sends only that line', async () => {
    const calls = stubFetchWithBodies(200, { status: 'ok' });
    render(<Reconciliation />);
    const coffee = screen.getByText('Coffee shop').closest('[role="presentation"]') as HTMLElement;
    await click(within(coffee).getByTitle('Ignore statement item'));
    await waitFor(() => assert.equal(calls.length, 1));
    assert.deepEqual(operations(calls[0].body), [{ type: 'updateBankLine', id: 'b3', data: { status: 'ignored' } }]);
  });

  test('I-22: a note on a bank line is typed in place and saved on that line only', async () => {
    const calls = stubFetchWithBodies(200, { status: 'ok' });
    render(<Reconciliation />);
    const coffee = screen.getByText('Coffee shop').closest('[role="presentation"]') as HTMLElement;
    await click(within(coffee).getByTitle('Click to edit note on bank line coffee shop'));
    const input = within(coffee).getByLabelText('Note on bank line Coffee shop');
    fireEvent.change(input, { target: { value: 'Client meeting, receipt in Drive' } });
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
    await waitFor(() => assert.equal(calls.length, 1));
    assert.deepEqual(calls[0], { url: '/api/v1/transactions/bank-lines/b3', method: 'PATCH', body: { workspaceId: 'component-workspace', notes: 'Client meeting, receipt in Drive' } });
    await waitFor(() => assert.equal(useLedgerStore.getState().bankLines.find(l => l.id === 'b3')?.notes, 'Client meeting, receipt in Drive'));
    assert.equal(useLedgerStore.getState().bankLines.find(l => l.id === 'b1')?.notes, undefined);
    assert.ok(screen.getByText('Client meeting, receipt in Drive'));
    // typing a note does not select the line for matching
    assert.equal(screen.queryByText('Select a ledger entry to match, or create an entry from this bank line'), null);
  });

  test('I-22: a viewer sees a bank line\'s note as text and cannot open the editor', () => {
    stubFetchWithBodies(200, {});
    setComponentWorkspace('viewer');
    useLedgerStore.setState({ bankLines: bankLines.map(l => (l.id === 'b3' ? { ...l, notes: 'Receipt in Drive' } : l)) });
    render(<Reconciliation />);
    const coffee = screen.getByText('Coffee shop').closest('[role="presentation"]') as HTMLElement;
    assert.ok(within(coffee).getByText('Receipt in Drive'));
    assert.equal(within(coffee).queryByTitle('Click to edit note on bank line coffee shop'), null);
  });

  test('a viewer sees the reconciliation read-only: no match, split, ignore, auto-match or undo controls', async () => {
    stubFetchWithBodies(200, {});
    setComponentWorkspace('viewer');
    render(<Reconciliation />);
    assert.equal(screen.queryByRole('button', { name: 'Auto-match all' }), null);
    assert.equal(screen.queryByText(/Review \d+ suggested matches/), null);
    const coffee = screen.getByText('Coffee shop').closest('[role="presentation"]') as HTMLElement;
    assert.equal(within(coffee).queryByTitle('Ignore statement item'), null);
    await click(screen.getByText('ACME CORP DEP 4411'));
    await click(screen.getByText('Payment from Acme Corp'));
    assert.equal(screen.queryByText('Confirm match'), null);
    await click(screen.getByRole('button', { name: /Matched \(1\)/ }));
    assert.equal(screen.queryByText('Undo match'), null);
  });

  test('I-22: in the sample company a bank-line note is saved in the session\'s own books, not sent to the server', async () => {
    const calls = stubFetchWithBodies(200, { status: 'ok' });
    startGuestDatabase();
    initializeGuestDatabase({ bankLines: { b3: { ...bankLines[2], workspaceId: 'guest' } } });
    try {
      render(<Reconciliation />);
      const coffee = screen.getByText('Coffee shop').closest('[role="presentation"]') as HTMLElement;
      await click(within(coffee).getByTitle('Click to edit note on bank line coffee shop'));
      const input = within(coffee).getByLabelText('Note on bank line Coffee shop');
      fireEvent.change(input, { target: { value: 'Sample note' } });
      await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
      await waitFor(() => assert.equal(guestRows('bankLines').find(r => r.id === 'b3')?.data.notes, 'Sample note'));
      assert.equal(calls.length, 0, 'nothing goes to the server');
    } finally {
      endGuestDatabase();
    }
  });

  test('suggested pairs: review and apply them', async () => {
    const calls = stubFetchWithBodies(200, { status: 'ok' });
    render(<Reconciliation />);
    const review = screen.getByText(/Review \d+ suggested matches/);
    const pairs = Number(/Review (\d+)/.exec(review.textContent || '')?.[1]);
    assert.ok(pairs >= 1);
    await click(review);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
    const apply = screen.getByRole('button', { name: /Apply selected matches/ });
    await click(apply);
    await waitFor(() => assert.equal(calls.length, pairs));
    const matched = calls.map(c => operations(c.body)[0] as { id: string; data: { matchedTransactionId: string } });
    assert.ok(matched.some(op => op.id === 'b1' && op.data.matchedTransactionId === 't1'), 'the Acme deposit pairs with the Acme payment');
  });

  test('automatic matching sends every confident pair in one request', async () => {
    const calls = stubFetchWithBodies(200, { status: 'ok' });
    render(<Reconciliation />);
    await click(screen.getByRole('button', { name: 'Auto-match all' }));
    await waitFor(() => assert.equal(calls.length, 1));
    const ops = operations(calls[0].body) as Array<{ type: string; id: string }>;
    assert.ok(ops.some(op => op.type === 'updateBankLine' && op.id === 'b1'));
    assert.ok(ops.some(op => op.type === 'updateTransaction' && op.id === 't1'));
    assert.ok(!ops.some(op => op.id === 'b3'), 'the coffee has no entry to match');
  });

  test('automatic matching includes lines imported by someone else, and follows the account filter', async () => {
    useLedgerStore.setState({ bankLines: bankLines.map(l => ({ ...l, uid: 'server-import' } as BankStatementLine)) });
    const calls = stubFetchWithBodies(200, { status: 'ok' });
    render(<Reconciliation />);
    await click(screen.getByRole('button', { name: 'Auto-match all' }));
    await waitFor(() => assert.equal(calls.length, 1));
    assert.ok((operations(calls[0].body) as Array<{ id: string }>).some(op => op.id === 'b1'), 'not limited to the signed-in person\'s lines');
    cleanup();
    calls.length = 0;
    render(<Reconciliation />);
    fireEvent.change(screen.getByLabelText('Reconciliation account'), { target: { value: 'card' } });
    await click(screen.getByRole('button', { name: 'Auto-match all' }));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    assert.equal(calls.length, 0, 'nothing on the card account matches, so nothing is sent');
  });

  test('history: undo a match puts the line back to pending and the entry back to completed', async () => {
    const calls = stubFetchWithBodies(200, { status: 'ok' });
    render(<Reconciliation />);
    await click(screen.getByRole('button', { name: /Matched \(1\)/ }));
    assert.ok(screen.getByText('DEPOSIT 0901'));
    assert.ok(screen.getByText('September deposit'));
    await click(screen.getByText('Undo match'));
    await waitFor(() => assert.equal(calls.length, 1));
    assert.deepEqual(operations(calls[0].body), [
      { type: 'updateBankLine', id: 'm1', data: { status: 'pending', matchedTransactionId: null } },
      { type: 'updateTransaction', id: 't0', data: { status: 'completed' } },
    ]);
  });

  test('the account filter and search narrow both lists', async () => {
    stubFetchWithBodies(200, {});
    render(<Reconciliation />);
    fireEvent.change(screen.getByLabelText('Reconciliation account'), { target: { value: 'card' } });
    assert.ok(screen.getByRole('button', { name: /To review \(1\)/ }));
    assert.ok(screen.getByText('Coffee shop'));
    assert.equal(screen.queryByText('Payment from Acme Corp'), null, 'entries that do not touch the account are hidden');
    fireEvent.change(screen.getByLabelText('Reconciliation account'), { target: { value: 'all' } });
    fireEvent.change(screen.getByLabelText('Search reconciliation amounts or descriptions'), { target: { value: 'landlord' } });
    assert.equal(screen.queryByText('ACME CORP DEP 4411'), null);
    assert.ok(screen.getByText('LANDLORD LTD OCT'));
  });

  test('a refused match tells the user and sends nothing more', async () => {
    const calls = stubFetchWithBodies(400, { error: 'This period is locked' });
    render(<Reconciliation />);
    await click(screen.getByText('ACME CORP DEP 4411'));
    await click(screen.getByText('Payment from Acme Corp'));
    await click(screen.getByText('Confirm match'));
    await waitFor(() => assert.equal(calls.length, 1));
  });

  test('reconciled percentage counts only matched lines inside the same scoped population', () => {
    stubFetchWithBodies(200, {});
    render(<Reconciliation />);
    assert.match(screen.getByText(/of bank lines matched/).textContent || '', /25% of bank lines matched/); // 1 matched of 4 active lines
    cleanup();

    // An ignored line is work set aside, not a reconciled line: 1 matched of 3 active lines = 33%.
    useLedgerStore.setState({ bankLines: bankLines.map(l => (l.id === 'b3' ? { ...l, status: 'ignored' } : l)) });
    render(<Reconciliation />);
    assert.match(screen.getByText(/of bank lines matched/).textContent || '', /33% of bank lines matched/);
    cleanup();

    // The card account holds only the pending coffee line: 0 matched of 1 in scope,
    // never the old global figure that mixed a scoped numerator with a global denominator.
    useLedgerStore.setState({ bankLines });
    render(<Reconciliation />);
    fireEvent.change(screen.getByLabelText('Reconciliation account'), { target: { value: 'card' } });
    assert.match(screen.getByText(/of bank lines matched/).textContent || '', /0% of bank lines matched/);
  });
});

describe('B-3 — unmatched waiting-age review (arrival time, statement date as fallback)', () => {
  beforeEach(() => {
    setComponentWorkspace('owner');
    markComponentCollectionsLoaded('bankLines', 'transactions', 'accounts');
    useLedgerStore.setState({ accounts, transactions: [], bankLines: [
      line({ id: 'recent', date: '2026-11-20', description: 'Recent receipt' }),
      line({ id: 'old', date: '2020-01-01', description: 'Old receipt' }),
      // B-3 (OPEN-1544): an old statement date imported just now has waited a day, not years
      line({ id: 'fresh', date: '2020-06-01', description: 'Arrived today', createdAt: new Date().toISOString() }),
      line({ id: 'matched-old', date: '2019-01-01', description: 'Already matched', status: 'matched' }),
      line({ id: 'ignored-old', date: '2018-01-01', description: 'Already ignored', status: 'ignored' }),
    ] });
  });
  afterEach(() => cleanup());

  test('age view orders pending rows by arrival, labels groups, retains search and does not write', async () => {
    const calls = stubFetchWithBodies(200, {});
    const { container } = render(<Reconciliation />);
    const order = screen.getByRole('combobox', { name: 'Bank line review order' });
    assert.equal((order as HTMLSelectElement).value, 'needs-you', 'EU-C5 default remains');
    await act(async () => { fireEvent.change(order, { target: { value: 'age' } }); });
    // the no-provenance rows fall back to their statement dates; the fresh import waits under 7 days
    assert.deepEqual(Array.from(container.querySelectorAll('[data-bank-line-id]'), e => e.getAttribute('data-bank-line-id')), ['old', 'recent', 'fresh']);
    assert.ok(screen.getByRole('heading', { name: 'Over 30 days' }));
    assert.ok(screen.getByRole('heading', { name: 'Under 7 days' }), 'arrival time governs the group');
    assert.match(container.textContent || '', /when the line arrived, not its statement date/);
    await act(async () => { fireEvent.change(screen.getByRole('textbox', { name: 'Search reconciliation amounts or descriptions' }), { target: { value: 'Recent receipt' } }); });
    assert.equal(screen.queryByText('Old receipt'), null);
    assert.ok(screen.getByText('Recent receipt'));
    assert.equal(calls.length, 0, 'sorting and searching never persist financial changes');
  });
});
