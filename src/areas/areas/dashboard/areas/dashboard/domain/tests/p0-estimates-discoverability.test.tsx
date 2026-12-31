import './helpers/dom';
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Sales from '../components/sales/Sales';
import EstimatesView from '../components/sales/EstimatesView';
import { DAILY_TOOL_IDS, DAILY_TOOL_LABELS, navigationFor } from '../config/businessNavigation';
import { APP_TABS } from '../config/registry';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { getSupabase } from '../lib/db/client';
import { stubFetch, stubFetchWithBodies } from './helpers/dom';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import type { Estimate } from '../types';

/**
 * #1333 P0.1–P0.2: a fresh customer finds Estimates in the ordinary Sales workflow, the
 * conversion actions say what they do, and the invoice a conversion made is one click away.
 * The screen, data and route are the existing ones — these tests pin the wiring, not a copy.
 */

beforeEach(() => {
  useUIStore.setState({ language: 'en', focusRecord: null, activeTab: 'sales' });
  setComponentWorkspace();
  stubFetch(404);
  useLedgerStore.setState({ accounts: [], bills: [], creditNotes: [], customers: [], inventory: [], invoices: [], payments: [], recurring: [], taxRates: [], vendors: [], estimates: [] });
});
afterEach(async () => { cleanup(); await getSupabase().auth.dispose(); });

const estimate = (fields: Partial<Estimate> = {}): Estimate => ({
  id: 'est-1', uid: 'test-user', workspaceId: 'component-workspace', customerId: 'cust-1', customerName: 'Acme',
  number: 'EST-1', amountCents: 100_00, date: '2026-12-01', expiryDate: '2026-12-31', status: 'draft',
  currency: 'USD', lines: [], createdAt: '2026-12-01T00:00:00Z', ...fields,
} as Estimate);

test('estimates is an everyday tool: in DAILY_TOOL_IDS, not advanced, with a sidebar label', () => {
  assert.ok(DAILY_TOOL_IDS.includes('estimates'), 'the tester who quotes prices must see it without Pro mode');
  assert.equal(navigationFor('estimates').isAdvanced, false);
  assert.equal(DAILY_TOOL_LABELS.estimates.en, 'Estimates & Quotes');
  assert.equal(DAILY_TOOL_LABELS.estimates.he, 'הצעות מחיר');
  const tab = APP_TABS.find(t => t.id === 'estimates');
  assert.ok(tab, 'the standalone route stays registered for bookmarks and deep links');
  assert.equal(tab!.isAdvanced, false, 'the sidebar shows it in ordinary mode');
  assert.equal(tab!.groupId, 'money_in', 'it sits with Sales');
});

test('Sales offers an Estimates tab that mounts the existing estimates screen', async () => {
  markComponentCollectionsLoaded('creditNotes', 'customers', 'invoices', 'payments', 'estimates');
  render(<Sales />);
  assert.ok(screen.getByRole('button', { name: 'Invoices' }));
  fireEvent.click(screen.getByRole('button', { name: 'Estimates' }));
  // the existing screen (lazy-loaded): its own header and New Estimate action
  assert.ok(await screen.findByRole('button', { name: 'New Estimate' }, { timeout: 5000 }));
  assert.ok(screen.getByRole('heading', { name: 'Estimates & Quotes' }));
  // the invoice-aging tiles are invoice summary, not part of the estimates workflow
  assert.equal(screen.queryByText('Total owed to you'), null);
  // and the header's primary action does not open an invoice form from the estimates tab
  assert.equal(screen.queryByRole('button', { name: 'Add Invoice' }), null);
});

test('Sales sub-tab changes confirm before discarding an unsaved estimate draft', async () => {
  markComponentCollectionsLoaded('creditNotes', 'customers', 'invoices', 'payments', 'estimates');
  render(<Sales />);
  fireEvent.click(screen.getByRole('button', { name: 'Estimates' }));
  fireEvent.click(await screen.findByRole('button', { name: 'New Estimate' }, { timeout: 5000 }));
  fireEvent.change(screen.getByLabelText('Description / Project Scope'), { target: { value: 'Draft proposal' } });

  const originalConfirm = window.confirm;
  const prompts: string[] = [];
  let allowLeave = false;
  window.confirm = ((message?: string) => { prompts.push(String(message)); return allowLeave; }) as typeof window.confirm;
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Invoices' }));
    assert.equal(prompts.length, 1, 'switching away asks about the dirty form');
    assert.equal(screen.getByRole('button', { name: 'Estimates' }).getAttribute('aria-pressed'), 'true', 'declining keeps the estimate screen mounted');
    assert.equal((screen.getByLabelText('Description / Project Scope') as HTMLInputElement).value, 'Draft proposal');

    allowLeave = true;
    fireEvent.click(screen.getByRole('button', { name: 'Invoices' }));
    fireEvent.click(screen.getByRole('button', { name: 'Estimates' }));
    assert.equal(screen.queryByLabelText('Description / Project Scope'), null, 'after confirming discard, reopening does not restore the unsaved form');
  } finally {
    window.confirm = originalConfirm;
  }
});

test('a quote offers a labelled Convert to invoice action, not a bare Convert', () => {
  stubFetchWithBodies(200, []);
  markComponentCollectionsLoaded('customers', 'estimates');
  useLedgerStore.setState({ estimates: [estimate()] });
  render(<EstimatesView />);
  const convert = screen.getByRole('button', { name: /Convert to invoice/ });
  assert.match(convert.textContent || '', /Convert to invoice/);
  assert.equal(screen.queryByRole('button', { name: 'Convert' }), null, 'no unlabelled Convert');
  // the preview action carries visible words, not only an icon
  const preview = screen.getByRole('button', { name: 'Preview PDF for estimate EST-1' });
  assert.match(preview.textContent || '', /Preview/);
});

test('a converted estimate opens the draft invoice it became through the record link', () => {
  stubFetchWithBodies(200, []);
  markComponentCollectionsLoaded('customers', 'estimates');
  useLedgerStore.setState({ estimates: [estimate({ status: 'converted', convertedInvoiceId: 'inv-made-9' })] });
  render(<EstimatesView />);
  const open = screen.getByRole('button', { name: 'Open the draft invoice for estimate EST-1' });
  fireEvent.click(open);
  const ui = useUIStore.getState();
  assert.deepEqual(ui.focusRecord, { type: 'invoice', id: 'inv-made-9' });
  assert.equal(ui.activeTab, 'sales', 'it lands on Sales where the invoice record page opens');
  // no second conversion is offered once the estimate is converted
  assert.equal(screen.queryByRole('button', { name: /Convert to invoice/ }), null);
});

test('an expired quote offers no Convert to invoice action', () => {
  stubFetchWithBodies(200, []);
  markComponentCollectionsLoaded('customers', 'estimates');
  useLedgerStore.setState({ estimates: [estimate({ status: 'expired' })] });
  render(<EstimatesView />);
  assert.equal(screen.queryByRole('button', { name: /Convert to invoice/ }), null);
  assert.match(document.body.textContent || '', /expired/i);
});

test('the conversion is one request that cannot fire twice: a single estimate.convert while it is in flight', async () => {
  markComponentCollectionsLoaded('customers', 'estimates', 'payments', 'invoices');
  useLedgerStore.setState({ estimates: [estimate()] });
  const requests: string[] = [];
  let releaseConvert: (() => void) | undefined;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    requests.push(url);
    if (url.endsWith('/next-number')) return new Response(JSON.stringify({ number: 'INV-42' }), { status: 200 });
    if (url.includes('/commands/estimate.convert')) {
      await new Promise<void>(resolve => { releaseConvert = resolve; });
      return new Response(JSON.stringify({
        status: 'ok', command: 'estimate.convert', replayed: false,
        data: { estimateId: 'est-1', invoiceId: 'inv-new', invoiceNumber: 'INV-42', created: true },
      }), { status: 200 });
    }
    return new Response(JSON.stringify({}), { status: 200 });
  }) as typeof fetch;
  try {
    render(<EstimatesView />);
    const convert = screen.getByRole('button', { name: /Convert to invoice/ }) as HTMLButtonElement;
    fireEvent.click(convert);
    await waitFor(() => assert.match(convert.textContent || '', /Converting/));
    assert.equal(convert.disabled, true, 'a second click cannot start a second conversion');
    fireEvent.click(convert);
    releaseConvert?.();
    // the invoice and the quote's stage travel in ONE request — the two-write sequence is gone
    await waitFor(() => assert.equal(requests.filter(url => url.includes('/commands/estimate.convert')).length, 1,
      'exactly one estimate.convert per conversion'));
    assert.equal(requests.filter(url => url.includes('/commands/invoice.create')).length, 0,
      'the separate invoice.create write no longer exists');
    assert.equal(requests.filter(url => url.includes('/commands/estimate.status')).length, 0,
      'the separate estimate.status write no longer exists');
    // the busy state clears; the row still reads from the store, which the app's subscription updates
    await waitFor(() => assert.equal(convert.disabled, false));
  } finally {
    globalThis.fetch = realFetch;
  }
});
