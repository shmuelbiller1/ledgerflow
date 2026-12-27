/** What is owed is one figure: in the lists, on the overview, in the lender's package and in the books (#1659 "Reports agree"). */
import { stubFetch } from './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Purchases from '../components/purchases/Purchases';
import { holdsMoney } from '../lib/accountUtils';
import { booksOverview } from '../lib/booksOverview';
import { billsDueThisWeek } from '../lib/dashboardOverview';
import { buildLenderReadyPackage } from '../lib/lenderReadyPackage';
import { computeBalanceSheet } from '../server/reports/computeReports';
import { openBaseCents } from '../server/reports/partyReports';
import { isCashAccount } from '../lib/txFilters';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import type { Bill, ChartAccount, Invoice, Payment, Transaction, Vendor, VendorCredit } from '../types';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';

const realFetch = globalThis.fetch;
const make = <T,>(row: Partial<T>) => ({ workspaceId: 'component-workspace', uid: 'test-user', ...row }) as T;
const supplier = make<Vendor>({ id: 'v1', name: 'Saltmarsh', balanceCents: 99_900 });
const bill = (row: Partial<Bill>) => make<Bill>({ id: 'b1', number: 'B-1', vendorId: 'v1', vendorName: 'Saltmarsh', date: '2026-11-01', dueDate: '2026-11-22', status: 'approved', currency: 'USD', amountCents: 50_000, ...row });

beforeEach(() => {
  useUIStore.setState({ language: 'en' });
  setComponentWorkspace('owner', 'USD');
  markComponentCollectionsLoaded('bills', 'payments', 'recurring', 'vendorCredits', 'vendors');
  useLedgerStore.setState({ accounts: [], bills: [bill({})], payments: [], recurring: [], vendorCredits: [], vendors: [supplier], truncatedCollections: {}, isDataTruncated: false });
});
afterEach(() => { cleanup(); globalThis.fetch = realFetch; useLedgerStore.setState({ truncatedCollections: {}, isDataTruncated: false }); });

test('the suppliers list shows what the bills, credits and payments say, not the number stored on the supplier', () => {
  stubFetch(404);
  useLedgerStore.setState({
    payments: [make<Payment>({ id: 'p1', contactId: 'v1', direction: 'made', status: 'posted', date: '2026-11-03', amountCents: 12_000, currency: 'USD', allocations: [{ documentId: 'b1', documentType: 'bill', amountCents: 12_000 }] } as Partial<Payment>)],
    vendorCredits: [make<VendorCredit>({ id: 'k1', vendorId: 'v1', date: '2026-11-04', status: 'open', currency: 'USD', amountCents: 3_000, remainingCents: 3_000 } as Partial<VendorCredit>)],
  });
  render(<Purchases />);
  fireEvent.click(screen.getByRole('button', { name: 'Vendors (1)' }));
  assert.ok(screen.getAllByText('$350.00').length > 0, '500 less 120 paid and 30 credited');
  assert.equal(screen.queryByText('$999.00'), null);
});

test('with only a part of a long list of bills in the browser, the suppliers list shows the answer of the server', async () => {
  const asked = stubFetch(200, { vendorRows: [{ vendorId: 'v1', balanceCents: 7_654_300 }] });
  useLedgerStore.setState({ truncatedCollections: { bills: true }, isDataTruncated: true });
  render(<Purchases />);
  fireEvent.click(screen.getByRole('button', { name: 'Vendors (1)' }));
  await waitFor(() => assert.ok(screen.getAllByText('$76,543.00').length > 0));
  assert.ok(asked.some(url => url.includes('/api/v1/reports/party-balances?')));
});

test('the bills due this week are added up in the currency of the books', () => {
  const due = billsDueThisWeek([
    bill({ id: 'home', amountCents: 10_000 }),
    bill({ id: 'yen', currency: 'JPY', exchangeRate: 0.0065, amountCents: 100_000 }),
    bill({ id: 'dinar', currency: 'KWD', exchangeRate: 3.25, amountCents: 20_000, amountPaidCents: 10_000, status: 'partially_paid' }),
  ], '2026-11-20', 'USD');
  // 100.00 + 100,000 yen at 0.0065 = 650.00 + half of 20.000 dinar at 3.25 = 32.50
  assert.equal(due.totalCents, 10_000 + 65_000 + 3_250);
  assert.deepEqual(due.bills.map(b => [b.id, b.currency, b.amountDueCents]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))), [['dinar', 'KWD', 10_000], ['home', 'USD', 10_000], ['yen', 'JPY', 100_000]]);
});

test('the open part of a document in another currency is its total less its settled part, as the books hold it', () => {
  // 1.01 at 1.5 is 1.515, held as 1.52; 0.50 of it is 0.75: the books still hold 0.77, while 0.51 by itself is 0.765
  const doc = { amountCents: 101, amountPaidCents: 50, exchangeRate: 1.5, currency: 'EUR' };
  assert.equal(openBaseCents(doc, 'USD'), 152 - 75);
  const three = { amountCents: 103, amountPaidCents: 100, exchangeRate: 1.17, currency: 'EUR' };
  // 1.2051 is held as 1.21, 1.17 of it is settled: 0.04 is left, though 0.03 by itself is 0.0351
  assert.equal(openBaseCents(three, 'USD'), 4);
  assert.equal(openBaseCents({ ...doc, amountPaidCents: 101 }, 'USD'), 0);
  assert.equal(openBaseCents({ amountCents: 900, depositCents: 100, amountPaidCents: 300 }, 'USD'), 500);
  // 1.01 at 1.5 is held as 1.52; paid in three parts of 0.34, 0.33 and 0.33, each rounded on its own: 0.51 + 0.50 + 0.50 = 1.51
  // cleared, so 0.01 is left in the books (converting the 1.00 settled as one part said 0.02). The document now says what the
  // records cleared, and a pack with settlement rows gives the same figure through the cleared base.
  const parts = { amountCents: 101, amountPaidCents: 100, settledByRecordsCents: 100, settledByRecordsBaseCents: 151, exchangeRate: 1.5, currency: 'EUR' };
  assert.equal(openBaseCents(parts, 'USD'), 1);
  assert.equal(openBaseCents({ amountCents: 101, exchangeRate: 1.5, currency: 'EUR' }, 'USD', 1, 151), 1);
  assert.equal(openBaseCents({ ...doc, amountPaidCents: 50, settledByRecordsCents: 50, settledByRecordsBaseCents: 75 }, 'USD'), 152 - 75);
  // two parts a and b settled before documents stored their cleared base: 0.33 + 0.33 is 0.99 converted once;
  // the last part came after with the true rest, 1.52 − 0.50 − 0.50 = 0.52, so the books cleared 1.51 of 1.52,
  // but nothing is owed, so the open amount is 0, never one smallest unit
  const before = { amountCents: 101, amountPaidCents: 66, settledByRecordsCents: 66, exchangeRate: 1.5, currency: 'EUR' };
  assert.equal(openBaseCents(before, 'USD'), 152 - 99);
  assert.equal(openBaseCents({ ...before, amountPaidCents: 101, settledByRecordsCents: 101, settledByRecordsBaseCents: 151 }, 'USD'), 0);
});

test('a cost called "Cash short or over" and a loan from the bank are not money', () => {
  const chart = [
    { id: 'bank', name: 'Main account', type: 'asset', category: 'Bank', balanceCents: 500_000 },
    { id: 'short', name: 'Cash Short or Over', type: 'expense', balanceCents: 3_600 },
    { id: 'loan', name: 'Bank loan', type: 'liability', balanceCents: 200_000 },
    { id: 'sales', name: 'Sales', type: 'income', balanceCents: 0 },
  ] as ChartAccount[];
  const overview = booksOverview({ transactions: [], accounts: chart, currency: 'USD', today: '2026-11-30', days: 30 });
  assert.equal(overview.cashCents, 500_000);
  assert.deepEqual(chart.filter(holdsMoney).map(a => a.id), ['bank']);
  // a cost is never offered as the account money is paid from
  assert.deepEqual(chart.filter(isCashAccount).map(a => a.id), ['bank', 'loan']);
});

const accounts = [
  { id: 'bank', code: '1010', name: 'Bank', type: 'asset', category: 'Cash', openingBalanceCents: 80_000 },
  { id: 'ar', code: '1200', name: 'Accounts Receivable', type: 'asset', category: 'Receivables' },
  { id: 'loan', code: '2500', name: 'Loan', type: 'liability', openingBalanceCents: 50_000 },
  { id: 'capital', code: '3000', name: 'Capital', type: 'equity', openingBalanceCents: 30_000 },
  { id: 'sales', code: '4000', name: 'Sales', type: 'income' },
] as ChartAccount[];
const entry = (id: string, date: string, lines: Array<[string, number]>) => ({ id, workspaceId: 'w', date, status: 'posted', description: id, lines: lines.map(([accountId, amountCents]) => ({ accountId, amountCents })) }) as unknown as Transaction;
const lender = (more: { transactions: Transaction[]; invoices?: Invoice[]; settlementAllocations?: Parameters<typeof buildLenderReadyPackage>[0]['settlementAllocations'] }, to: string) => buildLenderReadyPackage({
  workspace: { id: 'w', name: 'Lark', currency: 'USD' }, period: { from: '2026-10-01', to }, generatedAt: '2026-12-31T00:00:00Z', accounts, invoices: [], bills: [], payments: [], auditLogs: [], ...more,
});

test("the lender's package counts the opening balances kept on the accounts, as the balance sheet does", () => {
  const transactions = [entry('sale', '2026-10-05', [['bank', 20_000], ['sales', -20_000]])];
  const { summary } = lender({ transactions }, '2026-10-31'), sheet = computeBalanceSheet(accounts, transactions, '2026-10-31', undefined, 'USD');
  assert.deepEqual([summary.totalAssetsCents, summary.totalLiabilitiesCents, summary.totalEquityWithRetainedCents, summary.balancedBalanceSheet], [100_000, 50_000, 50_000, true]);
  assert.deepEqual([sheet.totalAssets, sheet.totalLiabilities, sheet.totalEquity + sheet.netIncome], [100_000, 50_000, 50_000]);
});

test("an invoice that was paid twice on the day asked for lowers what is owed in the lender's package, as in the books", () => {
  const invoice = (id: string, amountCents: number, amountPaidCents: number) => make<Invoice>({ id, number: id, customerId: 'c', customerName: 'Fernhollow', date: '2026-10-01', dueDate: '2026-10-10', status: amountPaidCents ? 'paid' : 'sent', currency: 'USD', amountCents, amountPaidCents });
  // paid on the 5th and again on the 8th; the first payment was taken back in November
  const settled = (sourceId: string, date: string, amountCents: number) => ({ documentId: 'A', documentType: 'invoice' as const, date, amountCents, kind: 'payment', sourceType: 'payment', sourceId });
  const settlementAllocations = [settled('p1', '2026-10-05', 40_000), settled('p2', '2026-10-08', 40_000), settled('p1', '2026-11-20', -40_000)];
  const asked = { transactions: [], invoices: [invoice('A', 40_000, 40_000), invoice('B', 90_000, 0)], settlementAllocations };
  assert.equal(lender(asked, '2026-10-31').summary.openReceivablesCents, 50_000);
  assert.equal(lender(asked, '2026-11-30').summary.openReceivablesCents, 90_000);
});
