/** What a first-time guest ran into on 23 Dec: each of these read as wrong or broken. */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import Sales from '../components/sales/Sales';
import Purchases from '../components/purchases/Purchases';
import { ReportProvenanceNote } from '../components/reporting/ReportProvenanceNote';
import { useBrowserProvenance, STATEMENT_COLLECTIONS } from '../hooks/useBrowserProvenance';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { useSavedViewsStore, type SavedView } from '../stores/useSavedViewsStore';
import { computeSavedViewMetrics } from '../lib/savedViewMetrics';
import { formatCurrency, getLocalDateISO } from '../lib/utils';
import type { Bill, Invoice } from '../types';
import { getSupabase } from '../lib/db/client';
import { stubFetch } from './helpers/dom';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount, makeTransaction } from './fixtures';

const realFetch = globalThis.fetch;
beforeEach(() => {
  useUIStore.setState({ language: 'en' });
  setComponentWorkspace();
  stubFetch(404);
  useLedgerStore.setState({ accounts: [], bills: [], creditNotes: [], customers: [], inventory: [], invoices: [], payments: [], recurring: [], taxRates: [], vendors: [] });
});
afterEach(async () => { cleanup(); globalThis.fetch = realFetch; useAuthStore.setState({ isGuest: false }); await getSupabase().auth.dispose(); });

/** The local day `n` days from today. */
const day = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return getLocalDateISO(d); };
const currency = () => useAuthStore.getState().workspaces.find(w => w.id === useAuthStore.getState().currentWorkspaceId)?.currency || 'USD';
const invoice = (id: string, dueDate: string, amountCents: number, status = 'sent', amountPaidCents = 0) =>
  ({ id, number: id, customerId: 'c1', customerName: 'Harbor Print Shop', date: day(-40), dueDate, amountCents, amountPaidCents, status, currency: currency(), exchangeRate: 1, items: [] }) as unknown as Invoice;
const box = (label: string) => (screen.getAllByText(label)[0].parentElement?.textContent || '').replace(/\s/g, '');

test('an invoice due today is due soon, not overdue; a part-paid one keeps its place', () => {
  markComponentCollectionsLoaded('creditNotes', 'customers', 'invoices', 'payments');
  useLedgerStore.setState({ invoices: [
    invoice('late', day(-1), 10_000), invoice('today', day(0), 20_000), invoice('month', day(30), 40_000),
    invoice('later', day(31), 80_000), invoice('part', day(5), 3_000, 'partially_paid', 1_000),
  ] });
  render(<Sales />);
  assert.ok(box('Overdue').includes(formatCurrency(10_000, currency()).replace(/\s/g, '')), box('Overdue'));
  assert.ok(box('Due in the next 30 days').includes(formatCurrency(62_000, currency()).replace(/\s/g, '')), box('Due in the next 30 days'));
});

test('a long bill list says how many bills there are, not how many are on screen', () => {
  markComponentCollectionsLoaded('bills', 'vendors', 'vendorCredits', 'payments');
  useLedgerStore.setState({ bills: Array.from({ length: 120 }, (_, i) =>
    ({ id: `b${i}`, number: `B-${i}`, vendorId: 'v1', vendorName: 'Lantern Supplies', date: day(-i), dueDate: day(10), amountCents: 500, amountPaidCents: 0, status: 'pending', currency: currency(), exchangeRate: 1, items: [] }) as unknown as Bill) });
  render(<Purchases />);
  assert.ok(screen.getByText('Showing 100 of 120 entries'));
});

const chart = [makeChartAccount({ id: 'bank', code: '1000', name: 'Operating Checking', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'van', code: '1500', name: 'Vehicles', type: 'asset', category: 'Fixed Assets' }),
  makeChartAccount({ id: 'sales', code: '4000', name: 'Sales', type: 'revenue', category: 'Revenue' }),
  makeChartAccount({ id: 'fuel', code: '6000', name: 'Fuel', type: 'expense', category: 'Expense' })];
const entry = (id: string, debit: string, credit: string, amountCents: number) =>
  makeTransaction({ id, date: day(-3), status: 'completed', lines: [{ accountId: debit, amountCents }, { accountId: credit, amountCents: -amountCents }] } as never);

test('the cash view shows what is in the bank, also for a view saved before the fix', () => {
  const old = { id: 'view-liquid-cash', name: 'Cash', isDefault: true, createdAt: '', updatedAt: '', filter: { accountTypes: ['asset'], searchTerm: 'cash bank checking operating savings', status: 'all' } } as SavedView;
  localStorage.setItem('lf_saved_views_v2_tester', JSON.stringify([old]));
  useSavedViewsStore.getState().loadViewsForWorkspace('tester');
  const view = useSavedViewsStore.getState().views[0];
  const entries = [entry('in', 'bank', 'sales', 90_000), entry('out', 'fuel', 'bank', 25_000), entry('other', 'van', 'sales', 7_000)];
  const shown = computeSavedViewMetrics(view, entries, chart);
  assert.deepEqual([shown.totalMoneyCents, shown.moneyInCents, shown.moneyOutCents, shown.matchingCount], [65_000, 90_000, 25_000, 2]);
  assert.equal(computeSavedViewMetrics(view, [entry('out', 'fuel', 'bank', 25_000)], chart).totalMoneyCents, -25_000);
});

test("a guest's report does not say the server failed, and offers no server report", () => {
  const Note = () => <ReportProvenanceNote provenance={useBrowserProvenance(STATEMENT_COLLECTIONS, true)} onRefresh={() => {}} />;
  useAuthStore.setState({ isGuest: true, user: null });
  const { unmount } = render(<Note />);
  assert.doesNotMatch(screen.getByRole('note').textContent || '', /server/i);
  unmount();
  useAuthStore.setState({ isGuest: false });
  render(<Note />);
  assert.match(screen.getByRole('note').textContent || '', /could not be loaded.*Load the full server report/);
});
