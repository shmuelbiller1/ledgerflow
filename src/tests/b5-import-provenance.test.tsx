import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import StatementImporter from '../components/ledger/StatementImporter';
import { useTransactionActions } from '../hooks/useTransactionActions';
import { useLedgerStore } from '../stores/useLedgerStore';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { serverScenarios, stubServer } from './helpers/failureHarness';
import { getSupabase } from '../lib/db/client';
import { BankLineImportSchema } from '../schemas';

function ImportScreen() {
  const { handleImportTransactions } = useTransactionActions();
  return <StatementImporter isOpen onClose={() => {}} onImport={rows => handleImportTransactions(rows as never)} existingTransactions={[]} businessContext="" accounts={[]} patternCache={{}} />;
}

afterEach(async () => { cleanup(); await getSupabase().auth.dispose(); });

test('B-5: selected CSV lines carry the browser-reported filename through the actual bulk request', async () => {
  setComponentWorkspace('owner', 'USD');
  useLedgerStore.setState({ accounts: [], transactions: [] });
  const server = stubServer(serverScenarios.ok(), { isSave: call => call.url.includes('/transactions/bulk') });
  render(<ImportScreen />);
  const input = document.querySelector('input[type=file]') as HTMLInputElement;
  const csv = 'Date,Description,Amount\n2026-10-02,First,-2.00\n2026-10-03,Second,-4.00';
  await act(async () => { fireEvent.change(input, { target: { files: [{ name: 'דצמבר.csv', type: 'text/csv', text: async () => csv }] } }); });
  fireEvent.click(screen.getByRole('button', { name: /Review and continue/i }));
  await screen.findByText('First');
  fireEvent.click(screen.getByRole('button', { name: /Select First on/ }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Import 1 Entries' })); });
  const request = await server.saveSent;
  const body = request.body as { bankLines: Array<Record<string, unknown>>; transactions: unknown[] };
  assert.equal(body.bankLines.length, 1);
  assert.equal(body.bankLines[0].description, 'Second');
  assert.equal(body.bankLines[0].importFile, 'דצמבר.csv');
  assert.equal(body.bankLines[0].importRow, 3, 'the second selected record starts on physical line 3');
  assert.equal(body.bankLines[0].source, undefined, 'source is server-written');
  assert.deepEqual(body.transactions, []);
});

for (const [filename, expected] of [
  ['   ', undefined],
  ['x'.repeat(201), undefined],
  ['  statement.csv  ', '  statement.csv  '],
  ['x'.repeat(200), 'x'.repeat(200)],
] as const) {
  test(`B-5: filename provenance respects the import schema (${JSON.stringify(filename.slice(0, 20))}, length ${filename.length})`, async () => {
    setComponentWorkspace('owner', 'USD');
    useLedgerStore.setState({ accounts: [], transactions: [] });
    const server = stubServer(serverScenarios.ok(), { isSave: call => call.url.includes('/transactions/bulk') });
    render(<ImportScreen />);
    const input = document.querySelector('input[type=file]') as HTMLInputElement;
    const csv = 'Date,Description,Amount\n2026-10-02,First,-2.00';
    await act(async () => { fireEvent.change(input, { target: { files: [{ name: filename, type: 'text/csv', text: async () => csv }] } }); });
    fireEvent.click(screen.getByRole('button', { name: /Review and continue/i }));
    await screen.findByText('First');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Import 1 Entries' })); });
    const request = await server.saveSent;
    const body = request.body as { bankLines: Array<Record<string, unknown>> };
    assert.equal(body.bankLines[0].importFile, expected);
    assert.equal(BankLineImportSchema.safeParse(body.bankLines[0]).success, true, 'the server accepts the provenance');
  });
}

test('B-5: mapped CSV reports physical record starts through selection and the bulk request', async () => {
  setComponentWorkspace('owner', 'USD');
  useLedgerStore.setState({ accounts: [], transactions: [] });
  const server = stubServer(serverScenarios.ok(), { isSave: call => call.url.includes('/transactions/bulk') });
  render(<ImportScreen />);
  const csv = 'Date,Description,Amount\r\n\r\n2026-10-02,"First\r\ncontinued",-2.00\r\n\r\n2026-10-03,Second,-4.00';
  const input = document.querySelector('input[type=file]') as HTMLInputElement;
  await act(async () => { fireEvent.change(input, { target: { files: [{ name: 'statement.csv', type: 'text/csv', text: async () => csv }] } }); });
  fireEvent.click(screen.getByRole('button', { name: /Review and continue/i }));
  await screen.findByText('Second');
  fireEvent.click(screen.getByRole('button', { name: /Select Second on/ }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Import 1 Entries' })); });
  const body = (await server.saveSent).body as { bankLines: Array<Record<string, unknown>> };
  assert.equal(body.bankLines.length, 1);
  assert.equal(body.bankLines[0].description, 'First\r\ncontinued');
  assert.equal(body.bankLines[0].importFile, 'statement.csv');
  assert.equal(body.bankLines[0].importRow, 3);
  assert.equal(BankLineImportSchema.safeParse(body.bankLines[0]).success, true);
});

test('B-5: the selected header skip count preserves physical CSV line numbers', async () => {
  setComponentWorkspace('owner', 'USD');
  useLedgerStore.setState({ accounts: [], transactions: [] });
  const server = stubServer(serverScenarios.ok(), { isSave: call => call.url.includes('/transactions/bulk') });
  render(<ImportScreen />);
  const csv = 'Date,Description,Amount\n\n2026-10-01,Header-like row,0.00\n\n2026-10-02,First,-2.00';
  const input = document.querySelector('input[type=file]') as HTMLInputElement;
  await act(async () => { fireEvent.change(input, { target: { files: [{ name: 'statement.csv', type: 'text/csv', text: async () => csv }] } }); });
  fireEvent.change(await screen.findByLabelText('Header Rows to Skip'), { target: { value: '2' } });
  fireEvent.click(screen.getByRole('button', { name: /Review and continue/i }));
  await screen.findByText('First');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Import 1 Entries' })); });
  const body = (await server.saveSent).body as { bankLines: Array<Record<string, unknown>> };
  assert.equal(body.bankLines[0].importRow, 5);
});

test('B-5: a physical line above the server limit is omitted rather than rejecting the import', async () => {
  setComponentWorkspace('owner', 'USD');
  useLedgerStore.setState({ accounts: [], transactions: [] });
  const server = stubServer(serverScenarios.ok(), { isSave: call => call.url.includes('/transactions/bulk') });
  render(<ImportScreen />);
  const csv = 'Date,Description,Amount\n' + '\n'.repeat(1_000_000) + '2026-10-02,First,-2.00';
  const input = document.querySelector('input[type=file]') as HTMLInputElement;
  await act(async () => { fireEvent.change(input, { target: { files: [{ name: 'statement.csv', type: 'text/csv', text: async () => csv }] } }); });
  fireEvent.click(screen.getByRole('button', { name: /Review and continue/i }));
  await screen.findByText('First');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Import 1 Entries' })); });
  const body = (await server.saveSent).body as { bankLines: Array<Record<string, unknown>> };
  assert.equal(body.bankLines[0].importRow, undefined);
  assert.equal(BankLineImportSchema.safeParse(body.bankLines[0]).success, true);
});

for (const bank of ['us', 'israeli'] as const) {
  test(`B-5: ${bank} bank CSV sends selected physical line to the bulk request`, async () => {
    const { US_CSV, IL_CSV } = await import('./b5-bank-csv-fixtures');
    setComponentWorkspace('owner', 'USD');
    useLedgerStore.setState({ accounts: [], transactions: [] });
    const server = stubServer(serverScenarios.ok(), { isSave: call => call.url.includes('/transactions/bulk') });
    render(<ImportScreen />);
    if (bank === 'us') fireEvent.change(screen.getByLabelText('US bank CSV layout'), { target: { value: 'boa-checking' } });
    else {
      fireEvent.change(screen.getByLabelText('Israeli bank CSV'), { target: { value: 'israeli' } });
      fireEvent.change(screen.getByLabelText('Statement date order'), { target: { value: 'dmy' } });
    }
    const input = document.querySelector('input[type=file]') as HTMLInputElement;
    await act(async () => { fireEvent.change(input, { target: { files: [{ name: 'bank.csv', type: 'text/csv', text: async () => bank === 'us' ? US_CSV : IL_CSV }] } }); });
    await screen.findByText('Second');
    fireEvent.click(screen.getByRole('button', { name: /Select First/ }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Import 1 Entries' })); });
    const body = (await server.saveSent).body as { bankLines: Array<Record<string, unknown>> };
    assert.equal(body.bankLines[0].description, 'Second');
    assert.equal(body.bankLines[0].importFile, 'bank.csv');
    assert.equal(body.bankLines[0].importRow, bank === 'us' ? 7 : 6);
    assert.equal(BankLineImportSchema.safeParse(body.bankLines[0]).success, true);
  });
}
