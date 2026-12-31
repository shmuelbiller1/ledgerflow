/** The wizard records a journal of another program (one row for each side) as whole entries, each side with its own labels. */
import './helpers/dom';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import QBOMigrationWizard from '../components/migration/QBOMigrationWizard';
import { DEFAULT_WORKSPACE_DIMENSIONS } from '../lib/dimensionUtils';
import { getCurrencyDivisor } from '../lib/moneyFormat';
import { getSupabase } from '../lib/db/client';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { Transaction } from '../types';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { expectedMoney } from './helpers/currencyExpectations';

const FileCtor = window.File as unknown as typeof File;
const realFetch = globalThis.fetch;
afterEach(async () => { cleanup(); globalThis.fetch = realFetch; await getSupabase().auth.dispose(); });

test('three sides make one entry; the order of day and month is asked; each side keeps its class', async () => {
  setComponentWorkspace('owner');
  const currency = String(useAuthStore.getState().getCurrentWorkspace()?.currency), plain = (minor: number) => String(minor / getCurrencyDivisor(currency));
  const account = (id: string, name: string, type: string, code: string) => ({ id, workspaceId: 'component-workspace', uid: 'u', name, type, code, balanceCents: 0 });
  useLedgerStore.setState({ accounts: [account('bank', 'Checking', 'asset', '1000'), account('rent', 'Rent', 'expense', '6000'), account('phone', 'Phone', 'expense', '6100'), account('fuel', 'Vehicle costs', 'expense', '6200')], transactions: [],
    dimensionNodes: ['A', 'B'].map(id => ({ id, uid: 'u', workspaceId: 'component-workspace', dimensionId: 'class', description: id === 'A' ? 'North' : 'South' })) } as never);
  const sent: Transaction[] = [], said: string[] = [];
  Object.assign(toast, { success: (text: unknown) => said.push(String(text)), error: (text: unknown) => said.push(`error: ${String(text)}`) });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('/transactions/bulk')) sent.push(...(JSON.parse(String(init?.body)) as { transactions: Transaction[] }).transactions);
    return new Response(JSON.stringify({ status: 'ok' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  const file = ['Date,Num,Name,Memo,Account,Class,Debit,Credit', `5/3/2026,J1,Landlord,March,Rent,North,${plain(90000)},`, `,,,,Phone,South,${plain(10000)},`, `,,,,Checking,,,${plain(100000)}`, `6/3/2026,J2,Garage,Fuel,Fuel,,${plain(5000)},`, `,,,,Checking,,,${plain(5000)}`].join('\n');
  render(<QBOMigrationWizard isOpen onClose={() => {}} labelsIo={{ readSaved: async () => ({ axes: DEFAULT_WORKSPACE_DIMENSIONS, nodes: useLedgerStore.getState().dimensionNodes ?? [] }), writes: { saveAxes: async () => {}, saveNodes: async () => {} } }} />);
  fireEvent.change(screen.getByLabelText('Upload QuickBooks export'), { target: { files: [new FileCtor([file], 'journal.csv', { type: 'text/csv' })] } });
  await screen.findByText('2026-05-03');
  fireEvent.change(screen.getByLabelText('How are the dates written?'), { target: { value: 'day' } });
  await screen.findByText('2026-03-05');
  assert.ok([...document.querySelectorAll('td')].some(cell => cell.textContent === expectedMoney(100000)));
  const next = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: /^(Continue|Record in the books)/ })); });
  await next();
  assert.equal((await screen.findByLabelText('Kind of account for Fuel') as HTMLSelectElement).value, 'expense');
  assert.equal(screen.queryByLabelText('Kind of account for Rent'), null, 'an account the books have keeps its kind');
  fireEvent.change(screen.getByLabelText('Target account for Fuel'), { target: { value: 'fuel' } });
  await next();
  await next();
  await waitFor(() => assert.ok(said.some(text => /Successfully migrated 2 /.test(text)), said.join(' | ')));
  assert.deepEqual(sent.map(entry => [entry.date, entry.totalAmountCents, entry.lines?.map(line => [line.accountId, line.amountCents, line.dimensions?.class ?? null])]), [
    ['2026-03-05', 100000, [['rent', 90000, 'A'], ['phone', 10000, 'B'], ['bank', -100000, null]]],
    ['2026-03-06', 5000, [['fuel', 5000, null], ['bank', -5000, null]]],
  ]);
});
