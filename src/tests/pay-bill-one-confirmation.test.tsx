/**
 * Paying vendor bills from the bill row (step 13 of the test month, docs/design/test-month-gaps.md):
 * the dialog says plainly what the click records and that no money leaves the bank; it pays only
 * what a bill still owes; and when two open bills of one vendor could be the same bill, it stops
 * and asks instead of paying both.
 */
import { stubFetchWithBodies } from './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import ReceivePaymentModal from '../components/sales/ReceivePaymentModal';
import { possibleDuplicateBillPairs } from '../areas/purchases/domain/billPayment';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { Bill, Workspace } from '../types';
import { makeBill, makeChartAccount, makeVendor } from './fixtures';

const user = { uid: 'u1', email: 'a@b.test', getIdToken: async () => 'token' };

function seed(bills: Bill[]) {
  useAuthStore.setState({ user: user as never, currentWorkspaceId: 'w1', workspaces: [{ id: 'w1', name: 'W', currency: 'USD' } as Workspace] });
  useLedgerStore.setState({
    accounts: [makeChartAccount({ id: 'bank', name: 'Checking', type: 'asset', category: 'Cash' })],
    customers: [],
    invoices: [],
    vendors: [makeVendor({ id: 'v1', name: 'Paper Co' })],
    bills,
  });
}

const bill = (id: string, number: string, date: string, amountCents: number, over: Partial<Bill> = {}) =>
  makeBill({ workspaceId: 'w1', id, number, vendorId: 'v1', vendorName: 'Paper Co', status: 'approved', date, amountCents, currency: 'USD', ...over });

const click = (text: string) => act(async () => { fireEvent.click(screen.getByText(text)); });
const amountBox = () => screen.getByLabelText(/Amount/) as HTMLInputElement;

describe('Two entries that could be the same bill', () => {
  test('same vendor, currency and total, and the same number or at most 3 days apart', () => {
    const a = { id: 'a', vendorId: 'v1', number: '100', date: '2026-11-08', amountCents: 64250, currency: 'USD', status: 'approved' };
    const twin = { ...a, id: 'b', number: '101', date: '2026-11-09' };
    assert.equal(possibleDuplicateBillPairs([a, twin]).length, 1, 'a day apart, same amount');
    assert.equal(possibleDuplicateBillPairs([a, { ...a, id: 'c', number: ' 100 ', date: '2026-12-20' }]).length, 1, 'same number, any date');
    assert.equal(possibleDuplicateBillPairs([a, { ...twin, id: 'd', amountCents: 64251 }]).length, 0, 'a different amount is another bill');
    assert.equal(possibleDuplicateBillPairs([a, { ...twin, id: 'e', vendorId: 'v2' }]).length, 0, 'another vendor');
    assert.equal(possibleDuplicateBillPairs([a, { ...twin, id: 'f', currency: 'EUR' }]).length, 0, 'another currency');
    assert.equal(possibleDuplicateBillPairs([a, { ...twin, id: 'g', date: '2026-11-20' }]).length, 0, 'more than 3 days apart');
    assert.equal(possibleDuplicateBillPairs([a, { ...twin, id: 'h', status: 'void' }]).length, 0, 'a void bill is not payable');
    assert.equal(possibleDuplicateBillPairs([a, { ...twin, id: 'i', status: 'paid', amountPaidCents: 64250 }]).length, 0, 'a paid bill is not payable');
  });
});

describe('Paying a bill from its row', () => {
  beforeEach(() => {});
  afterEach(() => cleanup());

  test('says plainly what the click records and that no money leaves the bank; pays only what the bill still owes', async () => {
    seed([bill('b1', 'A-1', '2026-11-08', 4000, { amountPaidCents: 1000 })]);
    const calls = stubFetchWithBodies(200, { status: 'success', data: { paymentId: 'p1' } });
    let closed = 0;
    render(<ReceivePaymentModal isOpen onClose={() => { closed++; }} defaultDirection="made" defaultContactId="v1" defaultDocumentId="b1" />);
    await waitFor(() => assert.equal(amountBox().value, '30.00'));
    const says = document.body.textContent || '';
    assert.match(says, /This records a payment of \$30\.00 to Paper Co .* pays A-1 in full\./);
    assert.match(says, /No money leaves your bank\./);
    await click('Record & Post Payment');
    await waitFor(() => assert.equal(closed, 1));
    const post = calls.find(c => c.url === '/api/v1/payments');
    assert.ok(post, 'posted to the server');
    const body = post.body as Record<string, unknown>;
    assert.equal(body.amountCents, 3000, 'only what the bill still owes');
    assert.deepEqual(body.allocations, [{ documentId: 'b1', documentType: 'bill', amountCents: 3000 }]);
  });

  test('two open bills that could be the same bill: stops and asks, records nothing', async (t) => {
    seed([
      bill('b1', 'A-1', '2026-11-08', 4000),
      bill('b2', 'A-2', '2026-11-09', 4000),
    ]);
    const calls = stubFetchWithBodies(200, { status: 'success', data: { paymentId: 'p1' } });
    const error = t.mock.method(toast, 'error', () => 'payment-error');
    let closed = 0;
    render(<ReceivePaymentModal isOpen onClose={() => { closed++; }} defaultDirection="made" defaultContactId="v1" defaultDocumentId="b1" />);
    await waitFor(() => assert.equal(amountBox().value, '40.00'));
    // a payment that would settle both bills
    fireEvent.change(amountBox(), { target: { value: '80' } });
    await click('Apply to oldest first');
    await click('Record & Post Payment');
    await waitFor(() => assert.ok(error.mock.callCount() > 0, 'it asked the person'));
    const [message, options] = error.mock.calls[0].arguments as unknown as [string, { description?: string }];
    assert.match(message, /A-1/);
    assert.match(message, /A-2/);
    assert.match(message, /same bill/);
    assert.match(String(options?.description || ''), /which bill/i);
    assert.equal(calls.filter(c => c.url === '/api/v1/payments').length, 0, 'nothing was recorded');
    assert.equal(closed, 0, 'the dialog stays open');
  });

  test('one of the two bills alone is still paid, in full and once', async () => {
    seed([
      bill('b1', 'A-1', '2026-11-08', 4000),
      bill('b2', 'A-2', '2026-11-09', 4000),
    ]);
    const calls = stubFetchWithBodies(200, { status: 'success', data: { paymentId: 'p1' } });
    let closed = 0;
    render(<ReceivePaymentModal isOpen onClose={() => { closed++; }} defaultDirection="made" defaultContactId="v1" defaultDocumentId="b1" />);
    await waitFor(() => assert.equal(amountBox().value, '40.00'));
    await click('Record & Post Payment');
    await waitFor(() => assert.equal(closed, 1));
    const posts = calls.filter(c => c.url === '/api/v1/payments');
    assert.equal(posts.length, 1);
    assert.deepEqual((posts[0].body as Record<string, unknown>).allocations, [{ documentId: 'b1', documentType: 'bill', amountCents: 4000 }]);
  });
});
