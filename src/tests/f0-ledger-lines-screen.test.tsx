/**
 * F-0 (AI #21) on the screens: create a foreign-currency entry with no saved rate (it waits for one, then posts
 * with that rate), edit and remove a line of an old record, and undo a posted entry from the journal.
 */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import JournalEntryModal from '../components/ledger/JournalEntryModal';
import JournalView, { type JournalListEntry } from '../components/ledger/JournalView';
import TransactionEditModal from '../components/transactions/TransactionEditModal';
import { useLedgerStore } from '../stores/useLedgerStore';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount, makeTransaction } from './fixtures';
import { forgetKeptLists } from '../lib/keptLists';

const bank = makeChartAccount({ id: 'bank', code: '1000', name: 'Checking', type: 'asset', category: 'Cash' });
const fees = makeChartAccount({ id: 'fees', code: '6100', name: 'Bank fees', type: 'expense', category: 'Expenses' });
const rent = makeChartAccount({ id: 'rent', code: '6000', name: 'Rent', type: 'expense', category: 'Expenses' });

let posted: Record<string, unknown>[] = [];
beforeEach(() => {
  posted = [];
  setComponentWorkspace('owner', 'USD');
  useLedgerStore.setState({ baseCurrency: 'USD', transactions: [], lockDate: null, accounts: [bank, fees, rent] });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/fx/rate')) return new Response('{}', { status: 503 });
    if (url.endsWith('/api/v1/transactions')) {
      posted.push(JSON.parse(String(init?.body)).transaction);
      return new Response(JSON.stringify({ status: 'success' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({ links: [], questions: [] }), { status: 200 });
  }) as typeof fetch;
});
afterEach(() => { cleanup(); forgetKeptLists(); });

describe('F-0 ledger lines on the screens', () => {
  test('create: a foreign-currency entry with no saved rate waits for a typed rate, then posts with it', async () => {
    render(<JournalEntryModal isOpen onClose={() => {}} user={{ uid: 'test-user' } as never} accounts={[bank, fees]} workspaceId="component-workspace" />);
    fireEvent.change(screen.getByLabelText('Currency'), { target: { value: 'EUR' } });
    await waitFor(() => assert.ok(screen.getByText('No rate found for EUR: type it')));
    assert.equal((screen.getByLabelText('USD for 1 EUR') as HTMLInputElement).value, '');
    fireEvent.change(screen.getByLabelText('Account for line 1'), { target: { value: 'fees' } });
    fireEvent.change(screen.getByLabelText('Debit amount for line 1'), { target: { value: '100' } });
    fireEvent.change(screen.getByLabelText('Account for line 2'), { target: { value: 'bank' } });
    fireEvent.change(screen.getByLabelText('Credit amount for line 2'), { target: { value: '100' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /RECORD THE ENTRY/ })); });
    assert.equal(posted.length, 0, 'not posted without a rate');
    fireEvent.change(screen.getByLabelText('USD for 1 EUR'), { target: { value: '1.1' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /RECORD THE ENTRY/ })); });
    await waitFor(() => assert.equal(posted.length, 1));
    assert.deepEqual((posted[0].lines as Array<{ amountCents: number }>).map(l => l.amountCents), [11000, -11000]);
    assert.deepEqual([posted[0].originalCurrency, posted[0].exchangeRate, posted[0].currency], ['EUR', 1.1, 'USD']);
  });

  test('edit: an old record with no rate keeps its lines and accepts a new description', async () => {
    const oldRecord = makeTransaction({
      id: 'old-record', workspaceId: 'component-workspace', date: '2026-09-30', description: 'Old record', currency: 'USD', totalAmountCents: 10000,
      lines: [
        { accountId: 'fees', accountName: 'Bank fees', amountCents: 10000 },
        { accountId: 'bank', accountName: 'Checking', amountCents: -10000 },
      ],
    });
    let saved: Partial<typeof oldRecord> | undefined;
    render(<TransactionEditModal isOpen transaction={oldRecord} accounts={[bank, fees]} onClose={() => {}} onUpdate={(_id, updates) => { saved = updates; return false; }} />);
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Old record, checked' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save changes' })); });
    assert.equal(saved?.description, 'Old record, checked');
    assert.deepEqual(saved?.lines?.map(line => line.amountCents), [10000, -10000]);
    assert.deepEqual(saved?.lines?.map(line => line.accountId), ['fees', 'bank']);
  });

  test('remove: a line of an old record can be taken out of the form', () => {
    const oldRecord = makeTransaction({
      id: 'old-three', workspaceId: 'component-workspace', date: '2026-09-30', description: 'Old three lines', currency: 'USD',
      lines: [
        { accountId: 'fees', accountName: 'Bank fees', amountCents: 10000 },
        { accountId: 'bank', accountName: 'Checking', amountCents: -10000 },
        { accountId: 'rent', accountName: 'Rent', amountCents: 0 },
      ],
    });
    render(<TransactionEditModal isOpen transaction={oldRecord} accounts={[bank, fees, rent]} onClose={() => {}} onUpdate={() => false} />);
    assert.equal(screen.getAllByRole('button', { name: /Remove distribution line \d+/ }).length, 3);
    fireEvent.click(screen.getByRole('button', { name: 'Remove distribution line 3' }));
    assert.equal(screen.getAllByRole('button', { name: /Remove distribution line \d+/ }).length, 2);
    assert.equal((screen.getByLabelText('Chart of Account for line 1') as HTMLSelectElement).value, 'fees');
  });

  test('undo: a posted old record gets a reversal from the journal with a day and a reason', async () => {
    const entry: JournalListEntry = {
      id: 'old-posted', uid: 'u', workspaceId: 'w', date: '2026-09-30', description: 'Old posted', createdAt: '', kind: 'journal',
      lines: [{ accountId: 'fees', accountName: 'Bank fees', debit: 10000, credit: 0 }, { accountId: 'bank', accountName: 'Checking', debit: 0, credit: 10000 }],
    };
    const reversed: Array<[string, string, string]> = [];
    render(<JournalView journalEntries={[entry]} formatCurrency={cents => `$${(cents / 100).toFixed(2)}`} canEdit
      onReverse={(e, date, reason) => { reversed.push([e.id, date, reason]); }} onDuplicate={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Reverse Old posted of Sep 30, 2026' }));
    const go = screen.getByRole('button', { name: 'Reverse it' }) as HTMLButtonElement;
    assert.equal(go.disabled, true, 'a reason is needed');
    fireEvent.change(screen.getByLabelText('Reverse on'), { target: { value: '2026-10-05' } });
    fireEvent.change(screen.getByLabelText('Why'), { target: { value: 'Entered twice' } });
    await act(async () => { fireEvent.click(go); });
    assert.deepEqual(reversed, [['old-posted', '2026-10-05', 'Entered twice']]);
  });
});
