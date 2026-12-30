/**
 * F-8: duplicate detection for bills, journal entries and imported bank lines.
 * Warnings never refuse a chosen save; imported lines the books already have stay unticked.
 */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import BillModal, { type BillDraft } from '../components/purchases/BillModal';
import JournalEntryModal from '../components/ledger/JournalEntryModal';
import StatementImporter from '../components/ledger/StatementImporter';
import { makeBill, makeChartAccount, makeTransaction, makeVendor } from './fixtures';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { stubFetch } from './helpers/dom';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { aiService } from '../services/aiService';
import { getSupabase } from '../lib/db/client';
import type { BankStatementLine } from '../types';

const vendors = [makeVendor({ id: 'v1', name: 'Paper Co' })];
const accounts = [
  makeChartAccount({ id: 'exp', name: 'Office supplies', type: 'expense' }),
  makeChartAccount({ id: 'bank-1', name: 'Checking', type: 'asset', category: 'Cash' }),
];
const originalParse = aiService.parseStatement;
const originalFetch = globalThis.fetch;

const liveBill = (status = 'pending') => makeBill({
  id: 'bill-live', number: 'B-900', vendorId: 'v1', vendorName: 'Paper Co', status: status as never,
  date: '2026-09-15', amountCents: 1000,
});

function openBill() {
  const saved: BillDraft[] = [];
  render(<BillModal isOpen onClose={() => {}} onSave={b => { saved.push(b); }} vendors={vendors} accounts={accounts} />);
  return saved;
}
function fillBill(number: string) {
  fireEvent.change(screen.getByLabelText('Vendor'), { target: { value: 'v1' } });
  fireEvent.change(screen.getByLabelText('Bill Number'), { target: { value: number } });
  fireEvent.change(screen.getByLabelText(/^Amount \(/), { target: { value: '25' } });
}
const upload = async (name: string, text: string) => {
  const input = document.querySelector('input[type=file]') as HTMLInputElement;
  await act(async () => { fireEvent.change(input, { target: { files: [{ name, type: 'text/csv', text: async () => text }] } }); });
};
const storedLine = (over: Partial<BankStatementLine> = {}): BankStatementLine => ({
  id: 'line-old', uid: 'test-user', workspaceId: 'component-workspace', accountId: 'bank-1',
  date: '2026-10-02', description: 'Coffee Shop', amountCents: -450, status: 'pending', ...over,
});

beforeEach(() => {
  setComponentWorkspace('owner', 'USD');
  stubFetch(404, {});
  useUIStore.setState({ language: 'en' });
  useLedgerStore.setState({ accounts, bills: [], bankLines: [], transactions: [], taxRates: [] });
});
afterEach(async () => {
  cleanup();
  aiService.parseStatement = originalParse;
  globalThis.fetch = originalFetch;
  await getSupabase().auth.dispose();
});

test('F-8 bill: a number the same vendor has live warns, names the existing bill, and the save goes on', async () => {
  useLedgerStore.setState({ bills: [liveBill()] });
  const saved = openBill();
  fillBill('B-900');
  const warning = await screen.findByText(/B-900/);
  assert.match(warning.textContent || '', /This vendor already has live bill B-900 dated 2026-09-15/);
  await act(async () => { fireEvent.click(screen.getByText('Save & Close')); });
  await waitFor(() => assert.equal(saved.length, 1));
  assert.equal(saved[0].vendorId, 'v1');
  assert.equal(saved[0].number, 'B-900');
});

test('F-8 bill: the number warning is case and space insensitive', async () => {
  useLedgerStore.setState({ bills: [liveBill()] });
  const saved = openBill();
  fillBill('  b-900  ');
  assert.match((await screen.findByText(/already has live bill/)).textContent || '', /B-900/);
  await act(async () => { fireEvent.click(screen.getByText('Save & Close')); });
  await waitFor(() => assert.equal(saved.length, 1));
});

test('F-8 bill: a void or cancelled bill frees its number', () => {
  for (const status of ['void', 'cancelled']) {
    useLedgerStore.setState({ bills: [liveBill(status)] });
    openBill();
    fillBill('B-900');
    assert.equal(screen.queryByText(/already has live bill/), null, `${status} bill does not hold the number`);
    cleanup();
  }
});

test('F-8 bill: two genuinely different bills from the same vendor are not flagged', async () => {
  useLedgerStore.setState({ bills: [liveBill()] });
  const saved = openBill();
  fillBill('B-901');
  assert.equal(screen.queryByText(/already has live bill/), null);
  await act(async () => { fireEvent.click(screen.getByText('Save & Close')); });
  await waitFor(() => assert.equal(saved.length, 1));
  assert.equal(saved[0].number, 'B-901');
});

test('F-8 journal: a live entry with the same date, amount and accounts is named, and the save goes on', async () => {
  const journalAccounts = [
    makeChartAccount({ id: 'rent', code: '6000', name: 'Rent', type: 'expense' }),
    makeChartAccount({ id: 'bank', code: '1000', name: 'Checking', type: 'asset', category: 'Cash' }),
  ];
  const live = makeTransaction({
    id: 'live-entry', date: '2026-10-02', description: 'Rent October live entry', type: 'journal',
    status: 'completed', totalAmountCents: 50000, currency: 'USD',
    lines: [
      { accountId: 'rent', accountName: 'Rent', amountCents: 50000, debit: 50000, credit: 0 },
      { accountId: 'bank', accountName: 'Checking', amountCents: -50000, debit: 0, credit: 50000 },
    ] as never,
  });
  useLedgerStore.setState({ baseCurrency: 'USD', accounts: journalAccounts, transactions: [live], lockDate: null });
  const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input), body: JSON.parse(String(init?.body || '{}')) });
    return new Response(JSON.stringify({ status: 'success' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  render(<JournalEntryModal isOpen onClose={() => {}} user={{ uid: 'test-user', getIdToken: async () => 't' } as never}
    accounts={journalAccounts} workspaceId="w"
    initialEntry={{ description: 'Rent October again', lines: [
      { accountId: 'rent', accountName: 'Rent', debit: 50000, credit: 0 },
      { accountId: 'bank', accountName: 'Checking', debit: 0, credit: 50000 },
    ] }} />);
  fireEvent.change(document.querySelector('input[type="date"]') as HTMLInputElement, { target: { value: '2026-10-02' } });
  const warning = await screen.findByText(/Rent October live entry/);
  assert.match(warning.textContent || '', /looks like a duplicate/);
  assert.match(warning.textContent || '', /2026-10-02|Oct 02, 2026/);
  const form = (document.querySelector('input[type="date"]') as HTMLInputElement).closest('form')!;
  await act(async () => { fireEvent.submit(form); });
  await waitFor(() => assert.ok(sent.some(s => s.url === '/api/v1/transactions')));
  const body = sent.find(s => s.url === '/api/v1/transactions')!.body.transaction as { date: string; lines: unknown[] };
  assert.equal(body.date, '2026-10-02');
  assert.equal(body.lines.length, 2);
});

const bankCsv = [
  'Date,Description,Amount',
  '2026-10-02, coffee  shop ,-4.50',
  '2026-10-02,Bakery,-4.50',
  '2026-10-03,New thing,-2.00',
].join('\n');

test('F-8 bank import: a line already in the books is marked likely duplicate with its reason and stays unticked; a second import adds nothing unless ticked', async () => {
  let saved: Array<Record<string, unknown>> = [];
  const view = render(<StatementImporter isOpen onClose={() => {}} onImport={rows => { saved = rows as unknown as Array<Record<string, unknown>>; return false; }}
    existingTransactions={[]} existingBankLines={[storedLine()]} businessContext="" accounts={[accounts[1]]} patternCache={{}} />);
  await upload('bank.csv', bankCsv);
  fireEvent.click(await screen.findByRole('button', { name: 'Review and continue' }));
  await screen.findByText(/coffee/i);
  assert.equal(screen.getByText('Likely duplicate: the books already have a line with the same account, date, amount and description.').textContent, 'Likely duplicate: the books already have a line with the same account, date, amount and description.');
  assert.equal(screen.getByText('Rows to add: 2. Rows to refuse: 0. Rows to skip as duplicates: 1.').textContent, 'Rows to add: 2. Rows to refuse: 0. Rows to skip as duplicates: 1.');
  const boxes = () => screen.getAllByRole('button', { name: /^Select .+ on / });
  assert.deepEqual(boxes().map(b => b.getAttribute('aria-pressed')), ['false', 'true', 'true'], 'the duplicate is unticked, Bakery has another description and stays ticked');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Import 2 Entries' })); });
  assert.deepEqual(saved.map(row => row.description), ['Bakery', 'New thing']);
  view.unmount();

  // Import the same file again: the books now hold every row from it.
  const stored: BankStatementLine[] = [
    storedLine(),
    ...saved.map((row, i) => storedLine({
      id: `line-new-${i}`, date: String(row.date), description: String(row.description),
      amountCents: Number(row.amountCents), accountId: 'bank-1', status: 'pending',
    })),
  ];
  saved = [];
  render(<StatementImporter isOpen onClose={() => {}} onImport={rows => { saved = rows as unknown as Array<Record<string, unknown>>; return false; }}
    existingTransactions={[]} existingBankLines={stored} businessContext="" accounts={[accounts[1]]} patternCache={{}} />);
  await upload('bank.csv', bankCsv);
  fireEvent.click(await screen.findByRole('button', { name: 'Review and continue' }));
  await screen.findByText('Rows to add: 0. Rows to refuse: 0. Rows to skip as duplicates: 3.');
  assert.deepEqual(boxes().map(b => b.getAttribute('aria-pressed')), ['false', 'false', 'false']);
  // Only a person ticking the duplicate brings it in again.
  fireEvent.click(boxes()[0]);
  await screen.findByText('Rows to add: 1. Rows to refuse: 0. Rows to skip as duplicates: 2.');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Import 1 Entries' })); });
  assert.equal(saved.length, 1);
  assert.match(String(saved[0].description), /coffee/i);
  assert.equal(saved[0].amountCents, -450);
});

test('F-8 bank import: the preview counts rows to add, refuse and skip in plain English and Hebrew', async () => {
  const rows = [
    { date: '2026-10-02', description: 'coffee shop', amountCents: -450 },
    { date: '2026-10-04', description: 'Fresh row', amountCents: -1000 },
    { date: '2026-10-05', description: '', amountCents: -200 },
  ];
  const pasteAndReview = async () => {
    aiService.parseStatement = (async () => rows) as unknown as typeof aiService.parseStatement;
    render(<StatementImporter isOpen onClose={() => {}} onImport={() => false} existingTransactions={[]}
      existingBankLines={[storedLine()]} businessContext="" accounts={[accounts[1]]} patternCache={{}} />);
    fireEvent.change(screen.getByRole('textbox', { name: /Paste Statement Text/ }), { target: { value: 'pasted statement' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Parse statement/ })); });
    await screen.findByText('Fresh row');
  };

  await pasteAndReview();
  assert.ok(screen.getByText('Rows to add: 1. Rows to refuse: 1. Rows to skip as duplicates: 1.'));
  assert.ok(screen.getByText(/Will be refused: the description is missing/));
  act(() => useUIStore.setState({ language: 'he' }));
  assert.ok(await screen.findByText('שורות להוספה: 1. שורות לדחייה: 1. שורות לדילוג ככפולים: 1.'));
  assert.ok(screen.getByText(/תידחה: התיאור חסר/));
});
