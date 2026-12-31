/**
 * B-5: the bank-line details CSV. Amounts worked by hand: -$12.30 is -1,230 cents, ¥1,500 has no minor unit,
 * KWD 1.234 is 1,234 fils; each line in its own currency.
 */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { BANK_LINE_DETAILS_HEADERS, bankLineDetailsRows } from '../areas/banking/domain/bankLineDetailsCsv';
import { toCsv } from '../lib/csvExport';
import { parseCsv } from '../lib/csv';
import type { BankStatementLine, ChartAccount } from '../types';

afterEach(async () => { cleanup(); const { getSupabase } = await import('../lib/db/client'); await getSupabase().auth.dispose(); });

const base = { uid: 'u', workspaceId: 'w' };
const lines: BankStatementLine[] = [
  // listed out of order on purpose: the file sorts by date, then batch, then row
  { ...base, id: 'b', accountId: 'acc-1', date: '2026-10-05', description: 'Deposit', amountCents: 10005, status: 'pending', source: 'statement_import', importBatchId: 'batch-1', importFile: 'October.qfx', importRow: 15 },
  { ...base, id: 'a', accountId: 'acc-1', date: '2026-10-05', description: 'Books', amountCents: -1230, status: 'matched', source: 'statement_import', importBatchId: 'batch-1', importFile: 'October.qfx', importRow: 8, matchedTransactionId: 'tx-1' },
  { ...base, id: 'c', accountId: 'acc-1', date: '2026-10-01', description: 'Tokyo hotel', amountCents: -1500, currency: 'JPY', status: 'pending', source: 'plaid', importBatchId: 'sync-9' },
  { ...base, id: 'd', accountId: 'acc-1', date: '2026-10-02', description: 'Kuwait supplier', amountCents: 1234, currency: 'kwd', status: 'pending', source: 'plaid' },
  { ...base, id: 'e', date: '2026-09-30', description: 'Older line', amountCents: -99, status: 'ignored' },
  { ...base, id: 'f', accountId: 'acc-2', date: '2026-10-03', description: 'Savings interest', amountCents: 41, status: 'pending', source: 'statement_import', importFile: 'savings.csv', importRow: 2 },
];
const accounts: Pick<ChartAccount, 'id' | 'name' | 'code' | 'workspaceId'>[] = [{ id: 'acc-1', name: 'Checking', code: '1010', workspaceId: 'w' }, { id: 'acc-2', name: 'Savings', code: '', workspaceId: 'w' }];

test('B-5: one row per line of the chosen account, oldest first and in file order, each amount in its own currency', () => {
  assert.deepEqual(bankLineDetailsRows(lines, { workspaceId: 'w', accountId: 'acc-1', bookCurrency: 'USD', accounts }), [
    ['2026-09-30', 'Older line', '-0.99', 'USD', 'Ignored', '', 'Not recorded', '', '', '', '', 'e'],
    ['2026-10-01', 'Tokyo hotel', '-1500', 'JPY', 'To review', '1010 - Checking', 'Bank feed (Plaid)', 'sync-9', '', '', '', 'c'],
    ['2026-10-02', 'Kuwait supplier', '1.234', 'KWD', 'To review', '1010 - Checking', 'Bank feed (Plaid)', '', '', '', '', 'd'],
    ['2026-10-05', 'Books', '-12.30', 'USD', 'Matched', '1010 - Checking', 'Statement import', 'batch-1', 'October.qfx', 8, 'tx-1', 'a'],
    ['2026-10-05', 'Deposit', '100.05', 'USD', 'To review', '1010 - Checking', 'Statement import', 'batch-1', 'October.qfx', 15, '', 'b'],
  ]);
});

test('B-5: "all" adds the other account; a line without an account is in every view, as on the screen', () => {
  const all = bankLineDetailsRows(lines, { workspaceId: 'w', accountId: 'all', bookCurrency: 'USD', accounts });
  assert.deepEqual(all.map(row => row[11]), ['e', 'c', 'd', 'f', 'a', 'b']);
  assert.deepEqual(all[3], ['2026-10-03', 'Savings interest', '0.41', 'USD', 'To review', 'Savings', 'Statement import', '', 'savings.csv', 2, '', 'f']);
  assert.deepEqual(bankLineDetailsRows(lines, { workspaceId: 'w', accountId: 'acc-2', bookCurrency: 'USD', accounts }).map(row => row[11]), ['e', 'f']);
});

test('B-5: a line without its own currency is written in the books\' (JPY whole yen, KWD three decimals)', () => {
  const plain = [{ ...base, id: 'x', date: '2026-10-01', description: 'Fee', amountCents: -2500, status: 'pending' as const }];
  assert.deepEqual(bankLineDetailsRows(plain, { workspaceId: 'w', accountId: 'all', bookCurrency: 'JPY', accounts })[0].slice(2, 4), ['-2500', 'JPY']);
  assert.deepEqual(bankLineDetailsRows(plain, { workspaceId: 'w', accountId: 'all', bookCurrency: 'KWD', accounts })[0].slice(2, 4), ['-2.500', 'KWD']);
  assert.deepEqual(bankLineDetailsRows(plain, { workspaceId: 'w', accountId: 'all', bookCurrency: 'USD', accounts })[0].slice(2, 4), ['-25.00', 'USD']);
});

test('B-5: the file says the file and row are as reported; formulas are neutralised, negative amounts are not', () => {
  const hostile = [{ ...lines[1], description: '=HYPERLINK("http://x")', importFile: '@evil.csv', source: '+cmd' }];
  const text = toCsv([...BANK_LINE_DETAILS_HEADERS], bankLineDetailsRows(hostile, { workspaceId: 'w', accountId: 'all', bookCurrency: 'USD', accounts }));
  const [header, row] = parseCsv(text) as string[][];
  assert.equal(header[8], 'Import file (reported by the import, not verified)');
  assert.equal(header[9], 'Import row (reported by the import, not verified)');
  assert.equal(row[1], '\'=HYPERLINK("http://x")');
  assert.equal(row[8], '\'@evil.csv');
  assert.equal(row[6], '\'+cmd', 'an unknown source is written as saved, made safe');
  assert.equal(row[2], '-12.30');
});

/** Read the file the Banking screen's own button produces, as the browser would hand it over. */
async function downloadFromBanking() {
  const anchor = window.HTMLAnchorElement.prototype;
  const originalClick = anchor.click;
  const originalUrl = URL.createObjectURL;
  let file: Blob | undefined;
  let name = '';
  try {
    anchor.click = function (this: HTMLAnchorElement) { name = this.download; };
    URL.createObjectURL = (blob: Blob) => { file = blob; return 'blob:bank-line-details'; };
    fireEvent.click(await screen.findByRole('button', { name: 'Export bank line details' }));
  } finally {
    anchor.click = originalClick;
    URL.createObjectURL = originalUrl;
  }
  assert.ok(file, 'the button produces a file');
  return { name, rows: parseCsv((await file.text()).replace(/^\uFEFF/, '')) as string[][] };
}

/** The fixtures' lines moved into the component tests' open workspace. */
const inComponentBooks = (rows: readonly BankStatementLine[], workspaceId = 'component-workspace') => rows.map(line => ({ ...line, workspaceId }));

async function bankingScreen(bankLines: BankStatementLine[], truncatedCollections: Record<string, boolean> = {}) {
  const { setComponentWorkspace, markComponentCollectionsLoaded } = await import('./helpers/componentFixtures');
  const { stubFetch } = await import('./helpers/dom');
  const { useLedgerStore } = await import('../stores/useLedgerStore');
  const { default: Banking } = await import('../components/banking/Banking');
  setComponentWorkspace('owner', 'USD');
  stubFetch(200, { banks: [] });
  markComponentCollectionsLoaded('bankLines', 'transactions', 'accounts');
  useLedgerStore.setState({ accounts: [], transactions: [], bankLines: inComponentBooks(bankLines), truncatedCollections } as never);
  render(<Banking />);
}

test('B-5: the Banking screen downloads every loaded bank line with its source, batch, file and row', async () => {
  await bankingScreen(lines);
  const { name, rows } = await downloadFromBanking();
  assert.match(name, /^bank-line-details-\d{4}-\d{2}-\d{2}\.csv$/);
  assert.deepEqual(rows[0], [...BANK_LINE_DETAILS_HEADERS]);
  assert.deepEqual(rows.slice(1).map(row => [row[11], row[2], row[6], row[8], row[9]]), [
    ['e', '-0.99', 'Not recorded', '', ''], ['c', '-1500', 'Bank feed (Plaid)', '', ''], ['d', '1.234', 'Bank feed (Plaid)', '', ''],
    ['f', '0.41', 'Statement import', 'savings.csv', '2'], ['a', '-12.30', 'Statement import', 'October.qfx', '8'],
    ['b', '100.05', 'Statement import', 'October.qfx', '15'],
  ]);
  assert.equal(screen.queryByTestId('bank-line-details-capped'), null, 'nothing to warn about when every line is loaded');
});

test('B-5: when the bank lines are capped, the screen says the file may be incomplete and the file name says so', async () => {
  await bankingScreen(lines, { bankLines: true });
  assert.match(screen.getByTestId('bank-line-details-capped').textContent || '', /only the most recent bank lines are here, so the bank line details file may be incomplete/);
  const { name } = await downloadFromBanking();
  assert.match(name, /^bank-line-details-\d{4}-\d{2}-\d{2}-loaded-lines-only\.csv$/);
});

test('B-5: with no bank line there is nothing to export and no button', async () => {
  await bankingScreen([]);
  await screen.findByRole('button', { name: 'Import statement' });
  assert.equal(screen.queryByRole('button', { name: 'Export bank line details' }), null);
});

test('B-5: only the open workspace\'s lines, and its own account names, go into the file', () => {
  const mixed = [...lines, { ...lines[0], id: 'x', workspaceId: 'other-book', description: 'Another book', amountCents: 777 }];
  const otherChart = [{ id: 'acc-1', name: 'Other books checking', code: '9999', workspaceId: 'other-book' }];
  const rows = bankLineDetailsRows(mixed, { workspaceId: 'w', accountId: 'all', bookCurrency: 'USD', accounts: otherChart });
  assert.deepEqual(rows.map(row => row[11]), ['e', 'c', 'd', 'f', 'a', 'b'], 'the other book\'s line x is left out');
  assert.equal(rows[4][5], 'acc-1', 'another book\'s account name is never borrowed; the id is written as saved');
  assert.deepEqual(bankLineDetailsRows(mixed, { workspaceId: 'other-book', accountId: 'all', bookCurrency: 'USD', accounts: otherChart })
    .map(row => [row[11], row[2], row[5]]), [['x', '7.77', '9999 - Other books checking']]);
});

/** The export on its own, with this workspace's lines loaded and the collections marked current. */
async function exportOnly() {
  const { setComponentWorkspace, markComponentCollectionsLoaded } = await import('./helpers/componentFixtures');
  const { useLedgerStore } = await import('../stores/useLedgerStore');
  const { useDataNeedsStore } = await import('../stores/useDataNeedsStore');
  const { useAuthStore } = await import('../stores/useAuthStore');
  const { default: BankLineDetailsExport } = await import('../areas/banking/ui/BankLineDetailsExport');
  setComponentWorkspace('owner', 'USD');
  markComponentCollectionsLoaded('bankLines', 'accounts');
  useLedgerStore.setState({ accounts: [], bankLines: inComponentBooks(lines), truncatedCollections: {} } as never);
  render(<BankLineDetailsExport />);
  return { useLedgerStore, useDataNeedsStore, useAuthStore };
}
const exportButton = () => screen.queryByRole('button', { name: 'Export bank line details' });

test('B-5: switching books while the old lines are still loaded takes the export away until the new books arrive', async () => {
  const { useLedgerStore, useDataNeedsStore, useAuthStore } = await exportOnly();
  assert.ok(exportButton());
  act(() => useAuthStore.setState({ currentWorkspaceId: 'other-book' }));
  assert.equal(exportButton(), null, 'the loaded lines are the previous books\'');
  act(() => useDataNeedsStore.setState({ loadedWorkspaceId: 'other-book', loaded: { bankLines: true, accounts: true }, failed: {} }));
  assert.equal(exportButton(), null, 'loaded for the new books, but every line on hand still belongs to the old ones');
  act(() => useLedgerStore.setState({ bankLines: inComponentBooks([lines[0]], 'other-book') } as never));
  const { rows } = await downloadFromBanking();
  assert.deepEqual(rows.slice(1).map(row => [row[11], row[2]]), [['b', '100.05']], 'only the new books\' line');
});

test('B-5: a failed reload while lines are on screen refuses the export and says why', async () => {
  const { useDataNeedsStore } = await exportOnly();
  for (const key of ['bankLines', 'accounts'] as const) {
    act(() => useDataNeedsStore.setState({ failed: { [key]: 'Offline' } }));
    assert.equal(exportButton(), null, `${key} failed: the loaded lines may be stale`);
    assert.match(screen.getByTestId('bank-line-details-unavailable').textContent || '', /not available until the bank lines and accounts load again/);
  }
  act(() => useDataNeedsStore.setState({ failed: {}, loaded: { bankLines: true, accounts: true } }));
  assert.ok(exportButton(), 'back once both are current');
  assert.equal(screen.queryByTestId('bank-line-details-unavailable'), null);
});

test('B-5: in the guest sample the export waits for the seed to be published', async () => {
  const { useDataNeedsStore, useAuthStore } = await exportOnly();
  act(() => { useAuthStore.setState({ user: null, isGuest: true }); useDataNeedsStore.setState({ loaded: { accounts: true } }); });
  assert.equal(exportButton(), null, 'bank lines not seeded yet');
  assert.equal(screen.queryByTestId('bank-line-details-unavailable'), null, 'still arriving is not a failure');
  act(() => useDataNeedsStore.setState({ loaded: { accounts: true, bankLines: true } }));
  assert.ok(exportButton());
});
