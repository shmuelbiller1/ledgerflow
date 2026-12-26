/** EASE P-22 and P-9: the cash forecast as a month, what is owed by day, and the sum of the ticked documents. */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { firstShortDay, moneyDays, monthRows } from '../areas/reports/domain/moneyCalendar';
import { MoneyCalendar } from '../areas/reports/ui/MoneyCalendar';
import CashForecast13WeekView from '../components/reporting/CashForecast13WeekView';
import DocumentBulkBar from '../components/ui/DocumentBulkBar';
import { selectionTotals } from '../lib/bulkDocuments';
import { workspaceToday, addDaysYMD } from '../lib/calendarDate';
import { cashForecast13Week, owedByDay } from '../lib/cashForecast13Week';
import { formatDate } from '../lib/utils';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { makeInvoice } from './fixtures';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { expectedMoney } from './helpers/currencyExpectations';

afterEach(cleanup);
const CURRENCY = process.env.LF_TEST_CURRENCY || 'USD';
const report = cashForecast13Week({
  asOf: '2026-01-05', homeCurrency: CURRENCY, openingCashCents: 20_000,
  invoices: [{ id: 'i1', label: 'INV-1', expectedDate: '2026-01-20', amountCents: 100_000, currency: CURRENCY, status: 'sent' },
    { id: 'i2', label: 'INV-2', expectedDate: '2025-12-20', amountCents: 5_000, currency: CURRENCY, status: 'overdue' }],
  bills: [{ id: 'b1', label: 'BILL-1', expectedDate: '2026-01-12', amountCents: 30_000, currency: CURRENCY, status: 'approved' }],
  recurring: [{ id: 'r1', label: 'Studio rent', amountCents: 10_000, frequency: 'monthly', nextOccurrence: '2026-01-10', direction: 'outflow' }],
});

test('each day has what comes in, what goes out and what is left; late money stands on the first day', () => {
  const days = moneyDays(report);
  const on = (date: string) => { const day = days.find(d => d.date === date)!; return [day.inCents, day.outCents, day.closingCents]; };
  assert.equal(days.length, 91);
  assert.deepEqual([on('2026-01-05'), on('2026-01-10'), on('2026-01-12'), on('2026-01-20')], [[5_000, 0, 25_000], [0, 10_000, 15_000], [0, 30_000, -15_000], [100_000, 0, 85_000]]);
  assert.equal(firstShortDay(days)?.date, '2026-01-12');
  assert.equal(days[90].closingCents, report.weeks[12].closingCents, 'the calendar and the weeks end alike');
});
test('a month starts on the reader’s first day of the week', () => {
  assert.deepEqual(monthRows('2026-02', 0).map(row => row.length), [7, 7, 7, 7]); // 1 February 2026 is a Sunday
  const monday = monthRows('2026-02', 1);
  assert.deepEqual([monday[0].filter(Boolean), monday.length], [['2026-02-01'], 5]);
});
test('what is owed: the deposit is off, and what is held back comes on its own day', () => {
  const invoice = { ...makeInvoice({ id: 'i', amountCents: 100_000, depositCents: 30_000, amountPaidCents: 10_000, dueDate: '2026-02-01', status: 'sent' }), retainageCents: 20_000, metadata: { retainageDueDate: '2026-06-01' } };
  assert.deepEqual(owedByDay(invoice, 'INV').map(part => [part.expectedDate, part.amountCents]), [['2026-02-01', 40_000], ['2026-06-01', 20_000]]);
  assert.deepEqual(owedByDay({ ...invoice, amountPaidCents: 70_000 }, 'INV'), []);
});
test('the calendar: the short day is named, a day opens its lines, a line opens its record', () => {
  const opened: unknown[] = [];
  useUIStore.setState({ language: 'en', openRecord: (record: unknown) => { opened.push(record); } } as never);
  render(<MoneyCalendar report={report} currency={CURRENCY} />);
  assert.equal(screen.getByText(/the money runs out/).textContent, `On ${formatDate('2026-01-12')} the money runs out: ${expectedMoney(-15_000)}.`);
  const grid = screen.getByRole('table', { name: 'Money in and out by day, January 2026' });
  fireEvent.click(within(grid).getByRole('button', { name: /^12/ }));
  fireEvent.click(within(screen.getByRole('region', { name: formatDate('2026-01-12') })).getByRole('button', { name: 'BILL-1' }));
  assert.deepEqual(opened, [{ type: 'bill', id: 'b1' }]);
  assert.equal(screen.getByRole<HTMLButtonElement>('button', { name: 'Month before' }).disabled, true);
  fireEvent.click(screen.getByRole('button', { name: 'Month after' }));
  assert.ok(screen.getByRole('table', { name: 'Money in and out by day, February 2026' }));
});
test('the forecast starts from the cash in the books that day, and a cost that comes back goes out', () => {
  setComponentWorkspace('owner');
  markComponentCollectionsLoaded('invoices', 'bills', 'recurring', 'accounts', 'transactions');
  const workspaceId = useAuthStore.getState().currentWorkspaceId, today = workspaceToday();
  const accounts = [{ id: 'bank', code: '1010', name: 'Checking', type: 'asset', category: 'Bank' }, { id: 'rent', code: '6100', name: 'Rent', type: 'expense', category: 'Operating Expenses' }, { id: 'sales', code: '4000', name: 'Sales', type: 'revenue', category: 'Revenue' }];
  const came = (id: string, date: string, cents: number) => ({ id, workspaceId, date, status: 'completed', lines: [{ accountId: 'bank', amountCents: cents }, { accountId: 'sales', amountCents: -cents }] });
  useLedgerStore.setState({ accounts, transactions: [came('t1', addDaysYMD(today, -4), 70_000), came('t2', addDaysYMD(today, 9), 500_000)], serverOpening: null, entriesClosedThrough: null, invoices: [], bills: [], truncatedCollections: {}, recurring: [{ id: 'r1', workspaceId, description: 'Studio rent', amountCents: 10_000, frequency: 'yearly', nextOccurrence: addDaysYMD(today, 3), isActive: true, template: { lines: [{ accountId: 'rent', amountCents: 10_000 }] } }] } as never);
  render(<CashForecast13WeekView />);
  assert.match(document.body.textContent || '', /what your books hold in bank and cash/);
  assert.ok(screen.getAllByRole('table')[0].textContent?.includes(expectedMoney(60_000)), 'what the books hold now, less the rent; money entered for a later day is not cash yet');
  assert.match(screen.getAllByRole('table')[1].textContent || '', /outStudio rent/i);
  act(() => { useLedgerStore.setState({ truncatedCollections: { transactions: true } } as never); });
  assert.match(screen.getByRole('alert').textContent || '', /Type what you hold/, 'some entries are missing here: no made-up cash');
  assert.equal(screen.queryAllByRole('table').length, 0);
  act(() => { useLedgerStore.setState({ serverOpening: { workspaceId, asOf: addDaysYMD(today, -4), accounts: { bank: 90_000, sales: -90_000 } } } as never); });
  assert.ok(screen.getAllByRole('table')[0].textContent?.includes(expectedMoney(80_000)), 'the server’s balance stands for the entries that are not here');
  act(() => { useLedgerStore.setState({ truncatedCollections: { transactions: true, chartAccounts: true } } as never); });
  assert.ok(screen.getByRole('alert'), 'a bank account that is not here could be missing from the sum');
});
test('the ticked documents: one sum for each currency; a draft and a paid one are not owed', () => {
  const docs = [{ id: 'a', status: 'sent', amountCents: 10_000, amountPaidCents: 4_000, currency: 'EUR' }, { id: 'b', status: 'draft', amountCents: 5_000, currency: 'EUR' }, { id: 'c', status: 'overdue', amountCents: 700 }, { id: 'd', status: 'paid', amountCents: 300 }];
  assert.deepEqual(selectionTotals(docs, 'JPY'), [{ currency: 'EUR', totalCents: 15_000, owedCents: 6_000 }, { currency: 'JPY', totalCents: 1_000, owedCents: 700 }]);
  render(<DocumentBulkBar type="invoice" noun="invoice" ids={['a', 'b']} documents={docs.slice(0, 2)} workspaceId="w1" onClear={() => undefined} />);
  assert.ok(screen.getByText('Total €150.00, still owed €60.00'));
});
