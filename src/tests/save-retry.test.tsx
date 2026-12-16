/**
 * F-8: a failed save keeps the form and offers Retry. A save that never reached the server
 * (offline, a 5xx, a cut answer) is remembered by the hook, shown on the form, and can be sent
 * again with the same input. A save the server refused (4xx), already took, or whose context went
 * stale is never offered for retry — the same input would be refused or recorded twice.
 */
import './helpers/dom';
import { afterEach, beforeEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { classifySaveFailure, type SaveFailure } from '../lib/saveRetry';
import { ServerCommandError } from '../lib/runCommand';
import { StaleDocumentCommandContextError } from '../lib/commandTransport';
import { SaveRetryBanner } from '../components/ui/SaveRetryBanner';
import Sales from '../components/sales/Sales';
import Purchases from '../components/purchases/Purchases';
import {
  captureToasts,
  serverScenarios,
  settle,
  standardChart,
  stubServer,
  WORKSPACE_A,
} from './helpers/failureHarness';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import { makeBill, makeCustomer, makeInvoice, makeVendor } from './fixtures';
import '../services/ledgerPost/postingKit';

// ---------------------------------------------------------------- classifySaveFailure

describe('F-8: classifySaveFailure', () => {
  test('a 5xx is retryable', () => {
    const failure = classifySaveFailure(new ServerCommandError(500, 'Database unavailable'), 'create', 'bills');
    assert.ok(failure);
    assert.equal(failure?.retryable, true);
    assert.equal(failure?.path, 'bills');
    assert.equal(failure?.operation, 'create');
  });

  test('a 4xx refusal is not retryable (the same input is refused again)', () => {
    assert.equal(classifySaveFailure(new ServerCommandError(422, 'This period is locked'), 'update', 'invoices', 'i1'), null);
    assert.equal(classifySaveFailure(new ServerCommandError(403, 'Not allowed'), 'update'), null);
  });

  test('a cut-off answer (the server took the write) is not retryable', () => {
    assert.equal(classifySaveFailure(new ServerCommandError(200, 'The answer from the server was cut off.', undefined, true), 'create'), null);
  });

  test('a stalled connection is retryable', () => {
    assert.equal(classifySaveFailure(new TypeError('Failed to fetch'), 'create')?.retryable, true);
    assert.equal(classifySaveFailure(new Error('The request timed out'), 'update')?.retryable, true);
  });

  test('a stale context is not retryable', () => {
    assert.equal(classifySaveFailure(new StaleDocumentCommandContextError(), 'update'), null);
  });

  test('an ordinary error (validation, permissions) is not retryable', () => {
    assert.equal(classifySaveFailure(new Error('Sign in and choose a workspace'), 'create'), null);
  });

  test('a ServerCommandError wrapped by the transport (its cause) is still classified', () => {
    // ServerCommandTransport.execute wraps HTTP failures in a plain Error with the
    // ServerCommandError as its `cause`. A 503 must still be offered for retry, and a 422 refusal
    // must still be refused, through the wrapper.
    const wrapped503 = new Error('Database unavailable', { cause: new ServerCommandError(503, 'Database unavailable') });
    assert.equal(classifySaveFailure(wrapped503, 'create', 'bills')?.retryable, true, 'a wrapped 5xx is retryable');

    const wrapped422 = new Error('This period is locked', { cause: new ServerCommandError(422, 'This period is locked') });
    assert.equal(classifySaveFailure(wrapped422, 'update', 'invoices', 'i1'), null, 'a wrapped 4xx is refused');

    const wrappedAccepted = new Error('cut off', { cause: new ServerCommandError(200, 'cut off', undefined, true) });
    assert.equal(classifySaveFailure(wrappedAccepted, 'create'), null, 'a wrapped accepted write is not retried');
  });
});

// ---------------------------------------------------------------- the banner

describe('F-8: SaveRetryBanner', () => {
  afterEach(() => { cleanup(); });

  test('shows the retry affordance only for a retryable failure', () => {
    const { rerender } = render(
      <SaveRetryBanner failure={null} onRetry={() => {}} />,
    );
    assert.equal(document.querySelector('[data-save-retry-banner]'), null);

    const retryable: SaveFailure = { operation: 'create', message: 'Failed to fetch', retryable: true, at: '2026-12-04T00:00:00Z' };
    rerender(<SaveRetryBanner failure={retryable} onRetry={() => {}} />);
    const banner = document.querySelector('[data-save-retry-banner]');
    assert.ok(banner, 'the banner is shown');
    assert.match(banner?.textContent || '', /didn't go through/);
    assert.match(banner?.textContent || '', /kept/i);
    assert.ok(screen.getByRole('button', { name: /Retry the save/ }));
  });

  test('a refusal (not retryable) shows nothing', () => {
    const refusal: SaveFailure = { operation: 'update', message: 'This period is locked', retryable: false, at: '2026-12-04T00:00:00Z' };
    const { container } = render(<SaveRetryBanner failure={refusal} onRetry={() => {}} />);
    assert.equal(container.querySelector('[data-save-retry-banner]'), null);
  });

  test('Retry calls the handler', () => {
    let retried = 0;
    const retryable: SaveFailure = { operation: 'update', message: 'Failed to fetch', retryable: true, at: '2026-12-04T00:00:00Z' };
    render(<SaveRetryBanner failure={retryable} onRetry={() => { retried += 1; }} />);
    act(() => { fireEvent.click(screen.getByRole('button', { name: /Retry the update/ })); });
    assert.equal(retried, 1);
  });
});

// ---------------------------------------------------------------- the forms

const ws = { workspaceId: WORKSPACE_A };
const value = (label: string | RegExp) => (screen.getByLabelText(label) as HTMLInputElement).value;
const type = (label: string | RegExp, text: string) => fireEvent.change(screen.getByLabelText(label), { target: { value: text } });
const DRAFT = 'Retainer, December';

function seedSales() {
  useLedgerStore.setState({
    accounts: standardChart(),
    customers: [makeCustomer({ ...ws, id: 'c1', name: 'Acme Ltd' })],
    vendors: [makeVendor({ ...ws, id: 'v1', name: 'Paper Co' })],
    invoices: [makeInvoice({
      ...ws, id: 'a-inv', number: 'INV-7', customerId: 'c1', customerName: 'Acme Ltd', status: 'sent', date: '2026-10-01', dueDate: '2026-10-31',
      amountCents: 5000, items: [{ id: 'l1', description: 'Work', quantity: 1, rateCents: 5000, amountCents: 5000, accountId: 'sales' }],
    })],
    bills: [makeBill({ ...ws, id: 'a-bill', number: 'A-1', vendorId: 'v1', status: 'pending', amountCents: 4000, date: '2026-10-01' })],
    transactions: [], creditNotes: [], vendorCredits: [], payments: [],
  });
}

function seedPurchases() {
  useLedgerStore.setState({
    accounts: standardChart(),
    vendors: [makeVendor({ ...ws, id: 'v1', name: 'Paper Co' })],
    bills: [makeBill({
      ...ws, id: 'a-bill', number: 'A-1', vendorId: 'v1', vendorName: 'Paper Co', status: 'pending', amountCents: 4000, date: '2026-10-01', dueDate: '2026-10-31',
      splits: [{ accountId: 'office', amountCents: 4000, description: 'Paper' }],
    })],
    customers: [makeCustomer({ ...ws, id: 'c1', name: 'Acme Ltd' })],
    invoices: [], transactions: [], creditNotes: [], vendorCredits: [], payments: [],
  });
}

describe('F-8: retry on the forms', () => {
  let toasts: ReturnType<typeof captureToasts>;

  beforeEach(() => {
    setComponentWorkspace('owner');
    useLedgerStore.getState().resetStore();
    toasts = captureToasts();
  });

  afterEach(async () => {
    cleanup();
    mock.restoreAll();
    getSupabase().realtime.disconnect();
    await getSupabase().auth.dispose();
  });

  test('an invoice save that never reaches the server keeps the form and retries', async () => {
    markComponentCollectionsLoaded('creditNotes', 'customers', 'invoices', 'payments');
    const server = stubServer(serverScenarios.network());
    seedSales();
    render(<Sales />);
    fireEvent.click(await screen.findByText('Add Invoice'));
    type('Customer', 'Acme Ltd');
    type('Item / Description', DRAFT);
    type(/^Rate/, '150');

    await act(async () => { fireEvent.click(screen.getByText('Save & Close')); });
    assert.ok(server.saves().length >= 1, 'the save was sent');
    // the command transport retimes one network failure itself; let it settle
    await settle(80);

    // the form stays open, its input kept, and it offers Retry
    assert.ok(screen.getByText('Save & Close'), 'the invoice dialog stays open');
    assert.equal(value('Customer'), 'Acme Ltd');
    assert.equal(value('Item / Description'), DRAFT);
    const banner = document.querySelector('[data-save-retry-banner]');
    assert.ok(banner, 'the retry banner is shown');
    assert.deepEqual(toasts.of('success'), [], 'no success');

    // the connection returns: the retry sends the identical save and it goes through
    server.answer({ status: 200, body: { status: 'success' } });
    const retryButton = document.querySelector('[data-save-retry-banner] button')!;
    await act(async () => { fireEvent.click(retryButton); });
    await settle(12);
    // the invoice save carries no success toast of its own (the form closing is the signal),
    // and no new error is shown
    assert.equal(document.querySelector('[data-save-retry-banner]'), null, 'the banner is gone');
    assert.equal(screen.queryByText('Save & Close'), null, 'the form closes after the retry went through');
    assert.deepEqual(toasts.of('error').filter(t => !/reach the server|network|failed to fetch/i.test(t)), []);

    // F-8: the retry is the same request — the same idempotency key as the first attempt, so the
    // server deduplicates it instead of recording the invoice a second time.
    // only the invoice.create saves carry the request identity (a customer.balance sync is a
    // separate, non-save call and has its own key)
    const keys = server.saves().filter(call => call.url.includes('invoice.create')).map(call => call.headers['idempotency-key']);
    assert.ok(keys.every(k => typeof k === 'string' && /^[A-Za-z0-9]{32}$/.test(k)), 'every save carries a dashless 32-char idempotency key');
    assert.equal(new Set(keys).size, 1, `the retry reuses the original idempotency key: ${JSON.stringify(keys)}`);

    // F-8: the retry replays the identical payload — the same createdAt, so the server's request-body
    // hash matches and the committed write is replayed (a fresh timestamp would make it a 409).
    const createdAts = server.saves()
      .filter(call => call.url.includes('invoice.create'))
      .map(call => (call.body as { input: { invoice: { createdAt?: string } } }).input.invoice.createdAt);
    assert.ok(createdAts.every(c => typeof c === 'string' && c.length > 0), 'every save carries a createdAt');
    assert.equal(new Set(createdAts).size, 1, `the retry reuses the original createdAt: ${JSON.stringify(createdAts)}`);
  });

  test('#194: a failed follow-up customer balance refresh is visible after the invoice save succeeds', async () => {
    markComponentCollectionsLoaded('creditNotes', 'customers', 'invoices', 'payments');
    const server = stubServer(serverScenarios.ok(), {
      isSave: call => call.url.includes('/commands/invoice.create'),
      respond: call => call.url.includes('/commands/customer.balance')
        ? { status: 500, body: { status: 'error', message: 'Database unavailable' } }
        : undefined,
    });
    seedSales();
    render(<Sales />);
    fireEvent.click(await screen.findByText('Add Invoice'));
    type('Customer', 'Acme Ltd');
    type('Item / Description', DRAFT);
    type(/^Rate/, '150');

    await act(async () => { fireEvent.click(screen.getByText('Save & Close')); });
    await settle(20);

    assert.ok(server.calls.some(call => call.url.includes('/commands/invoice.create')), 'the invoice save was sent');
    assert.ok(server.calls.some(call => call.url.includes('/commands/customer.balance')), 'the derived balance refresh was attempted');
    assert.equal(screen.queryByText('Save & Close'), null, 'the committed invoice remains a successful save');
    assert.ok(toasts.of('warning').some(message => /document was saved.*customer balance could not be refreshed/i.test(message)),
      `the stale balance is disclosed without misreporting the save: ${JSON.stringify(toasts.calls)}`);
  });

  test('a bill save that never reaches the server keeps the form and retries', async () => {
    markComponentCollectionsLoaded('bills', 'vendors', 'recurring');
    const server = stubServer(serverScenarios.network());
    seedPurchases();
    render(<Purchases />);
    fireEvent.click(await screen.findByText('Record Bill'));
    type('Vendor', 'v1');
    type('Description', DRAFT);
    type('Expense Account', 'office');
    type(/^Amount \(/, '120');

    await act(async () => { fireEvent.click(screen.getByText('Save & Close')); });
    assert.ok(server.saves().length >= 1, 'the save was sent');
    await settle(80);

    assert.ok(screen.getByText('Save & Close'), 'the bill dialog stays open');
    assert.equal(value('Vendor'), 'v1');
    assert.equal(value('Description'), DRAFT);
    assert.equal(value(/^Amount \(/), '120');
    assert.ok(document.querySelector('[data-save-retry-banner]'), 'the retry banner is shown');

    server.answer({ status: 200, body: { status: 'success' } });
    const retryButton = document.querySelector('[data-save-retry-banner] button')!;
    await act(async () => { fireEvent.click(retryButton); });
    await settle(12);
    assert.ok(toasts.of('success').length > 0, 'the retried save is announced as saved');
    assert.equal(document.querySelector('[data-save-retry-banner]'), null);
    assert.equal(screen.queryByText('Save & Close'), null);
  });

  test('saving while offline fails with the connection named, and the retry works once back online', async () => {
    markComponentCollectionsLoaded('creditNotes', 'customers', 'invoices', 'payments');
    const server = stubServer(serverScenarios.network());
    seedSales();
    render(<Sales />);
    fireEvent.click(await screen.findByText('Add Invoice'));
    type('Customer', 'Acme Ltd');
    type('Item / Description', DRAFT);
    type(/^Rate/, '150');

    // the browser says there is no connection
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    try {
      await act(async () => { fireEvent.click(screen.getByText('Save & Close')); });
      await settle(80);

      // the failure is named as a connection problem, the form stays, and Retry is offered
      const errors = toasts.of('error');
      assert.ok(errors.length > 0, 'an error is shown');
      assert.ok(errors.some(e => /reach the server|internet connection|network|offline/i.test(e)), `the error names the connection: ${JSON.stringify(errors)}`);
      assert.ok(screen.getByText('Save & Close'), 'the invoice dialog stays open');
      assert.equal(value('Item / Description'), DRAFT, 'the draft is kept');
      assert.ok(document.querySelector('[data-save-retry-banner]'), 'the retry banner is shown');

      // the connection returns: the retry sends the identical save and it goes through
      Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
      server.answer({ status: 200, body: { status: 'success' } });
      const retryButton = document.querySelector('[data-save-retry-banner] button')!;
      await act(async () => { fireEvent.click(retryButton); });
      await settle(12);
      assert.equal(document.querySelector('[data-save-retry-banner]'), null, 'the banner is gone');
      assert.equal(screen.queryByText('Save & Close'), null, 'the form closes after the retry went through');
    } finally {
      Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    }
  });

  test('a server refusal is not offered for retry (the form stays, the reason is shown)', async () => {
    markComponentCollectionsLoaded('bills', 'vendors', 'recurring');
    stubServer(serverScenarios.refused(422, 'This period is locked'));
    seedPurchases();
    render(<Purchases />);
    fireEvent.click(await screen.findByText('Record Bill'));
    type('Vendor', 'v1');
    type('Description', DRAFT);
    type('Expense Account', 'office');
    type(/^Amount \(/, '120');

    await act(async () => { fireEvent.click(screen.getByText('Save & Close')); });
    await settle(10);

    assert.ok(screen.getByText('Save & Close'), 'the bill dialog stays open');
    assert.equal(value('Description'), DRAFT, 'the draft is kept');
    assert.equal(document.querySelector('[data-save-retry-banner]'), null, 'a refusal is not retried');
    assert.ok(toasts.of('error').length > 0, 'the refusal is shown');
  });
});
