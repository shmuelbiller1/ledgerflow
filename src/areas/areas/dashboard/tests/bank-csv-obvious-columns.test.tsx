import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import StatementImporter from '../components/ledger/StatementImporter';
import { useLedgerStore } from '../stores/useLedgerStore';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { stubFetch } from './helpers/dom';
import { getSupabase } from '../lib/db/client';

beforeEach(() => {
  setComponentWorkspace('owner', 'USD');
  stubFetch(200, {});
  useLedgerStore.setState({ accounts: [], transactions: [] });
});
afterEach(async () => { cleanup(); await getSupabase().auth.dispose(); });

const upload = async (name: string, text: string) => {
  const input = document.querySelector('input[type=file]') as HTMLInputElement;
  const file = { name, type: 'text/csv', text: async () => text };
  await act(async () => { fireEvent.change(input, { target: { files: [file] } }); });
};

test('step 14: obvious CSV headers show the columns read, not mapping controls, and can still be changed', async () => {
  let saved: unknown[] = [];
  render(<StatementImporter isOpen onClose={() => {}} onImport={rows => { saved = rows; }} existingTransactions={[]} businessContext="" accounts={[]} patternCache={{}} />);
  await upload('statement.csv', 'Date,Description,Amount\n2026-11-02,Card fee,-7.50\n');
  assert.ok(await screen.findByText('Columns read from the file: Date · Description · Amount'));
  assert.equal(screen.queryByLabelText(/description Column/i), null, 'obvious columns are not shown as mapping controls');
  assert.equal(saved.length, 0, 'nothing is imported by reading the columns');
  fireEvent.click(screen.getByRole('button', { name: 'Change columns' }));
  assert.ok(screen.getByLabelText(/description Column/i), 'a person can still change the columns');
  fireEvent.click(screen.getByRole('button', { name: 'Use these columns' }));
  assert.equal(screen.queryByLabelText(/description Column/i), null);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Review and continue' })); });
  assert.ok(await screen.findByText('Card fee'));
  assert.ok(screen.getByRole('button', { name: 'Import 1 Entries' }));
  assert.equal(saved.length, 0, 'review is not an import');
});

test('step 14: a guessed date or description position does not hide the mapping controls', async () => {
  render(<StatementImporter isOpen onClose={() => {}} onImport={() => { throw new Error('Must not import'); }} existingTransactions={[]} businessContext="" accounts={[]} patternCache={{}} />);
  await upload('guessed.csv', 'Memo,When,Amount\n2026-11-02,Card fee,-7.50\n');
  assert.ok(await screen.findByLabelText(/description Column/i), 'when date and description only have fallback positions, the columns stay open for review');
  assert.equal(screen.queryByRole('button', { name: 'Change columns' }), null, 'it is not shown as already confident');
});

test('step 14: unclear headers keep the mapping controls and still guess nothing', async () => {
  render(<StatementImporter isOpen onClose={() => {}} onImport={() => { throw new Error('Must not import'); }} existingTransactions={[]} businessContext="" accounts={[]} patternCache={{}} />);
  await upload('unclear.csv', 'When,Text,Value\n2026-11-02,Card fee,-7.50\n');
  assert.ok(await screen.findByLabelText(/description Column/i), 'unclear headers need a person');
  assert.equal(screen.queryByRole('button', { name: 'Change columns' }), null);
});
