import './helpers/dom';
import test, { afterEach, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import ImportSettings from '../components/platform/settings/ImportSettings';
import { setComponentWorkspace, markComponentCollectionsLoaded } from './helpers/componentFixtures';
import { stubFetch } from './helpers/dom';
import { useLedgerStore } from '../stores/useLedgerStore';
import { auth } from '../firebase';
import { getSupabase } from '../lib/db/client';
import { toast } from 'sonner';

/**
 * J-3 screen: after "Check", every customer row the server found already there gets skip / update / add
 * anyway (skip chosen), and the import sends only the rows changed from skip. Update is not offered for a
 * row matching two customers. The result and undo say what was updated and put back.
 */

beforeEach(() => {
  setComponentWorkspace('owner');
  markComponentCollectionsLoaded('customers', 'vendors', 'inventory', 'accounts', 'transactions');
  useLedgerStore.setState({
    customers: [
      { id: 'c1', uid: 'test-user', workspaceId: 'component-workspace', name: 'Acme Ltd', email: 'ap@acme.example', taxId: '515123456' },
      { id: 'c2', uid: 'test-user', workspaceId: 'component-workspace', name: 'Beta Co', email: 'hi@beta.example' },
    ],
    vendors: [], inventory: [], accounts: [],
  } as never);
  stubFetch(200, {});
});
afterEach(async () => { cleanup(); auth.currentUser = null; await getSupabase().auth.dispose(); });

const upload = async (name: string, text: string) => {
  const input = document.querySelector('input[type=file]') as HTMLInputElement;
  await act(async () => {
    fireEvent.change(input, { target: { files: [{ name, type: 'text/plain', text: async () => text }] } });
  });
};

const CHECK = {
  created: 1, updated: 0, openingStockCents: 0, dryRun: true, batchId: null,
  skipped: [
    { row: 2, message: 'Acme Ltd already exists' },
    { row: 3, message: 'Acme Holdings matches Acme Ltd (same email)' },
    { row: 4, message: 'Mixed matches Acme Ltd (same email and tax number)' },
  ],
  matches: [
    { row: 2, label: 'Acme Ltd', existing: [{ id: 'c1', name: 'Acme Ltd' }], on: ['name'], choice: 'skip' },
    { row: 3, label: 'Acme Holdings', existing: [{ id: 'c1', name: 'Acme Ltd' }], on: ['email'], choice: 'skip' },
    { row: 4, label: 'Mixed', existing: [{ id: 'c1', name: 'Acme Ltd' }, { id: 'c2', name: 'Beta Co' }], on: ['email', 'taxId'], choice: 'skip' },
  ],
};
const FILE = 'Name,Email,Phone,Tax ID\nAcme Ltd,,03-9999999,\nAcme Holdings,ap@acme.example,,\nMixed,hi@beta.example,,515123456\nGamma Inc,g@gamma.example,,';

test('J-3: after the check, each row already there can be skipped, updated or added anyway; only changed rows are sent', async () => {
  const sent: Array<Record<string, unknown>> = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith('/undo')) return Response.json({ removed: 1, kept: [], restored: 1, changedSince: [] });
    if (!url.endsWith('/import-records')) return Response.json({});
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    sent.push(body);
    return Response.json(body.dryRun ? CHECK : { ...CHECK, dryRun: false, created: 2, updated: 1, skipped: [CHECK.skipped[2]], batchId: 'imp_0123456789abcdef' });
  };
  render(<ImportSettings />);
  await upload('customers.csv', FILE);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check against existing customers' })); });

  const panel = await screen.findByTestId('import-duplicate-choices');
  assert.match(panel.textContent || '', /Already there: 3 rows/);
  const row = (n: number) => within(panel).getByRole('radiogroup', { name: new RegExp(`^Row ${n}:`) });
  assert.match(row(3).getAttribute('aria-labelledby') ? (document.getElementById(row(3).getAttribute('aria-labelledby')!)?.textContent || '') : '', /“Acme Holdings” — already there as “Acme Ltd” \(same email\)/);
  for (const n of [2, 3, 4]) assert.equal((within(row(n)).getByRole('radio', { name: 'Skip' }) as HTMLInputElement).checked, true, `row ${n} starts on skip`);
  const ambiguous = within(row(4)).getByRole('radio', { name: /Update \(matches 2 customers/ }) as HTMLInputElement;
  assert.equal(ambiguous.disabled, true, 'a row matching two customers cannot be an update');

  fireEvent.click(within(row(2)).getByRole('radio', { name: 'Update “Acme Ltd”' }));
  fireEvent.click(within(row(3)).getByRole('radio', { name: 'Add anyway' }));
  assert.match(within(panel).getByRole('status').textContent || '', /1 skipped, 1 to update, 1 to add anyway/);

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Import 4 customers/ })); });
  assert.deepEqual(sent[0].duplicates, undefined, 'the check sends no choices');
  assert.deepEqual(sent[1].duplicates, { 2: 'update', 3: 'create' }, 'row 4, left on skip, is not sent');
  assert.equal(sent[1].dryRun, false);
  assert.match(document.body.textContent || '', /Imported 2 customers\. Updated 1 already there\. Skipped 1 that already existed\./);
  // the count comparison accounts for the updated row: 4 rows = 2 created + 1 skipped + 1 updated
  const counts = screen.getByRole('table', { name: 'Source record counts and server-reported import counts' });
  assert.match(counts.textContent || '', /Reported as existing \(updated\)1/);
  assert.match(counts.textContent || '', /Submitted rows not accounted for0/);

  const success = mock.method(toast, 'success', () => '');
  try {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Undo this import' })); });
    assert.match(String(success.mock.calls.at(-1)?.arguments[0]), /^Removed 1 imported record; put back 1 updated\.$/);
  } finally {
    success.mock.restore();
  }
});

test('J-3: the review now says a shared email or tax ID is skipped, not made into a second record', async () => {
  render(<ImportSettings />);
  await upload('customers.csv', 'Name,Email\nAcme Holdings,ap@acme.example');
  const text = document.body.textContent || '';
  assert.match(text, /A row with the same email address or tax ID is skipped unless you choose otherwise after the check/);
  assert.doesNotMatch(text, /normally creates a separate record/);
});

test('J-3: when the server refuses the choices, they stay on screen to be changed (Codex review of #1214)', async () => {
  const sent: Array<Record<string, unknown>> = [];
  const twoOnAcme = {
    ...CHECK,
    skipped: CHECK.skipped.slice(0, 2),
    matches: CHECK.matches.slice(0, 2),
  };
  globalThis.fetch = async (input, init) => {
    if (!String(input).endsWith('/import-records')) return Response.json({});
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    sent.push(body);
    if (body.dryRun) return Response.json(twoOnAcme);
    const duplicates = body.duplicates as Record<string, string>;
    if (duplicates['2'] === 'update' && duplicates['3'] === 'update') {
      return Response.json({ message: 'Rows 2 and 3 would both update Acme Ltd. Choose update for one of them.' }, { status: 400 });
    }
    return Response.json({ ...twoOnAcme, dryRun: false, created: 1, updated: 1, skipped: [twoOnAcme.skipped[1]], batchId: 'imp_00000000000000aa' });
  };
  const error = mock.method(toast, 'error', () => '');
  try {
    render(<ImportSettings />);
    await upload('customers.csv', FILE);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check against existing customers' })); });
    const row = (n: number) => within(screen.getByTestId('import-duplicate-choices')).getByRole('radiogroup', { name: new RegExp(`^Row ${n}:`) });
    fireEvent.click(within(row(2)).getByRole('radio', { name: 'Update “Acme Ltd”' }));
    fireEvent.click(within(row(3)).getByRole('radio', { name: 'Update “Acme Ltd”' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Import 4 customers/ })); });

    assert.match(String(error.mock.calls.at(-1)?.arguments[0]), /Rows 2 and 3 would both update Acme Ltd/);
    // the choices are still there, as chosen, and one can be changed
    assert.equal((within(row(3)).getByRole('radio', { name: 'Update “Acme Ltd”' }) as HTMLInputElement).checked, true);
    fireEvent.click(within(row(3)).getByRole('radio', { name: 'Skip' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Import 4 customers/ })); });
    assert.deepEqual(sent.at(-1)?.duplicates, { 2: 'update' });
    assert.match(document.body.textContent || '', /Imported 1 customers\. Updated 1 already there\./);
  } finally {
    error.mock.restore();
  }
});

