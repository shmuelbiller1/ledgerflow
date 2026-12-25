/** P2-6: the page that moves books here: the old program's file, one account to choose, record, and both programs agree. */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MigrationTrialBalanceProof } from '../components/platform/settings/MigrationTrialBalanceProof';
import OpeningDocumentsDialog from '../components/common/OpeningDocumentsDialog';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount } from './fixtures';

afterEach(async () => { cleanup(); useLedgerStore.setState({ accounts: [] }); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

const chart = [
  makeChartAccount({ id: 'bank', code: '1000', name: 'Bank', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'van', code: '2500', name: 'Van loan', type: 'liability', category: 'Loans' }),
  makeChartAccount({ id: 'obe', code: '3900', name: 'Opening Balance Equity', type: 'equity', category: 'Equity' }),
];
const OLD = 'Fern Studio\nTrial Balance\n"As of June 30, 2026"\n\n,Debit,Credit\nBank,900,\nTruck loan,,900\nTOTAL,900,900\n';

/** The server: empty books until the opening balances arrive. */
function books() {
  const sent: Array<Record<string, unknown>> = [];
  let recorded = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/opening-balances')) {
      sent.push(JSON.parse(String(init?.body)));
      recorded = true;
      return new Response(JSON.stringify({ status: 'success', debitsCents: 900 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    const amount = recorded ? 900 : 0;
    const rows = recorded ? [
      { id: 'bank', code: '1000', name: 'Bank', type: 'asset', debit: 900, credit: 0 }, { id: 'van', code: '2500', name: 'Van loan', type: 'liability', debit: 0, credit: 900 },
    ] : [];
    return new Response(JSON.stringify({
      accounts: rows, totalDebit: amount, totalCredit: amount, isBalanced: true,
      migrationControls: {
        currency: 'JPY', asOfDate: '2026-06-30', chartAccounts: chart,
        glControls: { trialBalanceCents: amount, arCents: 0, apCents: 0, cashCents: amount, taxPayableCents: 0, taxAccountName: null },
        subledgerControls: { openArCount: 0, openArCents: 0, openApCount: 0, openApCents: 0 },
      },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return sent;
}

const give = async (role: 'owner' | 'bookkeeper') => {
  setComponentWorkspace(role, 'JPY');
  useLedgerStore.setState({ accounts: chart });
  render(<MigrationTrialBalanceProof workspaceId="component-workspace" />);
  fireEvent.change(screen.getByLabelText(/Trial balance of the old program/), { target: { files: [new File([OLD], 'old.csv', { type: 'text/csv' })] } });
  await screen.findByText(/old\.csv: 2 accounts/);
  assert.equal(screen.getByLabelText<HTMLInputElement>(/Day of the trial balance/).value, '2026-06-30', 'the day comes from the file');
  fireEvent.click(screen.getByRole('button', { name: 'Compare' }));
  return within(await screen.findByTestId('move-books-steps').catch(() => document.body));
};

test('one account has another name here: choose it, record, and both programs agree', async () => {
  const sent = books();
  const steps = await give('owner');
  const record = () => steps.getByRole<HTMLButtonElement>('button', { name: 'Record these opening balances' });
  assert.equal(record().disabled, true, 'not before every line has its place');
  fireEvent.change(steps.getByLabelText('Account for Truck loan'), { target: { value: 'van' } });
  await waitFor(() => assert.equal(record().disabled, false));
  fireEvent.click(record());
  await screen.findByTestId('migration-ready-banner');
  assert.deepEqual(sent, [{ date: '2026-06-30', balances: [{ accountId: 'bank', amountCents: 900 }, { accountId: 'van', amountCents: 900 }] }]);
  assert.equal(useAuthStore.getState().getCurrentWorkspace()?.openingBalanceDate, '2026-06-30');
});

test('a bookkeeper sees the comparison and who can finish it, not the button', async () => {
  books();
  await give('bookkeeper');
  await screen.findByText(/recorded by an owner or accountant/);
  assert.equal(screen.queryByRole('button', { name: 'Record these opening balances' }), null);
});

test('the unpaid invoices come from the old program’s report; a date that fits both ways is asked, not guessed', async () => {
  setComponentWorkspace('owner', 'USD');
  render(<OpeningDocumentsDialog side="customer" onClose={() => {}} />);
  const paste = () => screen.getByRole<HTMLTextAreaElement>('textbox').value;
  fireEvent.change(screen.getByLabelText(/unpaid invoices from the old program/), { target: { files: [new File(
    [',Date,Num,Due date,Open balance\nOak Cafe\n,03/04/2026,1001,04/04/2026,"1,800.00"\n,03/05/2026,,03/05/2026,-20.00\nTotal for Oak Cafe,,,,"1,780.00"\n'], 'open.csv', { type: 'text/csv' })] } });
  const order = await screen.findByLabelText(/How are the dates in this file written/);
  assert.equal(paste(), '');
  assert.ok(screen.getByText(/Lines with a credit left out: 1/));
  fireEvent.change(order, { target: { value: 'day' } });
  await waitFor(() => assert.equal(paste(), 'Oak Cafe\t1001\t2026-04-03\t2026-04-04\t1,800.00'));
});
