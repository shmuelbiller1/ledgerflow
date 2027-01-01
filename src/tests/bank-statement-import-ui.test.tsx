import './helpers/dom';
import { currencyDigits } from '../lib/currencyMinorUnits';
import { currencyBookCases } from './helpers/currencyBookCases';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import StatementImporter from '../components/ledger/StatementImporter';
import Banking from '../components/banking/Banking';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { useAuthStore } from '../stores/useAuthStore';
import { makeChartAccount, makeTransaction } from './fixtures';
import type { BankStatementLine } from '../types';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { stubFetch } from './helpers/dom';
import { getSupabase } from '../lib/db/client';
import { aiService } from '../services/aiService';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/bank-statements/${name}`, import.meta.url), 'utf8');
const originalParse = aiService.parseStatement;
let aiCalls = 0;
beforeEach(() => {
  setComponentWorkspace('owner', 'USD'); // Source fixtures are two-decimal USD statements; non-two-decimal refusal is tested below.
  stubFetch(200, {});
  useLedgerStore.setState({ accounts: [], transactions: [] });
  useUIStore.setState({ isImporterOpen: false });
  aiCalls = 0;
  aiService.parseStatement = async () => { aiCalls++; throw new Error('Bank formats must not use AI'); };
});
afterEach(async () => { cleanup(); aiService.parseStatement = originalParse; await getSupabase().auth.dispose(); });

const upload = async (name: string, text: string) => {
  const input = document.querySelector('input[type=file]') as HTMLInputElement;
  const file = { name, type: 'text/plain', text: async () => text };
  await act(async () => { fireEvent.change(input, { target: { files: [file] } }); });
};

test('Banking opens the existing statement dialog; viewers cannot launch import', () => {
  render(<Banking />);
  fireEvent.click(screen.getByRole('button', { name: 'Import statement' }));
  assert.equal(useUIStore.getState().isImporterOpen, true);
  cleanup();
  setComponentWorkspace('viewer');
  useUIStore.setState({ isImporterOpen: false });
  render(<Banking />);
  const button = screen.getByRole('button', { name: 'Import statement' }) as HTMLButtonElement;
  assert.equal(button.disabled, true);
  fireEvent.click(button);
  assert.equal(useUIStore.getState().isImporterOpen, false);
});

test('the chosen file name is shown, can be removed, and stays while an import is pending', async () => {
  let closes = 0;
  let finish: (stored: boolean) => void = () => {};
  render(<StatementImporter isOpen onClose={() => { closes++; }} onImport={() => new Promise<boolean>(resolve => { finish = resolve; })} existingTransactions={[]} businessContext="" accounts={[]} patternCache={{}} />);
  await upload('checking.bai2', fixture('checking.bai2'));
  assert.ok(await screen.findByText('checking.bai2', { exact: true }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove file' })); });
  assert.equal(screen.queryByText('checking.bai2', { exact: true }), null);
  assert.ok(screen.getByRole('button', { name: /Parse statement/ }));
  await upload('checking.bai2', fixture('checking.bai2'));
  assert.ok(await screen.findByText('checking.bai2', { exact: true }));
  fireEvent.click(screen.getByRole('button', { name: /Import \d+ Entries/ }));
  const remove = screen.getByRole('button', { name: 'Remove file' }) as HTMLButtonElement;
  assert.equal(remove.disabled, true, 'the file cannot be removed while the import is pending');
  remove.disabled = false;
  fireEvent.click(remove);
  assert.ok(screen.getByText('checking.bai2', { exact: true }), 'the pending import keeps its file');
  await act(async () => { finish(true); });
  assert.equal(closes, 1);
});

test('QIF requires date order, offers retry, reviews signed amounts and imports only selected entries', async () => {
  let saved: unknown[] = [];
  render(<StatementImporter isOpen onClose={() => {}} onImport={rows => { saved = rows; }} existingTransactions={[]} businessContext="" accounts={[]} patternCache={{}} />);
  assert.match((document.querySelector('input[type=file]') as HTMLInputElement).accept, /\.qif,\.bai,\.bai2/);
  await upload('checking.QIF', fixture('checking-dmy.qif'));
  assert.match(screen.getByRole('alert').textContent || '', /Choose the QIF date order/);
  assert.equal(saved.length, 0);
  fireEvent.change(screen.getByLabelText('QIF date order'), { target: { value: 'dmy' } });
  await upload('checking.QIF', fixture('checking-dmy.qif'));
  assert.ok(screen.queryByRole('alert') === null);
  assert.ok(await screen.findByText('שכירות Office - October rent')); 
  assert.ok(screen.getByText('-$1,250.50'));
  assert.ok(screen.getByText('+$250.10'));
  assert.equal(saved.length, 0, 'parsing is not a posting');
  const selected = screen.getAllByRole('button', { name: /^Select .+ on / });
  fireEvent.click(selected[0]);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Import 1 Entries' })); });
  assert.equal(saved.length, 1);
  assert.equal((saved[0] as { amountCents: number }).amountCents, 25010);
  assert.equal((saved[0] as { date: string }).date, '2026-10-06');
  assert.equal((saved[0] as { importFile?: string }).importFile, 'checking.QIF');
  // B-5 (AI #5, batch 6): the QIF reader now reports where each record starts; the selected one begins at D06/10'26.
  assert.equal((saved[0] as { importRow?: number }).importRow, 8, 'the second QIF record starts on physical line 8');
  assert.equal(aiCalls, 0);
});

test('AI #3: bank import preview marks a likely duplicate by reference, date, amount and account, and lets the owner exclude it', async () => {
  setComponentWorkspace('owner', 'USD');
  const account = makeChartAccount({ id: 'bank-1', name: 'Checking', category: 'Cash', currency: 'USD', workspaceId: 'component-workspace' });
  const existing = {
    id: 'existing-line', uid: 'test-user', workspaceId: 'component-workspace', accountId: 'bank-1',
    date: '2026-10-05', description: 'Earlier wording', amountCents: 25050, reference: 'CUSTOMERREF1', status: 'pending',
  } as BankStatementLine;
  // Same reference, date and amount but in a different account: it must not mark the line in this account.
  const otherAccount = {
    ...existing, id: 'other-account-line', accountId: 'bank-2', description: 'Other account', amountCents: -5000, reference: '1042',
  } as BankStatementLine;
  useLedgerStore.setState({ accounts: [account], transactions: [], bankLines: [existing, otherAccount] });
  const saved: Array<{ reference?: string; bankAccountId?: string; description: string }> = [];
  render(<StatementImporter isOpen onClose={() => {}} onImport={rows => { saved.push(...(rows as typeof saved)); }}
    existingTransactions={[]} existingBankLines={[existing, otherAccount]} businessContext="" accounts={[account]} patternCache={{}} />);

  await upload('checking.bai2', fixture('checking.bai2'));
  assert.ok(await screen.findByText('Duplicate Detected'));
  assert.equal(screen.getAllByText('Duplicate Detected').length, 1, 'only the matching line in this account is marked');
  assert.ok(screen.getByRole('button', { name: 'Import 1 Entries' }), 'the likely duplicate is excluded by default');

  // The owner can exclude the remaining line too, leaving nothing selected.
  const secondRow = screen.getAllByRole('button', { name: /^Select .+ on / })[1];
  fireEvent.click(secondRow);
  assert.ok(screen.getByRole('button', { name: 'Import 0 Entries' }));

  // The owner can also choose the likely duplicate if it is really new; its reference travels with the import.
  const duplicateRow = screen.getAllByRole('button', { name: /^Select .+ on / })[0];
  fireEvent.click(duplicateRow);
  assert.ok(screen.getByRole('button', { name: 'Import 1 Entries' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Import 1 Entries' })); });
  assert.equal(saved.length, 1);
  assert.equal(saved[0].reference, 'CUSTOMERREF1');
  assert.equal(saved[0].bankAccountId, 'bank-1');
});

test('AI #3: two identical lines in one file only warn and both stay selected', async () => {
  setComponentWorkspace('owner', 'USD');
  useLedgerStore.setState({ accounts: [], transactions: [], bankLines: [] });
  render(<StatementImporter isOpen onClose={() => {}} onImport={() => {}} existingTransactions={[]} existingBankLines={[]} businessContext="" accounts={[]} patternCache={{}} />);
  const csv = 'Date,Description,Reference,Amount\n2026-10-10,Coffee,REF-9,-4.50\n2026-10-10,Coffee,REF-9,-4.50\n2026-10-10,Coffee,REF-10,-4.50\n';
  await upload('duplicates.csv', csv);
  const review = await screen.findByRole('button', { name: 'Review and continue' });
  await act(async () => { fireEvent.click(review); });
  assert.equal(await screen.findAllByText('Duplicate Detected').then(rows => rows.length), 1, 'the repeated reference warns');
  assert.ok(screen.getByRole('button', { name: 'Import 3 Entries' }), 'every row of the file stays selected');
});

test('AI #3: saved-entry reference matching keeps the sign, so money in does not match money out', async () => {
  setComponentWorkspace('owner', 'USD');
  const account = makeChartAccount({ id: 'bank-1', name: 'Checking', category: 'Cash', currency: 'USD', workspaceId: 'component-workspace' });
  const paidOut = makeTransaction({
    id: 'paid-out', date: '2026-10-05', description: 'October rent', totalAmountCents: 25050, reference: 'REF-SIGN',
    lines: [{ accountId: 'bank-1', amountCents: -25050 }, { accountId: 'rent', amountCents: 25050 }],
  } as never);
  useLedgerStore.setState({ accounts: [account], transactions: [paidOut], bankLines: [] });

  const incoming = render(<StatementImporter isOpen onClose={() => {}} onImport={() => {}}
    existingTransactions={[paidOut]} existingBankLines={[]} businessContext="" accounts={[account]} patternCache={{}} />);
  await upload('refund.csv', 'Date,Description,Reference,Amount\n2026-10-05,October rent refund,REF-SIGN,250.50\n');
  await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Review and continue' })); });
  assert.equal(screen.queryAllByText('Duplicate Detected').length, 0, 'a refund coming in never matches the payment that went out');
  assert.ok(screen.getByRole('button', { name: 'Import 1 Entries' }));
  incoming.unmount();

  render(<StatementImporter isOpen onClose={() => {}} onImport={() => {}}
    existingTransactions={[paidOut]} existingBankLines={[]} businessContext="" accounts={[account]} patternCache={{}} />);
  await upload('payment.csv', 'Date,Description,Reference,Amount\n2026-10-05,October rent,REF-SIGN,-250.50\n');
  await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Review and continue' })); });
  assert.equal((await screen.findAllByText('Duplicate Detected')).length, 1, 'the payment that went out still matches the saved entry');
  assert.ok(screen.getByRole('button', { name: 'Import 0 Entries' }));
});

test('AI #3: an incoming row with no reference still matches a saved transaction that has one', async () => {
  setComponentWorkspace('owner', 'USD');
  const account = makeChartAccount({ id: 'bank-1', name: 'Checking', category: 'Cash', currency: 'USD', workspaceId: 'component-workspace' });
  const savedPayment = makeTransaction({
    id: 'saved-check', date: '2026-10-05', description: 'Office supplies', totalAmountCents: 5000, reference: 'CHK-17',
    lines: [{ accountId: 'bank-1', amountCents: -5000 }, { accountId: 'expenses', amountCents: 5000 }],
  } as never);
  useLedgerStore.setState({ accounts: [account], transactions: [savedPayment], bankLines: [] });
  render(<StatementImporter isOpen onClose={() => {}} onImport={() => {}}
    existingTransactions={[savedPayment]} existingBankLines={[]} businessContext="" accounts={[account]} patternCache={{}} />);
  await upload('three-column.csv', 'Date,Description,Amount\n2026-10-05,Office supplies,-50.00\n');
  await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Review and continue' })); });
  assert.equal((await screen.findAllByText('Duplicate Detected')).length, 1, 'the referenced saved payment still matches by date, amount and text');
  assert.ok(screen.getByRole('button', { name: 'Import 0 Entries' }), 'the duplicate row is excluded by default');
});

test('AI #3: the same statement twice adds nothing, and two real payments on different days both stay', async () => {
  setComponentWorkspace('owner', 'USD');
  const account = makeChartAccount({ id: 'bank-1', name: 'Checking', category: 'Cash', currency: 'USD', workspaceId: 'component-workspace' });
  const priorLine = {
    id: 'prior-line', uid: 'test-user', workspaceId: 'component-workspace', accountId: 'bank-1',
    date: '2026-10-05', description: 'October rent', amountCents: -25050, reference: 'RENT-1',
    status: 'matched', matchedTransactionId: 'prior-payment',
  } as BankStatementLine;
  const priorPayment = makeTransaction({
    id: 'prior-payment', date: '2026-10-05', description: 'October rent', totalAmountCents: -25050, reference: 'RENT-1',
    lines: [{ accountId: 'bank-1', amountCents: -25050 }, { accountId: 'rent', amountCents: 25050 }],
    entryOrigin: { via: 'bank_line', from: { kind: 'bankLine', id: 'prior-line' } },
  } as never);
  useLedgerStore.setState({ accounts: [account], transactions: [priorPayment], bankLines: [priorLine] });

  // Importing the same statement again: its line is already in the bank lines, so nothing is selected.
  const first = render(<StatementImporter isOpen onClose={() => {}} onImport={() => {}}
    existingTransactions={[priorPayment]} existingBankLines={[priorLine]} businessContext="" accounts={[account]} patternCache={{}} />);
  const same = 'Date,Description,Reference,Amount\n2026-10-05,October rent,RENT-1,-250.50\n';
  await upload('same.csv', same);
  await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Review and continue' })); });
  assert.equal((await screen.findAllByText('Duplicate Detected')).length, 1);
  assert.ok(screen.getByRole('button', { name: 'Import 0 Entries' }), 'nothing new to import from the same statement');
  first.unmount();

  // Two real separate payments with the same amount and reference on different days stay selected.
  const saved: Array<{ date: string; amountCents: number; reference?: string }> = [];
  render(<StatementImporter isOpen onClose={() => {}} onImport={rows => { saved.push(...(rows as typeof saved)); return false; }}
    existingTransactions={[priorPayment]} existingBankLines={[priorLine]} businessContext="" accounts={[account]} patternCache={{}} />);
  const separate = 'Date,Description,Reference,Amount\n2026-10-06,October rent,RENT-1,-250.50\n2026-10-07,October rent,RENT-1,-250.50\n';
  await upload('separate.csv', separate);
  await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Review and continue' })); });
  assert.equal(screen.queryAllByText('Duplicate Detected').length, 0, 'the imported payment does not make a real separate payment a duplicate');
  assert.ok(screen.getByRole('button', { name: 'Import 2 Entries' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Import 2 Entries' })); });
  assert.deepEqual(saved.map(row => row.date), ['2026-10-06', '2026-10-07']);
});

test('BAI2 review preserves existing duplicate fingerprints and keeps duplicates unselected', async () => {
  let saved: unknown[] = [];
  const existing = makeTransaction({ date: '2026-10-05', description: 'Customer payment, Acme תשלום October', totalAmountCents: 25050 });
  render(<StatementImporter isOpen onClose={() => {}} onImport={rows => { saved = rows; }} existingTransactions={[existing]} businessContext="" accounts={[]} patternCache={{}} />);
  await upload('checking.bai2', fixture('checking.bai2'));
  assert.ok(await screen.findByText('Duplicate Detected')); 
  assert.equal(screen.getAllByRole('button', { name: /^Select .+ on / }).filter(b => b.getAttribute('aria-pressed') === 'true').length, 1);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Import 1 Entries' })); });
  assert.equal(saved.length, 1);
  assert.equal((saved[0] as { amountCents: number }).amountCents, -5000);
  assert.ok((saved[0] as { importIdentity: string }).importIdentity);
  assert.equal(aiCalls, 0);
});

test('malformed BAI2 and currency mismatch remain in input with visible line errors and no import', async () => {
  let calls = 0;
  render(<StatementImporter isOpen onClose={() => {}} onImport={() => { calls++; }} existingTransactions={[]} businessContext="" accounts={[]} patternCache={{}} />);
  await upload('broken.bai', fixture('checking.bai2').replace('49,255100,6', '49,1,6'));
  assert.match(screen.getByRole('alert').textContent || '', /BAI2 line 8: Account control/);
  assert.ok(screen.queryByRole('button', { name: /Import \d+ Entries/ }) === null);
  assert.equal(screen.queryByText('broken.bai'), null, 'a refused file is not left shown as chosen');
  assert.equal(screen.queryByRole('button', { name: 'Remove file' }), null);
  const ws = useAuthStore.getState().getCurrentWorkspace()!;
  useAuthStore.setState({ workspaces: [{ ...ws, currency: 'EUR' }] });
  await upload('checking.bai2', fixture('checking.bai2'));
  assert.match(screen.getByRole('alert').textContent || '', /BAI2 line 3: Statement currency USD differs/);
  assert.equal(calls, 0);
  assert.equal(aiCalls, 0);
});

test('a file read started in another workspace cannot fill the new workspace review', async () => {
  render(<StatementImporter isOpen onClose={() => {}} onImport={() => { throw new Error('Must not import'); }} existingTransactions={[]} businessContext="" accounts={[]} patternCache={{}} />);
  let finishRead: (value: string) => void = () => {};
  const read = new Promise<string>(resolve => { finishRead = resolve; });
  const input = document.querySelector('input[type=file]') as HTMLInputElement;
  await act(async () => {
    fireEvent.change(input, { target: { files: [{ name: 'checking.bai2', type: 'text/plain', text: () => read }] } });
    useAuthStore.setState({ currentWorkspaceId: 'another-workspace' });
    finishRead(fixture('checking.bai2'));
  });
  assert.ok(screen.getByRole('button', { name: /Parse statement/ }), 'the new workspace starts fresh');
  assert.ok(screen.queryByRole('button', { name: /Import \d+ Entries/ }) === null);
});


test('a CSV read started in another workspace cannot fill the new workspace mapping', async () => {
  render(<StatementImporter isOpen onClose={() => {}} onImport={() => { throw new Error('Must not import'); }} existingTransactions={[]} businessContext="" accounts={[]} patternCache={{}} />);
  let finishRead: (value: string) => void = () => {};
  const read = new Promise<string>(resolve => { finishRead = resolve; });
  const input = document.querySelector('input[type=file]') as HTMLInputElement;
  await act(async () => {
    fireEvent.change(input, { target: { files: [{ name: 'checking.csv', type: 'text/csv', text: () => read }] } });
    useAuthStore.setState({ currentWorkspaceId: 'another-workspace' });
    finishRead('Date,Description,Amount\n2026-10-02,Old workspace,-2.00');
  });
  assert.ok(screen.getByRole('button', { name: /Parse statement/ }), 'the new workspace starts fresh');
  assert.equal(screen.queryByRole('button', { name: 'Review and continue' }), null);
});

test('QIF refuses zero- and three-decimal workspace currencies before scaling or importing money', async () => {
  let calls = 0;
  render(<StatementImporter isOpen onClose={() => {}} onImport={() => { calls++; }} existingTransactions={[]} businessContext="" accounts={[]} patternCache={{}} />);
  fireEvent.change(screen.getByLabelText('QIF date order'), { target: { value: 'mdy' } });
  const ws = useAuthStore.getState().getCurrentWorkspace()!;
  for (const currency of ['JPY', 'KWD']) {
    useAuthStore.setState({ workspaces: [{ ...ws, currency }] });
    await upload('checking.qif', fixture('checking-mdy.qif'));
    assert.match(screen.getByRole('alert').textContent || '', /two-decimal workspace currencies only/);
    assert.ok(screen.queryByRole('button', { name: /Import \d+ Entries/ }) === null);
  }
  assert.equal(calls, 0);
  assert.equal(aiCalls, 0);
});

test('E-26/E-43 an Israeli bank CSV needs its date order, reviews the rows, and never imports a closing balance', async () => {
  let saved: unknown[] = [];
  render(<StatementImporter isOpen onClose={() => {}} onImport={rows => { saved = rows; }} existingTransactions={[]} businessContext="" accounts={[]} patternCache={{}} />);
  fireEvent.change(screen.getByLabelText('Israeli bank CSV'), { target: { value: 'israeli' } });
  await upload('hapoalim.csv', fixture('il-debit-credit.csv'));
  assert.match(screen.getByRole('alert').textContent || '', /Choose the statement date order/);
  assert.equal(saved.length, 0);
  fireEvent.change(screen.getByLabelText('Statement date order'), { target: { value: 'dmy' } });
  await upload('hapoalim.csv', fixture('il-debit-credit.csv'));
  assert.ok(await screen.findByText('העברה לספק שכירות'));
  assert.ok(screen.getByText('עמלת בנק'));
  // the closing-balance line is not a transaction
  assert.equal(screen.queryByText('יתרת סגירה')?.textContent ?? null, null);
  assert.equal(screen.getAllByRole('button', { name: /^Select .+ on / }).length, 3);
  assert.equal(saved.length, 0, 'parsing is not a posting');
  assert.equal(aiCalls, 0);
});

test('E-26 the Israeli bank reader refuses a three-decimal workspace currency and an unreadable layout', async () => {
  let calls = 0;
  render(<StatementImporter isOpen onClose={() => {}} onImport={() => { calls++; }} existingTransactions={[]} businessContext="" accounts={[]} patternCache={{}} />);
  fireEvent.change(screen.getByLabelText('Israeli bank CSV'), { target: { value: 'israeli' } });
  fireEvent.change(screen.getByLabelText('Statement date order'), { target: { value: 'dmy' } });
  const ws = useAuthStore.getState().getCurrentWorkspace()!;
  useAuthStore.setState({ workspaces: [{ ...ws, currency: 'KWD' }] });
  await upload('hapoalim.csv', fixture('il-debit-credit.csv'));
  assert.match(screen.getByRole('alert').textContent || '', /two-decimal workspace currency/);
  useAuthStore.setState({ workspaces: [ws] });
  await upload('other.csv', 'שם,כתובת\nא,ב');
  assert.match(screen.getByRole('alert').textContent || '', /No date column/);
  assert.equal(calls, 0);
  assert.equal(aiCalls, 0);
});

test('#110: a refused import keeps the review open with the selection; a stored one closes it', async () => {
  let closed = 0;
  let answer = false;
  const calls: unknown[][] = [];
  render(<StatementImporter isOpen onClose={() => { closed++; }} onImport={async rows => { calls.push(rows); return answer; }} existingTransactions={[]} businessContext="" accounts={[]} patternCache={{}} />);
  fireEvent.change(screen.getByLabelText('QIF date order'), { target: { value: 'dmy' } });
  await upload('checking.QIF', fixture('checking-dmy.qif'));
  await screen.findByText('שכירות Office - October rent');
  fireEvent.click(screen.getAllByRole('button', { name: /^Select .+ on / })[0]);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Import 1 Entries' })); });
  assert.equal(calls.length, 1);
  assert.equal(closed, 0, 'the server refused: the dialog must stay open');
  assert.ok(screen.getByRole('button', { name: 'Import 1 Entries' }), 'the selection is kept for a retry');
  answer = true;
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Import 1 Entries' })); });
  assert.equal(calls.length, 2);
  assert.equal(closed, 1);
});

test("#101: CSV keeps O'Brien's amount, reads a quoted line break as one row, and never turns a missing amount into $0", async () => {
  const rows: Array<{ description: string; amountCents: number }> = [];
  const view = () => render(<StatementImporter isOpen onClose={() => {}} onImport={r => { rows.push(...(r as typeof rows)); }} existingTransactions={[]} businessContext="" accounts={[]} patternCache={{}} />);
  const good = 'Date,Description,Amount\n2026-10-12,O\'Brien Coffee,-12.50\n2026-10-13,"Multi-line memo\nsecond line",10.00\n';
  // PREV-6: a row without an amount refuses the whole file (named in the message), never $0 and never a partial import
  view();
  await upload('bank.csv', good + '2026-10-14,No amount,\n');
  const found1 = await screen.findByRole('button', { name: 'Review and continue' });
  await act(async () => { fireEvent.click(found1); });
  assert.match((await screen.findByRole('alert')).textContent || '', /nothing was imported: row 4: the amount is empty/);
  assert.ok(screen.getByRole('button', { name: 'Review and continue' }), 'the mapping stays open to fix');
  assert.equal(screen.queryByRole('button', { name: /^Import \d+ Entries/ })?.textContent ?? null, null);
  assert.equal(screen.queryByText("O'Brien Coffee"), null, 'no row of the refused file reaches review');
  cleanup();
  view();
  await upload('bank.csv', good);
  const found2 = await screen.findByRole('button', { name: 'Review and continue' });
  await act(async () => { fireEvent.click(found2); });
  assert.ok(await screen.findByText("O'Brien Coffee"));
  assert.ok(screen.getByText('-$12.50'));
  assert.ok(screen.getByRole('button', { name: 'Import 2 Entries' }), 'the quoted line break is one row');
  assert.equal(screen.queryAllByText('$0.00').length, 0);
  assert.equal(rows.length, 0, 'review is not an import');
});

test('PREV-6: a semicolon CSV with comma decimals reviews exact amounts; a garbled (non-UTF-8) file is refused', async () => {
  render(<StatementImporter isOpen onClose={() => {}} onImport={() => {}} existingTransactions={[]} businessContext="" accounts={[]} patternCache={{}} />);
  await upload('latin1.csv', 'Date,Description,Amount\n2026-10-16,Caf\uFFFD,-7.20\n');
  assert.match(screen.getByRole('alert').textContent || '', /latin1\.csv is not UTF-8 text/);
  await upload('eu.csv', 'Date;Description;Amount\n01.10.2026;Miete;-1.250,00\n02.10.2026;Kaffee;-4,5\n');
  const found3 = await screen.findByRole('button', { name: 'Review and continue' });
  await act(async () => { fireEvent.click(found3); });
  assert.ok(await screen.findByText('-$1,250.00'), 'comma decimal, not ×100');
  assert.ok(screen.getByText('-$4.50'));
});


test('E-30 OFX bank and QFX card statements reach normal review, no AI parser or automatic posting', async () => {
  setComponentWorkspace('owner', 'USD'); // OFX/QFX/CAMT.053 import is for two-decimal books (the refusal: the QIF test)
  const files = [
    { name: 'one.ofx', text: [
      'OFXHEADER:100', 'DATA:OFXSGML', 'VERSION:102',
      '<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>USD',
      '<BANKACCTFROM><ACCTID>00005555</BANKACCTFROM>',
      '<BANKTRANLIST><STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261003',
      '<TRNAMT>-12.34<FITID>id-a<NAME>October office supplies</STMTTRN>',
      '</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>',
    ].join('\n'), amount: -1234 },
    { name: 'one.qfx', text: [
      '<?xml version="1.0"?>',
      '<OFX><CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS>',
      '<CURDEF>USD</CURDEF><CCACCTFROM><ACCTID>XXXX55</ACCTID></CCACCTFROM>',
      '<BANKTRANLIST><STMTTRN><TRNTYPE>CREDIT</TRNTYPE>',
      '<DTPOSTED>20261004</DTPOSTED><TRNAMT>12.34</TRNAMT>',
      '<FITID>id-b</FITID><NAME>October credit</NAME>',
      '</STMTTRN></BANKTRANLIST></CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>',
    ].join(''), amount: 1234 },
  ];
  for (const file of files) {
    const saved: Array<{ amountCents: number }> = [];
    const { unmount } = render(<StatementImporter isOpen onClose={() => {}} onImport={rows => { saved.push(...rows); return false; }} existingTransactions={[]} businessContext="" accounts={[]} patternCache={{}} />);
    assert.match((document.querySelector('input[type=file]') as HTMLInputElement).accept, /\.ofx,\.qfx/);
    await upload(file.name, file.text);
    assert.equal(screen.queryByRole('alert')?.textContent ?? null, null);
    await screen.findByRole('button', { name: 'Import 1 Entries' });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Import 1 Entries' })); });
    assert.equal(saved.length, 1);
    assert.equal(saved[0].amountCents, file.amount);
    assert.equal(aiCalls, 0);
    unmount();
  }
});

test('E-30 OFX currency disagreement or malformed source refuses review and does not call import', async () => {
  setComponentWorkspace('owner', 'USD'); // OFX/QFX/CAMT.053 import is for two-decimal books (the refusal: the QIF test)
  let imports = 0;
  render(<StatementImporter isOpen onClose={() => {}} onImport={() => { imports++; }} existingTransactions={[]} businessContext="" accounts={[]} patternCache={{}} />);
  const currencyMismatch = [
    '<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>EUR',
    '<BANKACCTFROM><ACCTID>123</BANKACCTFROM><BANKTRANLIST>',
    '<STMTTRN><DTPOSTED>20261003<TRNAMT>-10.00<FITID>id-a<NAME>Example</STMTTRN>',
    '</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>',
  ].join('');
  await upload('foreign.ofx', currencyMismatch);
  assert.match(screen.getByRole('alert').textContent || '', /differs from workspace currency/);
  assert.equal(screen.queryByRole('button', { name: /Import \d+ Entries/ })?.textContent ?? null, null);
  await upload('bad.qfx', currencyMismatch.replace('<CURDEF>EUR', '<CURDEF>USD').replace('-10.00', '-10.001'));
  assert.match(screen.getByRole('alert').textContent || '', /TRNAMT/);
  assert.equal(imports, 0);
  assert.equal(aiCalls, 0);
});

test('E-31 CAMT.053 upload stages signed entries for review, without using AI or saving on upload', async () => {
  setComponentWorkspace('owner', 'USD'); // OFX/QFX/CAMT.053 import is for two-decimal books (the refusal: the QIF test)
  let calls = 0;
  const saved: Array<{ amountCents: number; date: string }> = [];
  render(<StatementImporter isOpen onClose={() => {}} onImport={rows => { calls++; saved.push(...rows); return false; }} existingTransactions={[]} businessContext="" accounts={[]} patternCache={{}} />);
  const xml = [
    '<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08">',
    '<BkToCstmrStmt><Stmt><Acct><Id><IBAN>DE44500105175407324931</IBAN></Id><Ccy>USD</Ccy></Acct>',
    '<Ntry><NtryRef>camt-one</NtryRef><Amt Ccy="USD">25.10</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts>',
    '<BookgDt><Dt>2026-10-14</Dt></BookgDt><NtryDtls><TxDtls><RmtInf>',
    '<Ustrd>Office supplies</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>',
    '</Stmt></BkToCstmrStmt></Document>',
  ].join('');
  assert.match((document.querySelector('input[type=file]') as HTMLInputElement).accept, /camt053/);
  await upload('bank-statement.xml', xml);
  assert.equal(calls, 0);
  assert.equal(aiCalls, 0);
  assert.equal(screen.queryByRole('alert')?.textContent ?? null, null);
  await screen.findByRole('button', { name: 'Import 1 Entries' });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Import 1 Entries' })); });
  assert.equal(calls, 1);
  assert.deepEqual(saved.map(row => [row.date, row.amountCents]), [['2026-10-14', -2510]]);
});

test('E-31 incomplete CAMT.053 file stays on upload screen and never calls import', async () => {
  setComponentWorkspace('owner', 'USD'); // OFX/QFX/CAMT.053 import is for two-decimal books (the refusal: the QIF test)
  let calls = 0;
  render(<StatementImporter isOpen onClose={() => {}} onImport={() => { calls++; }} existingTransactions={[]} businessContext="" accounts={[]} patternCache={{}} />);
  await upload('broken.camt053',
    '<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08">' +
    '<BkToCstmrStmt><Stmt><Acct><Id><IBAN>DE44500105175407324931</IBAN></Id>' +
    '<Ccy>USD</Ccy></Acct><Ntry><Amt Ccy="USD">20.00</Amt>' +
    '<CdtDbtInd>CRDT</CdtDbtInd><BookgDt><Dt>2026-10-07</Dt></BookgDt>' +
    '</Stmt></BkToCstmrStmt></Document>');
  assert.match(screen.getByRole('alert').textContent || '', /Missing closing <Ntry>/);
  assert.equal(screen.queryByRole('button', { name: /Import \d+ Entries/ })?.textContent ?? null, null);
  assert.equal(calls, 0);
  assert.equal(aiCalls, 0);
});


// Additional books coverage; the historical USD worked examples above remain unchanged.
for (const { currency } of currencyBookCases) {
  test(`${currency} OFX import refuses unsupported currency without writing or using AI`, async () => {
    setComponentWorkspace('owner', currency);
    let written = 0;
    render(<StatementImporter isOpen onClose={() => {}} onImport={() => { written++; }} existingTransactions={[]} businessContext="" accounts={[]} patternCache={{}} />);
    await upload('checking.ofx', '<OFX><BANKMSGSRSV1></BANKMSGSRSV1></OFX>');
    assert.match(screen.getByRole('alert').textContent || '', /two-decimal workspace currencies only/);
    assert.equal(written, 0); assert.equal(aiCalls, 0);
    assert.equal(screen.queryByRole('button', { name: /Import \d+ Entries/ }), null);
  });
}

test('silent-catch: pasted text the reader cannot read says so, and nothing is imported', async t => {
  const { toast } = await import('sonner');
  const errors: Array<{ title: unknown; description?: string }> = [];
  t.mock.method(toast, 'error', (title: unknown, options?: { description?: string }) => { errors.push({ title, description: options?.description }); return 'error'; });
  aiService.parseStatement = async () => { aiCalls++; throw new Error('The AI service is unavailable'); };
  let saved: unknown[] = [];
  render(<StatementImporter isOpen onClose={() => {}} onImport={rows => { saved = rows; }} existingTransactions={[]} businessContext="" accounts={[]} patternCache={{}} />);
  fireEvent.change(document.querySelector('textarea') as HTMLTextAreaElement, { target: { value: 'qwerty zxcv' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Parse statement/ })); });
  assert.equal(errors.length, 1);
  assert.equal(errors[0].title, 'The statement could not be read');
  assert.match(errors[0].description || '', /The AI service is unavailable\. Nothing was imported/);
  assert.equal(saved.length, 0);
  assert.equal((screen.getByRole('button', { name: /Parse statement/ }) as HTMLButtonElement).disabled, false, 'the button is free for another try');
});

test('stale-async: pasted text read after the books changed is not staged in the new books', async () => {
  let answer: ((rows: unknown[]) => void) | undefined;
  aiService.parseStatement = (() => new Promise(resolve => { answer = resolve as (rows: unknown[]) => void; })) as typeof aiService.parseStatement;
  render(<StatementImporter isOpen onClose={() => {}} onImport={() => {}} existingTransactions={[]} businessContext="" accounts={[]} patternCache={{}} />);
  fireEvent.change(document.querySelector('textarea') as HTMLTextAreaElement, { target: { value: 'qwerty zxcv' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Parse statement/ })); });
  assert.ok(answer, 'the reader was asked');
  act(() => { useAuthStore.setState({ currentWorkspaceId: 'other-books' }); });
  await act(async () => { answer!([{ date: '2026-11-01', description: 'Other books coffee', amount: -4.5 }]); });
  assert.equal(screen.queryByText(/Other books coffee/), null, 'the other books\' lines are not staged');
  assert.ok(screen.getByRole('button', { name: /Parse statement/ }), 'the importer is still on the input step');
});

test('B-5: pasted text after a file does not inherit a filename or trust provenance from a reader', async () => {
  aiService.parseStatement = (async () => [{ date: '2026-11-01', description: 'Pasted line', amountCents: -450, importFile: 'invented.csv', importRow: 7 }]) as unknown as typeof aiService.parseStatement;
  let saved: Array<{ importFile?: string; importRow?: number }> = [];
  render(<StatementImporter isOpen onClose={() => {}} onImport={rows => { saved = rows; }} existingTransactions={[]} businessContext="" accounts={[]} patternCache={{}} />);
  fireEvent.change(screen.getByLabelText('QIF date order'), { target: { value: 'dmy' } });
  await upload('old.qif', fixture('checking-dmy.qif'));
  fireEvent.click(screen.getByRole('button', { name: /Back to Input/ }));
  fireEvent.change(screen.getByRole('textbox', { name: /Paste Statement Text/ }), { target: { value: 'qwerty zxcv' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Parse statement/ })); });
  await screen.findByText('Pasted line');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Import 1 Entries' })); });
  assert.equal(saved.length, 1);
  assert.equal(saved[0].importFile, undefined);
  assert.equal(saved[0].importRow, undefined);
});

test('B-5: staged CSV mapping and reviewed rows clear when the person or workspace changes', async () => {
  const originalUser = useAuthStore.getState().user!;
  let imported = 0;
  render(<StatementImporter isOpen onClose={() => {}} onImport={() => { imported++; }} existingTransactions={[]} businessContext="" accounts={[]} patternCache={{}} />);
  const csv = 'Date,Description,Amount\n2026-10-02,Private row,-2.00';
  await upload('bank.csv', csv);
  await screen.findByRole('button', { name: 'Review and continue' });
  act(() => useAuthStore.setState({ user: { ...originalUser, uid: 'another-user' } }));
  assert.equal(screen.queryByRole('button', { name: 'Review and continue' }), null);
  assert.ok(screen.getByRole('button', { name: /Parse statement/ }));
  await upload('bank.csv', csv);
  fireEvent.click(await screen.findByRole('button', { name: 'Review and continue' }));
  await screen.findByText('Private row');
  act(() => useAuthStore.setState({ currentWorkspaceId: 'other-books' }));
  assert.equal(screen.queryByText('Private row'), null);
  assert.equal(screen.queryByRole('button', { name: /Import \d+ Entries/ }), null);
  assert.equal(imported, 0);
});

for (const kind of ['image', 'document'] as const) {
  test(`B-5: late ${kind} reader answer cannot populate a different identity or a remounted screen`, async () => {
    let resolve!: (result: never) => void;
    const pending = new Promise<never>(r => { resolve = r; });
    const originalReceipt = aiService.parseReceipt;
    try {
      if (kind === 'image') aiService.parseReceipt = (() => pending) as typeof aiService.parseReceipt;
      else aiService.parseStatement = (() => pending) as typeof aiService.parseStatement;
      const originalUser = useAuthStore.getState().user!;
      render(<StatementImporter isOpen onClose={() => {}} onImport={() => { throw new Error('Must not import'); }} existingTransactions={[]} businessContext="" accounts={[]} patternCache={{}} />);
      const input = document.querySelector('input[type=file]') as HTMLInputElement;
      act(() => fireEvent.change(input, { target: { files: [{ name: kind === 'image' ? 'receipt.png' : 'statement.pdf', type: kind === 'image' ? 'image/png' : 'application/pdf' }] } }));
      act(() => useAuthStore.setState({ user: { ...originalUser, uid: 'other-user' } }));
      act(() => useAuthStore.setState({ user: originalUser }));
      const row = { date: '2026-10-02', description: 'Private old row', vendorName: 'Private old row', totalAmountCents: -200, amountCents: -200 };
      await act(async () => { resolve((kind === 'image' ? row : [row]) as never); await pending; });
      assert.equal(screen.queryByText('Private old row'), null);
      assert.equal(screen.queryByRole('button', { name: /Import \d+ Entries/ }), null);
      assert.ok(screen.getByRole('button', { name: /Parse statement/ }));
    } finally { aiService.parseReceipt = originalReceipt; }
  });
}

test('B-5: a late import completion cannot close another workspace importer', async () => {
  let finish!: (result: boolean) => void;
  let closed = 0;
  render(<StatementImporter isOpen onClose={() => { closed++; }} onImport={() => new Promise(resolve => { finish = resolve; })} existingTransactions={[]} businessContext="" accounts={[]} patternCache={{}} />);
  await upload('bank.csv', 'Date,Description,Amount\n2026-10-02,Old books row,-2.00');
  fireEvent.click(await screen.findByRole('button', { name: 'Review and continue' }));
  await screen.findByText('Old books row');
  act(() => fireEvent.click(screen.getByRole('button', { name: 'Import 1 Entries' })));
  assert.ok(finish);
  act(() => useAuthStore.setState({ currentWorkspaceId: 'other-books' }));
  await act(async () => { finish(true); });
  assert.equal(closed, 0);
  assert.ok(screen.getByRole('button', { name: /Parse statement/ }));
});

test('B-5: a same-person token refresh keeps an in-progress CSV mapping', async () => {
  const originalUser = useAuthStore.getState().user!;
  render(<StatementImporter isOpen onClose={() => {}} onImport={() => {}} existingTransactions={[]} businessContext="" accounts={[]} patternCache={{}} />);
  await upload('bank.csv', 'Date,Description,Amount\n2026-10-02,Kept row,-2.00');
  await screen.findByRole('button', { name: 'Review and continue' });
  act(() => useAuthStore.setState({ user: { ...originalUser, getIdToken: async () => 'refreshed-token' } }));
  fireEvent.click(screen.getByRole('button', { name: 'Review and continue' }));
  assert.ok(await screen.findByText('Kept row'));
});

test('B-5: a late pasted-text reader cannot stage a different person’s row', async () => {
  let finish!: (rows: never) => void;
  aiService.parseStatement = (() => new Promise(resolve => { finish = resolve as (rows: never) => void; })) as typeof aiService.parseStatement;
  const user = useAuthStore.getState().user!;
  render(<StatementImporter isOpen onClose={() => {}} onImport={() => { throw new Error('Must not import'); }} existingTransactions={[]} businessContext="" accounts={[]} patternCache={{}} />);
  fireEvent.change(screen.getByRole('textbox', { name: /Paste Statement Text/ }), { target: { value: 'qwerty zxcv' } });
  act(() => fireEvent.click(screen.getByRole('button', { name: /Parse statement/ })));
  assert.ok(finish);
  act(() => useAuthStore.setState({ user: { ...user, uid: 'other-user' } }));
  await act(async () => { finish([{ date: '2026-10-02', description: 'Private pasted row', amountCents: -200 }] as never); });
  assert.equal(screen.queryByText('Private pasted row'), null);
  assert.ok(screen.getByRole('button', { name: /Parse statement/ }));
});

test('B-5: even a batched switch away and back invalidates the earlier reader and mapping', async () => {
  let finish!: (rows: never) => void;
  aiService.parseStatement = (() => new Promise(resolve => { finish = resolve as (rows: never) => void; })) as typeof aiService.parseStatement;
  render(<StatementImporter isOpen onClose={() => {}} onImport={() => { throw new Error('Must not import'); }} existingTransactions={[]} businessContext="" accounts={[]} patternCache={{}} />);
  fireEvent.change(screen.getByRole('textbox', { name: /Paste Statement Text/ }), { target: { value: 'qwerty zxcv' } });
  act(() => fireEvent.click(screen.getByRole('button', { name: /Parse statement/ })));
  const workspace = useAuthStore.getState().currentWorkspaceId;
  await act(async () => {
    useAuthStore.setState({ currentWorkspaceId: 'other-books' });
    useAuthStore.setState({ currentWorkspaceId: workspace });
    finish([{ date: '2026-10-02', description: 'Old private row', amountCents: -200 }] as never);
  });
  assert.equal(screen.queryByText('Old private row'), null);
  assert.ok(screen.getByRole('button', { name: /Parse statement/ }));
  assert.equal((screen.getByRole('textbox', { name: /Paste Statement Text/ }) as HTMLTextAreaElement).value, '');
});

for (const { currency, money } of currencyBookCases) {
  test(`statement review displays ${currency} totals and line items in the books' currency`, async () => {
    setComponentWorkspace('owner', currency);
    const originalReceipt = aiService.parseReceipt;
    try {
      // the reader answers in major units x 100 whatever the currency (server/services/receiptOcr.ts, legacyCents)
      const cents = 12345 * 100 / 10 ** currencyDigits(currency);
      aiService.parseReceipt = (async () => ({ date: '2026-10-02', vendorName: 'Receipt vendor', totalAmountCents: cents,
        lines: [{ description: 'Item A', quantity: 2, unitPriceCents: cents, amountCents: cents }, { description: 'Item B', amountCents: cents }] })) as unknown as typeof aiService.parseReceipt;
      render(<StatementImporter isOpen onClose={() => {}} onImport={() => {}} existingTransactions={[]} businessContext="" accounts={[]} patternCache={{}} />);
      const input = document.querySelector('input[type=file]') as HTMLInputElement;
      await act(async () => { fireEvent.change(input, { target: { files: [{ name: 'receipt.png', type: 'image/png' }] } }); });
      await screen.findByText('Receipt vendor');
      const expected = money.replace(/\s/g, ' ');
      assert.equal(screen.getAllByText((_, node) => node?.textContent?.replace(/\s/g, ' ').includes(expected) === true && node.children.length === 0).length, 4);
    } finally { aiService.parseReceipt = originalReceipt; }
  });
}
