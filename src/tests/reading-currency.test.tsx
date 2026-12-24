/**
 * ANY-9: a report read in another currency. One rate, the one of the report's last day, turns every printed figure of
 * the books' currency; nothing is stored and a rate is never guessed.
 */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Reports from '../components/reporting/Reports';
import { fetchReadingRate, rateDay, readingFormatter, typedRate } from '../lib/readingCurrency';
import { formatCurrency } from '../lib/moneyFormat';
import { getLocalDateISO } from '../lib/utils';
import { makeTransaction } from './fixtures';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';

const realFetch = globalThis.fetch;
const before = [useAuthStore.getState(), useLedgerStore.getState(), useUIStore.getState()] as const;
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  window.history.pushState({}, '', '/');
  useAuthStore.setState(before[0], true); useLedgerStore.setState(before[1], true); useUIStore.setState(before[2], true);
});

test('amounts take the other currency with its own decimals; an amount in a third currency stays as it is', () => {
  assert.equal(readingFormatter('USD', 'EUR', 0.5)(10_01, 'USD'), formatCurrency(5_01, 'EUR'));
  assert.equal(readingFormatter('USD', 'JPY', 150)(10_00, 'USD'), formatCurrency(1500, 'JPY'));
  assert.equal(readingFormatter('USD', 'KWD', 0.3)(10_00, 'USD'), formatCurrency(3_000, 'KWD'));
  assert.equal(readingFormatter('JPY', 'USD', 0.01)(-1000, null), formatCurrency(-10_00, 'USD'), 'no currency named is the books\' own');
  assert.equal(readingFormatter('USD', 'EUR', 0.5)(10_00, 'GBP'), formatCurrency(10_00, 'GBP'));
});

test('the rate is that of the last day, not of a day to come, and only a number above zero counts', async () => {
  assert.equal(rateDay('2026-03-31', '2026-05-01'), '2026-03-31');
  assert.equal(rateDay('2026-12-31', '2026-05-01'), '2026-05-01');
  assert.deepEqual(['0.9', ' 1.25 ', '', '0', '-1', 'x'].map(typedRate), [0.9, 1.25, null, null, null, null]);
  const asked: string[] = [];
  globalThis.fetch = (async (url: string) => { asked.push(String(url)); return Response.json({ success: false }); }) as typeof fetch;
  assert.equal(await fetchReadingRate('USD', 'EUR', '2026-03-31', '2026-05-01'), null, 'no rate is no rate');
  await fetchReadingRate('USD', 'EUR', '2026-05-01', '2026-05-01');
  assert.match(asked[0], /historical\?date=2026-03-31&source=USD&currencies=EUR/);
  assert.match(asked[1], /live\?source=USD&currencies=EUR/);
});

/** One sale of 1,000.00 with the label value `north`, in dollar books, and a rate service that answers `quotes`. */
function books(quotes: Record<string, number> | null, ownCurrency?: string) {
  setComponentWorkspace('owner', 'USD');
  markComponentCollectionsLoaded('invoices', 'bills', 'transactions', 'accounts', 'budgets', 'journalEntries');
  const ws = useAuthStore.getState().getCurrentWorkspace()!;
  useAuthStore.setState({ workspaces: [{ ...ws, dimensions: [{ id: 'branch', name: 'Branch' }] }] as never });
  const today = getLocalDateISO();
  useLedgerStore.setState({
    invoices: [], bills: [], budgets: [],
    accounts: [{ id: 'sales', name: 'Sales', type: 'income' }, { id: 'bank', name: 'Bank', type: 'asset' }] as never,
    transactions: [makeTransaction({ id: 'sale', workspaceId: ws.id, date: today, status: 'completed', totalAmountCents: 1000_00,
      lines: [{ accountId: 'sales', accountName: 'Sales', amountCents: -1000_00, dimensions: { branch: 'north' } }, { accountId: 'bank', accountName: 'Bank', amountCents: 1000_00 }] })],
    dimensionNodes: [{ id: 'north', dimensionId: 'branch', description: 'North', ...(ownCurrency ? { defaultCurrency: ownCurrency } : {}) }] as never,
  });
  const asked: string[] = [];
  globalThis.fetch = (async (url: string) => {
    asked.push(String(url));
    if (String(url).includes('/currency/')) return quotes ? Response.json({ success: true, quotes }) : Response.json({ success: false });
    if (String(url).includes('/reports/by-label')) return Response.json({ columns: [{ value: 'north', netIncome: 1000_00 }] });
    return Response.json({}, { status: 404 });
  }) as typeof fetch;
  return asked;
}
const show = (report: string) => act(async () => { useUIStore.setState({ activeReportTab: report } as never); render(<Reports />); });

test('the profit and loss is shown in the chosen currency, says so, and goes back', async () => {
  books({ USDEUR: 0.5 });
  await show('pnl');
  await waitFor(() => assert.ok(screen.getAllByText(formatCurrency(1000_00, 'USD')).length > 0));
  assert.equal(screen.queryByTestId('reading-currency-note'), null, 'nothing is said in the books\' own currency');
  const picker = screen.getByRole('combobox', { name: 'Show in currency' });
  await act(async () => { fireEvent.change(picker, { target: { value: 'EUR' } }); });
  await waitFor(() => assert.ok(screen.getAllByText(formatCurrency(500_00, 'EUR')).length > 0));
  assert.equal(screen.queryAllByText(formatCurrency(1000_00, 'USD')).length, 0, 'no figure is left behind in dollars');
  assert.match(screen.getByTestId('reading-currency-note').textContent!, /Shown in EUR at 1 USD = 0\.5 EUR.*estimate: the books.*stay in USD/);
  await act(async () => { fireEvent.change(picker, { target: { value: 'USD' } }); });
  assert.ok(screen.getAllByText(formatCurrency(1000_00, 'USD')).length > 0);
});

test('without a rate the report stays in its own currency until the person types one', async () => {
  books(null);
  await show('pnl');
  await act(async () => { fireEvent.change(screen.getByRole('combobox', { name: 'Show in currency' }), { target: { value: 'JPY' } }); });
  await waitFor(() => assert.match(screen.getByTestId('reading-currency-note').textContent!, /No rate for JPY/));
  assert.ok(screen.getAllByText(formatCurrency(1000_00, 'USD')).length > 0);
  await act(async () => { fireEvent.change(screen.getByRole('textbox', { name: '1 USD in JPY' }), { target: { value: '150' } }); });
  assert.ok(screen.getAllByText(formatCurrency(150_000, 'JPY')).length > 0);
  assert.match(screen.getByTestId('reading-currency-note').textContent!, /the rate you typed/);
});

test('a label value with a currency of its own opens in it; one without opens in the books\' own', async () => {
  books({ USDEUR: 0.5 }, 'EUR');
  await show('label-value');
  await waitFor(() => assert.equal(screen.getByTestId('label-value-profit').textContent, formatCurrency(500_00, 'EUR')));
  await act(async () => { fireEvent.change(screen.getByRole('combobox', { name: 'Show in currency' }), { target: { value: 'USD' } }); });
  assert.equal(screen.getByTestId('label-value-profit').textContent, formatCurrency(1000_00, 'USD'), 'the person\'s choice wins');
  cleanup();
  const asked = books({ USDEUR: 0.5 });
  await show('label-value');
  await waitFor(() => assert.equal(screen.getByTestId('label-value-profit').textContent, formatCurrency(1000_00, 'USD')));
  assert.equal(asked.some(url => url.includes('/currency/')), false, 'no rate is asked for');
});

test('a report about documents in several currencies does not offer it', async () => {
  books({ USDEUR: 0.5 });
  await show('ar-aging');
  assert.equal(screen.queryByRole('combobox', { name: 'Show in currency' }), null);
});
