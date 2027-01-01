import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import BillRecordPage from '../components/purchases/BillRecordPage';
import Purchases from '../components/purchases/Purchases';
import Sales from '../components/sales/Sales';
import { offeredSteps } from '../hooks/useCommand';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useUIStore } from '../stores/useUIStore';
import { useAuthStore } from '../stores/useAuthStore';
import { getSupabase } from '../lib/db/client';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { makeBill, makeCustomer, makePayment, makeVendor } from './fixtures';
import { stubFetch } from './helpers/dom';
import { moneyPattern } from './helpers/currencyExpectations';
import { TEST_CURRENCY } from './helpers/testCurrency';
import { formatDate } from '../lib/utils';
import { toast } from 'sonner';
import type { Bill } from '../types';

const realFetch = globalThis.fetch;
const vendor = makeVendor({ id: 'vendor-1', name: 'נייר Paper Co', workspaceId: 'component-workspace' });
const currentBill = (overrides: Partial<Bill> = {}) => makeBill({
  id: 'bill-1', number: 'B-24', vendorId: vendor.id, vendorName: vendor.name,
  date: '2026-10-02', dueDate: '2026-11-02', amountCents: 12000,
  currency: 'USD', status: 'approved', workspaceId: 'component-workspace',
  splits: [{ amountCents: 12000, accountId: 'exp-1', description: 'Paper' }],
  ...overrides,
});

beforeEach(() => {
  stubFetch(404);
  const missingApi = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    String(input).endsWith('/next-number') ? Promise.resolve(Response.json({ number: 'B-25' })) : missingApi(input, init)) as typeof fetch;
  setComponentWorkspace();
  useUIStore.setState({ language: 'en', activeTab: 'purchases', focusRecord: null, newRecord: null });
  window.history.replaceState(null, '', '#purchases');
  markComponentCollectionsLoaded('accounts', 'auditLogs', 'bills', 'creditNotes', 'customers', 'invoices', 'inventory', 'payments', 'recurring', 'taxRates', 'vendors');
  useLedgerStore.setState({
    bills: [currentBill()], vendors: [vendor], customers: [], invoices: [], payments: [],
    auditLogs: [], accounts: [], inventory: [], recurring: [], taxRates: [], creditNotes: [],
  });
});
afterEach(async () => {
  cleanup();
  window.history.replaceState(null, '', '#purchases');
  globalThis.fetch = realFetch;
  await getSupabase().auth.dispose();
});

function mountRecord() {
  const selected: string[] = [];
  const view = render(<BillRecordPage billId="bill-1" onBack={() => selected.push('back')}
    onEdit={() => selected.push('edit')} onPay={() => selected.push('pay')}
    onPreviewPdf={() => selected.push('pdf')} onVoid={() => selected.push('void')}
    onOpenVendor={id => selected.push(id)} onApproveClaim={() => selected.push('approve')} />);
  return { selected, view };
}

function progressStep() {
  const progress = screen.queryByRole('navigation', { name: 'Record progress' });
  return progress?.querySelector('[aria-current="step"]')?.textContent || null;
}

describe('BillRecordPage on the shared record shell', () => {
  test('approved part-paid bill offers only the manifest payment action and links its real records', () => {
    const payment = makePayment({ id: 'pay-1', direction: 'made', contactId: vendor.id, reference: 'WIRE-123', amountCents: 10000,
      allocations: [{ documentType: 'bill', documentId: 'bill-1', amountCents: 3000 },
        { documentType: 'bill', documentId: 'other', amountCents: 7000 }], workspaceId: 'component-workspace' });
    const voidPayment = makePayment({ ...payment, id: 'pay-void', status: 'void', reference: 'VOID-WIRE' });
    const otherPayment = makePayment({ ...payment, id: 'pay-other', allocations: [{ documentType: 'bill', documentId: 'other', amountCents: 3000 }] });
    useLedgerStore.setState({ bills: [currentBill({ amountPaidCents: 3000 })], payments: [payment, voidPayment, otherPayment] });
    const { selected } = mountRecord();
    assert.ok(screen.getByRole('heading', { name: 'Bill B-24', level: 1 }));
    assert.match(progressStep() || '', /Approved/);
    assert.match(within(screen.getByRole('region', { name: 'Related records' })).getByText('Payments (1)').textContent || '', /1/);
    assert.ok(screen.getByText('WIRE-123'));
    assert.match(screen.getByText('WIRE-123').closest('li')?.textContent || '', /\$30\.00/);
    assert.doesNotMatch(screen.getByText('WIRE-123').closest('li')?.textContent || '', /\$100\.00/, 'only the bill allocation is shown');
    assert.equal(screen.queryByText('VOID-WIRE'), null);
    assert.match(screen.getByText('Still due').parentElement?.textContent || '', /\$90\.00/);
    const paymentLabel = offeredSteps('bill.update').find(step => step.command === 'payment.receive')?.label;
    assert.ok(paymentLabel);
    fireEvent.click(screen.getByRole('button', { name: paymentLabel }));
    assert.deepEqual(selected, ['pay']);
    fireEvent.click(screen.getByRole('button', { name: vendor.name }));
    assert.deepEqual(selected, ['pay', vendor.id]);
    fireEvent.click(screen.getByRole('button', { name: 'Preview PDF' }));
    assert.deepEqual(selected, ['pay', vendor.id, 'pdf']);
  });

  test('draft and pending bills review in the existing editor before payment can be offered', () => {
    const { selected } = mountRecord();
    act(() => { useLedgerStore.setState({ bills: [currentBill({ status: 'draft' })] }); });
    assert.match(progressStep() || '', /Entered/);
    assert.equal(screen.queryByRole('button', { name: 'Pay this bill' }), null);
    fireEvent.click(screen.getByRole('button', { name: 'Review and approve' }));
    assert.deepEqual(selected, ['edit']);
    act(() => { useLedgerStore.setState({ bills: [currentBill({ status: 'pending' })] }); });
    assert.match(progressStep() || '', /Approved/);
    assert.ok(screen.getByRole('button', { name: 'Review and approve' }));
  });

  test('paid, settled and part-paid bills cannot be voided while payments are attached', () => {
    const { selected } = mountRecord();
    act(() => { useLedgerStore.setState({ bills: [currentBill({ status: 'paid', amountPaidCents: 0 })] }); });
    assert.match(progressStep() || '', /Paid/);
    assert.equal(screen.queryByRole('button', { name: 'Pay this bill' }), null);
    assert.equal(screen.queryByRole('button', { name: 'Void' }), null, 'legacy paid status must be enough');
    assert.match(screen.getByText('Still due').parentElement?.textContent || '', /\$0\.00/);
    act(() => { useLedgerStore.setState({ bills: [currentBill({ status: 'approved', amountPaidCents: 12000 })] }); });
    assert.match(progressStep() || '', /Paid/);
    assert.equal(screen.queryByRole('button', { name: 'Void' }), null, 'a settled approved bill may have a stale status');
    act(() => { useLedgerStore.setState({ bills: [currentBill({ status: 'partially_paid', amountPaidCents: 3000, settledByRecordsCents: 3000 })] }); });
    assert.equal(screen.queryByRole('button', { name: 'Void' }), null, 'partial payments must be undone first');
    assert.ok(screen.getByRole('button', { name: 'Pay this bill' }), 'the remaining balance is payable');
    act(() => { useLedgerStore.setState({ bills: [currentBill()] }); });
    fireEvent.click(screen.getByRole('button', { name: 'Void' }));
    assert.deepEqual(selected, ['void'], 'an unsettled bill can still be voided');
    act(() => { useLedgerStore.setState({ bills: [currentBill({ status: 'void' })] }); });
    assert.equal(screen.queryByRole('navigation', { name: 'Record progress' }), null);
    assert.equal(screen.queryByRole('button', { name: 'Pay this bill' }), null);
    assert.equal(screen.queryByRole('button', { name: 'Void' }), null);
    assert.match(screen.getByText('Still due').parentElement?.textContent || '', /\$0\.00/);
    assert.match(screen.getByText('Paid').parentElement?.textContent || '', /\$0\.00/);
  });

  test('claim approvals follow the existing approver role, with no payment before approval', () => {
    const claim = { state: 'submitted' as const, submittedBy: 'claimant', submittedAt: '2026-10-02T00:00:00Z' };
    useLedgerStore.setState({ bills: [currentBill({ status: 'draft', metadata: { expenseClaim: claim } })] });
    const { selected } = mountRecord();
    for (const label of ['Pay this bill', 'Edit bill', 'Edit lines & tax', 'Void']) {
      assert.equal(screen.queryByRole('button', { name: label }), null, `${label} must not bypass claim approval`);
    }
    fireEvent.click(screen.getByRole('button', { name: 'Approve claim' }));
    assert.deepEqual(selected, ['approve']);
    cleanup();
    setComponentWorkspace('bookkeeper');
    mountRecord();
    assert.equal(screen.queryByRole('button', { name: 'Approve claim' }), null);
    assert.match(screen.getByRole('status').textContent || '', /Only owners and accountants approve/);
    cleanup();
    setComponentWorkspace('accountant');
    useLedgerStore.setState({ bills: [currentBill({ status: 'draft', metadata: { expenseClaim: { ...claim, submittedBy: 'test-user' } } })] });
    mountRecord();
    assert.equal(screen.queryByRole('button', { name: 'Approve claim' }), null, 'accountants cannot approve their own claim');
  });

  test('N-12: a held bill says who asked, over which limit, and Hebrew says it too', async () => {
    const awaiting = { state: 'awaiting' as const, thresholdCents: 500000, requestedBy: 'u-sam', requestedAt: '2026-12-01T09:30:00Z' };
    useLedgerStore.setState({
      bills: [currentBill({ status: 'pending', metadata: { approval: awaiting } })],
      auditLogs: [{ id: 'log-1', uid: 'u-sam', email: 'sam@acme.test', action: 'bill.create',
        entityType: 'bill', entityId: 'bill-1', details: {}, timestamp: '2026-12-01T09:30:00Z' }],
    });
    mountRecord();
    const on = formatDate('2026-12-01');
    assert.match(screen.getByTestId('bill-approval-notice').textContent || '',
      new RegExp(`Waiting for approval: over the ${moneyPattern(500000)} limit, asked by sam@acme\\.test on ${on.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
      'the hold says the limit, who asked and when — the name comes from the workspace audit trail');
    assert.ok(screen.getByRole('navigation', { name: 'Record progress' }), 'the banner does not replace the record shell');

    // the same record in Hebrew
    act(() => { useUIStore.setState({ language: 'he' }); });
    try {
      await waitFor(() => {
        assert.match(screen.getByTestId('bill-approval-notice').textContent || '',
          /ממתין לאישור: מעל מגבלת .* ביקש sam@acme\.test בתאריך/);
      });
    } finally {
      act(() => { useUIStore.setState({ language: 'en' }); });
    }
  });

  test('N-12: after a decision the bill says who approved or rejected it, and when the approver was the only one', () => {
    const approved = { state: 'approved' as const, thresholdCents: 500000, requestedBy: 'u-sam',
      requestedAt: '2026-12-01T09:30:00Z', decidedBy: 'test-user', decidedAt: '2026-12-02T11:00:00Z', selfApproved: true };
    useLedgerStore.setState({
      bills: [currentBill({ status: 'approved', metadata: { approval: approved } })],
      auditLogs: [{ id: 'log-1', uid: 'u-sam', email: 'sam@acme.test', action: 'bill.create',
        entityType: 'bill', entityId: 'bill-1', details: {}, timestamp: '2026-12-01T09:30:00Z' }],
    });
    mountRecord();
    const on = formatDate('2026-12-02');
    const escaped = on.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(screen.getByTestId('bill-approval-notice').textContent || '',
      new RegExp(`Approved by test@example\\.test on ${escaped} — approved their own: only approver`),
      'the decision says who, when, and that the only approver approved their own');

    // a rejection, by someone else, in English
    const rejected = { state: 'rejected' as const, thresholdCents: 500000, requestedBy: 'u-sam',
      requestedAt: '2026-12-01T09:30:00Z', decidedBy: 'u-sam', decidedAt: '2026-12-03T08:00:00Z' };
    act(() => { useLedgerStore.setState({ bills: [currentBill({ status: 'rejected', metadata: { approval: rejected } })] }); });
    assert.match(screen.getByTestId('bill-approval-notice').textContent || '',
      new RegExp(`Rejected by sam@acme\\.test on ${formatDate('2026-12-03').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  });

  // P-1: the books' currency of this run (USD, JPY or KWD in CI). The default limit is 500000 minor
  // units (DEFAULT_BILL_LIMIT_CENTS: $5,000.00 / ¥500,000 / KWD 500.000); 750000 minor units is over
  // it in every currency, and 500000 exactly is not ("over the limit" means strictly more).
  const heldBill = (currency: string, overrides: Partial<Bill> = {}) => currentBill({
    status: 'pending', currency, amountCents: 750000,
    splits: [{ amountCents: 750000, accountId: 'exp-1', description: 'Paper' }],
    metadata: { memo: 'October paper', approvalHeld: true,
      approval: { state: 'awaiting', thresholdCents: 500000, requestedBy: 'u-sam', requestedAt: '2026-12-01T09:30:00Z' } },
    ...overrides,
  });
  const captureBillUpdates = (refusal?: string) => {
    const sent: Array<{ input?: { id?: string; data?: Record<string, unknown> } }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/commands/bill.update')) {
        sent.push(JSON.parse(String(init?.body)));
        return refusal
          ? Response.json({ status: 'error', message: refusal }, { status: 403 })
          : Response.json({ status: 'success', data: {} });
      }
      return new Response('null', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    return sent;
  };

  test('P-1: an owner approves a held bill with bill.update and the status only — never the approval record', async () => {
    setComponentWorkspace('owner');
    const currency = TEST_CURRENCY;
    useLedgerStore.setState({ bills: [heldBill(currency)] });
    const sent = captureBillUpdates();
    mountRecord();
    const panel = screen.getByTestId('bill-approval-decision');
    assert.equal(screen.queryByRole('button', { name: 'Review and approve' }), null, 'one way to decide, not two');
    await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: 'Approve' })); });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].input?.id, 'bill-1');
    const data = sent[0].input?.data || {};
    assert.equal(data.status, 'approved');
    const metadata = (data.metadata || {}) as Record<string, unknown>;
    assert.equal('approval' in metadata, false, 'metadata.approval is written by the server only');
    assert.equal(metadata.approvalHeld, false, 'the hold flag the dialog set is cleared with the decision');
    assert.equal(metadata.memo, 'October paper', 'the rest of the bill metadata is kept');
    assert.equal('amountCents' in data, false, 'a decision does not resend the amount');
  });

  test('P-1: reject asks for a reason and sends it as metadata.rejectionReason', async () => {
    setComponentWorkspace('accountant');
    const currency = TEST_CURRENCY;
    useLedgerStore.setState({ bills: [heldBill(currency, { metadata: { memo: 'October paper' } })] });
    const sent = captureBillUpdates();
    mountRecord();
    const panel = screen.getByTestId('bill-approval-decision');
    fireEvent.click(within(panel).getByRole('button', { name: 'Reject' }));
    await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: 'Reject with this reason' })); });
    assert.equal(sent.length, 0, 'no reason, no rejection');
    assert.match(within(panel).getByRole('alert').textContent || '', /Write a reason/);
    fireEvent.change(within(panel).getByLabelText('Why is it rejected?'), { target: { value: '  Duplicate of B-23  ' } });
    await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: 'Reject with this reason' })); });
    assert.equal(sent.length, 1);
    const data = sent[0].input?.data || {};
    assert.equal(data.status, 'rejected');
    assert.deepEqual(data.metadata, { memo: 'October paper', rejectionReason: 'Duplicate of B-23' });
  });

  test('P-1: an active delegate decides; a bookkeeper, a viewer and a bill at the limit get no decision', () => {
    setComponentWorkspace('bookkeeper');
    const currency = TEST_CURRENCY;
    useLedgerStore.setState({ bills: [heldBill(currency)] });
    mountRecord();
    assert.equal(screen.queryByTestId('bill-approval-decision'), null, 'a bookkeeper may not decide');
    assert.ok(screen.getByTestId('bill-approval-notice'), 'but is told the bill waits for approval');
    cleanup();
    // the same bookkeeper, named to approve in the owner's place until the end of 2099
    useAuthStore.setState(s => ({ workspaces: s.workspaces.map(w => ({ ...w, approvalDelegates: [{ from: 'another-owner', to: 'test-user', until: '2099-12-31' }] })) }));
    mountRecord();
    assert.ok(screen.getByTestId('bill-approval-decision'), 'an active delegate decides');
    cleanup();
    useAuthStore.setState(s => ({ workspaces: s.workspaces.map(w => ({ ...w, approvalDelegates: [{ from: 'another-owner', to: 'test-user', until: '2020-01-31' }] })) }));
    mountRecord();
    assert.equal(screen.queryByTestId('bill-approval-decision'), null, 'an expired delegation does not');
    cleanup();
    setComponentWorkspace('viewer', currency);
    mountRecord();
    assert.equal(screen.queryByTestId('bill-approval-decision'), null);
    cleanup();
    setComponentWorkspace('owner', currency);
    useLedgerStore.setState({ bills: [heldBill(currency, { amountCents: 500000, splits: [{ amountCents: 500000, accountId: 'exp-1' }] })] });
    mountRecord();
    assert.equal(screen.queryByTestId('bill-approval-decision'), null, 'exactly at the limit is not held');
    assert.ok(screen.getByRole('button', { name: 'Review and approve' }), 'an ordinary pending bill still opens the editor');
  });

  test('P-1: the server refuses the approver who entered the bill — said in plain words, and the bill stays held', async (t) => {
    setComponentWorkspace('owner');
    const currency = TEST_CURRENCY;
    useLedgerStore.setState({ bills: [heldBill(currency)] });
    const errors = t.mock.method(toast, 'error', () => 'error');
    const sent = captureBillUpdates('Someone else approves a bill you entered');
    mountRecord();
    const panel = screen.getByTestId('bill-approval-decision');
    await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: 'Approve' })); });
    await waitFor(() => assert.match(within(panel).getByText(/Nothing changed/).textContent || '', /still waiting for approval/));
    assert.equal(sent.length, 1);
    assert.equal(errors.mock.callCount(), 1);
    assert.equal(errors.mock.calls[0].arguments[0], 'Someone else has to approve this bill');
    assert.match(String((errors.mock.calls[0].arguments[1] as { description?: string })?.description), /The person who entered the bill cannot approve it/);
    assert.equal(useLedgerStore.getState().bills[0].status, 'pending', 'the bill is as it was');
    assert.ok(within(panel).getByRole('button', { name: 'Approve' }), 'the decision is still there to try again or reject');
  });

  test('P-1: the person who entered a rejected bill reads the reason on its page', async () => {
    setComponentWorkspace('owner');
    const currency = TEST_CURRENCY;
    const held = heldBill(currency, { metadata: { memo: 'October paper' } });
    useLedgerStore.setState({ bills: [held] });
    const sent = captureBillUpdates();
    mountRecord();
    const panel = screen.getByTestId('bill-approval-decision');
    fireEvent.click(within(panel).getByRole('button', { name: 'Reject' }));
    fireEvent.change(within(panel).getByLabelText('Why is it rejected?'), { target: { value: 'כפילות של B-23 — duplicate' } });
    await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: 'Reject with this reason' })); });
    cleanup();
    // the saved bill as the server returns it: what was sent, plus the server's own decision record
    const data = sent[0].input?.data || {};
    useLedgerStore.setState({ bills: [{ ...held, status: data.status as Bill['status'], metadata: { ...(data.metadata as object),
      approval: { state: 'rejected', thresholdCents: 500000, requestedBy: 'u-sam', requestedAt: '2026-12-01T09:30:00Z', decidedBy: 'another-owner', decidedAt: '2026-12-02T10:00:00Z' } } }] });
    setComponentWorkspace('bookkeeper', currency);
    mountRecord();
    assert.match(screen.getByTestId('bill-approval-notice').textContent || '', /Rejected by .* on /);
    assert.equal(screen.getByTestId('bill-rejection-reason').textContent, 'Reason: כפילות של B-23 — duplicate');
    assert.equal(screen.queryByTestId('bill-approval-decision'), null, 'a rejected bill is no longer decided here');
    cleanup();
    useUIStore.setState({ language: 'he' });
    try {
      mountRecord();
      assert.equal(screen.getByTestId('bill-rejection-reason').textContent, 'הסיבה: כפילות של B-23 — duplicate');
    } finally {
      useUIStore.setState({ language: 'en' });
    }
  });

  test('P-1: the reason shows only while the bill stays rejected; an older bill with no record still shows it', () => {
    setComponentWorkspace('bookkeeper');
    const currency = TEST_CURRENCY;
    // sent for approval again: a new decision, the old reason is not the current state
    useLedgerStore.setState({ bills: [heldBill(currency, { metadata: { rejectionReason: 'Duplicate',
      approval: { state: 'awaiting', thresholdCents: 500000, requestedBy: 'test-user', requestedAt: '2026-12-03T09:00:00Z' } } })] });
    mountRecord();
    assert.equal(screen.queryByTestId('bill-rejection-reason'), null);
    cleanup();
    useLedgerStore.setState({ bills: [currentBill({ status: 'rejected', metadata: { rejectionReason: '  Wrong vendor  ' } })] });
    mountRecord();
    assert.match(screen.getByTestId('bill-approval-notice').textContent || '', /This bill was rejected\./);
    assert.equal(screen.getByTestId('bill-rejection-reason').textContent, 'Reason: Wrong vendor');
    cleanup();
    useLedgerStore.setState({ bills: [currentBill({ status: 'rejected', metadata: { rejectionReason: '   ' } })] });
    mountRecord();
    assert.equal(screen.queryByTestId('bill-rejection-reason'), null, 'a blank reason is not a reason');
  });

  test('P-1: the decision panel speaks Hebrew', async () => {
    setComponentWorkspace('owner');
    const currency = TEST_CURRENCY;
    useLedgerStore.setState({ bills: [heldBill(currency)] });
    useUIStore.setState({ language: 'he' });
    try {
      mountRecord();
      const panel = screen.getByTestId('bill-approval-decision');
      // I18N-1: the panel's words are rows of the text table, and the Hebrew column is a file the
      // screen downloads — so the words arrive a moment after the panel does (English until then).
      await waitFor(() => assert.ok(within(panel).getByRole('button', { name: 'אישור' })));
      fireEvent.click(within(panel).getByRole('button', { name: 'דחייה' }));
      assert.ok(within(panel).getByLabelText('מדוע היא נדחית?'));
    } finally {
      useUIStore.setState({ language: 'en' });
    }
  });

  test('N-12: a bill with no approval record keeps the banner quiet', () => {
    mountRecord();
    assert.equal(screen.queryByTestId('bill-approval-notice'), null);
  });

  test('viewers can see the page and PDF, but no edit, void or payment controls', () => {
    setComponentWorkspace('viewer');
    mountRecord();
    assert.ok(screen.getByRole('heading', { name: 'Bill B-24' }));
    assert.ok(screen.getByRole('button', { name: 'Preview PDF' }));
    assert.equal(screen.queryByRole('button', { name: 'Pay this bill' }), null);
    assert.equal(screen.queryByRole('button', { name: 'Edit bill' }), null);
    assert.equal(screen.queryByRole('button', { name: 'Void' }), null);
  });

  test('a failed bill load offers retry instead of claiming the record is absent', () => {
    useLedgerStore.setState({ bills: [] });
    useDataNeedsStore.setState(s => ({ loaded: { ...s.loaded, bills: false }, failed: { bills: 'Offline' } }));
    mountRecord();
    assert.ok(screen.getByRole('heading', { name: 'Bill unavailable' }));
    assert.match(screen.getByRole('status').textContent || '', /Couldn't load bills.*Offline/);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    assert.ok(screen.getByText('Loading bill…'));
    assert.equal(useDataNeedsStore.getState().failed.bills, undefined);
  });

  test('#1319 line 92: the lines link to the rules found for this bill, on its date', () => {
    useLedgerStore.setState({ bills: [currentBill()] });
    mountRecord();
    const link = screen.getByRole('link', { name: 'Why this tax? See the rules found for this document' });
    const href = new URL(link.getAttribute('href')!, 'https://app.test/');
    assert.equal(href.searchParams.get('focus'), 'bill:bill-1');
    assert.equal(href.searchParams.get('start'), '2026-10-02');
    assert.equal(href.searchParams.get('report'), 'rule-outcomes');
  });

  test('a missing bill gives a working recovery action', () => {
    const { view, selected } = mountRecord();
    view.rerender(<BillRecordPage billId="deleted" onBack={() => selected.push('back')}
      onEdit={() => {}} onPay={() => {}} onPreviewPdf={() => {}} onVoid={() => {}}
      onOpenVendor={() => {}} onApproveClaim={() => {}} />);
    assert.ok(screen.getByRole('heading', { name: 'Bill not found' }));
    fireEvent.click(screen.getByRole('button', { name: 'Back to bills' }));
    assert.deepEqual(selected, ['back']);
  });
});

test('Purchases opens a bill from its list, retains the editor and returns focus to its row', async () => {
  const view = render(<Purchases />);
  const opener = screen.getByRole('button', { name: 'Open bill B-24' });
  opener.focus();
  await act(async () => { fireEvent.click(opener); });
  assert.ok(screen.getByRole('heading', { name: 'Bill B-24' }));
  assert.equal(useUIStore.getState().focusRecord?.id, 'bill-1');
  assert.equal(window.location.hash, '#purchases/bill/bill-1');
  fireEvent.click(screen.getByRole('button', { name: 'Edit bill' }));
  assert.ok(screen.getByRole('dialog', { name: 'Edit bill B-24' }));
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  await waitFor(() => assert.equal(screen.queryByRole('dialog', { name: 'Edit bill B-24' }), null));
  fireEvent.click(screen.getByRole('button', { name: 'Back to bills' }));
  await waitFor(() => assert.equal(document.activeElement?.getAttribute('aria-label'), 'Open bill B-24'));
  assert.equal(useUIStore.getState().focusRecord, null);
  assert.equal(window.location.hash, '#purchases');
  view.unmount();
});

test('Purchases gates Pay and Void in bill rows by approval, settlement and role', () => {
  const claim = { state: 'submitted' as const, submittedBy: 'claimant', submittedAt: '2026-10-02T00:00:00Z' };
  act(() => useLedgerStore.setState({ bills: [
    currentBill({ id: 'draft', number: 'D-1', status: 'draft' }),
    currentBill({ id: 'waiting', number: 'W-1', status: 'pending' }),
    currentBill({ id: 'claim', number: 'C-1', status: 'draft', metadata: { expenseClaim: claim } }),
    currentBill({ id: 'no-vendor', number: 'N-1', vendorId: '' }),
    currentBill({ id: 'settled', number: 'S-1', amountPaidCents: 12000 }),
    currentBill({ id: 'paid', number: 'P-1', status: 'paid', amountPaidCents: 0 }),
    currentBill({ id: 'partial', number: 'PP-1', status: 'partially_paid', amountPaidCents: 3000, settledByRecordsCents: 3000 }),
    currentBill({ id: 'approved', number: 'A-1' }),
  ] }));
  render(<Purchases />);
  const rowFor = (number: string) => {
    const row = screen.getByRole('button', { name: `Open bill ${number}` }).closest('tr');
    assert.ok(row, `${number} has a list row`);
    return row;
  };
  const offers = (number: string, action: string) => {
    const trigger = within(rowFor(number)).getByRole('button', { name: `Actions for bill ${number}` });
    fireEvent.click(trigger);
    const found = Boolean(screen.queryByRole('menuitem', { name: action }));
    fireEvent.click(trigger);
    return found;
  };
  for (const number of ['D-1', 'W-1', 'C-1', 'N-1', 'S-1', 'P-1']) {
    assert.equal(offers(number, 'Pay'), false, `${number} cannot be paid`);
  }
  assert.equal(offers('C-1', 'Edit bill C-1'), false);
  assert.equal(offers('C-1', 'Void'), false);
  assert.equal(offers('C-1', 'Delete draft bill C-1'), false);
  for (const number of ['S-1', 'P-1', 'PP-1']) {
    assert.equal(offers(number, 'Void'), false, `${number} has an attached settlement`);
  }
  assert.ok(offers('A-1', 'Void'), 'an unsettled bill can be voided');
  assert.ok(offers('A-1', 'Pay'), 'an approved bill with an amount due offers Pay');
});

test('P-3: held bills carry a "Waiting for approval" badge, a filter of their own, and no Pay', () => {
  // the books' currency of this run; the default limit is 500000 minor units, so 750000 is held and
  // 500000 (exactly the limit) and 12000 are not; an approved 750000 bill was decided and is not held
  setComponentWorkspace('owner');
  const currency = TEST_CURRENCY;
  const line = (amountCents: number) => [{ amountCents, accountId: 'exp-1', description: 'Paper' }];
  act(() => useLedgerStore.setState({ bills: [
    currentBill({ id: 'held', number: 'H-1', status: 'pending', currency, amountCents: 750000, splits: line(750000) }),
    currentBill({ id: 'at-limit', number: 'L-1', status: 'pending', currency, amountCents: 500000, splits: line(500000) }),
    currentBill({ id: 'small', number: 'S-1', status: 'pending', currency, amountCents: 12000, splits: line(12000) }),
    currentBill({ id: 'decided', number: 'A-1', status: 'approved', currency, amountCents: 750000, splits: line(750000) }),
  ] }));
  render(<Purchases />);
  const rowFor = (number: string) => screen.queryByRole('button', { name: `Open bill ${number}` })?.closest('tr') || null;
  assert.ok(within(rowFor('H-1')!).getByTestId('bill-held-badge'));
  assert.match(within(rowFor('H-1')!).getByTestId('bill-held-badge').textContent || '', /Waiting for approval/);
  const offers = (number: string, action: string) => {
    const trigger = within(rowFor(number)!).getByRole('button', { name: `Actions for bill ${number}` });
    fireEvent.click(trigger);
    const found = Boolean(screen.queryByRole('menuitem', { name: action }));
    fireEvent.click(trigger);
    return found;
  };
  assert.equal(offers('H-1', 'Pay'), false, 'a held bill is never offered Pay');
  for (const number of ['L-1', 'S-1', 'A-1']) {
    assert.equal(within(rowFor(number)!).queryByTestId('bill-held-badge'), null, `${number} is not held`);
  }
  assert.ok(offers('A-1', 'Pay'), 'the decided bill is payable');
  const filter = screen.getByRole('button', { name: 'Waiting for approval only (1)' });
  assert.equal(filter.getAttribute('aria-pressed'), 'false');
  fireEvent.click(filter);
  assert.equal(filter.getAttribute('aria-pressed'), 'true');
  assert.ok(rowFor('H-1'));
  for (const number of ['L-1', 'S-1', 'A-1']) assert.equal(rowFor(number), null, `${number} is filtered out`);
  fireEvent.click(filter);
  assert.ok(rowFor('A-1'), 'turning the filter off shows every bill again');
});

test('P-2: the approvals inbox lists held bills oldest first with vendor, amount and who asked, and opens the bill page', () => {
  // the books' currency of this run; 750000 and 900000 minor units are over the 500000 default limit
  setComponentWorkspace('owner');
  const currency = TEST_CURRENCY;
  const line = (amountCents: number) => [{ amountCents, accountId: 'exp-1', description: 'Paper' }];
  act(() => useLedgerStore.setState({
    bills: [
      currentBill({ id: 'newer', number: 'H-2', vendorName: 'Beta Ltd', status: 'pending', currency, amountCents: 900000, splits: line(900000),
        metadata: { approval: { state: 'awaiting', thresholdCents: 500000, requestedBy: 'test-user', requestedAt: '2026-12-03T09:00:00Z' } } }),
      currentBill({ id: 'older', number: 'H-1', status: 'pending', currency, amountCents: 750000, splits: line(750000),
        metadata: { approval: { state: 'awaiting', thresholdCents: 500000, requestedBy: 'u-sam', requestedAt: '2026-12-01T09:30:00Z' } } }),
      currentBill({ id: 'small', number: 'S-1', status: 'pending', currency, amountCents: 12000, splits: line(12000) }),
    ],
    auditLogs: [{ id: 'log-1', uid: 'u-sam', email: 'sam@acme.test', action: 'bill.create', entityType: 'bill', entityId: 'older', details: {}, timestamp: '2026-12-01T09:30:00Z' }],
  }));
  markComponentCollectionsLoaded('accounts', 'auditLogs', 'bills', 'creditNotes', 'customers', 'invoices', 'inventory', 'payments', 'recurring', 'taxRates', 'vendors');
  render(<Purchases />);
  const inbox = screen.getByRole('region', { name: 'Bills waiting for your approval' });
  assert.match(within(inbox).getByRole('heading').textContent || '', /\(2\)/);
  const rows = within(inbox).getAllByRole('button');
  assert.deepEqual(rows.map(r => r.getAttribute('aria-label')), ['Open bill H-1 to decide it', 'Open bill H-2 to decide it'], 'oldest request first; the small bill is not held');
  assert.match(rows[0].textContent || '', new RegExp(`${vendor.name}.*H-1.*Asked by sam@acme\\.test.*${moneyPattern(750000)}`));
  assert.match(rows[1].textContent || '', /Beta Ltd.*H-2.*Asked by test@example\.test/);
  assert.match(rows[1].textContent || '', new RegExp(moneyPattern(900000)));
  fireEvent.click(rows[0]);
  assert.ok(screen.getByRole('heading', { name: 'Bill H-1', level: 1 }), 'the row opens the bill page');
  assert.ok(screen.getByTestId('bill-approval-decision'), 'where the decision is made (P-1)');
});

test('P-2: an empty inbox says so; a bookkeeper sees no inbox', () => {
  render(<Purchases />);
  const inbox = screen.getByRole('region', { name: 'Bills waiting for your approval' });
  assert.match(inbox.textContent || '', /Nothing is waiting for approval/);
  cleanup();
  setComponentWorkspace('bookkeeper');
  render(<Purchases />);
  assert.equal(screen.queryByRole('region', { name: 'Bills waiting for your approval' }), null);  cleanup();
  // the guest sample (nobody signed in): no empty inbox on the page, only one with something waiting
  useAuthStore.setState({ user: null, isGuest: true });
  render(<Purchases />);
  assert.equal(screen.queryByRole('region', { name: 'Bills waiting for your approval' }), null);
});

test('P-3: no held bills, no filter button', () => {
  render(<Purchases />);
  assert.equal(screen.queryByRole('button', { name: /Waiting for approval only/ }), null);
});

test('Purchases rechecks the current bill if it becomes paid during Void confirmation', async () => {
  const confirmBefore = window.confirm;
  const fetchBefore = globalThis.fetch;
  let confirmed = false;
  const updates: string[] = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('/commands/bill.update')) updates.push(String(input));
    if (String(input).includes('/rest/v1/bills')) return Promise.resolve(new Response(JSON.stringify([{ id: 'b1', data: confirmed ? currentBill({ status: 'paid', amountPaidCents: 12000 }) : currentBill() }]), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    return fetchBefore(input, init);
  }) as typeof fetch;
  window.confirm = () => {
    confirmed = true;
    useLedgerStore.setState({ bills: [currentBill({ status: 'paid', amountPaidCents: 12000 })] });
    return true;
  };
  try {
    render(<Purchases />);
    const row = screen.getByRole('button', { name: 'Open bill B-24' }).closest('tr')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Actions for bill B-24' }));
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Void' })); });
    assert.ok(confirmed);
    assert.equal(updates.length, 0, 'a stale Void action must not issue a bill.update');
    assert.equal(useLedgerStore.getState().bills[0].status, 'paid');
  } finally {
    window.confirm = confirmBefore;
    globalThis.fetch = fetchBefore;
  }
});

test('Purchases leaves viewers a readable list without create or payment buttons', () => {
  setComponentWorkspace('viewer');
  render(<Purchases />);
  assert.ok(screen.getByRole('button', { name: 'Open bill B-24' }));
  assert.equal(screen.queryByRole('button', { name: 'Record Bill' }), null);
  const row = screen.getByRole('button', { name: 'Open bill B-24' }).closest('tr')!;
  fireEvent.click(within(row).getByRole('button', { name: 'Actions for bill B-24' }));
  assert.equal(screen.queryByRole('menuitem', { name: 'Pay' }), null);
  assert.equal(screen.queryByRole('menuitem', { name: 'Edit bill B-24' }), null);
});

test('party record next-step actions open the existing forms with the correct party selected', () => {
  useLedgerStore.setState({ customers: [makeCustomer({ id: 'cust-1', name: 'Acme', workspaceId: 'component-workspace' })] });
  const sales = render(<Sales />);
  fireEvent.click(screen.getByRole('button', { name: 'Customers' }));
  fireEvent.click(screen.getByRole('button', { name: 'View customer Acme' }));
  assert.ok(screen.getByRole('heading', { name: 'Acme', level: 1 }));
  const invoiceLabel = offeredSteps('customer.update').find(step => step.command === 'invoice.create')?.label;
  assert.ok(invoiceLabel);
  fireEvent.click(screen.getByRole('button', { name: invoiceLabel }));
  assert.ok(screen.getByRole('dialog', { name: /New Invoice/i }));
  assert.equal((screen.getByLabelText('Customer') as HTMLInputElement).value, 'Acme');
  sales.unmount();

  const purchases = render(<Purchases />);
  fireEvent.click(screen.getByRole('button', { name: /Vendors \(1\)/ }));
  fireEvent.click(screen.getByRole('button', { name: `View vendor ${vendor.name}` }));
  assert.ok(screen.getByRole('heading', { name: vendor.name, level: 1 }));
  const billLabel = offeredSteps('vendor.update').find(step => step.command === 'bill.create')?.label;
  assert.ok(billLabel);
  fireEvent.click(screen.getByRole('button', { name: billLabel }));
  assert.ok(screen.getByRole('dialog', { name: 'Record New Bill' }));
  assert.equal((screen.getByLabelText('Vendor') as HTMLSelectElement).value, vendor.id);
  purchases.unmount();
});

test('a bill outside the capped list can be voided only after two fresh scoped reads', async () => {
  const priorConfirm = window.confirm;
  const priorFetch = globalThis.fetch;
  let reads = 0;
  const writes: unknown[] = [];
  useLedgerStore.setState({ bills: [], truncatedCollections: { bills: true } });
  window.confirm = () => true;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/rest/v1/bills')) { reads++; return Response.json([{ id: 'bill-1', data: currentBill() }]); }
    if (url.includes('/commands/bill.update')) { writes.push(JSON.parse(String(init?.body))); return Response.json({ status: 'success', data: {} }); }
    return priorFetch(input, init);
  }) as typeof fetch;
  try {
    render(<Purchases />);
    act(() => useUIStore.getState().openRecord({ type: 'bill', id: 'bill-1' }));
    assert.ok(await screen.findByRole('heading', { name: 'Bill B-24' }));
    fireEvent.click(screen.getByRole('button', { name: 'Void' }));
    await waitFor(() => assert.equal(writes.length, 1));
    assert.ok(reads >= 3, 'initial direct read plus checks before and after confirmation');
  } finally { window.confirm = priorConfirm; globalThis.fetch = priorFetch; }
});
