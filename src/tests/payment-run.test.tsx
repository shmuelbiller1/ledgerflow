// Worked figures below are USD documents / two-decimal source data; keep their books explicit.
import { inlineEditName } from './helpers/inlineEditName';
import { currencyBookCases } from './helpers/currencyBookCases';
/**
 * Payment runs (K-24): every open bill due by a date, one payment per vendor, and a bank file with
 * each vendor's bank details; vendors keep their bank details on their page (an IBAN must pass its
 * check digits; viewers see only the last four).
 */
import { stubFetchWithBodies } from './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PaymentRunDialog from '../components/purchases/PaymentRunDialog';
import VendorRecordPage from '../components/purchases/VendorRecordPage';
import { accountNumberProblem, bankFileCsv, billsDueBy, ibanValid, maskAccount, missingBankDetails } from '../lib/paymentRun';
import { paymentPlan } from '../lib/bulkDocuments';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount } from './fixtures';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import type { Bill, Vendor } from '../types';

const bill = (id: string, vendorId: string, vendorName: string, dueDate: string, amountCents: number, over: Partial<Bill> = {}) =>
  ({ id, uid: 'u', workspaceId: 'component-workspace', number: id.toUpperCase(), vendorId, vendorName, date: '2026-01-01', dueDate, amountCents, status: 'approved', currency: 'USD', ...over }) as Bill;
const bills = [
  bill('b-2', 'paper', 'Paper Co', '2026-02-10', 5000),
  bill('b-1', 'paper', 'Paper Co', '2026-01-31', 2500, { amountPaidCents: 500 }),
  bill('b-3', 'ink', 'Ink Ltd', '2026-02-01', 9900),
  bill('later', 'ink', 'Ink Ltd', '2099-01-01', 100),
  bill('paid', 'ink', 'Ink Ltd', '2026-01-01', 100, { status: 'paid', amountPaidCents: 100 }),
  bill('draft', 'ink', 'Ink Ltd', '2026-01-01', 100, { status: 'draft' }),
  bill('eur', 'euro', 'Euro AG', '2026-01-15', 700, { currency: 'EUR', exchangeRate: 1.1 }),
];
const vendors = [
  { id: 'paper', name: 'Paper Co', bankDetails: { accountName: 'Paper Co Ltd', accountNumber: 'GB82 WEST 1234 5698 7654 32', routingCode: 'WEST GB2L' } },
  { id: 'ink', name: 'Ink Ltd' },
  { id: 'euro', name: 'Euro AG' },
] as Vendor[];

describe('Which bills, and the bank file', () => {
  test('open bills due by the date, oldest due first', () => {
    assert.deepEqual(billsDueBy(bills, '2026-02-05').map(b => b.id), ['eur', 'b-1', 'b-3']);
    assert.deepEqual(billsDueBy(bills, '2026-12-31').map(b => b.id), ['eur', 'b-1', 'b-3', 'b-2']);
  });

  test('a pending bill that is owed is payable; paid and void bills are not', () => {
    const pending = bill('pending', 'ink', 'Ink Ltd', '2026-01-15', 500, { status: 'pending' });
    const paid = bill('paid-2', 'ink', 'Ink Ltd', '2026-01-15', 500, { status: 'paid', amountPaidCents: 500 });
    const voided = bill('void-2', 'ink', 'Ink Ltd', '2026-01-15', 500, { status: 'void' });
    assert.equal(billsDueBy([pending], '2026-12-31').some(b => b.id === 'pending'), true);
    assert.deepEqual(billsDueBy([paid, voided], '2026-12-31'), []);
    const { payments, skipped } = paymentPlan([pending], 'bill', 'USD');
    assert.deepEqual(payments.map(p => p.allocations.map(a => a.documentId)), [['pending']]);
    assert.equal(skipped.length, 0);
    const excluded = paymentPlan([paid, voided], 'bill', 'USD');
    assert.equal(excluded.payments.length, 0);
    assert.equal(excluded.skipped.length, 2);
  });

  test('IBAN check digits, account number rules and the masked view', () => {
    assert.equal(ibanValid('GB82 WEST 1234 5698 7654 32'), true);
    assert.equal(ibanValid('DE89370400440532013000'), true);
    assert.equal(ibanValid('GB82 WEST 1234 5698 7654 33'), false, 'one digit off');
    assert.equal(accountNumberProblem('GB82WEST12345698765433'), 'This IBAN has a typo (its check digits don’t match)');
    assert.equal(accountNumberProblem('12345678'), null, 'a plain account number');
    assert.equal(accountNumberProblem('12 34'), null);
    assert.equal(accountNumberProblem('12$4'), 'Use letters and digits only (4 to 34)');
    assert.equal(maskAccount('GB82 WEST 1234 5698 7654 32'), '•••• 5432');
  });

  test('one line per vendor with their bank details and the bills it pays; who has none', () => {
    const { payments } = paymentPlan(billsDueBy(bills, '2026-12-31').filter(b => b.id !== 'eur'), 'bill', 'USD');
    const bank = (id: string) => vendors.find(v => v.id === id)?.bankDetails;
    assert.equal(bankFileCsv(payments, bank, { date: '2026-02-12', currency: 'USD' }), [
      '"Payee","Account name","Account number / IBAN","Routing / sort code / BIC","Amount","Currency","Payment date","Reference"',
      '"Paper Co","Paper Co Ltd","GB82WEST12345698765432","WESTGB2L","70.00","USD","2026-02-12","B-1, B-2"',
      '"Ink Ltd","Ink Ltd","","","99.00","USD","2026-02-12","B-3"',
    ].join('\r\n'));
    assert.deepEqual(missingBankDetails(payments, bank).map(p => p.partyName), ['Ink Ltd']);
  });

  test('the bank file writes the amount in the currency’s own minor units', () => {
    const payment = (amountCents: number) => ({ partyId: 'v', partyName: 'Vendor', amountCents, allocations: [] });
    const bank = () => undefined;
    // JPY (0 decimals): ¥500,000 is written 500000, not 5000.00
    assert.match(bankFileCsv([payment(500000)], bank, { date: '2026-02-12', currency: 'JPY' }), /"500000","JPY"/);
    // KWD (3 decimals): KWD 1.250 is 1250 fils, written 1.250, not 12.50
    assert.match(bankFileCsv([payment(1250)], bank, { date: '2026-02-12', currency: 'KWD' }), /"1.250","KWD"/);
    // USD (2 decimals) is unchanged
    assert.match(bankFileCsv([payment(125000)], bank, { date: '2026-02-12', currency: 'USD' }), /"1250.00","USD"/);
  });
});

describe('The payment run dialog', () => {
  const realClick = HTMLAnchorElement.prototype.click;
  let downloads = 0;
  beforeEach(() => {
    setComponentWorkspace('bookkeeper', 'USD');
    useLedgerStore.setState({ accounts: [makeChartAccount({ id: 'bank', code: '1000', name: 'Checking', type: 'asset', category: 'Cash' })] });
    URL.createObjectURL = () => 'blob:run';
    URL.revokeObjectURL = () => {};
    downloads = 0;
    HTMLAnchorElement.prototype.click = function click() { downloads++; };
  });
  afterEach(() => { cleanup(); HTMLAnchorElement.prototype.click = realClick; });

  test('ticks the overdue bills, warns about missing bank details, pays one payment per vendor', async () => {
    const calls = stubFetchWithBodies(200, { status: 'success', data: { paymentId: 'p' } });
    let closed = 0;
    render(<PaymentRunDialog bills={bills} vendors={vendors} onClose={() => closed++} />);
    assert.match(document.body.textContent || '', /4 bills due by/);
    assert.match(document.body.textContent || '', /EUR: it is in EUR: record it from the bill/);
    assert.match(screen.getByRole('alert').textContent || '', /No bank details for Ink Ltd/);
    assert.match(document.body.textContent || '', /2 payments to 2 vendors for 3 bills: \$169\.00/);
    assert.match(document.body.textContent || '', /Bank payouts need a workspace owner or accountant signed in with two-step verification/);
    fireEvent.click(screen.getByLabelText('Pay bill B-3 from Ink Ltd'));
    assert.match(document.body.textContent || '', /1 payment to 1 vendor for 2 bills: \$70\.00/);
    assert.equal(screen.queryByRole('alert'), null, 'Paper Co has bank details');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Pay and download bank file' })); });
    const posted = calls.filter(c => c.url === '/api/v1/payments');
    assert.equal(posted.length, 1);
    const body = posted[0].body as { vendorId: string; amountCents: number; cashAccountId: string; allocations: unknown[] };
    assert.deepEqual([body.vendorId, body.amountCents, body.cashAccountId], ['paper', 7000, 'bank']);
    assert.deepEqual(body.allocations, [{ documentId: 'b-1', documentType: 'bill', amountCents: 2000 }, { documentId: 'b-2', documentType: 'bill', amountCents: 5000 }]);
    assert.equal(downloads, 1, 'the bank file was downloaded');
    assert.equal(closed, 1);
  });

  test('#1513: a payout the bank did not answer stays on the screen and is asked about with the same id; a refused one starts over', async () => {
    const connected = vendors.map(v => ({ ...v, bankDetails: v.bankDetails ?? { accountNumber: '12345678' }, stripeConnectAccountId: `acct_${v.id}` })) as Vendor[];
    const answers = [
      { completed: [], failed: [{ vendorId: 'paper', vendorName: 'Paper Co', message: 'not confirmed', code: 'PAYOUT_UNCONFIRMED' }, { vendorId: 'ink', vendorName: 'Ink Ltd', message: 'refused', code: 'PAYOUT_REFUSED' }] },
      { completed: [{ vendorId: 'paper' }], failed: [], totalDisbursedCents: 7000 },
      { completed: [{ vendorId: 'ink' }], failed: [], totalDisbursedCents: 9900 },
    ];
    const sent: Array<{ payouts: Array<{ vendorId: string; operationId: string }> }> = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ status: 'success', ...answers[sent.length - 1] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    let closed = 0;
    const view = render(<PaymentRunDialog bills={bills} vendors={connected} onClose={() => closed++} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send bank payouts' })); });
    assert.match(screen.getByRole('alert').textContent || '', /has not confirmed whether the payout to Paper Co went out/);
    // the saved payment has already taken Paper Co's bills off the list
    view.rerender(<PaymentRunDialog bills={bills.filter(b => b.vendorId !== 'paper')} vendors={connected} onClose={() => closed++} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check again: Paper Co' })); });
    assert.deepEqual(sent[1].payouts, [sent[0].payouts.find(p => p.vendorId === 'paper')]);
    assert.equal(screen.queryByRole('alert'), null);
    view.rerender(<PaymentRunDialog bills={bills.filter(b => b.vendorId === 'ink')} vendors={connected} onClose={() => closed++} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send bank payouts' })); });
    const ink = [sent[0], sent[2]].map(s => s.payouts.find(p => p.vendorId === 'ink')!.operationId);
    assert.notEqual(ink[0], ink[1], 'the refused payout was undone, so paying again is a new one');
  });

  test('an all-unconfirmed refusal keeps Check again and the same payout operation', async () => {
    const connected = vendors.map(v => ({ ...v, bankDetails: v.bankDetails ?? { accountNumber: '12345678' }, stripeConnectAccountId: `acct_${v.id}` })) as Vendor[];
    const runBills = [bill('b-2', 'paper', 'Paper Co', '2026-02-10', 5000)];
    const payoutBodies: Array<{ payouts: Array<{ vendorId: string; operationId: string }> }> = [];
    let payoutCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/v1/payments/payout-run') {
        payoutCalls++;
        payoutBodies.push(JSON.parse(String(init?.body)));
        return payoutCalls === 1
          ? new Response(JSON.stringify({ status: 'error', completed: [], failed: [{ vendorId: 'paper', vendorName: 'Paper Co', message: 'not confirmed', code: 'PAYOUT_UNCONFIRMED' }] }), { status: 502, headers: { 'Content-Type': 'application/json' } })
          : new Response(JSON.stringify({ status: 'success', completed: [{ vendorId: 'paper' }], failed: [], totalDisbursedCents: 5000 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ status: 'success', data: { paymentId: 'p' } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    let closed = 0;
    render(<PaymentRunDialog bills={runBills} vendors={connected} onClose={() => closed++} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send bank payouts' })); });
    const retry = await screen.findByRole('button', { name: 'Check again: Paper Co' });
    assert.equal(payoutBodies.length, 1);
    await act(async () => { fireEvent.click(retry); });
    assert.equal(payoutBodies.length, 2);
    assert.equal(payoutBodies[1].payouts[0].operationId, payoutBodies[0].payouts[0].operationId);
    assert.equal(closed, 1);
  });

  test('an all-refused refusal does not invent Check again and a new send gets a new operation', async () => {
    const connected = vendors.map(v => ({ ...v, bankDetails: v.bankDetails ?? { accountNumber: '12345678' }, stripeConnectAccountId: `acct_${v.id}` })) as Vendor[];
    const runBills = [bill('b-2', 'paper', 'Paper Co', '2026-02-10', 5000)];
    const payoutBodies: Array<{ payouts: Array<{ vendorId: string; operationId: string }> }> = [];
    let payoutCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/v1/payments/payout-run') {
        payoutCalls++;
        payoutBodies.push(JSON.parse(String(init?.body)));
        return payoutCalls === 1
          ? new Response(JSON.stringify({ status: 'error', completed: [], failed: [{ vendorId: 'paper', vendorName: 'Paper Co', message: 'refused', code: 'PAYOUT_REFUSED' }] }), { status: 422, headers: { 'Content-Type': 'application/json' } })
          : new Response(JSON.stringify({ status: 'success', completed: [{ vendorId: 'paper' }], failed: [], totalDisbursedCents: 5000 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ status: 'success', data: { paymentId: 'p' } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    let closed = 0;
    render(<PaymentRunDialog bills={runBills} vendors={connected} onClose={() => closed++} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send bank payouts' })); });
    assert.equal(payoutBodies.length, 1);
    assert.equal(screen.queryByRole('button', { name: /Check again/ }), null);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send bank payouts' })); });
    assert.equal(payoutBodies.length, 2);
    assert.notEqual(payoutBodies[1].payouts[0].operationId, payoutBodies[0].payouts[0].operationId);
    assert.equal(closed, 1);
  });

  test('a voided 409 outcome starts a fresh operation instead of replaying the voided one', async () => {
    const connected = vendors.map(v => ({ ...v, bankDetails: v.bankDetails ?? { accountNumber: '12345678' }, stripeConnectAccountId: `acct_${v.id}` })) as Vendor[];
    const runBills = [bill('b-2', 'paper', 'Paper Co', '2026-02-10', 5000)];
    const sent: Array<{ payouts: Array<{ operationId: string }> }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/v1/payments/payout-run') {
        sent.push(JSON.parse(String(init?.body)));
        return sent.length === 1
          ? new Response(JSON.stringify({ status: 'error', completed: [], failed: [{ vendorId: 'paper', vendorName: 'Paper Co', message: 'voided', code: 'PAYOUT_VOIDED' }] }), { status: 409, headers: { 'Content-Type': 'application/json' } })
          : new Response(JSON.stringify({ status: 'success', completed: [{ vendorId: 'paper' }], failed: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ status: 'success', data: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    render(<PaymentRunDialog bills={runBills} vendors={connected} onClose={() => {}} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send bank payouts' })); });
    assert.equal(screen.queryByRole('button', { name: /Check again/ }), null);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send bank payouts' })); });
    assert.equal(sent.length, 2);
    assert.notEqual(sent[0].payouts[0].operationId, sent[1].payouts[0].operationId);
  });

  test('a malformed non-2xx body is not treated as payout recovery', async () => {
    const connected = vendors.map(v => ({ ...v, bankDetails: v.bankDetails ?? { accountNumber: '12345678' }, stripeConnectAccountId: `acct_${v.id}` })) as Vendor[];
    const runBills = [bill('b-2', 'paper', 'Paper Co', '2026-02-10', 5000)];
    let payoutCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input) === '/api/v1/payments/payout-run') {
        payoutCalls++;
        return new Response(JSON.stringify({ status: 'error', message: 'bad gateway' }), { status: 502, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ status: 'success', data: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    render(<PaymentRunDialog bills={runBills} vendors={connected} onClose={() => {}} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send bank payouts' })); });
    assert.equal(screen.queryByRole('button', { name: /Check again/ }), null);
    assert.equal((screen.getByRole('button', { name: 'Send bank payouts' }) as HTMLButtonElement).disabled, false);
    assert.equal(payoutCalls, 1);
  });

  test('a payout that could not be undone waits for a manual void instead of retrying', async () => {
    const connected = vendors.map(v => ({ ...v, bankDetails: v.bankDetails ?? { accountNumber: '12345678' }, stripeConnectAccountId: `acct_${v.id}` })) as Vendor[];
    const runBills = [bill('b-2', 'paper', 'Paper Co', '2026-02-10', 5000)];
    let payoutCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input) === '/api/v1/payments/payout-run') {
        payoutCalls++;
        return new Response(JSON.stringify({
          status: 'error', completed: [],
          failed: [{ vendorId: 'paper', vendorName: 'Paper Co', message: 'The transfer was refused, but the payment could not be undone. Void it first.', code: 'PAYOUT_NOT_UNDONE' }],
        }), { status: 422, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ status: 'success', data: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    render(<PaymentRunDialog bills={runBills} vendors={connected} onClose={() => {}} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send bank payouts' })); });
    assert.match((await screen.findAllByRole('alert')).map(alert => alert.textContent).join(' '), /could not be undone.*Void it first/);
    assert.equal(screen.queryByRole('button', { name: /Check again/ }), null);
    assert.equal((screen.getByRole('button', { name: 'Send bank payouts' }) as HTMLButtonElement).disabled, true);
    assert.equal((screen.getByLabelText('Pay bill B-2 from Paper Co') as HTMLInputElement).disabled, true);
    assert.equal(payoutCalls, 1, 'no second payment or replacement operation is sent');
  });

  test('nothing due says so', () => {
    stubFetchWithBodies(200, {});
    render(<PaymentRunDialog bills={bills.filter(b => b.id === 'later')} vendors={vendors} onClose={() => {}} />);
    assert.match(document.body.textContent || '', /No open bills are due by/);
    assert.equal((screen.getByRole('button', { name: 'Pay and download bank file' }) as HTMLButtonElement).disabled, true);
  });
});

describe('Bank details on the vendor page', () => {
  let writes: { url: string; method: string; body: Record<string, unknown> }[] = [];
  beforeEach(() => {
    writes = [];
    markComponentCollectionsLoaded('bills', 'payments', 'vendors');
    useLedgerStore.setState({ vendors, bills: [], payments: [] });
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/v1/commands/vendor.update') {
        writes.push({ url, method: init?.method || 'GET', body: JSON.parse(String(init?.body || '{}')) });
        return new Response(JSON.stringify({ status: 'success', data: { vendor: {} } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
  });
  afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

  test('an IBAN with a typo is refused; a good one is saved without spaces', async () => {
    setComponentWorkspace('owner', 'USD');
    render(<VendorRecordPage vendorId="ink" onBack={() => {}} />);
    const label = 'Account number or IBAN of Ink Ltd';
    fireEvent.click(screen.getByRole('button', { name: inlineEditName(`Edit ${label}`) }));
    fireEvent.change(screen.getByLabelText(label), { target: { value: 'GB82 WEST 1234 5698 7654 33' } });
    await act(async () => { fireEvent.keyDown(screen.getByLabelText(label), { key: 'Enter' }); });
    assert.match(document.body.textContent || '', /This IBAN has a typo/);
    assert.equal(writes.length, 0);
    fireEvent.change(screen.getByLabelText(label), { target: { value: 'gb82 west 1234 5698 7654 32' } });
    await act(async () => { fireEvent.keyDown(screen.getByLabelText(label), { key: 'Enter' }); });
    await waitFor(() => assert.equal(writes.length, 1));
    assert.equal(writes[0].url, '/api/v1/commands/vendor.update');
    const request = writes[0].body as { input: { id: string; data: { bankDetails: { accountNumber: string } } } };
    assert.deepEqual([writes[0].method, request.input.id, request.input.data.bankDetails.accountNumber], ['POST', 'ink', 'GB82WEST12345698765432']);
  });

  test('a viewer sees only the last four digits', () => {
    setComponentWorkspace('viewer', 'USD');
    render(<VendorRecordPage vendorId="paper" onBack={() => {}} />);
    assert.match(document.body.textContent || '', /•••• 5432/);
    assert.doesNotMatch(document.body.textContent || '', /GB82 WEST/);
  });

  test('#1029: a viewer who is sent only the ending sees the same, and the vendor does not count as missing one', () => {
    const reduced = vendors.map(v => (v.id === 'paper' ? { ...v, bankDetails: { accountName: 'Paper Co Ltd', accountNumberEnding: '5432' } } : v)) as Vendor[];
    useLedgerStore.setState({ vendors: reduced });
    setComponentWorkspace('viewer', 'USD');
    render(<VendorRecordPage vendorId="paper" onBack={() => {}} />);
    assert.match(document.body.textContent || '', /•••• 5432/);
    const { payments } = paymentPlan(bills as never, 'bill', 'USD');
    assert.ok(!missingBankDetails(payments, id => reduced.find(v => v.id === id)?.bankDetails).some(p => p.partyId === 'paper'));
  });
});


// Additional books coverage; the historical USD worked examples above remain unchanged.
for (const { currency, money } of currencyBookCases) {
  test(`${currency} payment run posts a same-currency bill in exact minor units`, async () => {
    setComponentWorkspace('bookkeeper', currency);
    useLedgerStore.setState({ accounts: [makeChartAccount({ id: 'bank', name: 'Checking', type: 'asset', category: 'Cash' })] });
    const calls = stubFetchWithBodies(200, { status: 'success', data: { paymentId: 'matrix-payment' } });
    const previousClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = () => {};
    URL.createObjectURL = () => 'blob:matrix'; URL.revokeObjectURL = () => {};
    try {
      render(<PaymentRunDialog bills={[bill('matrix', 'paper', 'Paper Co', '2026-01-01', 12345, { currency })]} vendors={vendors} onClose={() => {}} />);
      assert.ok(document.body.textContent?.includes(money));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Pay and download bank file' })); });
      const sent = calls.filter(c => c.url === '/api/v1/payments');
      assert.equal(sent.length, 1);
      assert.equal((sent[0].body as Record<string, unknown>).amountCents, 12345);
      assert.equal((sent[0].body as Record<string, unknown>).workspaceId, 'component-workspace');
      assert.deepEqual((sent[0].body as Record<string, unknown>).allocations, [{ documentId: 'matrix', documentType: 'bill', amountCents: 12345 }]);
    } finally { cleanup(); HTMLAnchorElement.prototype.click = previousClick; }
  });
}
