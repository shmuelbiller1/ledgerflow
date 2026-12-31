import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ReceivePaymentModal from '../components/sales/ReceivePaymentModal';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { Workspace } from '../types';
import { makeBill, makeChartAccount, makeCustomer, makeInvoice, makeVendor } from './fixtures';
import { getLocalDateISO } from '../lib/utils';
import type { BankLineMatch } from '../areas/banking/domain/bankLineMatches';

const user = { uid: 'u1', email: 'a@b.test', getIdToken: async () => 'token' };

function seed() {
  useAuthStore.setState({ user: user as never, currentWorkspaceId: 'w1', workspaces: [{ id: 'w1', name: 'W', currency: 'USD' } as Workspace] });
  useLedgerStore.setState({
    accounts: [makeChartAccount({ id: 'bank', name: 'Checking', type: 'asset', category: 'Cash' })],
    customers: [makeCustomer({ id: 'c1', name: 'Acme Ltd' })],
    vendors: [],
    invoices: [makeInvoice({ workspaceId: 'w1', id: 'i2', number: 'INV-2', customerId: 'c1', status: 'partial' as never, amountCents: 10000, amountPaidCents: 2000, date: '2026-09-01' })],
    bills: [],
  });
}

const clearMatch: BankLineMatch = {
  line: { id: 'bl1', date: '2026-11-15', description: 'ACME LTD PAYMENT', amountCents: 8000, currency: 'USD', accountId: 'bank' },
  documents: [{ id: 'i2', kind: 'invoice', number: 'INV-2', partyId: 'c1', partyName: 'Acme Ltd', currency: 'USD', dueCents: 8000 }],
  homeCents: 8000,
  verdict: 'clear',
  reasons: [],
};

const click = (text: string) => act(async () => { fireEvent.click(screen.getByText(text)); });

type Call = { url: string; method: string; body: Record<string, unknown> | undefined };

function bankFetch(matches: BankLineMatch[], options: { holdPay?: boolean } = {}) {
  const calls: Call[] = [];
  let release: (() => void) | null = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method || 'GET';
    calls.push({ url, method, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
    if (url.includes('/bank-lines/matches')) return Response.json({ matches });
    if (url.endsWith('/pay') && options.holdPay) await new Promise<void>(resolve => { release = resolve; });
    return Response.json({ status: 'success' });
  }) as typeof fetch;
  return { calls, release: () => release?.() };
}

beforeEach(seed);
afterEach(cleanup);

test('step 10: a clear bank line fills date, amount and account, and one press records and matches it', async () => {
  const fetchState = bankFetch([clearMatch]);
  let closed = 0;
  render(<ReceivePaymentModal isOpen onClose={() => { closed++; }} defaultContactId="c1" defaultDocumentId="i2" />);
  await waitFor(() => assert.equal((screen.getByLabelText('Payment Date *') as HTMLInputElement).value, '2026-11-15'));
  assert.equal((screen.getByLabelText(/Amount/) as HTMLInputElement).value, '80.00');
  assert.equal((screen.getByLabelText('Deposit to Account *') as HTMLSelectElement).value, 'bank');
  assert.ok(screen.getByText('Date, amount and account are filled from the matched bank line. Check them before you record.'));
  assert.equal(fetchState.calls.filter(c => c.method !== 'GET').length, 0, 'opening the form clears nothing');
  await click('Record & Post Payment');
  await waitFor(() => assert.equal(closed, 1));
  const pay = fetchState.calls.filter(c => c.url.endsWith('/pay'));
  assert.equal(pay.length, 1);
  assert.equal(pay[0].url, '/api/v1/transactions/bank-lines/bl1/pay');
  assert.deepEqual(pay[0].body, { workspaceId: 'w1', bankAccountId: 'bank', allocations: [{ documentId: 'i2', amountCents: 8000 }] });
  assert.equal(fetchState.calls.some(c => c.url === '/api/v1/payments'), false, 'the payment is not recorded twice for later matching');
});

test('step 10: a second press while the bank line request is on its way sends nothing more', async () => {
  const fetchState = bankFetch([clearMatch], { holdPay: true });
  let closed = 0;
  render(<ReceivePaymentModal isOpen onClose={() => { closed++; }} defaultContactId="c1" defaultDocumentId="i2" />);
  await waitFor(() => assert.equal((screen.getByLabelText('Payment Date *') as HTMLInputElement).value, '2026-11-15'));
  await click('Record & Post Payment');
  await waitFor(() => assert.equal(fetchState.calls.filter(c => c.url.endsWith('/pay')).length, 1));
  const submit = screen.getByRole('button', { name: 'Posting Payment...' }) as HTMLButtonElement;
  assert.equal(submit.disabled, true, 'the button is locked while the request is on its way');
  await click('Posting Payment...');
  assert.equal(fetchState.calls.filter(c => c.url.endsWith('/pay')).length, 1, 'a second press does nothing');
  fetchState.release();
  await waitFor(() => assert.equal(closed, 1));
});

test('step 10: a vendor payment with withholding uses the ordinary path so the withheld tax is kept', async () => {
  const vendor = makeVendor({ id: 'v1', name: 'Paper Co', metadata: { withholding: { ratePercent: 10, number: 'WH-1', expires: '2099-12-31' } } });
  const bill = makeBill({ workspaceId: 'w1', id: 'b1', number: 'B-1', vendorId: 'v1', vendorName: 'Paper Co', status: 'approved', date: '2026-11-01', amountCents: 4000, currency: 'USD' });
  useLedgerStore.setState({ vendors: [vendor], bills: [bill] });
  const billMatch: BankLineMatch = {
    line: { id: 'bl1', date: '2026-11-15', description: 'PAPER CO', amountCents: -4000, currency: 'USD', accountId: 'bank' },
    documents: [{ id: 'b1', kind: 'bill', number: 'B-1', partyId: 'v1', partyName: 'Paper Co', currency: 'USD', dueCents: 4000 }],
    homeCents: 4000, verdict: 'clear', reasons: [],
  };
  const fetchState = bankFetch([billMatch]);
  let closed = 0;
  render(<ReceivePaymentModal isOpen onClose={() => { closed++; }} defaultDirection="made" defaultContactId="v1" defaultDocumentId="b1" />);
  await waitFor(() => assert.equal((screen.getByLabelText('Payment Date *') as HTMLInputElement).value, '2026-11-15'));
  await waitFor(() => assert.equal((screen.getByLabelText('Tax withheld at source, %') as HTMLInputElement).value, '10'));
  await click('Record & Post Payment');
  await waitFor(() => assert.equal(closed, 1));
  assert.equal(fetchState.calls.filter(c => c.url.endsWith('/pay')).length, 0, 'the bank-line shortcut cannot carry withholding');
  const post = fetchState.calls.find(c => c.url === '/api/v1/payments');
  assert.ok(post, 'recorded through the ordinary payment path');
  const body = post.body as Record<string, unknown>;
  assert.equal(body.withheldCents, 400, '10% of the 40.00 bill is withheld');
  assert.equal(body.withholdingRatePercent, 10);
  assert.equal(body.withholdingCertificate, 'WH-1');
});

test('step 10: an uncertain bank line changes nothing and the safe default stays today', async () => {
  const fetchState = bankFetch([{ ...clearMatch, verdict: 'ask', reasons: ['notNamed'] }]);
  render(<ReceivePaymentModal isOpen onClose={() => {}} defaultContactId="c1" defaultDocumentId="i2" />);
  await waitFor(() => assert.ok(fetchState.calls.some(c => c.url.includes('/bank-lines/matches'))));
  assert.equal((screen.getByLabelText('Payment Date *') as HTMLInputElement).value, getLocalDateISO());
  assert.equal(screen.queryByText(/filled from the matched bank line/), null);
});
