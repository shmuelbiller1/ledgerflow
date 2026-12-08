/** B-5: QIF, OFX/QFX, CAMT.053 and BAI2 uploads send the file name and each line's physical row in the bulk request. */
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
import { BAI2_FILE, CAMT_FILE, OFX_FILE, QIF_FILE } from './b5-statement-file-fixtures';

function ImportScreen() {
  const { handleImportTransactions } = useTransactionActions();
  return <StatementImporter isOpen onClose={() => {}} onImport={rows => handleImportTransactions(rows as never)} existingTransactions={[]} businessContext="" accounts={[]} patternCache={{}} />;
}

afterEach(async () => { cleanup(); await getSupabase().auth.dispose(); });

// [file name, content, physical line of each transaction] — the lines counted by hand in the fixtures file.
const formats = [
  ['October.qif', QIF_FILE, [3, 9]],
  ['October.qfx', OFX_FILE, [8, 15]],
  ['October.xml', CAMT_FILE, [4, 8]],
  ['October.bai2', BAI2_FILE, [5, 6]],
] as const;

for (const [name, content, rows] of formats) {
  test(`B-5: ${name} sends importFile and each selected line's physical row to the bulk request`, async () => {
    setComponentWorkspace('owner', 'USD');
    useLedgerStore.setState({ accounts: [], transactions: [] });
    const server = stubServer(serverScenarios.ok(), { isSave: call => call.url.includes('/transactions/bulk') });
    render(<ImportScreen />);
    if (name.endsWith('.qif')) fireEvent.change(screen.getByLabelText('QIF date order'), { target: { value: 'mdy' } });
    const input = document.querySelector('input[type=file]') as HTMLInputElement;
    await act(async () => { fireEvent.change(input, { target: { files: [{ name, type: '', text: async () => content }] } }); });
    await screen.findByText('Deposit');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Import 2 Entries' })); });
    const body = (await server.saveSent).body as { bankLines: Array<Record<string, unknown>> };
    assert.deepEqual(body.bankLines.map(line => [line.amountCents, line.importFile, line.importRow]), [
      [-1230, name, rows[0]],
      [10005, name, rows[1]],
    ]);
    for (const line of body.bankLines) assert.equal(BankLineImportSchema.safeParse(line).success, true, 'the server accepts the provenance');
  });
}

test('B-5: deselecting the first OFX line keeps the second line on its own row (15), not row 8', async () => {
  setComponentWorkspace('owner', 'USD');
  useLedgerStore.setState({ accounts: [], transactions: [] });
  const server = stubServer(serverScenarios.ok(), { isSave: call => call.url.includes('/transactions/bulk') });
  render(<ImportScreen />);
  const input = document.querySelector('input[type=file]') as HTMLInputElement;
  await act(async () => { fireEvent.change(input, { target: { files: [{ name: 'October.ofx', type: '', text: async () => OFX_FILE }] } }); });
  await screen.findByText('Deposit');
  fireEvent.click(screen.getByRole('button', { name: /Select Books/ }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Import 1 Entries' })); });
  const body = (await server.saveSent).body as { bankLines: Array<Record<string, unknown>> };
  assert.deepEqual(body.bankLines.map(line => [line.description, line.importRow]), [['Deposit', 15]]);
});
