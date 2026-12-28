/**
 * #1659, the bank on the screens: a statement is of one bank account and in its money; what is in the books already is counted,
 * not only recognized; and the monthly agreement offers every entry of the account that no finished statement of it has.
 */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import StatementImporter from '../components/ledger/StatementImporter';
import ReconciliationWizard, { type ReconciliationResult } from '../areas/banking/ui/ReconciliationWizard';
import { entriesToAgree, waitsForBankLine } from '../areas/banking/domain/bankAgreement';
import { bankClearance } from '../areas/banking/domain/bankClearance';
import { linesHadAlready, statementIdentities } from '../lib/statementLines';
import { useLedgerStore } from '../stores/useLedgerStore';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount, makeTransaction } from './fixtures';
import { stubFetch } from './helpers/dom';
import type { BankStatementLine, ChartAccount, Transaction } from '../types';

const bank = (id: string, name: string, more: Partial<ChartAccount> = {}) => makeChartAccount({ id, name, type: 'asset', category: 'Cash', openingBalanceCents: 0, balanceCents: 0, ...more });
const [first, second] = [bank('b1', 'Harbor Bank'), bank('b2', 'Meadow Bank', { currency: 'JPY' })];
const entry = (id: string, date: string, lines: Array<[string, number]>, more: Partial<Transaction> = {}) => makeTransaction({ id, date, description: id, totalAmountCents: Math.abs(lines[0][1]), currency: 'USD', status: 'completed', lines: lines.map(([accountId, amountCents], i) => ({ id: `${id}-${i}`, accountId, amountCents })), ...more });
const line = (id: string, accountId: string, matched: string, date = '2026-05-03') => ({ id, uid: 'u', workspaceId: 'w', accountId, date, description: id, amountCents: 1, status: 'matched', matchedTransactionId: matched }) as BankStatementLine;
const ids = (rows: ReturnType<typeof entriesToAgree>) => rows.map(r => [r.entry.id, r.amountCents, r.seen]);

beforeEach(() => { setComponentWorkspace('owner', 'USD'); stubFetch(200, {}); });
afterEach(() => { cleanup(); });

const csv = 'Date,Description,Amount\n2026-05-03,Card fee,-5\n2026-05-03,Card fee,-5\n';
const upload = async () => { await act(async () => { fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [{ name: 'may.csv', type: 'text/csv', text: async () => csv }] } }); }); };

test('with two bank accounts the statement\'s own is asked first, and its amounts are read in that account\'s money', async () => {
  let saved: Array<{ bankAccountId?: string; amountCents: number }> = [];
  render(<StatementImporter isOpen onClose={() => {}} onImport={rows => { saved = rows; }} existingTransactions={[]} businessContext="" accounts={[first, second]} patternCache={{}} />);
  await upload();
  assert.match(screen.getByRole('alert').textContent || '', /Choose the bank account/);
  fireEvent.change(screen.getByLabelText('Bank account'), { target: { value: 'b2' } });
  assert.equal(screen.queryByRole('alert'), null);
  await upload();
  fireEvent.click(await screen.findByRole('button', { name: /Review/ }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Import 2 Entries' })); });
  assert.deepEqual(saved.map(l => [l.bankAccountId, l.amountCents]), [['b2', -5], ['b2', -5]], 'five yen, not five hundred');
});

test('one bank account is not asked about, and a second equal payment is new when the books have one', async () => {
  let saved: Array<{ bankAccountId?: string; amountCents: number }> = [];
  render(<StatementImporter isOpen onClose={() => {}} onImport={rows => { saved = rows; }} existingTransactions={[makeTransaction({ id: 'fee', date: '2026-05-03', description: 'Card fee', totalAmountCents: 500 })]} businessContext="" accounts={[first]} patternCache={{}} />);
  assert.equal(screen.queryByLabelText('Bank account'), null);
  await upload();
  fireEvent.click(await screen.findByRole('button', { name: /Review/ }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Import 1 Entries' })); });
  assert.deepEqual(saved.map(l => [l.bankAccountId, l.amountCents]), [['b1', -500]]);
});

test('a line is had already as often as the books have it, at the same bank', () => {
  const two = [{ date: '2026-05-03', amountCents: -500, description: 'Card  fee' }, { date: '2026-05-03', amountCents: -500, description: 'card fee' }];
  const [a, b] = statementIdentities(two).map((importIdentity, i) => ({ ...two[i], importIdentity, accountId: 'b1' }));
  assert.notEqual(a.importIdentity, b.importIdentity);
  assert.deepEqual([...linesHadAlready([a, b], [a])], [0]);
  assert.deepEqual([...linesHadAlready([a, b], [a, b])], [0, 1]);
  assert.deepEqual([...linesHadAlready([a], [{ ...a, accountId: 'b2' }])], [], 'the same fee at another bank');
  assert.deepEqual([...linesHadAlready([a], [{ ...a, accountId: undefined }])], [0], 'an older line that names no bank');
  assert.deepEqual([...linesHadAlready([a], [{ ...a, amountCents: 500 }])], [], 'money in is not money out');
  const own = { ...a, importIdentity: 'bank:id:77' };
  assert.deepEqual([...linesHadAlready([own, { ...own, description: 'renamed' }], [])], [1], 'the bank\'s own number says it is one line');
  assert.deepEqual([...linesHadAlready([{ ...a, importIdentity: undefined }], [a])], [], 'not from a statement');
});

const transfer = entry('transfer', '2026-05-02', [['b1', -700], ['b2', 700]], { status: 'reconciled' });
const matched = entry('matched', '2026-05-03', [['b1', -300], ['cost', 300]], { status: 'reconciled' });
const open = entry('open', '2026-05-04', [['b1', 900], ['b1', -100], ['cost', -800]]);
const lines = [line('l1', 'b1', 'transfer'), line('l2', 'b1', 'matched')];

test('the monthly agreement: a matched entry is offered and ticked, and a transfer stays open for the other bank', () => {
  const all = [transfer, matched, open];
  assert.deepEqual(ids(entriesToAgree(all, first, '2026-05-31', [], lines, 'USD')), [['transfer', -700, true], ['matched', -300, true], ['open', 800, false]]);
  const done = [{ accountId: 'b1', status: 'completed', reconciledTransactionIds: ['transfer', 'matched'] }], marked = all.map(e => (e === open ? e : { ...e, isReconciled: true }));
  assert.deepEqual(ids(entriesToAgree(marked, first, '2026-05-31', done, lines, 'USD')), [['open', 800, false]]);
  assert.deepEqual(ids(entriesToAgree(marked, second, '2026-05-31', done, lines, 'USD')), [['transfer', 700, false]]);
  assert.deepEqual(entriesToAgree([{ ...open, isReconciled: true } as Transaction], first, '2026-05-31', [], [], 'USD'), [], 'agreed before finished statements were kept');
  assert.deepEqual(entriesToAgree(all, first, '2026-05-01', [], lines, 'USD'), []);
});

test('an entry waits for a bank line until each bank it moved money at has one', () => {
  const all = [transfer, matched, open];
  const waiting = (accounts: string[]) => all.filter(waitsForBankLine(lines, new Set(accounts), [])).map(e => e.id);
  assert.deepEqual([waiting(['b1', 'b2']), waiting(['b1']), waiting(['b2'])], [['transfer', 'open'], ['open'], ['transfer', 'open']]);
});

test('the clearance report: a transfer is cleared only at the bank that showed it, and a payment counts until the day it was taken back', () => {
  assert.deepEqual(bankClearance('b2', [transfer], lines, '2026-05-01', '2026-05-31', 'USD', []).rows.map(r => r.clearedOn), [null]);
  const back = entry('back', '2026-06-10', [['b1', 100], ['cost', -100]], { metadata: { isReversal: true, reversesTxId: 'paid' } } as never), paid = entry('paid', '2026-05-10', [['b1', -100], ['cost', 100]], { reversalEventId: 'back' } as never);
  assert.equal(bankClearance('b1', [paid, back], [], '2026-05-01', '2026-05-31', 'USD', []).bookBalanceCents, -100);
  assert.deepEqual(bankClearance('b1', [paid, back], [], '2026-05-01', '2026-06-30', 'USD', []).rows, []);
});

test('the wizard finishes a statement whose lines were matched before, with nothing left to tick', async () => {
  markComponentCollectionsLoaded('transactions', 'accounts', 'reconciliations', 'bankLines');
  useLedgerStore.setState({ accounts: [first], transactions: [transfer, matched, open], reconciliations: [], bankLines: lines });
  let result: ReconciliationResult | undefined;
  render(<ReconciliationWizard isOpen onClose={() => {}} accounts={[first]} onComplete={r => { result = r; }} formatCurrency={n => String(n)} />);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Harbor Bank' } });
  fireEvent.change(screen.getByLabelText('Statement date'), { target: { value: '2026-05-31' } });
  fireEvent.change(screen.getByLabelText(/^Statement ending balance \(/), { target: { value: '-10' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  assert.equal((await screen.findByRole('button', { name: /^open/ })).getAttribute('aria-pressed'), 'false');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Finish reconciliation' })); });
  assert.deepEqual(result?.reconciledIds, ['transfer', 'matched']);
});
