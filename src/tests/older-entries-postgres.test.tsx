/**
 * Books too big to load whole: a screen that looks for particular entries finds the older ones too.
 *
 * Last year (not loaded here): 12,000.00 borrowed on 1 Nov and its first payment on 1 Dec; a cheque of 45.00 on 28 Dec the
 * bank has not paid yet, one of 60.00 it has, one never posted; three lamps sold on 15 Dec at a cost of 20.00 each, one of
 * them brought back on 20 Dec, another on 21 Dec and undone on 22 Dec, so two can still come back; one transfer to a sister
 * company; five chairs ordered, two delivered on 5 Dec (one more on 6 Dec, undone): three are left; two consigned vases sold
 * for a supplier at 30.00 each, one of the sales undone: 30.00 is owed. This year (loaded): a sale of 100.00 on 10 Jan.
 *   Loans: the money is in the books and one payment is recorded, so neither is offered again.
 *   January's statement: from 0.00 to 55.00 = the sale of 100.00 and the cheque of 45.00.
 */
import './helpers/dom';
import assert from 'node:assert/strict';
import { after, afterEach, before, describe, test } from 'node:test';
import React from 'react';
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import OrderDeliveryDialog from '../components/sales/OrderDeliveryDialog';
import LoansView from '../components/finance/LoansView';
import ReconciliationWizard, { type ReconciliationResult } from '../components/ledger/ReconciliationWizard';
import { useOlderEntries } from '../hooks/useOlderEntries';
import { LOAN_INSTALLMENT_KEY, type Loan } from '../lib/loans';
import { withOlderEntries } from '../lib/olderEntries';
import { INVOICE_COGS_TYPE } from '../services/invoiceCogs';
import { CONSIGNMENT_COGS_TYPE, unsettledConsignmentSales } from '../lib/consignmentSettlement';
import { DELIVERY_COGS_TYPE } from '../lib/deliveries';
import { returnableLines, SALES_RETURN_TYPE } from '../lib/salesReturns';
import { olderEntriesOf } from '../server/services/olderEntries';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { ChartAccount, Transaction } from '../types';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { balanceRouteHarness, OWNER, Y } from './helpers/l123RangeLedger';

const url = process.env.LF_TEST_DATABASE_URL;
const P = Y - 1;
const accountsOf = (ws: string) => ([
  ['bank', 'Main bank', 'asset', 'Cash', '1010'], ['debt', 'Bank loans', 'liability', 'Long-term Liabilities', '2500'], ['interest', 'Interest', 'expense', 'Operating Expenses', '6100'],
  ['sales', 'Sales', 'income', 'Sales', '4000'], ['rent', 'Rent', 'expense', 'Rent', '6000'], ['stock', 'Inventory', 'asset', 'Inventory', '1300'], ['cogs', 'Cost of goods sold', 'expense', 'COGS', '5000'],
].map(([id, name, type, category, code]) => ({ id: `${ws}_${id}`, workspaceId: ws, uid: OWNER, code, name, type, category, ...(id === 'bank' ? { openingBalanceCents: 0 } : {}) })) as unknown as ChartAccount[]);
const entriesOf = (ws: string): Transaction[] => {
  const entry = (id: string, date: string, debit: string, credit: string, cents: number, more: object = {}) => ({
    id: `${ws}_${id}`, workspaceId: ws, uid: OWNER, date, description: id, totalAmountCents: cents, currency: 'USD', status: 'completed', type: 'actual',
    lines: [{ id: `${id}-1`, accountId: `${ws}_${debit}`, amountCents: cents }, { id: `${id}-2`, accountId: `${ws}_${credit}`, amountCents: -cents }], ...more,
  }) as unknown as Transaction;
  const lamps = (type: string, quantity: number, more: object = {}) => ({ metadata: { invoiceId: 'inv-1', type, quantity, ...(type === INVOICE_COGS_TYPE ? { cogsForLineId: 'l1' } : { returnForLineId: 'l1', creditNoteId: 'credit-1' }), ...more } });
  const vase = { metadata: { type: CONSIGNMENT_COGS_TYPE, consignmentLocationId: 'shelf', vendorId: 'v1', units: 1, accruedBaseCents: 3000 } };
  const paid = { isCleared: true, isReconciled: true, clearedAt: `${P}-12-31T00:00:00.000Z` };
  return [
    entry('borrowed', `${P}-11-01`, 'bank', 'debt', 1200000, { reference: 'LOAN-1', metadata: { loanId: 'loan-1' }, ...paid }),
    entry('payment 1', `${P}-12-01`, 'debt', 'bank', 100000, { reference: 'LOAN-1', metadata: { loanId: 'loan-1', [LOAN_INSTALLMENT_KEY]: 1 }, status: 'reconciled', isReconciled: true }),
    entry('open cheque', `${P}-12-28`, 'rent', 'bank', 4500),
    entry('paid cheque', `${P}-12-27`, 'rent', 'bank', 6000, paid),
    entry('unposted cheque', `${P}-12-29`, 'rent', 'bank', 7000, { status: 'draft' }),
    entry('lamps sold', `${P}-12-15`, 'cogs', 'stock', 6000, lamps(INVOICE_COGS_TYPE, 3)),
    entry('lamp back', `${P}-12-20`, 'stock', 'cogs', 2000, lamps(SALES_RETURN_TYPE, 1)),
    entry('lamp back in error', `${P}-12-21`, 'stock', 'cogs', 2000, lamps(SALES_RETURN_TYPE, 1)),
    entry('error undone', `${P}-12-22`, 'cogs', 'stock', 2000, { metadata: { isReversal: true, reversesTxId: `${ws}_lamp back in error` } }),
    entry('to the sister company', `${P}-06-01`, 'rent', 'stock', 9900, { metadata: { isIntercompany: true } }),
    entry('chairs delivered', `${P}-12-05`, 'cogs', 'stock', 8000, { metadata: { type: DELIVERY_COGS_TYPE, orderId: 'so-1', orderLine: 0, quantity: 2, deliveryId: 'd1' } }),
    entry('chair in error', `${P}-12-06`, 'cogs', 'stock', 4000, { metadata: { type: DELIVERY_COGS_TYPE, orderId: 'so-1', orderLine: 0, quantity: 1, deliveryId: 'd2' } }),
    entry('chair undone', `${P}-12-07`, 'stock', 'cogs', 4000, { metadata: { isReversal: true, reversesTxId: `${ws}_chair in error` } }),
    entry('vase sold', `${P}-10-01`, 'cogs', 'debt', 3000, vase),
    entry('vase sold in error', `${P}-10-02`, 'cogs', 'debt', 3000, vase),
    entry('vase undone', `${P}-10-03`, 'debt', 'cogs', 3000, { metadata: { isReversal: true, reversedTransactionId: `${ws}_vase sold in error` } }),
    entry('sale', `${Y}-01-10`, 'bank', 'sales', 10000),
  ];
};
const loanOf = (ws: string): Loan => ({
  id: 'loan-1', uid: OWNER, workspaceId: ws, lender: 'Northwind Bank', principalCents: 1200000, annualRate: 0, termMonths: 12, startDate: `${P}-11-01`, firstPaymentDate: `${P}-12-01`,
  liabilityAccountId: `${ws}_debt`, interestAccountId: `${ws}_interest`, bankAccountId: `${ws}_bank`, currency: 'USD', reference: 'LOAN-1', payments: [],
});
/** Only this year's entries are in the browser. */
function openBooks(ws: string) {
  setComponentWorkspace('owner', 'USD');
  markComponentCollectionsLoaded('transactions', 'accounts', 'loans', 'reconciliations');
  useLedgerStore.setState({ accounts: accountsOf(ws), transactions: entriesOf(ws).filter(t => t.date.startsWith(String(Y))), loans: [loanOf(ws)], reconciliations: [], truncatedCollections: { transactions: true } } as never);
}
const close = () => { cleanup(); useLedgerStore.setState({ truncatedCollections: {}, transactions: [], loans: [], accounts: [] } as never); };

describe('older entries that did not come', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { close(); globalThis.fetch = realFetch; });

  test('the loan says so, and does not offer to record its money or a payment again', async () => {
    openBooks('w');
    globalThis.fetch = (async () => Response.json({ status: 'error', message: 'down' }, { status: 500 })) as typeof fetch;
    render(<LoansView />);
    await waitFor(() => assert.ok(screen.getByText(/Some older entries could not be fetched/)), { timeout: 8000 });
    assert.equal(screen.queryAllByRole('button', { name: /arriving|Record payment/ }).length, 0);
    assert.equal(screen.queryAllByText('Not in the books yet').length, 0);
  });

  test('with every entry loaded nothing is asked, and an entry in both lists counts once', () => {
    openBooks('w');
    useLedgerStore.setState({ truncatedCollections: {} });
    globalThis.fetch = (async () => { throw new Error('asked'); }) as typeof fetch;
    const { result } = renderHook(() => useOlderEntries({ kind: 'loans' }));
    assert.deepEqual([result.current.state, result.current.entries.length], ['complete', 1]);
    const all = entriesOf('w');
    assert.equal(withOlderEntries(all.slice(5), all.slice(0, 7)).length, all.length);
  });
});

describe('older entries from the server', { skip: url ? false : 'LF_TEST_DATABASE_URL not set' }, () => {
  const h = balanceRouteHarness(url, 'older', ws => ({ accounts: accountsOf(ws), entries: entriesOf(ws) }));
  const realFetch = globalThis.fetch;
  before(() => h.start());
  after(() => h.stop());
  afterEach(() => { close(); globalThis.fetch = realFetch; });
  const ask = (q: Record<string, string>, uid?: string) => h.get<{ entries: Transaction[]; more: boolean }>('older-entries', { workspaceId: h.ws, through: `${P}-12-31`, ...q }, uid);
  const names = async (q: Record<string, string>) => { const r = await ask(q); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.entries.map(t => t.description); };
  /** the screens ask the real route */
  const connect = () => {
    openBooks(h.ws);
    useAuthStore.setState({ currentWorkspaceId: h.ws, workspaces: [{ ...useAuthStore.getState().workspaces[0], id: h.ws }] });
    markComponentCollectionsLoaded('transactions', 'accounts', 'loans', 'reconciliations');
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const [path, query] = String(input).split('?');
      if (!path.endsWith('/balances/older-entries')) return Response.json({}, { status: 404 });
      const r = await h.get<object>('older-entries', Object.fromEntries(new URLSearchParams(query)));
      return Response.json(r.body, { status: r.status });
    }) as typeof fetch;
  };

  test('each question gets its own entries, newest first, and no draft', async () => {
    assert.deepEqual(await names({ kind: 'loans' }), ['payment 1', 'borrowed']);
    assert.deepEqual(await names({ kind: 'uncleared', id: `${h.ws}_bank` }), ['open cheque']);
    assert.deepEqual(await names({ kind: 'invoice', id: 'inv-1' }), ['error undone', 'lamp back in error', 'lamp back', 'lamps sold']);
    assert.deepEqual(await names({ kind: 'intercompany' }), ['to the sister company']);
    assert.deepEqual(await names({ kind: 'order', id: 'so-1' }), ['chair undone', 'chair in error', 'chairs delivered']);
    assert.deepEqual(await names({ kind: 'consignment' }), ['vase undone', 'vase sold in error', 'vase sold']);
    assert.deepEqual(await names({ kind: 'uncleared', id: `${h.ws}_bank`, through: `${P}-12-27` }), []);
    assert.deepEqual(await names({ kind: 'uncleared', id: `${h.ws}_bank`, through: `${Y}-01-10` }), ['sale', 'open cheque']);
  });

  test('a stranger, an unknown question and a missing record are refused; a longer list says so', async () => {
    assert.equal((await ask({ kind: 'loans' }, 'stranger')).status, 403);
    for (const q of [{ kind: 'everything' }, { kind: 'uncleared' }, { kind: 'order' }, { kind: 'loans', id: 'x' }, { kind: 'loans', through: 'yesterday' }] as Array<Record<string, string>>) assert.equal((await ask(q)).status, 400, JSON.stringify(q));
    const { getDb } = await import('../server/db/firestore');
    const cut = await olderEntriesOf(getDb(), h.ws, `${P}-12-31`, { kind: 'loans' }, 1);
    assert.deepEqual([cut.entries.map(t => t.description), cut.more], [['payment 1'], true]);
  });

  test('the loan is in the books: its money and first payment are not offered again, the second is', async () => {
    connect();
    render(<LoansView />);
    await waitFor(() => assert.ok(screen.getByText('In the books')), { timeout: 8000 });
    assert.equal(screen.queryAllByRole('button', { name: /arriving/ }).length, 0);
    const row = screen.getByRole('button', { name: /Record payment/ }).closest('tr');
    assert.match(row?.textContent || '', new RegExp(`^2Jan 01, ${Y}`));
  });

  test('January is reconciled with the cheque of December that is still open', async () => {
    connect();
    let done: ReconciliationResult | undefined;
    const accounts = accountsOf(h.ws);
    render(<ReconciliationWizard isOpen onClose={() => {}} accounts={accounts} onComplete={r => { done = r; }} formatCurrency={n => String(n)} />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Main bank' } });
    fireEvent.change(screen.getByLabelText('Statement date'), { target: { value: `${Y}-01-31` } });
    fireEvent.change(screen.getByLabelText(/^Statement ending balance \(/), { target: { value: '55' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    fireEvent.click(await screen.findByRole('button', { name: /open cheque/ }, { timeout: 8000 }));
    fireEvent.click(screen.getByRole('button', { name: /sale/ }));
    assert.equal(screen.queryAllByRole('button', { name: /paid cheque|unposted cheque|borrowed/ }).length, 0);
    fireEvent.click(screen.getByRole('button', { name: 'Finish reconciliation' }));
    await waitFor(() => assert.deepEqual([...(done?.reconciledIds || [])].sort(), [`${h.ws}_open cheque`, `${h.ws}_sale`]));
  });

  test('two of the three lamps sold last year can still come back', async () => {
    connect();
    const { result } = renderHook(() => useOlderEntries({ kind: 'invoice', id: 'inv-1' }));
    const lines = () => returnableLines({ id: 'inv-1', items: [{ id: 'l1', itemId: 'lamp', description: 'Lamp', quantity: 3 }] } as never, result.current.entries).map(l => [l.sold, l.returned, l.returnable, l.unitCostCents]);
    assert.deepEqual(lines(), []);
    await waitFor(() => assert.equal(result.current.state, 'complete'), { timeout: 8000 });
    assert.deepEqual(lines(), [[3, 1, 2, 2000]]);
  });

  test('the order offers the three chairs that are left, and shows last year\'s delivery', async () => {
    connect();
    const order = { id: 'so-1', workspaceId: h.ws, number: 'SO-1', status: 'accepted', currency: 'USD', date: `${P}-12-01`, lines: [{ id: 'c', itemId: 'chair', description: 'Chair', quantity: 5 }] };
    render(<OrderDeliveryDialog order={order as never} canWrite onClose={() => {}} />);
    const now = screen.getByRole('textbox', { name: /Chair/ }) as HTMLInputElement;
    await waitFor(() => assert.equal(now.value, '3'), { timeout: 8000 });
    assert.ok(screen.getAllByText(new RegExp(`${P}-12-05|Dec`)).length > 0);
    fireEvent.change(now, { target: { value: '1' } });
    assert.equal(now.value, '1', 'a typed number stays');
  });

  test('the supplier is owed for the one vase of last year', async () => {
    connect();
    const { result } = renderHook(() => useOlderEntries({ kind: 'consignment' }));
    await waitFor(() => assert.equal(result.current.state, 'complete'), { timeout: 8000 });
    assert.deepEqual(unsettledConsignmentSales({ transactions: result.current.entries, bills: [], locationId: 'shelf' }).map(s => [s.txId, s.accruedBaseCents]), [[`${h.ws}_vase sold`, 3000]]);
  });
});
