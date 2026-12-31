/**
 * CA-30: a customer is asked for a part of an invoice now. Worked figures (minor units): an invoice for 100,000; a first
 * half is asked for → the pay link asks 50,000; 20,000 is paid → 30,000 is still asked; 50,000 paid → the request is
 * over and the link asks for the rest. With 10,000 held back and no day, the link asks 90,000, then the 10,000.
 */
import { stubFetchWithBodies } from './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ASKED_UNTIL, askedCents, askedUntilFor, payNowCents } from '../areas/sales/domain/paymentRequest';
import { AskForPart } from '../areas/sales/ui/AskForPart';
import PublicInvoicePage from '../components/sales/PublicInvoicePage';
import { freshCopy } from '../lib/freshCopy';
import { getSupabase } from '../lib/db/client';
import { useAuthStore } from '../stores/useAuthStore';
import { useUIStore } from '../stores/useUIStore';
import { makeInvoice } from './fixtures';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { expectedMoney, moneyMatcher } from './helpers/currencyExpectations';

const DAY = '2026-03-10';
const originalFetch = globalThis.fetch;
const books = () => useAuthStore.getState().getCurrentWorkspace()?.currency || 'USD';
const invoice = (over: Record<string, unknown> = {}) => makeInvoice({ id: 'inv-1', number: 'INV-1', amountCents: 100_000, amountPaidCents: 0, status: 'sent', workspaceId: 'component-workspace', currency: books(), ...over });

beforeEach(() => { setComponentWorkspace('owner'); useUIStore.setState({ language: 'en' }); });
afterEach(async () => { cleanup(); globalThis.fetch = originalFetch; await getSupabase().auth.dispose(); });

describe('what the pay link asks for', () => {
  test('a first half, less what is paid in between, then the rest', () => {
    const metadata = { [ASKED_UNTIL]: askedUntilFor(invoice(), 50_000) };
    assert.deepEqual([0, 20_000, 50_000, 80_000, 100_000].map(amountPaidCents => {
      const at = invoice({ metadata, amountPaidCents });
      return [askedCents(at), payNowCents(at, DAY)];
    }), [[50_000, 50_000], [30_000, 30_000], [0, 50_000], [0, 20_000], [0, 0]]);
  });

  test('a second part is counted from what is settled that day', () => {
    const half = invoice({ amountPaidCents: 40_000 });
    const metadata = { [ASKED_UNTIL]: askedUntilFor(half, 25_000) };
    assert.equal(askedCents(invoice({ amountPaidCents: 40_000, metadata })), 25_000);
    assert.equal(askedCents(invoice({ amountPaidCents: 40_000, metadata: { [ASKED_UNTIL]: askedUntilFor(half, 0) } })), 0, 'taken back');
  });

  test('never more than is due, also when the invoice went down; a damaged value asks for all', () => {
    const metadata = { [ASKED_UNTIL]: 50_000 };
    assert.equal(askedCents(invoice({ amountCents: 30_000, metadata })), 30_000);
    for (const bad of ['50000', -1, 0.5, null]) assert.equal(payNowCents(invoice({ metadata: { [ASKED_UNTIL]: bad } }), DAY), 100_000);
  });

  test('what is held back is not asked for before its day; when only that is left it can be paid', () => {
    assert.equal(payNowCents(invoice({ retainageCents: 10_000 }), DAY), 90_000);
    assert.equal(payNowCents(invoice({ retainageCents: 10_000, metadata: { retainageDueDate: DAY } }), DAY), 100_000);
    assert.equal(payNowCents(invoice({ retainageCents: 10_000, amountPaidCents: 90_000 }), DAY), 10_000);
  });

  test('a copy of the invoice does not carry the request', () => {
    assert.equal(askedCents(freshCopy(invoice({ metadata: { [ASKED_UNTIL]: 50_000 } })) as never), 0);
  });
});

describe('asking on the invoice', () => {
  const show = (canEdit = true) => render(<AskForPart invoice={invoice({ amountPaidCents: 20_000 }) as never} invLabel="Invoice INV-1" currency={books()} canEdit={canEdit} />);

  test('a part is typed and saved as how much is settled by then', async () => {
    const calls = stubFetchWithBodies(200, { success: true });
    show();
    fireEvent.click(screen.getByRole('button', { name: /Edit Amount asked for now on Invoice INV-1/ }));
    const box = screen.getByLabelText('Amount asked for now on Invoice INV-1');
    const { inputMoney } = await import('./helpers/currencyExpectations');
    fireEvent.change(box, { target: { value: inputMoney(30_000) } });
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
    await waitFor(() => assert.ok(calls.some(c => JSON.stringify(c.body || '').includes(`"${ASKED_UNTIL}":50000`)), JSON.stringify(calls)));
  });

  test('more than is due is refused with the amount that is due', async () => {
    const calls = stubFetchWithBodies(200, { success: true });
    show();
    fireEvent.click(screen.getByRole('button', { name: /Edit Amount asked for now/ }));
    const box = screen.getByLabelText('Amount asked for now on Invoice INV-1');
    const { inputMoney } = await import('./helpers/currencyExpectations');
    fireEvent.change(box, { target: { value: inputMoney(80_001) } });
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
    assert.ok(screen.getByText(moneyMatcher(`Enter an amount up to ${expectedMoney(80_000)}, which is what is due.`)));
    assert.equal(calls.filter(c => c.method !== 'GET').length, 0);
  });

  test('a person who may only look has no box', () => {
    show(false);
    assert.equal(screen.queryByRole('button'), null);
    assert.ok(screen.getByText('All that is due'));
  });
});

describe('the page the customer opens', () => {
  const opened = async (over: Record<string, unknown>) => {
    const calls = stubFetchWithBodies(200, { invoice: { ...invoice({ paymentToken: 'tok', currency: 'EUR' }), remainingBalanceCents: 100_000, payOnline: true, ...over } });
    window.history.pushState({}, '', '/i/tok');
    render(<PublicInvoicePage />);
    await waitFor(() => screen.getByRole('heading', { name: 'Invoice INV-1' }));
    return calls;
  };
  const bodyOf = async (calls: Awaited<ReturnType<typeof opened>>, name: string) => {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
    await waitFor(() => assert.ok(calls.some(c => c.method === 'POST')));
    return calls.find(c => c.method === 'POST')!.body;
  };

  test('asks for the part and says what is due in all', async () => {
    const calls = await opened({ payNowCents: 50_000 });
    assert.match(document.body.textContent || '', /Amount due €1,000\.00/);
    assert.match(document.body.textContent || '', /To pay now: €500\.00/);
    assert.deepEqual(await bodyOf(calls, 'Pay €500.00 by card'), { paymentMethod: 'card' });
  });

  test('the customer may pay all of it at once', async () => {
    assert.deepEqual(await bodyOf(await opened({ payNowCents: 50_000 }), 'Pay all of it: €1,000.00'), { paymentMethod: 'card', whole: true });
  });

  test('a part the card company cannot take exactly: the whole invoice can still be paid', async () => {
    const calls = await opened({ currency: 'KWD', payNowCents: 5_001, payPartOnline: false });
    assert.match(document.body.textContent || '', /To pay now/);
    assert.equal(screen.queryByRole('button', { name: /Pay all of it/ }), null);
    const [button] = screen.getAllByRole('button', { name: /^Pay .*100\.000.* by card$/ });
    assert.deepEqual(await bodyOf(calls, button.textContent || ''), { paymentMethod: 'card', whole: true });
  });

  test('without a request there is one button for all that is due', async () => {
    await opened({ payNowCents: 100_000 });
    assert.ok(screen.getByRole('button', { name: 'Pay €1,000.00 by card' }));
    assert.equal(screen.queryByRole('button', { name: /Pay all of it/ }), null);
    assert.doesNotMatch(document.body.textContent || '', /To pay now/);
  });
});
