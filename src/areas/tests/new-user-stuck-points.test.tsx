/**
 * P4.3 (#1333): the places where someone using the books for the first time could not go on, each checked on the screen it
 * happened on: a first estimate or bill with nobody to pick, a draft that could not be sent, bank lines nobody mentioned.
 */
import { stubFetchWithBodies } from './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { makeBill, makeChartAccount, makeInvoice, makeVendor } from './fixtures';
import { getSupabase } from '../lib/db/client';
import { addCalendarDays } from '../lib/documentDefaults';
import { entrySource } from '../lib/entrySource';
import { getLocalDateISO } from '../lib/utils';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import EstimatesView from '../components/sales/EstimatesView';
import InvoiceRecordPage from '../components/sales/InvoiceRecordPage';
import BillModal from '../components/purchases/BillModal';
import BillRecordPage from '../components/purchases/BillRecordPage';
import InboxView from '../components/ledger/InboxView';
import Banking from '../components/banking/Banking';

const noop = () => {};
const realFetch = globalThis.fetch;
let calls: ReturnType<typeof stubFetchWithBodies> = [];
beforeEach(() => {
  calls = stubFetchWithBodies(200, { banks: [] });
  setComponentWorkspace();
  markComponentCollectionsLoaded('accounts', 'bankLines', 'transactions', 'bills', 'customers', 'estimates', 'invoices', 'payments', 'vendors');
  useLedgerStore.setState({ accounts: [], bankLines: [], transactions: [], bills: [], customers: [], estimates: [], invoices: [], payments: [], vendors: [], auditLogs: [] });
  useUIStore.setState({ language: 'en', activeTab: 'dashboard', isSidebarOpen: true });
});
afterEach(async () => { cleanup(); globalThis.fetch = realFetch; await getSupabase().auth.dispose(); });

const typeName = (label: string, name: string) => act(async () => {
  fireEvent.change(screen.getByLabelText(label), { target: { value: name } });
  fireEvent.keyDown(screen.getByLabelText(label), { key: 'Enter' });
});
/** The party the form asked the server to save; the books then hold it, as the live feed brings it. */
async function saved(collection: 'customers' | 'vendors', name: string): Promise<string> {
  const holds = () => calls.map(c => JSON.stringify(c.body ?? '')).find(body => body.includes(name));
  await waitFor(() => assert.ok(holds(), `${name} is sent to be saved`));
  const id = /"(?:id|p_id)":"([^"]+)"/.exec(holds()!)?.[1];
  assert.ok(id);
  act(() => useLedgerStore.setState(s => ({ [collection]: [...s[collection], { id, name, status: 'active', workspaceId: 'component-workspace' }] }) as never));
  return id;
}
const chosen = (label: string) => (screen.getByLabelText(label) as HTMLSelectElement).value;

test('a first estimate: the customer is added by name in the form, and stays open for a month unless changed', async () => {
  render(<EstimatesView />);
  fireEvent.click(screen.getByRole('button', { name: 'New Estimate' }));
  assert.equal((screen.getByLabelText('Expiration Date') as HTMLInputElement).value, addCalendarDays(getLocalDateISO(), 30));
  await typeName('New customer name', 'Harbour Cycles');
  const id = await saved('customers', 'Harbour Cycles');
  await waitFor(() => assert.equal(chosen('Customer *'), id));
});

function BillForm() {
  const vendors = useLedgerStore(s => s.vendors);
  return <BillModal isOpen onClose={noop} onSave={noop} vendors={vendors} accounts={[makeChartAccount({ id: 'exp', type: 'expense' })]} />;
}

test('a first bill: the vendor is added by name in the form, and a name already in the books picks that vendor', async () => {
  useLedgerStore.setState({ vendors: [makeVendor({ id: 'v1', name: 'Paper Co', workspaceId: 'component-workspace' })] });
  render(<BillForm />);
  await typeName('New vendor name', 'paper co');
  assert.equal(chosen('Vendor'), 'v1');
  assert.equal(calls.some(c => /paper co/i.test(JSON.stringify(c.body ?? ''))), false, 'no second vendor of the same name');
  await typeName('New vendor name', 'Spoke Supply');
  const id = await saved('vendors', 'Spoke Supply');
  await waitFor(() => assert.equal(chosen('Vendor'), id));
});

test('a draft invoice: its next step opens the editor, not an email window that refuses drafts', () => {
  const asked: string[] = [];
  useLedgerStore.setState({ invoices: [makeInvoice({ id: 'i1', status: 'draft', workspaceId: 'component-workspace' })] });
  render(<InvoiceRecordPage invoiceId="i1" onBack={noop} onEdit={() => asked.push('edit')} onReceivePayment={noop}
    onSendEmail={() => asked.push('email')} onPreviewPdf={noop} onDownloadPdf={noop} onVoid={noop} onOpenCustomer={noop} />);
  fireEvent.click(screen.getByRole('button', { name: 'Check and send' }));
  assert.deepEqual(asked, ['edit']);
});

test('a bill nobody approved yet does not claim to be over a limit that was never set', () => {
  useLedgerStore.setState({ bills: [makeBill({ id: 'b1', status: 'pending', amountCents: 24000, workspaceId: 'component-workspace' })] });
  render(<BillRecordPage billId="b1" onBack={noop} onEdit={noop} onPay={noop} onPreviewPdf={noop} onVoid={noop} onOpenVendor={noop} onApproveClaim={noop} />);
  const notice = screen.getByTestId('bill-approval-notice').textContent || '';
  assert.match(notice, /Not approved yet/);
  assert.doesNotMatch(notice, /over the limit/);
});

for (const [name, Screen] of [['To review', InboxView], ['Bank connections', Banking]] as const) {
  test(`${name}: bank lines that wait are named and lead to matching`, () => {
    useLedgerStore.setState({ bankLines: ['a', 'b'].map(id => ({ id, status: 'pending' })) as never });
    render(<Screen />);
    assert.equal(screen.queryByText(/perfectly up to date/), null);
    fireEvent.click(screen.getByRole('button', { name: '2 bank lines to review' }));
    assert.equal(useUIStore.getState().activeTab, 'reconciliation');
  });
}

test('starting a new record leaves the menu open on a wide screen and closes it on a phone', () => {
  const width = window.innerWidth;
  try {
    for (const [wide, open] of [[1440, true], [390, false]] as const) {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: wide });
      useUIStore.setState({ isSidebarOpen: true });
      useUIStore.getState().openNewRecord('invoice');
      assert.equal(useUIStore.getState().isSidebarOpen, open, `at ${wide}px`);
    }
  } finally {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    useUIStore.getState().clearNewRecord();
  }
});

test('an entry leads to the document it came from; a payment before the invoice it pays', () => {
  assert.deepEqual(entrySource({ metadata: { type: 'invoice-accrual', invoiceId: 'i1' } }), { type: 'invoice', id: 'i1' });
  assert.deepEqual(entrySource({ billId: 'b1' }), { type: 'bill', id: 'b1' });
  assert.deepEqual(entrySource({ invoiceId: 'i1', metadata: { paymentId: 'p1' } }), { type: 'payment', id: 'p1' });
  assert.equal(entrySource({ metadata: null }), undefined);
});
