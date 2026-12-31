/**
 * Review fixes on TB-3/TB-24:
 *  - a by-entity statement drops a scoped payment's saved unapplied fields (EUR 150 with 100 allocated
 *    and 56 unapplied credits the USD statement 110, not 166);
 *  - unapplied credits match older saved allocations to paymentAllocations rows per document;
 *  - month-end closing waits for the books health check and says when it could not finish;
 *  - the cash forecast note and screen text name customer and vendor credits as well as invoices and bills.
 */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { scopeStatementDocuments } from '../lib/statementByEntity';
import { computeStatement } from '../server/reports/computeReports';
import { unappliedPaymentCredits } from '../areas/accounting/domain/unappliedPayments';
import { runCashForecast } from '../areas/reports/server/cashForecastTool';
import { CashForecast13WeekPanel } from '../components/reporting/CashForecast13WeekView';
import { cashForecast13Week } from '../lib/cashForecast13Week';
import MonthEndCloseView from '../components/ledger/MonthEndCloseView';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useAuthStore } from '../stores/useAuthStore';
import { getSupabase } from '../lib/db/client';
import type { Invoice, Payment } from '../types';

test('a scoped statement payment credits only its allocated part, not saved unapplied fields', () => {
  const customer = { id: 'c1', name: 'Northwind', workspaceId: 'ws' } as never;
  const invoice = { id: 'INV-A', number: 'INV-A', customerId: 'c1', workspaceId: 'ws', date: '2026-03-10', amountCents: 11000,
    status: 'sent', lines: [{ dimensions: { world: 'Entity A' } }] } as unknown as Invoice;
  const payment = { id: 'PAY-EUR', contactId: 'c1', contactName: 'Northwind', workspaceId: 'ws', direction: 'received', status: 'posted',
    date: '2026-03-20', amountCents: 15000, currency: 'EUR', exchangeRate: 1.1, paymentExchangeRate: 1.12,
    allocations: [{ documentId: 'INV-A', documentType: 'invoice', amountCents: 10000 }],
    unappliedCents: 5000, unappliedBaseCents: 5600 } as unknown as Payment;
  const scoped = scopeStatementDocuments({ invoices: [invoice], bills: [], payments: [payment], credits: [] }, 'Entity A', 'world', { homeCurrency: 'USD' });
  assert.equal('unappliedCents' in (scoped.payments[0] as object), false, 'no saved unapplied cash');
  assert.equal('unappliedBaseCents' in (scoped.payments[0] as object), false, 'no saved unapplied base');
  const statement = computeStatement(customer, scoped.invoices, [], scoped.payments, '2026-03-01', '2026-03-31', 'customer', undefined, 'USD');
  const paymentRow = statement.entries.find(e => e.type === 'Payment');
  assert.equal(paymentRow?.creditCents, 11000, 'only the 100 EUR allocated part, at the booked rate 1.10');
  assert.equal(statement.endingBalanceCents, 0);
});

test('unapplied credits count saved allocations on documents that have no ledger row', () => {
  const credits = unappliedPaymentCredits({
    side: 'ar', baseCurrency: 'USD', asOf: '2026-06-30', controlAccountIds: new Set(['ar']),
    payments: [{
      id: 'p1', direction: 'received', status: 'completed', paymentDate: '2026-06-01', currency: 'USD',
      amountCents: 100000, unappliedCents: 0, unappliedBaseCents: 0, advanceAccountId: 'ar', customerId: 'c1',
      allocations: [
        { documentId: 'inv1', documentType: 'invoice', amountCents: 60000 },
        { documentId: 'inv2', documentType: 'invoice', amountCents: 40000 },
      ],
    }],
    transactions: [{
      id: 'tx1', date: '2026-06-01', status: 'completed', currency: 'USD',
      metadata: { paymentId: 'p1' }, lines: [{ accountId: 'ar', amountCents: -100000 }, { accountId: 'bank', amountCents: 100000 }],
    }],
    allocations: [{
      sourceType: 'payment', sourceId: 'p1', documentId: 'inv2', documentType: 'invoice', kind: 'settlement',
      amountCents: 40000, baseClearedCents: 40000, date: '2026-06-01',
    }],
  });
  assert.deepEqual(credits, [], 'a fully applied payment has no unapplied credit');
});

test('the cash forecast tool note names customer credit notes and vendor credits', async () => {
  const rows: Record<string, Array<Record<string, unknown>>> = {
    chartAccounts: [], transactions: [], invoices: [], bills: [], recurring: [], creditNotes: [], vendorCredits: [],
  };
  const snap = (name: string) => rows[name].map(row => ({ id: String(row.id), exists: true, data: () => ({ ...row }) }));
  const query = (name: string) => ({
    where: () => query(name), limit: () => query(name),
    get: async () => { const docs = snap(name); return { docs, size: docs.length }; },
  });
  const db = { collection: (name: string) => ({ where: () => query(name), doc: (id: string) => ({ get: async () => ({ exists: false, id, data: () => undefined }) }) }) };
  const answer = await runCashForecast(db as never, { workspaceId: 'ws', workspace: { currency: 'USD', timezone: 'UTC' }, currency: 'USD' }, { asOfDate: '2026-01-05', openingCashCents: 0, weeks: 1 });
  assert.match(answer.note, /customer credit note and vendor credit/i);
});

test('the cash forecast screen text names customer credit notes and vendor credits', async () => {
  const report = cashForecast13Week({ asOf: '2026-01-05', homeCurrency: 'USD', openingCashCents: 0, invoices: [], bills: [], recurring: [] });
  render(<CashForecast13WeekPanel report={report} currency="USD" asOf="2026-01-05" onAsOfChange={() => undefined} openingCashText="0" onOpeningCashChange={() => undefined} />);
  assert.match(screen.getByText(/not a prediction/).textContent || '', /customer credit notes and vendor credits/);
  cleanup();
});

describe('month-end close waits for the health check', () => {
  beforeEach(() => {
    useLedgerStore.setState({ truncatedCollections: {}, isDataTruncated: false });
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/registry/month-end-checklist')) return Response.json({ metadata: { agreements: [] } });
      return new Response(JSON.stringify(url.includes('/rest/v1/') ? [] : null), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
  });
  afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

  const open = (loaded: Parameters<typeof markComponentCollectionsLoaded>, failed: Record<string, string> = {}) => {
    const ws = setComponentWorkspace('owner');
    useAuthStore.setState({ workspaces: [ws] });
    markComponentCollectionsLoaded(...loaded);
    if (Object.keys(failed).length) useDataNeedsStore.setState(s => ({ failed: { ...s.failed, ...failed } }));
    render(<MonthEndCloseView />);
    fireEvent.change(screen.getByLabelText('Month'), { target: { value: '2026-05' } });
  };
  const closeButton = () => screen.getByRole('button', { name: 'Close May 2026' }) as HTMLButtonElement;

  test('closing stays disabled while the health check is loading', async () => {
    open(['accounts', 'assets', 'bankLines', 'bills', 'creditNotes', 'invoices', 'journalEntries', 'transactions', 'vendorCredits']);
    await waitFor(() => assert.ok(screen.getByText("Checking the books' health before the close…")));
    assert.equal(closeButton().disabled, true);
  });

  test('closing stays disabled and says so when the health check could not finish', async () => {
    open(['accounts', 'assets', 'bankLines', 'bills', 'creditNotes', 'invoices', 'journalEntries', 'transactions', 'vendorCredits', 'customers', 'inventory', 'payments', 'recurring', 'vendors'], { payments: 'offline' });
    await waitFor(() => assert.ok(screen.getByRole('alert')));
    assert.match(screen.getByRole('alert').textContent || '', /health check could not finish/i);
    assert.equal(closeButton().disabled, true);
  });
});
