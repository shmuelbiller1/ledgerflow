/**
 * F-9 / P2-63: a form with unsaved changes is not lost silently.
 *
 * Two halves, both tested here:
 *  - `useUnsavedChangesGuard` registers `beforeunload` only while the form is dirty, so refresh,
 *    the back gesture and closing the tab ask first; saving or cleaning the form removes it.
 *  - the journal-entry dialog (the third primary bookkeeping form, after invoice and bill) asks
 *    before discarding a typed entry on its own Close, backdrop and Discard controls.
 */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React, { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useUnsavedChangesGuard } from '../hooks/useUnsavedChangesGuard';
import JournalEntryModal from '../components/ledger/JournalEntryModal';
import OrderInvoiceDialog from '../components/sales/OrderInvoiceDialog';
import ReceivePaymentModal from '../components/sales/ReceivePaymentModal';
import EstimatesView from '../components/sales/EstimatesView';
import ExpenseClaims from '../components/purchases/ExpenseClaims';
import PurchaseOrdersView from '../components/purchases/PurchaseOrdersView';
import TransactionEditModal from '../components/transactions/TransactionEditModal';
import { orderProgress } from '../lib/salesOrders';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { stubFetch } from './helpers/dom';
import { makeChartAccount, makeCustomer, makeTransaction, makeVendor } from './fixtures';
import type { Estimate } from '../types';

const bank = makeChartAccount({ id: 'bank', code: '1000', name: 'Checking', type: 'asset', category: 'Cash' });
const fees = makeChartAccount({ id: 'fees', code: '6100', name: 'Bank fees', type: 'expense', category: 'Expenses' });

function GuardedForm() {
  const [text, setText] = useState('');
  useUnsavedChangesGuard(text !== '', 'unsaved memo');
  return (
    <div>
      <input aria-label="Memo" value={text} onChange={e => setText(e.target.value)} />
      <button type="button" onClick={() => setText('')}>Save</button>
    </div>
  );
}

/** Dispatch a real beforeunload and report whether the page was stopped from leaving. */
function leaveAttempt(): boolean {
  const event = new window.Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

const realConfirm = window.confirm;
const realFetch = globalThis.fetch;
beforeEach(() => {
  stubFetch(200, []);
});
afterEach(async () => {
  cleanup();
  window.confirm = realConfirm;
  globalThis.fetch = realFetch;
  getSupabase().realtime.disconnect();
  await getSupabase().auth.dispose();
});

describe('useUnsavedChangesGuard', () => {
  test('a clean form lets the page go, a dirty one asks, and saving removes the guard', () => {
    render(<GuardedForm />);
    assert.equal(leaveAttempt(), false, 'nothing typed: refresh and close are not intercepted');

    fireEvent.change(screen.getByLabelText('Memo'), { target: { value: 'half written' } });
    assert.equal(leaveAttempt(), true, 'typed: the browser shows its leave-site prompt');

    fireEvent.click(screen.getByText('Save'));
    assert.equal(leaveAttempt(), false, 'after the form is clean nothing is intercepted');
  });

  test('a dialog kept mounted while closed does not arm the guard (Gitar #1033)', () => {
    function ClosedDialog({ open }: { open: boolean }) {
      const [text, setText] = useState('typed but closed');
      useUnsavedChangesGuard(text !== '', 'unsaved', open);
      return open ? <input aria-label="Memo" value={text} onChange={e => setText(e.target.value)} /> : null;
    }
    render(<ClosedDialog open={false} />);
    assert.equal(leaveAttempt(), false, 'closed: nothing to protect');

    const view = render(<ClosedDialog open />);
    assert.equal(leaveAttempt(), true, 'open and typed: it asks');
    view.unmount();
  });

  test('an unmounted form leaves no listener behind', () => {
    const view = render(<GuardedForm />);
    fireEvent.change(screen.getByLabelText('Memo'), { target: { value: 'typed' } });
    view.unmount();
    assert.equal(leaveAttempt(), false, 'the listener is removed with the component');
  });
});

describe('journal entry unsaved changes (I-07 parity)', () => {
  beforeEach(() => {
    setComponentWorkspace('owner');
    useLedgerStore.setState({ accounts: [bank, fees], baseCurrency: 'AUD', transactions: [], lockDate: null });
    globalThis.fetch = (async () => new Response('{}', { status: 200 })) as typeof fetch;
  });

  test('closing a typed entry asks first; answering no keeps it, yes closes', () => {
    let closed = 0;
    const asked: string[] = [];
    let answer = false;
    window.confirm = (message?: string) => { asked.push(String(message)); return answer; };

    render(<JournalEntryModal isOpen onClose={() => { closed++; }} user={{ uid: 'test-user' } as never}
      accounts={[bank, fees]} workspaceId="component-workspace" />);

    // untouched: closes without asking, as the invoice and bill dialogs do
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    assert.equal(closed, 1, 'an empty entry closes at once');
    assert.deepEqual(asked, []);

    // typed: closing asks first
    fireEvent.change(screen.getByLabelText('Account for line 1'), { target: { value: 'fees' } });
    fireEvent.change(screen.getByLabelText('Debit amount for line 1'), { target: { value: '100' } });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    assert.equal(closed, 1, 'kept open when the answer is no');
    assert.match(asked[0], /Discard your changes to this journal entry/);
    assert.ok(screen.getByLabelText('Debit amount for line 1'), 'the typed entry is still there');

    answer = true;
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    assert.equal(closed, 2, 'closing after the person agrees');
  });
});

describe('remaining document forms unsaved changes (F-9 parity)', () => {
  beforeEach(() => {
    setComponentWorkspace('owner');
    useLedgerStore.setState({
      accounts: [bank, fees],
      baseCurrency: 'USD',
      customers: [makeCustomer({ id: 'cust-1', name: 'Acme Co' })],
      vendors: [makeVendor({ id: 'vend-1', name: 'Supply Co' })],
      estimates: [],
      invoices: [],
      bills: [],
      payments: [],
      transactions: [],
      lockDate: null,
    });
    globalThis.fetch = (async () => new Response('{}', { status: 200 })) as typeof fetch;
  });

  test('OrderInvoiceDialog arms beforeunload and confirms before discarding chosen part', () => {
    let closed = 0;
    let answer = false;
    const asked: string[] = [];
    window.confirm = (msg?: string) => { asked.push(String(msg)); return answer; };
    const est = {
      id: 'est-1',
      uid: 'test-user',
      workspaceId: 'component-workspace',
      number: 'EST-001',
      customerId: 'cust-1',
      customerName: 'Acme Co',
      date: '2026-02-01',
      expiryDate: '2026-03-01',
      amountCents: 50_000,
      status: 'accepted',
      createdAt: '2026-02-01T00:00:00.000Z',
    } as unknown as Estimate;

    render(
      <OrderInvoiceDialog
        estimate={est}
        progress={orderProgress(est, [])}
        currency="USD"
        onCreate={async () => {}}
        onClose={() => { closed++; }}
      />,
    );

    assert.equal(leaveAttempt(), false);
    fireEvent.click(screen.getByLabelText('A percentage of the order'));
    assert.equal(leaveAttempt(), true, 'beforeunload armed when dirty');

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    assert.equal(closed, 0);
    assert.match(asked[0], /Discard your changes to this order invoice/);

    answer = true;
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    assert.equal(closed, 1);
  });

  test('ExpenseClaims NewClaimDialog arms beforeunload and confirms before discarding typed claim', () => {
    let answer = false;
    const asked: string[] = [];
    window.confirm = (msg?: string) => { asked.push(String(msg)); return answer; };

    render(
      <ExpenseClaims
        bills={[]}
        vendors={[]}
        accounts={[fees]}
        userRole="owner"
        uid="test-user"
        currency="USD"
        onSubmit={async () => {}}
        onDecide={async () => {}}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'New expense claim' }));
    assert.equal(leaveAttempt(), false);

    fireEvent.change(screen.getByPlaceholderText('Name'), { target: { value: 'Dana' } });
    assert.equal(leaveAttempt(), true);

    fireEvent.click(screen.getByRole('button', { name: 'Close expense claim' }));
    assert.match(asked[0], /Discard your changes to this expense claim/);
    assert.ok(screen.getByPlaceholderText('Name'), 'dialog stays open when confirm is declined');

    answer = true;
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    assert.equal(screen.queryByPlaceholderText('Name'), null);
  });

  test('EstimatesView new-estimate form arms beforeunload and confirms on Cancel when dirty', () => {
    let answer = false;
    const asked: string[] = [];
    window.confirm = (msg?: string) => { asked.push(String(msg)); return answer; };

    render(<EstimatesView />);
    fireEvent.click(screen.getByRole('button', { name: /New Estimate/i }));
    assert.equal(leaveAttempt(), false);

    fireEvent.change(screen.getByPlaceholderText(/Website Design/i), { target: { value: 'Q4 Audit Scope' } });
    assert.equal(leaveAttempt(), true);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    assert.match(asked[0], /Discard your changes to this estimate/);
    assert.ok(screen.getByPlaceholderText(/Website Design/i));

    answer = true;
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    assert.equal(screen.queryByPlaceholderText(/Website Design/i), null);
    assert.equal(leaveAttempt(), false);
  });

  test('PurchaseOrdersView new-order dialog arms beforeunload and confirms before discarding', () => {
    let answer = false;
    const asked: string[] = [];
    window.confirm = (msg?: string) => { asked.push(String(msg)); return answer; };

    render(<PurchaseOrdersView />);
    fireEvent.click(screen.getAllByRole('button', { name: /New purchase order/i })[0]);
    assert.equal(leaveAttempt(), false);

    fireEvent.change(screen.getByLabelText('Item 1 description'), { target: { value: 'Office chairs' } });
    assert.equal(leaveAttempt(), true);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    assert.match(asked[0], /Discard your changes to this purchase order/);
    assert.ok(screen.getByLabelText('Item 1 description'));

    answer = true;
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    assert.equal(screen.queryByLabelText('Item 1 description'), null);
    assert.equal(leaveAttempt(), false);
  });

  test('ReceivePaymentModal starts clean on open, arms beforeunload on edit, and confirms before discarding', () => {
    let closed = 0;
    let answer = false;
    const asked: string[] = [];
    window.confirm = (msg?: string) => { asked.push(String(msg)); return answer; };

    render(<ReceivePaymentModal isOpen onClose={() => { closed++; }} />);
    assert.equal(leaveAttempt(), false);

    fireEvent.change(screen.getByPlaceholderText('e.g. CHK-90412'), { target: { value: 'WIRE-771' } });
    assert.equal(leaveAttempt(), true);

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    assert.equal(closed, 0);
    assert.match(asked[0], /Discard your changes to this payment/);

    answer = true;
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    assert.equal(closed, 1);
  });

  test('TransactionEditModal arms beforeunload on description edit and confirms before discarding', () => {
    let closed = 0;
    let answer = false;
    const asked: string[] = [];
    window.confirm = (msg?: string) => { asked.push(String(msg)); return answer; };

    const tx = makeTransaction({
      id: 'tx-1',
      description: 'Monthly hosting',
      date: '2026-02-01',
      lines: [
        { accountId: 'fees', accountName: 'Bank fees', amountCents: 5_000 },
        { accountId: 'bank', accountName: 'Checking', amountCents: -5_000 },
      ],
    });

    render(<TransactionEditModal isOpen transaction={tx} accounts={[bank, fees]} onClose={() => { closed++; }} onUpdate={async () => {}} />);
    assert.equal(leaveAttempt(), false);

    fireEvent.change(screen.getByDisplayValue('Monthly hosting'), { target: { value: 'Updated monthly hosting' } });
    assert.equal(leaveAttempt(), true);

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    assert.equal(closed, 0);
    assert.match(asked[0], /Discard your changes to this transaction/);

    answer = true;
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    assert.equal(closed, 1);
  });
});
