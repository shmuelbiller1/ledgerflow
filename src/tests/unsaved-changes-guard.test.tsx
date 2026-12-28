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
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useUnsavedChangesGuard } from '../hooks/useUnsavedChangesGuard';
import JournalEntryModal from '../components/ledger/JournalEntryModal';
import OrderInvoiceDialog from '../components/sales/OrderInvoiceDialog';
import ReceivePaymentModal from '../components/sales/ReceivePaymentModal';
import EstimatesView from '../components/sales/EstimatesView';
import ExpenseClaims from '../components/purchases/ExpenseClaims';
import PurchaseOrdersView from '../components/purchases/PurchaseOrdersView';
import TransactionEditModal from '../components/transactions/TransactionEditModal';
import { TransferModal } from '../components/banking/TransferModal';
import CashMovementDialog from '../components/banking/CashMovementDialog';
import MakeDepositDialog from '../components/banking/MakeDepositDialog';
import OpeningDocumentsDialog from '../components/common/OpeningDocumentsDialog';
import { orderProgress } from '../lib/salesOrders';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { getSupabase } from '../lib/db/client';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { stubFetch } from './helpers/dom';
import { makeBill, makeChartAccount, makeCustomer, makeInvoice, makeTransaction, makeVendor } from './fixtures';
import { addCalendarDays } from '../lib/documentDefaults';
import { getLocalDateISO } from '../lib/utils';
import type { Estimate } from '../types';

const bank = makeChartAccount({ id: 'bank', code: '1000', name: 'Checking', type: 'asset', category: 'Cash' });
const savings = makeChartAccount({ id: 'savings', code: '1010', name: 'Savings', type: 'asset', category: 'Bank' });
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

  test('in-app tab navigation via useUIStore.setActiveTab asks before leaving a dirty form', () => {
    let answer = false;
    const asked: string[] = [];
    window.confirm = (msg?: string) => { asked.push(String(msg)); return answer; };
    useUIStore.setState({ activeTab: 'sales' });

    render(<GuardedForm />);
    useUIStore.getState().setActiveTab('purchases');
    assert.equal(useUIStore.getState().activeTab, 'purchases', 'clean form allows navigation without prompt');
    assert.equal(asked.length, 0);

    fireEvent.change(screen.getByLabelText('Memo'), { target: { value: 'draft' } });
    useUIStore.getState().setActiveTab('reports');
    assert.equal(useUIStore.getState().activeTab, 'purchases', 'declining confirm blocks tab switch');
    assert.equal(asked.length, 1);

    answer = true;
    useUIStore.getState().setActiveTab('reports');
    assert.equal(useUIStore.getState().activeTab, 'reports', 'confirming allows tab switch');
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
    markComponentCollectionsLoaded('bills', 'customers', 'estimates', 'inventory', 'invoices', 'vendors');
    useLedgerStore.setState({
      accounts: [bank, savings, fees],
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
    globalThis.fetch = (async () => new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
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

    // Paid-on date and line kind edits also arm the guard
    fireEvent.click(screen.getByRole('button', { name: 'New expense claim' }));
    assert.equal(leaveAttempt(), false);
    fireEvent.change(screen.getByLabelText('Paid on'), { target: { value: '2026-01-15' } });
    assert.equal(leaveAttempt(), true, 'changing Paid on date marks claim dirty');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  });

  test('EstimatesView new-estimate form arms beforeunload, guards expiryDate, and resets expiryDate on Cancel', () => {
    let answer = false;
    const asked: string[] = [];
    window.confirm = (msg?: string) => { asked.push(String(msg)); return answer; };

    render(<EstimatesView />);
    fireEvent.click(screen.getByRole('button', { name: /New Estimate/i }));
    assert.equal(leaveAttempt(), false);

    fireEvent.change(screen.getByLabelText('Expiration Date'), { target: { value: '2026-05-31' } });
    assert.equal(leaveAttempt(), true, 'changing Expiration Date marks estimate dirty');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    assert.match(asked[0], /Discard your changes to this estimate/);
    assert.equal((screen.getByLabelText('Expiration Date') as HTMLInputElement).value, '2026-05-31');

    answer = true;
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    assert.equal(screen.queryByLabelText('Expiration Date'), null);
    assert.equal(leaveAttempt(), false);

    // Reopening starts with Expiration Date reset to the usual month from today
    fireEvent.click(screen.getByRole('button', { name: /New Estimate/i }));
    assert.equal((screen.getByLabelText('Expiration Date') as HTMLInputElement).value, addCalendarDays(getLocalDateISO(), 30));
    assert.equal(leaveAttempt(), false);
  });

  test('PurchaseOrdersView new-order dialog guards qty and expected delivery and resets both on discard', () => {
    let answer = false;
    const asked: string[] = [];
    window.confirm = (msg?: string) => { asked.push(String(msg)); return answer; };

    render(<PurchaseOrdersView />);
    fireEvent.click(screen.getAllByRole('button', { name: /New purchase order/i })[0]);
    assert.equal(leaveAttempt(), false);
    const defaultDate = (screen.getByLabelText('Expected delivery') as HTMLInputElement).value;

    fireEvent.change(screen.getByLabelText('Expected delivery'), { target: { value: '2026-06-30' } });
    fireEvent.change(screen.getByLabelText('Item 1 quantity'), { target: { value: '4' } });
    assert.equal(leaveAttempt(), true, 'qty and expected delivery changes mark PO dirty');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    assert.match(asked[0], /Discard your changes to this purchase order/);
    assert.ok(screen.getByLabelText('Item 1 description'));

    answer = true;
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    assert.equal(screen.queryByLabelText('Item 1 description'), null);
    assert.equal(leaveAttempt(), false);

    fireEvent.click(screen.getAllByRole('button', { name: /New purchase order/i })[0]);
    assert.equal((screen.getByLabelText('Expected delivery') as HTMLInputElement).value, defaultDate);
    assert.equal((screen.getByLabelText('Item 1 quantity') as HTMLInputElement).value, '1');
    assert.equal(leaveAttempt(), false);
  });

  test('ReceivePaymentModal guards date, account, method, FX rate, auto-allocate, and withholding, and resets on reopen', () => {
    let closed = 0;
    let answer = false;
    const asked: string[] = [];
    window.confirm = (msg?: string) => { asked.push(String(msg)); return answer; };

    useLedgerStore.setState({
      invoices: [
        makeInvoice({ workspaceId: 'component-workspace', id: 'inv-fx', number: 'INV-FX', customerId: 'cust-1', date: '2026-02-01', amountCents: 10_000, amountPaidCents: 0, status: 'sent', currency: 'EUR', exchangeRate: 1.1 }),
      ],
      bills: [
        makeBill({ workspaceId: 'component-workspace', id: 'bill-wh', number: 'BILL-WH', vendorId: 'vend-1', date: '2026-02-01', amountCents: 20_000, amountPaidCents: 0, status: 'unpaid' }),
      ],
      vendors: [
        makeVendor({
          id: 'vend-1',
          name: 'Supply Co',
          metadata: { withholdingCertificate: { number: 'WH-100', ratePercent: 5, expires: '2026-12-31' } },
        }),
      ],
    });

    const view = render(<ReceivePaymentModal isOpen onClose={() => { closed++; }} />);
    assert.equal(leaveAttempt(), false);

    // Date, deposit account, and payment method all mark dirty
    fireEvent.change(screen.getByLabelText(/Payment Date/i), { target: { value: '2026-02-15' } });
    assert.equal(leaveAttempt(), true, 'changing payment date marks dirty');
    fireEvent.change(screen.getByLabelText(/Deposit to Account/i), { target: { value: 'savings' } });
    fireEvent.change(screen.getByLabelText(/Payment Method/i), { target: { value: 'check' } });
    fireEvent.change(screen.getByPlaceholderText('e.g. CHK-90412'), { target: { value: 'WIRE-771' } });

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    assert.equal(closed, 0);
    assert.match(asked[0], /Discard your changes to this payment/);

    answer = true;
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    assert.equal(closed, 1);

    // Reopening starts clean and resets draft fields
    view.rerender(<ReceivePaymentModal isOpen={false} onClose={() => { closed++; }} />);
    view.rerender(<ReceivePaymentModal isOpen onClose={() => { closed++; }} />);
    assert.equal(leaveAttempt(), false, 'reopened modal starts clean');
    assert.equal((screen.getByPlaceholderText('e.g. CHK-90412') as HTMLInputElement).value, '');
    assert.equal((screen.getByLabelText(/Payment Method/i) as HTMLSelectElement).value, 'bank_transfer');

    // Foreign invoice prefill stays clean until user types FX rate or clicks Apply to oldest first
    view.rerender(<ReceivePaymentModal isOpen defaultContactId="cust-1" defaultDocumentId="inv-fx" onClose={() => { closed++; }} />);
    assert.equal(leaveAttempt(), false, 'defaultDocumentId prefill does not falsely mark dirty');
    fireEvent.change(screen.getByLabelText(/for 1 EUR on the payment day/i), { target: { value: '1.12' } });
    assert.equal(leaveAttempt(), true, 'typing FX rate marks dirty');

    // Vendor withholding: certificate suggestion stays clean until user types rate
    view.rerender(<ReceivePaymentModal isOpen defaultDirection="made" defaultContactId="vend-1" defaultDocumentId="bill-wh" onClose={() => { closed++; }} />);
    assert.equal(leaveAttempt(), false, 'certificate withholding suggestion alone does not mark dirty');
    fireEvent.click(screen.getByRole('button', { name: /Apply to oldest first/i }));
    assert.equal(leaveAttempt(), true, 'Apply to oldest first marks dirty');
    view.rerender(<ReceivePaymentModal isOpen={false} onClose={() => { closed++; }} />);
    view.rerender(<ReceivePaymentModal isOpen defaultDirection="made" defaultContactId="vend-1" defaultDocumentId="bill-wh" onClose={() => { closed++; }} />);
    assert.equal(leaveAttempt(), false);
    fireEvent.change(screen.getByLabelText(/Tax withheld at source/i), { target: { value: '10' } });
    assert.equal(leaveAttempt(), true, 'typing withholding rate marks dirty');
  });

  test('TransactionEditModal guards description, reversal parameters, and same-length attachment replacements', () => {
    let closed = 0;
    let answer = false;
    const asked: string[] = [];
    window.confirm = (msg?: string) => { asked.push(String(msg)); return answer; };

    const tx = makeTransaction({
      id: 'tx-1',
      description: 'Monthly hosting',
      date: '2026-02-01',
      fileUrls: ['data:image/png;base64,AAAA'],
      lines: [
        { accountId: 'fees', accountName: 'Bank fees', amountCents: 5_000 },
        { accountId: 'bank', accountName: 'Checking', amountCents: -5_000 },
      ],
    });

    const view = render(
      <TransactionEditModal
        isOpen
        transaction={tx}
        accounts={[bank, fees]}
        isReverseAndCorrectMode
        onReverseAndCorrect={async () => {}}
        onClose={() => { closed++; }}
        onUpdate={async () => {}}
      />,
    );
    assert.equal(leaveAttempt(), false, 'reverse mode opens clean');

    fireEvent.change(screen.getByLabelText(/Reason for Correction/i), { target: { value: 'Reclassified to R&D' } });
    assert.equal(leaveAttempt(), true, 'editing correction reason marks transaction dirty');

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    assert.equal(closed, 0);
    assert.match(asked[0], /Discard your changes to this transaction/);

    answer = true;
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    assert.equal(closed, 1);

    // Replacing a single attachment with a different one (same length 1 -> 1) still marks dirty
    view.rerender(<TransactionEditModal isOpen={false} transaction={tx} accounts={[bank, fees]} onClose={() => { closed++; }} onUpdate={async () => {}} />);
    view.rerender(<TransactionEditModal isOpen transaction={tx} accounts={[bank, fees]} onClose={() => { closed++; }} onUpdate={async () => {}} />);
    assert.equal(leaveAttempt(), false);
    fireEvent.click(screen.getByRole('button', { name: 'Remove attached document' }));
    assert.equal(leaveAttempt(), true);

    // CUR-3 exchange-difference approval controls alone do not block Escape cancellation when transaction fields are untouched
    const fxAccount = makeChartAccount({ id: 'fx', name: 'Realized exchange differences', type: 'income', code: '4900' });
    const mixedFxTx = makeTransaction({
      id: 'tx-mixed-fx',
      description: 'Mixed-rate settlement',
      date: '2026-11-01',
      currency: 'EUR',
      originalCurrency: 'EUR',
      exchangeRate: 1.08,
      lines: [
        { accountId: 'bank', accountName: 'Checking', amountCents: 10_000, exchangeRate: 1.08 },
        { accountId: 'fees', accountName: 'Bank fees', amountCents: -10_000, exchangeRate: 1.1 },
      ],
    });
    answer = false;
    view.rerender(<TransactionEditModal key="mixed" isOpen transaction={mixedFxTx} accounts={[bank, fees, fxAccount]} onClose={() => { closed++; }} onUpdate={async () => {}} />);
    fireEvent.change(screen.getByLabelText('Exchange gain/loss account'), { target: { value: 'fx' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Include the reviewed exchange-difference line' }));
    assert.equal(leaveAttempt(), false, 'CUR-3 review approval alone leaves transaction clean');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    assert.equal(closed, 2, 'Escape cancels exchange-difference review without confirm');
  });

  test('TransferModal asks before discarding an unsaved transfer on Escape, Cancel, and tab switch', () => {
    setComponentWorkspace('owner');
    useLedgerStore.setState({ accounts: [bank, savings], transactions: [] } as never);
    let closed = 0;
    const asked: string[] = [];
    let answer = false;
    window.confirm = (msg?: string) => { asked.push(String(msg)); return answer; };

    const view = render(<TransferModal isOpen onClose={() => { closed++; }} />);
    assert.equal(leaveAttempt(), false, 'clean transfer modal does not block unload');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    assert.equal(closed, 1, 'clean Cancel closes immediately');

    view.rerender(<TransferModal isOpen onClose={() => { closed++; }} />);
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '250' } });
    assert.equal(leaveAttempt(), true, 'typed transfer amount registers beforeunload guard');

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    assert.equal(closed, 1, 'Escape cancelled keeps transfer open');
    assert.match(asked[0], /Discard your changes to this transfer/);

    useUIStore.setState({ activeTab: 'banking' });
    useUIStore.getState().setActiveTab('dashboard');
    assert.equal(useUIStore.getState().activeTab, 'banking', 'declining leave prompt blocks tab switch');

    // Switching to Transfer Suggestions inside the modal keeps the typed transfer guarded
    fireEvent.click(screen.getByRole('button', { name: /Transfer Suggestions/ }));
    assert.equal(leaveAttempt(), true, 'transfer draft stays dirty on Transfer Suggestions tab');

    answer = true;
    fireEvent.click(screen.getByRole('button', { name: 'Close transfer dialog' }));
    assert.equal(closed, 2, 'accepting prompt closes transfer modal');
  });

  test('CashMovementDialog asks before discarding typed cash movement, reuses operationId on retry, and locks posted state', async () => {
    setComponentWorkspace('owner');
    markComponentCollectionsLoaded('transactions', 'accounts', 'customers', 'vendors');
    useLedgerStore.setState({ accounts: [bank, fees], transactions: [], customers: [], vendors: [] } as never);
    let closed = 0;
    const asked: string[] = [];
    window.confirm = (msg?: string) => { asked.push(String(msg)); return false; };

    render(<CashMovementDialog isOpen direction="out" onClose={() => { closed++; }} />);
    assert.equal(leaveAttempt(), false, 'clean cash movement modal does not block unload');

    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '120' } });
    fireEvent.change(screen.getByLabelText('Money comes out of'), { target: { value: 'bank' } });
    fireEvent.change(screen.getByLabelText('What was it for?'), { target: { value: 'fees' } });
    assert.equal(leaveAttempt(), true);

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    assert.equal(closed, 0);
    assert.match(asked[0], /Discard your changes to this cash movement/);

    // Failed server save preserves form input AND reuses the same idempotency key on retry
    const idempotencyKeys: string[] = [];
    const origFetch = globalThis.fetch;
    let shouldFail = true;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/api/v1/transactions')) {
        const hdrs = new Headers(init?.headers);
        idempotencyKeys.push(hdrs.get('x-operation-id') || '');
        if (shouldFail) {
          return new Response(JSON.stringify({ status: 'error', message: 'Database unavailable' }), {
            status: 500, headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ status: 'ok', transactions: [] }), {
          status: 200, headers: { 'Content-Type': 'application/json' },
        });
      }
      return origFetch(input, init);
    }) as typeof fetch;

    try {
      fireEvent.click(screen.getByRole('button', { name: 'Record money out' }));
      await waitFor(() => assert.equal((screen.getByRole('button', { name: 'Record money out' }) as HTMLButtonElement).disabled, false, 'failed save releases the button for retry'));
      assert.equal((screen.getByLabelText('Amount') as HTMLInputElement).value, '120', 'failed save keeps typed amount');
      assert.equal(leaveAttempt(), true, 'form stays dirty after failed save');

      shouldFail = false;
      fireEvent.click(screen.getByRole('button', { name: 'Record money out' }));
      await waitFor(() => assert.equal((screen.getByLabelText('Amount') as HTMLInputElement).disabled, true, 'inputs disabled during posted confirmation'));
      assert.equal(idempotencyKeys.length, 2);
      assert.ok(idempotencyKeys[0].length > 0);
      assert.equal(idempotencyKeys[1], idempotencyKeys[0], 'retrying retained draft reuses exact Idempotency-Key');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test('MakeDepositDialog asks before discarding selected undeposited payments', () => {
    setComponentWorkspace('owner');
    const undep = makeChartAccount({ id: 'undep', code: '1090', name: 'Undeposited Funds', type: 'asset', category: 'Current Assets' });
    markComponentCollectionsLoaded('payments', 'accounts');
    useLedgerStore.setState({
      accounts: [bank, undep],
      payments: [{ id: 'pay-1', number: 'PAY-1', contactName: 'Acme', date: '2026-11-02', amountCents: 5000, depositAccountId: 'undep', direction: 'received', status: 'completed' }],
    } as never);
    let closed = 0;
    const asked: string[] = [];
    let answer = false;
    window.confirm = (msg?: string) => { asked.push(String(msg)); return answer; };

    const { unmount } = render(<MakeDepositDialog onClose={() => { closed++; }} />);
    assert.equal(leaveAttempt(), false);

    fireEvent.click(screen.getByRole('checkbox'));
    assert.equal(leaveAttempt(), true, 'selecting a waiting payment marks deposit dirty');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    assert.equal(closed, 0);
    assert.match(asked[0], /Discard your changes to this deposit/);

    answer = true;
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    assert.equal(closed, 1);
    unmount();
  });

  test('OpeningDocumentsDialog asks before discarding pasted opening documents', () => {
    setComponentWorkspace('owner');
    let closed = 0;
    const asked: string[] = [];
    let answer = false;
    window.confirm = (msg?: string) => { asked.push(String(msg)); return answer; };

    const { unmount } = render(<OpeningDocumentsDialog side="customer" onClose={() => { closed++; }} />);
    assert.equal(leaveAttempt(), false);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    assert.equal(closed, 1, 'clean OpeningDocumentsDialog closes without confirm');
    unmount();

    render(<OpeningDocumentsDialog side="vendor" onClose={() => { closed++; }} />);
    fireEvent.change(screen.getByLabelText('Paste the bills'), {
      target: { value: 'Paper Co\tB-77\t2026-08-20\t2026-09-19\t310.00' },
    });
    assert.equal(leaveAttempt(), true);

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    assert.equal(closed, 1, 'declining discard keeps pasted rows intact');
    assert.match(asked[0], /Discard your changes to this opening bills/);

    answer = true;
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    assert.equal(closed, 2);
  });
});
