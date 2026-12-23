import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import ImportSettings from '../components/platform/settings/ImportSettings';
import { setComponentWorkspace, markComponentCollectionsLoaded } from './helpers/componentFixtures';
import { stubServer } from './helpers/failureHarness';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import { parseIifTransactions } from '../lib/iifTransactions';
import { planIifTransactions, iifTransactionIds } from '../lib/iifTransactionPlan';

/**
 * E-54 / #1477 Q7: the transactions review/preview path a QuickBooks Desktop IIF file goes through.
 *
 * An IIF file's TRNS/SPL/ENDTRNS groups are reviewed in the Transactions section before anything is
 * posted: a balanced, accounted-for group posts through /api/v1/transactions/bulk (with the same
 * Idempotency-Key pattern as the QBO wizard), and every unbalanced or unreadable group is refused
 * with its line numbers and is never posted. Duplicate re-import is detected by source id.
 */
const FIXTURE = [
  '!HDR\tPROD\tVER\tREL\tIIFVER\tDATE\tTIME\tACCTNT\tACCNTNT\tSPLITTIME',
  'HDR\tLedgerFlow\tVersion 1.0\tRelease 1\t1\t12/22/2026\t10:00:00\tN\t\t',
  '!ACCNT\tNAME\tREFNUM\tTIMESTAMP\tACCNTTYPE\tDESC\tACCNUM',
  'ACCNT\tChecking\t80000001\t20240201120000\tBANK\tMain operating account\t1010',
  'ACCNT\tOffice Costs\t80000002\t20240201120000\tEXPENSE\tPaper, ink\t5000',
  '!TRNS\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT',
  '!SPL\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT\tMEMO',
  'TRNS\tJOURNAL\t12/20/2026\tChecking\tPayroll\t-100.00',
  'SPL\tJOURNAL\t12/20/2026\tOffice Costs\t\t100.00\tPaper',
  'ENDTRNS',
  'TRNS\tJOURNAL\t12/20/2026\tChecking\tBad journal\t35.00',
  'SPL\tJOURNAL\t12/20/2026\tOffice Costs\t\t10.00\tBroken',
  'ENDTRNS',
  '',
].join('\n');

const ACCOUNTS = [
  { id: 'checking', uid: 'test-user', workspaceId: 'component-workspace', code: '1010', name: 'Checking', type: 'asset', balanceCents: 0 },
  { id: 'office-costs', uid: 'test-user', workspaceId: 'component-workspace', code: '5000', name: 'Office Costs', type: 'expense', balanceCents: 0 },
];

beforeEach(() => {
  setComponentWorkspace('owner', 'USD');
  markComponentCollectionsLoaded('accounts', 'transactions');
  useLedgerStore.setState({ accounts: ACCOUNTS, transactions: [], customers: [], vendors: [], inventory: [] } as never);
});

afterEach(async () => { cleanup(); await getSupabase().auth.dispose(); });

const uploadIif = async (text: string) => {
  const input = document.querySelector('input[type=file]') as HTMLInputElement;
  await act(async () => {
    fireEvent.change(input, { target: { files: [{ name: 'transactions.iif', type: 'text/plain', text: async () => text, arrayBuffer: async () => new TextEncoder().encode(text).buffer }] } });
  });
};

test('Q7: a balanced TRNS/SPL/ENDTRNS group posts through the bulk route, and the unbalanced one never posts', async () => {
  const server = stubServer({ name: 'ok', reply: { status: 200, body: { status: 'ok', count: 1 } } }, { isSave: call => call.url.includes('/transactions/bulk') });
  render(<ImportSettings />);
  fireEvent.change(screen.getByLabelText('CSV source'), { target: { value: 'iif' } });
  const accountsButton = screen.getAllByRole('button').find(b => b.textContent?.startsWith('Accounts'));
  fireEvent.click(accountsButton!);
  await uploadIif(FIXTURE);

  const section = await screen.findByTestId('iif-transactions-section');
  await act(async () => {});
  assert.match(section.textContent || '', /1 ready to import/);
  // the unbalanced journal is named with its line number and never posted
  const alert = within(section).getByRole('alert');
  assert.match(alert.textContent || '', /Line 11 \(JOURNAL\)/);
  assert.match(alert.textContent || '', /does not balance/);

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Import 1 transaction/i }));
  });
  const call = await server.saveSent;
  const transactions = call.body as { transactions: Array<Record<string, unknown>> };
  assert.equal((transactions as { transactions: Array<Record<string, unknown>> }).transactions.length, 1, 'only the balanced group posts');
  const posted = transactions.transactions[0];
  assert.equal(posted.date, '2026-12-20');
  assert.equal(posted.description, 'Payroll');
  assert.equal(posted.payee, 'Payroll');
  const lines = posted.lines as Array<Record<string, unknown>>;
  assert.deepEqual(lines.map(l => [l.accountId, l.amountCents]), [['checking', -10000], ['office-costs', 10000]]);
  assert.match(call.headers['idempotency-key'], /^iif_/);
});

test('Q7: a group whose source id is already in the books is detected and skipped, not posted twice', async () => {
  // the fixture's balanced group is computed exactly as the screen computes it
  const groups = parseIifTransactions(FIXTURE, 'USD');
  const plan = planIifTransactions(groups, ACCOUNTS);
  const ready = plan.ready.map(r => r.group);
  assert.equal(ready.length, 1, 'the fixture holds one balanced group');
  const [id] = await iifTransactionIds('component-workspace', plan.ready);
  useLedgerStore.setState({ transactions: [{ id } as never] });

  const server = stubServer({ name: 'ok', reply: { status: 200, body: { status: 'ok', count: 1 } } }, { isSave: call => call.url.includes('/transactions/bulk') });
  render(<ImportSettings />);
  fireEvent.change(screen.getByLabelText('CSV source'), { target: { value: 'iif' } });
  const accountsButton = screen.getAllByRole('button').find(b => b.textContent?.startsWith('Accounts'));
  fireEvent.click(accountsButton!);
  await uploadIif(FIXTURE);

  await screen.findByTestId('iif-transactions-section');
  // the already-saved group is reported up front and the import button refuses to post again
  await screen.findByText(/already in the books and will be skipped/);
  const button = screen.getByRole('button', { name: /Nothing new to import/i });
  assert.equal(button.hasAttribute('disabled'), true);
  assert.equal(server.calls.filter(c => c.url.includes('/transactions/bulk')).length, 0, 'no bulk request fires');
});

test('Q7: a group whose account is missing from the workspace is refused and never posted', async () => {
  const server = stubServer({ name: 'ok', reply: { status: 200, body: { status: 'ok', count: 1 } } }, { isSave: call => call.url.includes('/transactions/bulk') });
  render(<ImportSettings />);
  fireEvent.change(screen.getByLabelText('CSV source'), { target: { value: 'iif' } });
  const accountsButton = screen.getAllByRole('button').find(b => b.textContent?.startsWith('Accounts'));
  fireEvent.click(accountsButton!);
  // only Office Costs exists; the balanced group's Checking line is refused
  useLedgerStore.setState({ accounts: [ACCOUNTS[1]], transactions: [] } as never);
  await uploadIif(FIXTURE);

  await screen.findByTestId('iif-transactions-section');
  const alert = await screen.findByRole('alert');
  assert.match(alert.textContent || '', /Line 8 \(JOURNAL\)/);
  assert.match(alert.textContent || '', /Checking.*not in this workspace/);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Nothing new to import/i }));
  });
  assert.equal(server.calls.filter(c => c.url.includes('/transactions/bulk')).length, 0, 'no bulk request fires');
});

test('Q7: leaving the screen during the one-by-one retry stops the writes', async () => {
  // two balanced groups, one chunk; the chunk is refused "already exists", the per-entry fallback
  // starts — then the screen is left and no further write may be attempted.
  const DOUBLE_FIXTURE = [
    '!HDR\tPROD\tVER\tREL\tIIFVER\tDATE\tTIME',
    'HDR\tLedgerFlow\tVersion 1.0\tRelease 1\t1\t12/22/2026\t10:00:00',
    '!TRNS\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT',
    '!SPL\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT\tMEMO',
    'TRNS\tJOURNAL\t12/20/2026\tChecking\tPayroll A\t-100.00',
    'SPL\tJOURNAL\t12/20/2026\tOffice Costs\t\t100.00\tPaper',
    'ENDTRNS',
    'TRNS\tJOURNAL\t12/20/2026\tChecking\tPayroll B\t-50.00',
    'SPL\tJOURNAL\t12/20/2026\tOffice Costs\t\t50.00\tInk',
    'ENDTRNS',
    '',
  ].join('\n');
  const bulkCalls: Array<Record<string, unknown>> = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('/transactions/bulk')) {
      const body = JSON.parse(String(init?.body));
      const txs = (body.transactions as Array<Record<string, unknown>>).length;
      bulkCalls.push({ url, body });
      if (txs === 2) {
        // the chunk call is refused as "already exists" → the per-entry fallback starts
        return Response.json({ status: 'error', message: 'Transaction already exists' }, { status: 409 });
      }
      // the per-entry call hangs until the screen is left; honour the abort signal
      const signal = init?.signal as AbortSignal | undefined;
      await new Promise<void>((_resolve, reject) => {
        const onAbort = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
        if (signal?.aborted) return onAbort();
        signal?.addEventListener('abort', onAbort);
        setTimeout(() => reject(new Error('per-entry write should never reach the network after the screen is left')), 5000);
      });
      return Response.json({ status: 'ok', count: 1 });
    }
    return Response.json({});
  };
  const { unmount } = render(<ImportSettings />);
  fireEvent.change(screen.getByLabelText('CSV source'), { target: { value: 'iif' } });
  const accountsButton = screen.getAllByRole('button').find(b => b.textContent?.startsWith('Accounts'));
  fireEvent.click(accountsButton!);
  await uploadIif(DOUBLE_FIXTURE);
  const button = await screen.findByRole('button', { name: /Import 2 transactions/i });
  fireEvent.click(button);
  await act(async () => { await new Promise(r => setTimeout(r, 400)); });
  assert.equal(bulkCalls.length, 2, 'the chunk call and the first per-entry call are in flight');
  // leave the screen: the abort controller stops the one-by-one retry
  unmount();
  await act(async () => { await new Promise(r => setTimeout(r, 200)); });
  const observed = bulkCalls.length;
  await act(async () => { await new Promise(r => setTimeout(r, 300)); });
  assert.equal(bulkCalls.length, observed, 'no further write may be attempted after the screen is left');
});

