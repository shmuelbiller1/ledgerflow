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
  assert.equal(body.bankLines[0].importRow, undefined, 'do not infer physical rows from parsed CSV records');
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
