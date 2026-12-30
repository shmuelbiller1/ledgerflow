/**
 * F-11: input (purchase) tax on bills. A bill can carry its supplier tax, the tax account and whether it
 * is recoverable. Recoverable tax posts as its own line and the bill total (A/P) stays the same;
 * non-recoverable tax stays in the expense; a bill with no tax posts exactly as before. Refusals name
 * the problem, and the tax summary and P&L/balance sheet read the split from the posted lines.
 */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { postBillLedger } from '../services/ledgerPost/billPosting';
import { computeBalanceSheet, computeProfitAndLoss } from '../server/reports/computeReports';
import { taxSummaryReport } from '../server/services/registeredComplianceReports';
import { billInputTaxProblem, defaultBillTaxAccount } from '../areas/purchases/domain/billInputTax';
import { purchaseTaxClaimable } from '../lib/tax/purchaseTax';
import BillModal, { type BillDraft } from '../components/purchases/BillModal';
import BillRecordPage from '../components/purchases/BillRecordPage';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { getSupabase } from '../lib/db/client';
import { makeBill, makeChartAccount, makeVendor } from './fixtures';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { stubFetch } from './helpers/dom';
import type { Transaction, Workspace } from '../types';
import '../services/ledgerPost/postingKit';

const vendor = makeVendor({ id: 'v1', name: 'Paper Co' });
const expense = makeChartAccount({ id: 'exp', code: '5000', name: 'Office supplies', type: 'expense', category: 'Expense' });
const utilities = makeChartAccount({ id: 'util', code: '6200', name: 'Utilities', type: 'expense', category: 'Expense' });
const ap = makeChartAccount({ id: 'ap', code: '2000', name: 'Accounts Payable', type: 'liability', category: 'Payables' });
const bank = makeChartAccount({ id: 'bank', code: '1000', name: 'Checking', type: 'asset', category: 'Cash' });
const vatA = makeChartAccount({ id: 'vatA', code: '1400', name: 'Input Tax A', type: 'asset', category: 'Tax' });
const vatB = makeChartAccount({ id: 'vatB', code: '1410', name: 'Input Tax B', type: 'asset', category: 'Tax' });
const accounts = [ap, expense, utilities, vatA, vatB, bank];
const workspace = { id: 'w1', name: 'Homes', currency: 'USD' } as Workspace;

const postingContext = () => ({ accounts, workspaces: [workspace], lockDate: null, transactions: [], uid: 'u1' });
const realFetch = globalThis.fetch;

async function postedBill(bill: Record<string, unknown>) {
  const posted: Array<{ lines: Array<{ accountId: string; amountCents: number; description?: string }> }> = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    posted.push(...JSON.parse(String(init?.body)).transactions);
    return new Response(JSON.stringify({ status: 'ok' }), { status: 200 });
  }) as typeof fetch;
  try {
    await postBillLedger('b1', { id: 'b1', number: 'B-1', vendorName: 'Paper Co', date: '2026-05-10', status: 'approved', currency: 'USD', ...bill } as never, 'w1', 'u1', undefined, postingContext());
  } finally {
    globalThis.fetch = realFetch;
  }
  return posted[0];
}

describe('F-11: posting input tax on a bill', () => {
  test('recoverable tax posts net to the expense and tax to the chosen tax account as its own line; A/P keeps the bill total and the entry balances', async () => {
    const entry = await postedBill({
      amountCents: 11700, taxAmountCents: 1700, taxRate: 17, taxVersion: 2, taxTreatment: 'standard',
      taxAccountId: 'vatB', taxRecoverable: true,
      splits: [{ accountId: 'util', amountCents: 10000, description: 'Power' }],
    });
    const byAccount = (id: string) => entry.lines.filter(l => l.accountId === id).reduce((sum, l) => sum + l.amountCents, 0);
    assert.equal(byAccount('util'), 10000, 'expense is net of recoverable tax');
    assert.equal(byAccount('vatB'), 1700, 'tax goes to the tax account chosen on the bill');
    assert.equal(byAccount('vatA'), 0, 'the first/default tax account is not used when the bill chose another');
    assert.equal(byAccount('ap'), -11700, 'Accounts Payable is credited the unchanged bill total');
    assert.equal(entry.lines.reduce((sum, l) => sum + l.amountCents, 0), 0, 'debits equal credits');
    assert.equal(entry.lines.length, 3, 'expense, tax and A/P lines');
  });

  test('not recoverable tax stays inside the expense, with no tax line', async () => {
    const entry = await postedBill({
      amountCents: 11700, taxAmountCents: 1700, taxRate: 17, taxVersion: 2, taxTreatment: 'standard',
      taxAccountId: 'vatB', taxRecoverable: false,
      splits: [{ accountId: 'util', amountCents: 10000, description: 'Power' }],
    });
    const byAccount = (id: string) => entry.lines.filter(l => l.accountId === id).reduce((sum, l) => sum + l.amountCents, 0);
    assert.equal(byAccount('util'), 11700, 'the whole bill total is expense');
    assert.equal(byAccount('vatB') + byAccount('vatA'), 0, 'no tax line');
    assert.equal(byAccount('ap'), -11700);
    assert.equal(entry.lines.reduce((sum, l) => sum + l.amountCents, 0), 0);
  });

  test('a bill with no tax posts exactly as before the change', async () => {
    const entry = await postedBill({
      amountCents: 10000, taxVersion: 2, taxTreatment: 'standard',
      splits: [{ accountId: 'exp', amountCents: 10000, description: 'Paper' }],
    });
    assert.deepEqual(entry.lines.map(l => [l.accountId, l.amountCents]), [['exp', 10000], ['ap', -10000]]);
    assert.equal(entry.lines.reduce((sum, l) => sum + l.amountCents, 0), 0);
  });

  test('an explicit bill recoverable choice wins over the country rule; an old bill keeps the rule', () => {
    const us = { currency: 'USD', timezone: 'America/New_York', taxProfiles: { books: { place: { country: 'US' } } } };
    assert.equal(purchaseTaxClaimable(us, { date: '2026-05-10', taxAmountCents: 400 } as never), false, 'US sales tax is not claimable by default');
    assert.equal(purchaseTaxClaimable(us, { date: '2026-05-10', taxAmountCents: 400, taxRecoverable: true } as never), true, 'a bill that says recoverable is recoverable');
    assert.equal(purchaseTaxClaimable({ currency: 'EUR' }, { date: '2026-05-10', taxAmountCents: 400, taxRecoverable: false } as never), false, 'a bill that says not recoverable stays in the expense');
  });

  test('refusals name the problem: tax above the total, a non-tax account, and tax with no expense line', async () => {
    await assert.rejects(postedBill({ amountCents: 1000, taxAmountCents: 1200, taxVersion: 2, taxRecoverable: true, splits: [{ accountId: 'util', amountCents: 1000 }] }),
      /tax is more than the bill total/);
    await assert.rejects(postedBill({ amountCents: 1170, taxAmountCents: 170, taxVersion: 2, taxAccountId: 'util', taxRecoverable: true, splits: [{ accountId: 'util', amountCents: 1000 }] }),
      /chosen tax account is not a tax account/);
    await assert.rejects(postedBill({ amountCents: 1170, taxAmountCents: 170, taxVersion: 2, taxAccountId: 'vatB', taxRecoverable: true, splits: [] }),
      /tax needs at least one expense line/);

    assert.equal(billInputTaxProblem({ taxCents: 101, totalCents: 100, splits: [{ accountId: 'util', amountCents: 100 }], accounts }), 'taxAboveTotal');
    assert.equal(billInputTaxProblem({ taxCents: 10, totalCents: 110, splits: [{ accountId: 'util', amountCents: 100 }], taxAccountId: 'exp', accounts }), 'taxAccountNotTax');
    assert.equal(billInputTaxProblem({ taxCents: 10, totalCents: 110, splits: [], taxAccountId: 'vatB', accounts }), 'taxWithoutExpense');
    assert.equal(billInputTaxProblem({ taxCents: 10, totalCents: 110, splits: [{ accountId: 'util', amountCents: 100 }], taxAccountId: 'vatB', accounts }), undefined);
    assert.equal(defaultBillTaxAccount(accounts, { 'tax paid': 'vatB' })?.id, 'vatB', 'the books mapping is filled in when it is a tax account');
    assert.equal(defaultBillTaxAccount(accounts, { 'tax paid': 'exp' })?.id, 'vatA', 'otherwise the first purchase tax account is filled in');
  });
});

describe('F-11: tax summary, profit and loss, and balance sheet', () => {
  test('input tax from bills shows beside output tax with the net position, in the books currency', async () => {
    const invoice = { id: 'inv1', workspaceId: 'w1', status: 'sent', date: '2026-05-12', currency: 'USD', exchangeRate: 1, amountCents: 12000, taxAmountCents: 2000, taxRateName: 'VAT 20%' };
    const recoverableBill = { id: 'b1', workspaceId: 'w1', status: 'approved', date: '2026-05-10', currency: 'USD', exchangeRate: 1, amountCents: 11700, taxAmountCents: 1700, taxRateName: 'VAT 17%', taxRecoverable: true };
    const costBill = { id: 'b2', workspaceId: 'w1', status: 'approved', date: '2026-05-11', currency: 'USD', exchangeRate: 1, amountCents: 5400, taxAmountCents: 400, taxRateName: 'US Sales Tax', taxRecoverable: false };
    const docs: Record<string, unknown[]> = { invoices: [invoice], creditNotes: [], bills: [recoverableBill, costBill], vendorCredits: [] };
    const db = { collection: (name: string) => ({ where: () => ({ get: async () => ({ docs: (docs[name] || []).map(d => ({ id: (d as { id: string }).id, data: () => d })) }) }) }) };
    const ctx = { scope: { workspaceId: 'w1', baseCurrency: 'USD' }, db, workspaceData: { defaultAccountMappings: {}, currency: 'USD' } } as never;
    const result = await taxSummaryReport.compute(ctx, { startDate: '2026-05-01', endDate: '2026-05-31' });
    const meta = result.metadata as Record<string, number>;
    assert.equal(meta.outputTaxCents, 2000);
    assert.equal(meta.inputTaxCents, 1700, 'only recoverable input tax is input tax');
    assert.equal(meta.netTaxLiabilityCents, 300);
    const rows = result.rows.map(row => row.cells);
    assert.ok(rows.some(cells => cells.direction === 'Output Tax (Sales)' && cells.taxCents === 2000));
    assert.ok(rows.some(cells => cells.direction === 'Input Tax (Purchases)' && cells.taxName === 'VAT 17%' && cells.taxCents === -1700));
  });

  test('profit and loss shows expense net of recoverable tax; the balance sheet keeps the bill payable and the tax asset', async () => {
    const entry = await postedBill({
      amountCents: 11700, taxAmountCents: 1700, taxRate: 17, taxVersion: 2, taxTreatment: 'standard',
      taxAccountId: 'vatB', taxRecoverable: true,
      splits: [{ accountId: 'util', amountCents: 10000, description: 'Power' }],
    });
    const tx = { id: 'tx1', workspaceId: 'w1', date: '2026-05-10', description: 'Paper Co bill', status: 'completed', lines: entry.lines } as unknown as Transaction;
    const pl = computeProfitAndLoss(accounts, [tx], '2026-05-01', '2026-05-31', 'USD');
    assert.equal(pl.expense.accounts.util.balance, 10000, 'expense is net of the 17.00 input tax');
    assert.equal(pl.expense.total, 10000);
    const bs = computeBalanceSheet(accounts, [tx], '2026-05-31', undefined, 'USD');
    assert.equal(bs.liabilities.ap, 11700, 'the bill is still owed in full');
    assert.equal(bs.assets.vatB, 1700, 'the input tax is an asset');
    assert.equal(bs.netIncome, -10000);
    assert.equal(bs.isBalanced, true);
  });
});

function setupBill(initialBill?: Record<string, unknown>) {
  const saved: BillDraft[] = [];
  render(<BillModal isOpen onClose={() => {}} onSave={b => { saved.push(b); }} vendors={[vendor]} accounts={[expense, vatA, vatB]} initialBill={initialBill as never} />);
  return saved;
}
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const click = (text: string) => act(async () => { fireEvent.click(screen.getByText(text)); });

function fillBill(amount = '100') {
  fireEvent.change(screen.getByLabelText('Vendor'), { target: { value: 'v1' } });
  type(screen.getByLabelText('Description'), 'Paper');
  fireEvent.change(screen.getByLabelText('Expense Account'), { target: { value: 'exp' } });
  type(screen.getByLabelText(/^Amount \(/), amount);
  fireEvent.change(screen.getByLabelText('Tax'), { target: { value: 'gst' } });
}

describe('F-11: bill form and saved bill split', () => {
  beforeEach(() => {
    stubFetch(404);
    useAuthStore.setState({ currentWorkspaceId: 'w1', workspaces: [{ id: 'w1', name: 'W', currency: 'USD', defaultAccountMappings: { 'tax paid': 'vatA' } } as unknown as Workspace] });
    useLedgerStore.setState({
      bills: [], transactions: [], accounts: [expense, vatA, vatB], vendors: [vendor],
      taxRates: [{ id: 'gst', uid: 'u', workspaceId: 'w1', name: 'GST', rate: 10, type: 'Sales', createdAt: '2026-01-01' }],
    });
  });
  afterEach(async () => { cleanup(); globalThis.fetch = realFetch; getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

  test('the form shows the tax it will post before saving; the tax account is filled in by default; saving keeps the bill total', async () => {
    const saved = setupBill();
    fillBill();
    const preview = await screen.findByTestId('bill-tax-preview');
    assert.match(preview.textContent || '', /Expense net of tax: \$90\.91/);
    assert.match(preview.textContent || '', /Input tax: \$9\.09 to Input Tax A/);
    assert.match(preview.textContent || '', /Bill total: \$100\.00/);
    assert.equal((screen.getByLabelText('Tax account') as HTMLSelectElement).value, 'vatA', 'the books input tax account is filled in');
    assert.equal((screen.getByLabelText('Tax is recoverable') as HTMLInputElement).checked, true, 'recoverable is the default');

    type(screen.getByLabelText('Tax amount (USD)'), '15');
    await waitFor(() => assert.match(screen.getByTestId('bill-tax-preview').textContent || '', /Input tax: \$15\.00/));
    assert.match(screen.getByTestId('bill-tax-preview').textContent || '', /Expense net of tax: \$85\.00/);
    await click('Save & Close');
    await waitFor(() => assert.equal(saved.length, 1));
    const bill = saved[0];
    assert.equal(bill.amountCents, 10000, 'the supplier bill total did not change');
    assert.equal(bill.taxAmountCents, 1500, 'the supplier tax amount as entered');
    assert.equal(bill.taxAccountId, 'vatA');
    assert.equal(bill.taxRecoverable, true);
    assert.equal(bill.taxRateName, 'GST');
    assert.deepEqual(bill.splits?.map(s => [s.accountId, s.amountCents]), [['exp', 10000]]);
  });

  test('not recoverable: the preview says the tax stays in the expense and saves the flag', async () => {
    const saved = setupBill();
    fillBill();
    fireEvent.click(screen.getByLabelText('Tax is recoverable'));
    await waitFor(() => assert.match(screen.getByTestId('bill-tax-preview').textContent || '', /stays in the expense/));
    await click('Save & Close');
    await waitFor(() => assert.equal(saved.length, 1));
    assert.equal(saved[0].taxRecoverable, false);
    assert.equal(saved[0].taxAmountCents, 909);
    assert.equal(saved[0].amountCents, 10000);
  });

  test('a tax above the bill total is refused with a clear message', async () => {
    const saved = setupBill();
    fillBill();
    type(screen.getByLabelText('Tax amount (USD)'), '150');
    await click('Save & Close');
    assert.ok(await screen.findByText('Tax cannot be more than the bill total.'));
    assert.equal(saved.length, 0, 'nothing is saved');
  });

  test('the saved bill shows expense net of tax, input tax with its account, and the total', async () => {
    setComponentWorkspace();
    useUIStore.setState({ language: 'en', activeTab: 'purchases', focusRecord: null, newRecord: null });
    window.history.replaceState(null, '', '#purchases');
    markComponentCollectionsLoaded('accounts', 'auditLogs', 'bills', 'creditNotes', 'customers', 'invoices', 'inventory', 'payments', 'recurring', 'taxRates', 'vendors');
    const bill = makeBill({
      id: 'bill-1', number: 'B-24', vendorId: vendor.id, vendorName: vendor.name, date: '2026-10-02', dueDate: '2026-11-02',
      amountCents: 11700, currency: 'USD', status: 'approved', workspaceId: 'component-workspace',
      taxAmountCents: 1700, taxRate: 17, taxVersion: 2, taxAccountId: 'vatB', taxRecoverable: true,
      splits: [{ amountCents: 10000, accountId: 'exp', description: 'Paper' }],
    });
    useLedgerStore.setState({ bills: [bill], vendors: [vendor], accounts: [expense, ap, vatA, vatB], payments: [], auditLogs: [], inventory: [], recurring: [], taxRates: [], creditNotes: [], invoices: [], customers: [] });
    render(<BillRecordPage billId="bill-1" onBack={() => {}} onEdit={() => {}} onPay={() => {}} onPreviewPdf={() => {}} onVoid={() => {}} onOpenVendor={() => {}} onApproveClaim={() => {}} />);
    const split = await screen.findByTestId('bill-tax-split');
    assert.match(split.textContent || '', /Expense net of tax/);
    assert.match(split.textContent || '', /\$100\.00/);
    assert.match(split.textContent || '', /Input tax \(recoverable\) — Input Tax B/);
    assert.match(split.textContent || '', /\$17\.00/);
    assert.match(split.textContent || '', /Bill total/);
    assert.match(split.textContent || '', /\$117\.00/);
  });
});
