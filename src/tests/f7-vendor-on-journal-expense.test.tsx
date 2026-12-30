/**
 * F-7: a vendor on a journal expense line, and its use in expenses-by-vendor and 1099 totals.
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { journalCreateCommand } from '../server/commands/ledger';
import { runRegisteredCommand, withLegacyInputIdempotencyHash } from '../server/utils/commandExecutor';
import type { AnyCommandDefinition } from '../server/commands/types';
import { fakeRequest, MemoryDb, owner, runnerDependencies, seedWorkspace, workspaceId, type TestCounters } from './helpers/commandTestUtils';
import { expensesByVendorReport } from '../server/services/registeredOperationalReports';
import { COMPLIANCE_1099_ALGO } from '../lib/algorithms/compliance-1099';
import { buildAlgorithmContext } from '../lib/algorithms/types';
import JournalView, { type JournalListEntry } from '../components/ledger/JournalView';
import JournalEntryModal from '../components/ledger/JournalEntryModal';
import TransactionEditModal from '../components/transactions/TransactionEditModal';
import { journalList, linesToCopy } from '../areas/accounting/domain/journalList';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { forgetKeptLists } from '../lib/keptLists';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount } from './fixtures';
import type { Transaction } from '../types';

const counters = (): TestCounters => ({ runs: 0, previews: 0, audits: 0, afterCommit: 0 });
const run = (db: MemoryDb, command: AnyCommandDefinition, input: unknown, key?: string, c = counters()) =>
  runRegisteredCommand(fakeRequest(owner, input, key), { definition: withLegacyInputIdempotencyHash(command), workspaceId, input }, runnerDependencies(db, c));

function serverSetup() {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, { currency: 'USD', uid: owner.uid });
  db.seed('chartAccounts/cash', { id: 'cash', workspaceId, name: 'Cash', type: 'asset', role: 'cash' });
  db.seed('chartAccounts/exp', { id: 'exp', workspaceId, name: 'Repairs', type: 'expense' });
  db.seed('vendors/v1', { id: 'v1', workspaceId, uid: owner.uid, name: 'Harbor Repairs', is1099: true });
  return db;
}

function journalInput(id: string, lines: unknown[]) {
  return {
    id, workspaceId, uid: owner.uid, date: '2026-03-15', description: 'Repair', type: 'journal', status: 'completed',
    currency: 'USD', exchangeRate: 1, lines,
  };
}

describe('F-7 vendor on a journal expense line: server', () => {
  test('saving a journal expense line with a vendor keeps the vendor id and name', async () => {
    const db = serverSetup();
    const outcome = await run(db, journalCreateCommand, { transaction: journalInput('je1', [
      { accountId: 'exp', accountName: 'Repairs', amountCents: 125000, vendorId: 'v1', vendorName: 'Wrong name' },
      { accountId: 'cash', accountName: 'Cash', amountCents: -125000 },
    ]) });
    assert.equal(outcome.ok, true, !outcome.ok ? String(outcome.error || outcome.message) : '');
    const saved = db.read('transactions/je1') as { lines?: Array<Record<string, unknown>> };
    assert.equal(saved.lines?.[0].vendorId, 'v1');
    assert.equal(saved.lines?.[0].vendorName, 'Harbor Repairs');
    assert.equal(saved.lines?.[1].vendorId, undefined);
  });

  test('a vendor on a non-expense line is refused and nothing is saved', async () => {
    const db = serverSetup();
    const outcome = await run(db, journalCreateCommand, { transaction: journalInput('je-bad', [
      { accountId: 'exp', accountName: 'Repairs', amountCents: 125000 },
      { accountId: 'cash', accountName: 'Cash', amountCents: -125000, vendorId: 'v1' },
    ]) });
    assert.equal(outcome.ok, false);
    if (!outcome.ok) assert.match(outcome.message || String(outcome.error || ''), /only on an expense line/i);
    assert.equal(db.read('transactions/je-bad'), undefined);
  });
});

function seedReportBooks(db: MemoryDb) {
  seedWorkspace(db, workspaceId, { currency: 'USD', uid: owner.uid });
  db.seed('chartAccounts/exp', { id: 'exp', workspaceId, name: 'Repairs', type: 'expense' });
  db.seed('chartAccounts/cash', { id: 'cash', workspaceId, name: 'Cash', type: 'asset', role: 'cash' });
  db.seed('chartAccounts/ap', { id: 'ap', workspaceId, name: 'Accounts Payable', type: 'liability', role: 'ap' });
  db.seed('vendors/v1', { id: 'v1', workspaceId, uid: owner.uid, name: 'Harbor Repairs', is1099: true });
  db.seed('vendors/v2', { id: 'v2', workspaceId, uid: owner.uid, name: 'Paper Supply', is1099: true });
  db.seed('bills/b1', {
    id: 'b1', workspaceId, uid: owner.uid, vendorId: 'v2', vendorName: 'Paper Supply', date: '2026-03-05',
    dueDate: '2026-04-05', status: 'approved', amountCents: 40000, currency: 'USD', exchangeRate: 1,
  });
  db.seed('vendorCredits/c1', {
    id: 'c1', workspaceId, uid: owner.uid, vendorId: 'v2', vendorName: 'Paper Supply', date: '2026-03-20',
    status: 'applied', amountCents: 5000, currency: 'USD', exchangeRate: 1,
  });
  const journal = (id: string, date: string, lines: unknown[], extra: Record<string, unknown> = {}) => ({
    id, workspaceId, uid: owner.uid, date, description: 'Journal cost', type: 'journal', status: 'completed',
    currency: 'USD', exchangeRate: 1, totalAmountCents: 0, metadata: { entryClass: 'manual' }, lines, ...extra,
  });
  db.seed('transactions/j1', journal('j1', '2026-03-10', [
    { accountId: 'exp', accountName: 'Repairs', amountCents: 250000, vendorId: 'v1', vendorName: 'Harbor Repairs' },
    { accountId: 'cash', accountName: 'Cash', amountCents: -250000 },
  ]));
  db.seed('transactions/j2', journal('j2', '2026-03-11', [
    { accountId: 'exp', accountName: 'Repairs', amountCents: 50000 },
    { accountId: 'cash', accountName: 'Cash', amountCents: -50000 },
  ], { description: 'Harbor Repairs' }));
  db.seed('transactions/j3', journal('j3', '2026-03-12', [
    { accountId: 'exp', accountName: 'Repairs', amountCents: 40000, baseAmountCents: 50000, vendorId: 'v1', vendorName: 'Harbor Repairs' },
    { accountId: 'cash', accountName: 'Cash', amountCents: -40000, baseAmountCents: -50000 },
  ], { currency: 'EUR', exchangeRate: 1.25 }));
  db.seed('transactions/j4', journal('j4', '2027-04-01', [
    { accountId: 'exp', accountName: 'Repairs', amountCents: 90000, vendorId: 'v1', vendorName: 'Harbor Repairs' },
    { accountId: 'cash', accountName: 'Cash', amountCents: -90000 },
  ]));
  db.seed('transactions/j5', journal('j5', '2025-12-31', [
    { accountId: 'exp', accountName: 'Repairs', amountCents: 99000, vendorId: 'v1', vendorName: 'Harbor Repairs' },
    { accountId: 'cash', accountName: 'Cash', amountCents: -99000 },
  ]));
}

describe('F-7 reports use journal expense vendors', () => {
  test('expenses-by-vendor adds posted journal expense lines with a vendor in the books currency and keeps bill figures', async () => {
    const db = new MemoryDb();
    seedReportBooks(db);
    const ctx = { db, scope: { workspaceId, baseCurrency: 'USD', timezone: 'UTC', fiscalYearStartMonth: 1, basis: 'accrual' } } as never;
    const report = await expensesByVendorReport.compute(ctx, { startDate: '2026-03-01', endDate: '2026-03-31' } as never);
    const v1 = report.rows.find(r => r.id === 'vendor:v1');
    const v2 = report.rows.find(r => r.id === 'vendor:v2');
    assert.ok(v1, 'a vendor with only journal costs has a row');
    assert.ok(v2);
    assert.equal(v1.cells.billCount, 0, 'journal lines do not add to the bill count');
    assert.equal(v1.cells.grossBilledCents, 300000, 'two USD/EUR journal lines, in the books currency; no-vendor and out-of-period lines ignored');
    assert.equal(v1.cells.netExpensesCents, 300000);
    assert.equal(v2.cells.billCount, 1);
    assert.equal(v2.cells.grossBilledCents, 40000, 'existing bill figure stays the same');
    assert.equal(v2.cells.vendorCreditsCents, 5000);
    assert.equal(v2.cells.netExpensesCents, 35000);
    assert.equal((report.totals as Record<string, unknown>).billCount, 1);
    assert.equal((report.totals as Record<string, unknown>).grossBilledCents, 340000);
    assert.equal((report.totals as Record<string, unknown>).netExpensesCents, 335000);
  });

  test('1099 totals pick up journal expense lines with a vendor by entry date and ignore no-vendor lines', () => {
    const db = new MemoryDb();
    seedReportBooks(db);
    const transactions = ['j1', 'j2', 'j3', 'j4', 'j5'].map(id => db.read(`transactions/${id}`) as unknown as Transaction);
    const accounts = [
      makeChartAccount({ id: 'exp', code: '6100', name: 'Repairs', type: 'expense' }),
      makeChartAccount({ id: 'cash', code: '1000', name: 'Cash', type: 'asset', category: 'Cash' }),
    ];
    const bill = db.read('bills/b1') as Record<string, unknown>;
    const ctx = buildAlgorithmContext(transactions, accounts, '2026-12-31', { start: '2026-01-01', end: '2026-12-31' }, 'USD', {
      vendors: [
        { id: 'v1', uid: 'u', workspaceId, name: 'Harbor Repairs', category: 'service_provider', is1099: true },
        { id: 'v2', uid: 'u', workspaceId, name: 'Paper Supply', category: 'supplies', is1099: true },
      ],
      bills: [{
        ...bill, status: 'paid', amountPaidCents: 300000, paidAt: '2026-03-05', amountCents: 300000,
      } as never],
    });
    const output = COMPLIANCE_1099_ALGO.compute(ctx, { year: '2026', threshold: 2000 });
    const rows = (output.rows || []) as Array<Record<string, unknown>>;
    const v1 = rows.find(r => r.id === 'v1' || r.vendorId === 'v1');
    const v2 = rows.find(r => r.id === 'v2' || r.vendorId === 'v2');
    assert.ok(v1, 'journal-paid vendor is in the 1099 rows');
    assert.ok(v2, 'bill-paid vendor is still in the 1099 rows');
    assert.match(String(v1.amount ?? v1.total ?? ''), /3,000\.00$/, '2026 USD 2500 + converted EUR 500; no-vendor, 2025 and other-period lines ignored');
    assert.match(String(v2.amount ?? v2.total ?? ''), /3,000\.00$/, 'existing bill figure stays the same');
    assert.equal(output.metrics[0].value, 2);
    assert.match(String(output.metrics[1].value), /6,000\.00/);
  });
});

const accounts = [
  makeChartAccount({ id: 'exp', code: '6100', name: 'Repairs', type: 'expense' }),
  makeChartAccount({ id: 'cash', code: '1000', name: 'Cash', type: 'asset', category: 'Cash' }),
];
const vendors = [
  { id: 'v1', name: 'Harbor Repairs' },
  { id: 'v2', name: 'Paper Supply' },
];

function setupUi() {
  setComponentWorkspace('owner', 'USD');
  useUIStore.setState({ language: 'en' });
  markComponentCollectionsLoaded('vendors', 'accounts');
  useLedgerStore.setState({ baseCurrency: 'USD', accounts, vendors, transactions: [], lockDate: null, dimensionNodes: [], projects: [] } as never);
}

const journalTx = (): Transaction => ({
  id: 'je1', workspaceId: 'component-workspace', uid: 'test-user', date: '2026-03-10', description: 'Repair',
  type: 'journal', status: 'completed', currency: 'USD', exchangeRate: 1, totalAmountCents: 12000,
  lines: [
    { accountId: 'exp', accountName: 'Repairs', amountCents: 12000, vendorId: 'v1', vendorName: 'Harbor Repairs' },
    { accountId: 'cash', accountName: 'Cash', amountCents: -12000 },
  ],
} as Transaction);

describe('F-7 vendor on the journal form, saved entry, edit and duplicate', () => {
  afterEach(() => { cleanup(); forgetKeptLists(); useUIStore.setState({ language: 'en' }); });
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; });

  test('the entry form offers a vendor only on an expense line and sends it with the entry', async () => {
    setupUi();
    const sent: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/v1/transactions') sent.push(JSON.parse(String(init?.body || '{}')));
      return new Response(JSON.stringify({ status: 'success' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    render(<JournalEntryModal isOpen onClose={() => {}} user={{ uid: 'test-user', getIdToken: async () => 't' } as never} accounts={accounts} workspaceId="component-workspace" />);
    fireEvent.change(screen.getByLabelText('Account for line 1'), { target: { value: 'exp' } });
    fireEvent.change(screen.getByLabelText('Account for line 2'), { target: { value: 'cash' } });
    const picker = screen.getByLabelText('Vendor for line 1') as HTMLSelectElement;
    assert.equal(screen.queryByLabelText('Vendor for line 2'), null, 'a cash line has no vendor picker');
    fireEvent.change(picker, { target: { value: 'v1' } });
    assert.equal(picker.value, 'v1');
    fireEvent.change(screen.getByLabelText('Debit amount for line 1'), { target: { value: '120' } });
    fireEvent.change(screen.getByLabelText('Credit amount for line 2'), { target: { value: '120' } });
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Repair' } });
    await act(async () => { fireEvent.submit(screen.getByLabelText('Description').closest('form')!); });
    await waitFor(() => assert.equal(sent.length, 1));
    const tx = sent[0].transaction as { lines: Array<Record<string, unknown>> };
    assert.equal(tx.lines[0].vendorId, 'v1');
    assert.equal(tx.lines[0].vendorName, 'Harbor Repairs');
    assert.equal(tx.lines[1].vendorId, undefined);
  });

  test('the saved entry shows its vendor, duplicate keeps it, and edit keeps or changes it', async () => {
    setupUi();
    const listed = journalList([journalTx()], accounts, 'USD');
    assert.equal(listed[0].lines[0].vendorId, 'v1');
    assert.equal(linesToCopy(listed[0].lines, [], [])[0].vendorId, 'v1');
    const entry: JournalListEntry = { ...listed[0], uid: 'u', workspaceId: 'w', kind: 'journal' };
    const view = render(<JournalView journalEntries={[entry]} formatCurrency={cents => `$${(cents / 100).toFixed(2)}`} canEdit />);
    fireEvent.click(screen.getByRole('button', { name: 'Show the lines of Repair on Mar 10, 2026' }));
    const table = screen.getByRole('table', { name: 'Lines of Repair' });
    assert.match(table.textContent || '', /Vendor/);
    assert.match(table.textContent || '', /Harbor Repairs/);
    view.unmount();

    const copied = linesToCopy(listed[0].lines, [], []);
    const copy = render(<JournalEntryModal isOpen onClose={() => {}} user={{ uid: 'test-user', getIdToken: async () => 't' } as never} accounts={accounts} workspaceId="w"
      initialEntry={{ description: 'Repair copy', lines: copied }} />);
    assert.equal((screen.getByLabelText('Vendor for line 1') as HTMLSelectElement).value, 'v1');
    assert.equal(screen.queryByLabelText('Vendor for line 2'), null);
    copy.unmount();

    let saved: { id: string; updates: Partial<Transaction> } | undefined;
    render(<TransactionEditModal isOpen transaction={journalTx()} accounts={accounts} onClose={() => {}} onUpdate={(id, updates) => { saved = { id, updates }; }} />);
    const editPicker = await screen.findByLabelText('Vendor for line 1') as HTMLSelectElement;
    assert.equal(editPicker.value, 'v1');
    fireEvent.change(editPicker, { target: { value: 'v2' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save changes' })); });
    await waitFor(() => assert.ok(saved));
    assert.equal(saved!.updates.lines?.[0].vendorId, 'v2');
    assert.equal(saved!.updates.lines?.[0].vendorName, 'Paper Supply');
    assert.equal(saved!.updates.lines?.[1].vendorId, undefined);
  });

  test('Hebrew wording for the vendor picker and the saved entry header', async () => {
    setupUi();
    useUIStore.setState({ language: 'he' });
    const view = render(<JournalView journalEntries={[{ ...journalList([journalTx()], accounts, 'USD')[0], uid: 'u', workspaceId: 'w', kind: 'journal' }]} formatCurrency={cents => `$${(cents / 100).toFixed(2)}`} canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: /הצגת השורות של Repair/ }));
    assert.ok(await screen.findByText('ספק'));
    view.unmount();
    render(<JournalEntryModal isOpen onClose={() => {}} user={{ uid: 'test-user', getIdToken: async () => 't' } as never} accounts={accounts} workspaceId="w"
      initialEntry={{ description: 'תיקון', lines: linesToCopy(journalList([journalTx()], accounts, 'USD')[0].lines, [], []) }} />);
    const picker = await screen.findByLabelText('ספק לשורה 1') as HTMLSelectElement;
    assert.equal(picker.value, 'v1');
    assert.ok(await screen.findByText('ספק'));
  });
});
