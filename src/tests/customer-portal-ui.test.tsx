/**
 * The customer portal page (K-27): the customer's invoices with what is still due and "View and pay";
 * a dead link says so with a heading. The link control on the customer's page makes, copies and turns
 * off the link; a viewer sees a plain line that only owners, accountants and bookkeepers can share a link.
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import CustomerPortalPage from '../components/sales/CustomerPortalPage';
import CustomerPortalLink from '../components/sales/CustomerPortalLink';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useLedgerStore } from '../stores/useLedgerStore';
import { makeCustomer } from './fixtures';
import { getSupabase } from '../lib/db/client';

const realFetch = globalThis.fetch;
const answer = (status: number, body: unknown | ((method: string) => unknown)) => {
  const calls: Array<{ url: string; method: string }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method || 'GET' });
    return new Response(JSON.stringify(typeof body === 'function' ? body(init?.method || 'GET') : body), { status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return calls;
};

describe('Customer portal', () => {
  afterEach(async () => { cleanup(); globalThis.fetch = realFetch; window.history.pushState({}, '', '/'); await getSupabase().auth.dispose(); });

  test('the page lists the invoices, what is due, and View and pay', async () => {
    window.history.pushState({}, '', '/c/cp_abc');
    const calls = answer(200, { business: 'Portal Co', customer: 'Acme', currency: 'USD', owedCents: 60000, invoices: [
      { number: 'INV-1', date: '2026-09-01', dueDate: '2026-09-30', totalCents: 50000, dueCents: 40000, currency: 'USD', status: 'overdue', payPath: '/i/pay_1' },
      { number: 'INV-0', date: '2026-08-01', dueDate: '2026-08-31', totalCents: 7000, dueCents: 0, currency: 'USD', status: 'paid', payPath: '/i/pay_0' },
    ] });
    render(<CustomerPortalPage />);
    assert.ok(await screen.findByRole('heading', { level: 1, name: 'Invoices for Acme' }));
    assert.equal(calls[0].url, '/api/v1/invoices/public/portal/cp_abc');
    assert.match(screen.getByText(/Still to pay:/).textContent || '', /\$600\.00/);
    assert.equal(screen.getByRole('link', { name: 'View and pay invoice INV-1' }).getAttribute('href'), '/i/pay_1');
    assert.ok(screen.getByRole('link', { name: 'View invoice INV-0' }));
    assert.ok(screen.getByText('Overdue'));
  });

  test('summary totals never add another currency’s invoices to the books currency', async () => {
    window.history.pushState({}, '', '/c/cp_cur');
    answer(200, { business: 'Portal Co', customer: 'Acme', currency: 'USD', owedCents: 40000, invoices: [
      { number: 'INV-1', date: '2026-09-01', dueDate: '2026-09-30', totalCents: 50000, dueCents: 40000, currency: 'USD', status: 'overdue', payPath: '/i/pay_1' },
      { number: 'INV-2', date: '2026-08-01', dueDate: '2026-08-31', totalCents: 7000, dueCents: 0, currency: 'USD', status: 'paid', payPath: '/i/pay_2' },
      { number: 'INV-EUR', date: '2026-08-01', dueDate: '2026-08-31', totalCents: 900000, dueCents: 900000, currency: 'EUR', status: 'overdue', payPath: '/i/pay_3' },
    ] });
    render(<CustomerPortalPage />);
    assert.ok(await screen.findByRole('heading', { level: 1, name: 'Invoices for Acme' }));
    assert.match(screen.getByText('Total billed').parentElement?.textContent || '', /\$570\.00/);
    assert.match(screen.getByText('Paid (last 12 months)').parentElement?.textContent || '', /\$170\.00/);
  });

  test('the summary boxes name the currency they count and list other currencies in the invoices', async () => {
    window.history.pushState({}, '', '/c/cp_other_cur');
    answer(200, { business: 'Portal Co', customer: 'Acme', currency: 'USD', owedCents: 40000, invoices: [
      { number: 'INV-1', date: '2026-09-01', dueDate: '2026-09-30', totalCents: 50000, dueCents: 40000, currency: 'USD', status: 'overdue', payPath: '/i/pay_1' },
      { number: 'INV-EUR', date: '2026-08-01', dueDate: '2026-08-31', totalCents: 900000, dueCents: 900000, currency: 'EUR', status: 'overdue', payPath: '/i/pay_3' },
    ] });
    render(<CustomerPortalPage />);
    assert.ok(await screen.findByRole('heading', { level: 1, name: 'Invoices for Acme' }));
    assert.match(screen.getByText('Total billed').parentElement?.textContent || '', /\$500\.00/);
    assert.equal(
      screen.getByText('These totals include only USD invoices. Other invoices in this list use EUR.').textContent,
      'These totals include only USD invoices. Other invoices in this list use EUR.',
    );
  });

  test('a link that no longer works says so', async () => {
    window.history.pushState({}, '', '/c/cp_old');
    answer(404, { message: 'This link is not valid any more. Ask for a new one.' });
    render(<CustomerPortalPage />);
    assert.match((await screen.findByRole('alert')).textContent || '', /not valid any more/);
    assert.ok(screen.getByRole('heading', { level: 1 }));
  });

  test('on the customer page: make the link, then turn it off', async () => {
    setComponentWorkspace('bookkeeper');
    const acme = makeCustomer({ id: 'c1', name: 'Acme' });
    useLedgerStore.setState({ customers: [acme] });
    const calls = answer(200, (method: string) => ({ status: 'success', ...(method === 'POST' ? { token: 'cp_new' } : { token: '' }) }));
    render(<CustomerPortalLink customer={acme} />);
    const make = await screen.findByRole('button', { name: 'Make a portal link' });
    await act(async () => { fireEvent.click(make); });
    assert.match((await screen.findByLabelText<HTMLInputElement>('Portal link')).value, /\/c\/cp_new$/);
    assert.equal(useLedgerStore.getState().customers[0].portalToken, undefined, 'the code is not kept on the record');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn off' })); });
    assert.ok(await screen.findByRole('button', { name: 'Make a portal link' }));
    const path = '/api/v1/workspaces/component-workspace/customers/c1/portal-link';
    assert.deepEqual(calls.map(c => [c.url, c.method]), [[path, 'GET'], [path, 'POST'], [path, 'DELETE']]);
  });

  test('on the customer page: a link that exists is asked for and shown, and a failed read says so', async () => {
    setComponentWorkspace('bookkeeper');
    answer(200, { status: 'success', token: 'cp_kept' });
    render(<CustomerPortalLink customer={makeCustomer({ id: 'c1', name: 'Acme' })} />);
    assert.match((await screen.findByLabelText<HTMLInputElement>('Portal link')).value, /\/c\/cp_kept$/);
    cleanup();
    answer(403, { status: 'error', message: 'No access' });
    render(<CustomerPortalLink customer={makeCustomer({ id: 'c2', name: 'Beta' })} />);
    assert.match((await screen.findByRole('alert')).textContent || '', /could not be read/);
    assert.equal(screen.queryByRole('button', { name: 'Make a portal link' }), null, 'a link may exist: none is replaced blindly');
  });

  test('a viewer sees a plain line that only owners, accountants and bookkeepers can share a link, and nothing is asked for, even where the record still holds an old code', () => {
    setComponentWorkspace('viewer');
    const calls = answer(200, { status: 'success', token: 'cp_kept' });
    render(<CustomerPortalLink customer={makeCustomer({ id: 'c1', name: 'Acme', portalToken: 'cp_old' })} />);
    assert.ok(screen.getByText('Only owners, accountants and bookkeepers can share a portal link.'));
    assert.equal(screen.queryByLabelText('Portal link'), null);
    assert.equal(screen.queryByRole('button', { name: /portal link/i }), null);
    assert.equal(calls.length, 0);
  });
});
