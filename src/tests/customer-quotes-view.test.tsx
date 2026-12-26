// Worked figures below are USD documents / two-decimal source data; keep their books explicit.
/**
 * A-49 / A-175, A-35, A-18 on screen: Customer quote acceptance list with Y-20 signing links on
 * Reports and on the customer portal, one-page proposals with optional items, and recurring
 * estimate schedules with drafts due.
 */
import './helpers/dom';
import { currencyBookCases } from './helpers/currencyBookCases';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import CustomerQuotesReportView from '../components/reporting/CustomerQuotesReportView';
import CustomerPortalPage from '../components/sales/CustomerPortalPage';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useAuthStore } from '../stores/useAuthStore';
import { parseCsv } from '../lib/csv';
import type { Customer, Estimate } from '../types';

const customer: Customer = {
  id: 'c-1',
  uid: 'u1',
  workspaceId: 'component-workspace',
  name: 'Northwind Studio',
};

const openEst: Estimate = {
  id: 'est-open',
  uid: 'u1',
  workspaceId: 'component-workspace',
  number: 'EST-101',
  customerId: 'c-1',
  customerName: 'Northwind Studio',
  date: '2026-08-01',
  expiryDate: '2026-11-01',
  status: 'sent',
  amountCents: 150000,
  createdAt: '2026-08-01',
  lines: [
    { description: 'Core implementation', quantity: 1, unitPriceCents: 100000, amountCents: 100000 },
    { description: 'Extended training', quantity: 1, unitPriceCents: 50000, amountCents: 50000 },
  ],
};

function captureCsvDownloads() {
  let blob: Blob | undefined;
  let clickCount = 0;
  const createObjectURL = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
  const revokeObjectURL = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
  const anchorClick = Object.getOwnPropertyDescriptor(HTMLAnchorElement.prototype, 'click');
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: (value: Blob) => { blob = value; return 'blob:customer-quotes'; } });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => {} });
  Object.defineProperty(HTMLAnchorElement.prototype, 'click', { configurable: true, value: () => { clickCount++; } });
  return {
    get blob() { return blob; },
    get clickCount() { return clickCount; },
    restore() {
      if (createObjectURL) Object.defineProperty(URL, 'createObjectURL', createObjectURL);
      else Reflect.deleteProperty(URL, 'createObjectURL');
      if (revokeObjectURL) Object.defineProperty(URL, 'revokeObjectURL', revokeObjectURL);
      else Reflect.deleteProperty(URL, 'revokeObjectURL');
      if (anchorClick) Object.defineProperty(HTMLAnchorElement.prototype, 'click', anchorClick);
      else Reflect.deleteProperty(HTMLAnchorElement.prototype, 'click');
    },
  };
}

function deferFetch(rejectOnAbort = false) {
  let started = false;
  let signal: AbortSignal | undefined;
  let resolveResponse: (response: Response) => void = () => {};
  globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
    started = true;
    signal = init?.signal || undefined;
    return new Promise<Response>((resolve, reject) => {
      resolveResponse = resolve;
      if (rejectOnAbort) {
        if (signal?.aborted) reject(new DOMException('The request was aborted', 'AbortError'));
        else signal?.addEventListener('abort', () => reject(new DOMException('The request was aborted', 'AbortError')), { once: true });
      }
    });
  }) as typeof fetch;
  return {
    get started() { return started; },
    get signal() { return signal; },
    resolve: (response: Response) => resolveResponse(response),
  };
}

describe('Customer quotes, proposals and recurring estimates screen (A-49 / A-175 + A-35 + A-18)', () => {
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    setComponentWorkspace('owner', 'USD');
    markComponentCollectionsLoaded('estimates', 'customers', 'recurring');
    useDataNeedsStore.setState({ failed: {} as never });
    useLedgerStore.setState({
      estimates: [openEst],
      customers: [customer],
      truncatedCollections: {},
    });
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = realFetch;
    window.history.pushState({}, '', '/');
  });

  test('quote-state filters and follow-up drafts respect expiry without sending or changing records', () => {
    useLedgerStore.setState({ customers: [{ ...customer, name: 'לקוח Studio' }] });
    const original = useLedgerStore.getState().estimates;
    render(<CustomerQuotesReportView />);
    fireEvent.change(screen.getByLabelText('Assessment date'), { target: { value: '2026-10-15' } });
    const draft = screen.getByLabelText('Follow-up draft for EST-101') as HTMLTextAreaElement;
    assert.match(draft.value, /Hello לקוח Studio/);
    assert.match(draft.value, /validity runs through Nov 01, 2026/);
    assert.equal(draft.readOnly, true);
    fireEvent.change(screen.getByLabelText('Quote state'), { target: { value: 'signed' } });
    assert.equal(screen.queryByLabelText('Follow-up draft for EST-101'), null);
    fireEvent.change(screen.getByLabelText('Quote state'), { target: { value: 'expired' } });
    fireEvent.change(screen.getByLabelText('Assessment date'), { target: { value: '2026-11-02' } });
    assert.match((screen.getByLabelText('Follow-up draft for EST-101') as HTMLTextAreaElement).value, /ended on Nov 01, 2026; please contact us for an updated quote/);
    assert.equal(useLedgerStore.getState().estimates, original);
  });

  test('creates quote signing links through the server, separates optional proposal items, and starts a recurring schedule at its next date', async () => {
    const token = `es_${'d'.repeat(48)}`;
    const calls: Array<{ url: string; method: string }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), method: init?.method || 'GET' });
      return new Response(JSON.stringify({ status: 'success', token }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    render(<CustomerQuotesReportView />);
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Assessment date'), { target: { value: '2026-10-15' } });
    });

    assert.equal(screen.queryByLabelText('Signing link'), null, 'reading the estimate list does not expose its signing token');
    fireEvent.click(screen.getByRole('button', { name: 'Ask the customer to sign estimate EST-101' }));
    await waitFor(() => assert.match((screen.getByLabelText('Signing link') as HTMLInputElement).value, new RegExp(`/e/${token}$`)));

    let exported: Blob | undefined;
    const createObjectURL = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    const revokeObjectURL = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
    const anchorClick = Object.getOwnPropertyDescriptor(HTMLAnchorElement.prototype, 'click');
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: (blob: Blob) => { exported = blob; return 'blob:customer-quotes'; } });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => {} });
    Object.defineProperty(HTMLAnchorElement.prototype, 'click', { configurable: true, value: () => {} });
    try {
      fireEvent.click(screen.getByRole('button', { name: /download csv/i }));
      await waitFor(() => assert.ok(exported, 'the CSV is downloaded after its server-issued signing link is fetched'));
      assert.ok((await exported!.text()).includes(`/e/${token}`));
      assert.equal(calls.length, 2, 'the row action and CSV export both use the server endpoint');
      assert.ok(calls.every(call => call.method === 'POST' && call.url.includes('/estimates/est-open/sign-link')));
    } finally {
      if (createObjectURL) Object.defineProperty(URL, 'createObjectURL', createObjectURL);
      else Reflect.deleteProperty(URL, 'createObjectURL');
      if (revokeObjectURL) Object.defineProperty(URL, 'revokeObjectURL', revokeObjectURL);
      else Reflect.deleteProperty(URL, 'revokeObjectURL');
      if (anchorClick) Object.defineProperty(HTMLAnchorElement.prototype, 'click', anchorClick);
      else Reflect.deleteProperty(HTMLAnchorElement.prototype, 'click');
    }

    // Mark the second line item as optional in the one-page proposal builder (A-35)
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Optional item Extended training'));
    });
    const proposalPre = screen.getByLabelText('One-page proposal text');
    assert.match(proposalPre.textContent || '', /Extended training \(optional\)/);
    assert.match(proposalPre.textContent || '', /Total: 1000\.00 USD/);
    assert.match(proposalPre.textContent || '', /Optional items would add 500\.00 USD \(1500\.00 USD with them\)/);

    // A schedule set up on 2026-10-15 for an estimate of 2026-08-01 starts at its next date, 2026-11-01:
    // no draft for the months already gone by (CC-04)
    assert.match(document.body.textContent || '', /Nov 01, 2026/);
    assert.match(document.body.textContent || '', /Draft quotes due now:\s*0/);
  });

  test('historical CSV exports even when today’s live signing endpoint rejects the expired estimate', async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response(JSON.stringify({ message: 'This estimate has expired. Ask for a new one.' }), {
        status: 409,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;
    const capture = captureCsvDownloads();
    try {
      render(<CustomerQuotesReportView />);
      fireEvent.change(screen.getByLabelText('Assessment date'), { target: { value: '2026-10-15' } });
      fireEvent.click(screen.getByRole('button', { name: /download csv/i }));
      await waitFor(() => assert.ok(capture.blob, 'historical quote details still download'));
      assert.equal(calls, 1, 'the report still attempts the live signing link once');
      const rows = parseCsv(await capture.blob!.text());
      assert.equal(rows[1][0], 'EST-101');
      assert.equal(rows[1][8], 'open', 'the quote state is evaluated on the selected historical date');
      assert.equal(rows[1][9], '', 'an unavailable live link is blank rather than aborting the CSV');
      assert.equal(capture.clickCount, 1);
    } finally {
      capture.restore();
    }
  });

  test('a refreshed auth session cannot download a pending CSV response from the previous session', async () => {
    const pending = deferFetch(); // deliberately ignores abort; the response must still be scope-checked
    const capture = captureCsvDownloads();
    try {
      render(<CustomerQuotesReportView />);
      fireEvent.change(screen.getByLabelText('Assessment date'), { target: { value: '2026-10-15' } });
      fireEvent.click(screen.getByRole('button', { name: /download csv/i }));
      await waitFor(() => assert.equal(pending.started, true));
      const buttonBeforeRefresh = screen.getByRole('button', { name: /preparing csv/i });
      const initiatingUser = useAuthStore.getState().user!;
      await act(async () => { useAuthStore.getState().setUser(initiatingUser); });
      assert.equal(buttonBeforeRefresh.isConnected, true, 'the same user and workspace keep the report mounted');
      assert.equal(pending.signal?.aborted, true, 'a new auth session cancels the pending request');
      await act(async () => {
        pending.resolve(new Response(JSON.stringify({ token: `es_${'f'.repeat(48)}` }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }));
      });
      await waitFor(() => assert.equal((screen.getByRole('button', { name: /download csv/i }) as HTMLButtonElement).disabled, false));
      assert.equal(capture.clickCount, 0, 'a bearer link from the old session is never put in a downloaded file');
      assert.equal(capture.blob, undefined);
    } finally {
      capture.restore();
    }
  });

  test('a different user selecting the same workspace aborts a pending CSV when its component unmounts', async () => {
    const pending = deferFetch(true);
    const capture = captureCsvDownloads();
    try {
      render(<CustomerQuotesReportView />);
      fireEvent.change(screen.getByLabelText('Assessment date'), { target: { value: '2026-10-15' } });
      fireEvent.click(screen.getByRole('button', { name: /download csv/i }));
      await waitFor(() => assert.equal(pending.started, true));
      const initiatingUser = useAuthStore.getState().user!;
      await act(async () => {
        useAuthStore.setState({ user: { ...initiatingUser, uid: 'another-user' } });
      });
      assert.equal(useAuthStore.getState().currentWorkspaceId, 'component-workspace', 'the other user is in the same workspace');
      assert.equal(pending.signal?.aborted, true, 'unmounting the initiating report aborts its request');
      assert.equal(capture.clickCount, 0, 'no file is downloaded into the other user’s session');
    } finally {
      capture.restore();
    }
  });

  test('customer portal page renders open quotes with their /e/<signToken> accept link', async () => {
    window.history.pushState({}, '', '/c/cp_northwind');
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          business: 'Portal Co',
          customer: 'Northwind Studio',
          customerId: 'c-1',
          currency: 'USD',
          owedCents: 0,
          invoices: [],
          // the portal uses the real date, so this quote must never expire (the fixture's 2026-11-01 did)
          estimates: [{ ...openEst, expiryDate: '2999-12-31', signToken: 'es_northwind_portal_fixture' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch;

    render(<CustomerPortalPage />);
    const acceptLink = await screen.findByRole('link', { name: 'Review and accept quote EST-101' });
    assert.equal(acceptLink.getAttribute('href'), '/e/es_northwind_portal_fixture');
  });
});


// Additional books coverage; the historical USD worked examples above remain unchanged.
for (const { currency, input } of currencyBookCases) {
  test(`${currency} quote proposal retains its currency and amount after optional-item selection`, () => {
    setComponentWorkspace('owner', currency); markComponentCollectionsLoaded('estimates', 'customers', 'recurring');
    useDataNeedsStore.setState({ failed: {} as never });
    useLedgerStore.setState({ estimates: [{ ...openEst, amountCents: 12345,
      lines: [{ description: 'Matrix service', quantity: 1, unitPriceCents: 12345, amountCents: 12345 }] }], customers: [customer], truncatedCollections: {} });
    try {
      render(<CustomerQuotesReportView />);
      fireEvent.change(screen.getByLabelText('Assessment date'), { target: { value: '2026-10-15' } });
      assert.ok(screen.getByLabelText('One-page proposal text').textContent?.includes(`Total: ${input} ${currency}`));
      assert.ok(screen.getByRole('button', { name: 'Ask the customer to sign estimate EST-101' }));
    } finally { cleanup(); }
  });
}
