/**
 * #1333 P1.9 batch 2: Banking, Journal and Accounts controls use the shared button primitives and
 * selected treatment. The blocked dialogs (#1818, #1842, #1766), the reporting screens and the
 * compact report controls are left for their own work.
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import fs from 'node:fs';
import { join } from 'node:path';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import Banking from '../components/banking/Banking';
import BankLineDetailsExport from '../components/banking/BankLineDetailsExport';
import ConnectedBanks from '../components/banking/ConnectedBanks';
import JournalView, { type JournalListEntry } from '../components/ledger/JournalView';
import ChartOfAccountsView from '../components/ledger/ChartOfAccountsView';
import { AccountRegisterView } from '../components/finance/AccountRegisterView';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { getSupabase } from '../lib/db/client';
import { makeChartAccount, makeTransaction } from './fixtures';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { stubFetch, stubFetchWithBodies } from './helpers/dom';

const source = (relativePath: string) => fs.readFileSync(join(process.cwd(), relativePath), 'utf8');
const hasShared = (relativePath: string, ...classes: string[]) => {
  const text = source(relativePath);
  for (const cls of classes) assert.match(text, new RegExp(`\\b${cls}\\b`), `${relativePath} must render ${cls}`);
  return text;
};
const noOld = (relativePath: string, ...fragments: string[]) => {
  const text = source(relativePath);
  for (const fragment of fragments) assert.equal(text.includes(fragment), false, `${relativePath} still contains ${fragment}`);
};

const bankAccount = () => makeChartAccount({ id: 'bank-1', name: 'Operating Checking', type: 'asset', subtype: 'bank' });
const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const journalEntry = (id: string, date: string, description: string): JournalListEntry => ({
  id, uid: 'u', workspaceId: 'w', date, description, createdAt: '', kind: 'journal',
  lines: [{ accountId: 'rent', accountName: 'Rent', debit: 50000, credit: 0 }, { accountId: 'bank', accountName: 'Checking', debit: 0, credit: 50000 }],
});

afterEach(async () => {
  cleanup();
  await getSupabase().auth.dispose();
});

describe('P1.9 batch 2 source contracts', () => {
  test('Banking, connected banks and the Plaid connect button use shared variants and keep their gates', () => {
    hasShared('src/components/banking/Banking.tsx', 'btn-tonal', 'btn-primary');
    noOld('src/components/banking/Banking.tsx', 'h-12 px-6 bg-[var(--surface)]', 'mt-6 min-h-11 px-6 py-3 bg-[var(--text)]');
    const banking = source('src/components/banking/Banking.tsx');
    assert.match(banking, /const canImport = !isGuest && hasRoleAtLeast\(role, 'bookkeeper'\)/);
    assert.match(banking, /const canWrite = isGuest \|\| hasRoleAtLeast\(role, 'bookkeeper'\)/);
    assert.match(banking, /aria-describedby=\{!canImport \? 'bank-import-permission' : undefined\}/);
    hasShared('src/components/banking/BankLineDetailsExport.tsx', 'btn-tonal');
    hasShared('src/components/banking/ConnectedBanks.tsx', 'btn-tonal', 'btn-quiet');
    assert.match(source('src/components/banking/ConnectedBanks.tsx'), /\(role === 'owner' \|\| role === 'accountant'\)/);
    hasShared('src/components/finance/PlaidConnectButton.tsx', 'btn-tonal');
    noOld('src/components/finance/PlaidConnectButton.tsx', 'h-12 px-6 bg-[var(--surface)]');
  });

  test('Journal, accounts, account register and account report controls use shared variants', () => {
    hasShared('src/components/ledger/JournalView.tsx', 'btn-tonal', 'btn-quiet', 'btn-icon', 'btn-danger');
    noOld('src/components/ledger/JournalView.tsx', 'p-0.5 text-[var(--muted)]', 'bg-[var(--warn)] text-[var(--on-warn)]');
    hasShared('src/components/ledger/ChartOfAccountsView.tsx', 'option-state', 'btn-quiet', 'btn-icon', 'btn-tonal', 'btn-danger');
    hasShared('src/components/finance/AccountRegisterView.tsx', 'option-state', 'btn-quiet', 'btn-icon', 'btn-primary');
    hasShared('src/components/ledger/GeneralLedgerView.tsx', 'btn-tonal');
    noOld('src/components/ledger/GeneralLedgerView.tsx', 'bg-[var(--contrast-bg)] hover:brightness-95 dark:bg-[var(--contrast-bg)]');
  });

  test('Reconciliation and bank-line dialogs use shared variants and the shared selected style', () => {
    hasShared('src/components/ledger/ReconciliationView.tsx', 'option-state', 'btn-quiet', 'btn-tonal', 'btn-primary', 'btn-icon');
    hasShared('src/components/ledger/BankLineActionDialog.tsx', 'btn-tonal', 'btn-primary', 'btn-quiet');
    hasShared('src/components/ledger/CreateFromBankLine.tsx', 'btn-primary');
    noOld('src/components/ledger/BankLineActionDialog.tsx', 'rounded-lg bg-[var(--brass)] px-4 py-2 text-sm font-bold');
    assert.match(source('src/components/ledger/BankLineActionDialog.tsx'), /<button type="submit" disabled=\{busy\} className="btn-primary">/);
    const reconciliation = source('src/components/ledger/ReconciliationView.tsx');
    assert.match(reconciliation, /<motion\.button type="button" role="button" aria-pressed=\{isSelected\}/,
      'the animated ledger row is recognised as a button and is no longer a custom-clickable candidate');
    assert.match(reconciliation, /e\.stopPropagation\(\);\s*return handleUndoAlignment/);
    assert.match(reconciliation, /<AsyncButton\s+variant="danger"/);
  });

  test('selected-state controls pair .option-state with a shared button variant', () => {
    for (const file of [
      'src/components/ledger/ChartOfAccountsView.tsx',
      'src/components/ledger/ReconciliationView.tsx',
      'src/components/finance/AccountRegisterView.tsx',
    ]) {
      const text = source(file);
      assert.match(text, /option-state btn-(primary|tonal|quiet|danger|icon)\b/,
        `${file} selected control must pair .option-state with a shared button variant`);
    }
    const chart = source('src/components/ledger/ChartOfAccountsView.tsx');
    assert.match(chart, /aria-pressed=\{showArchived\}/);
    const register = source('src/components/finance/AccountRegisterView.tsx');
    assert.match(register, /aria-pressed=\{unclearedOnly\}/);
    const reconciliation = source('src/components/ledger/ReconciliationView.tsx');
    assert.match(reconciliation, /aria-pressed=\{viewMode === 'pending'\}/);
    assert.match(reconciliation, /aria-pressed=\{viewMode === 'history'\}/);
  });

  test('compact report controls and the two chart clickables are left alone', () => {
    assert.match(source('src/components/ledger/TrialBalanceView.tsx'), /min-h-11 px-3 py-1 bg-\[var\(--ink\)\]/,
      'the compact trial-balance report controls stay for the reporting batch');
    assert.match(source('src/components/charts/ChartDragBrush.tsx'), /onPointerDown=/);
    assert.match(source('src/components/intelligence/ProjectProfitMatrix.tsx'), /onClick=/);
  });
});

describe('P1.9 rendered Banking, Journal and Accounts controls', () => {
  test('Banking header actions, Plaid connect and retry use shared buttons', () => {
    setComponentWorkspace('owner', 'USD');
    stubFetch(200, { banks: [] });
    useLedgerStore.setState({ accounts: [bankAccount()], transactions: [], bankLines: [] });
    useDataNeedsStore.setState({ asked: [], loaded: {}, failed: {}, loadedWorkspaceId: null });
    markComponentCollectionsLoaded('accounts', 'transactions', 'bankLines');
    render(<Banking />);
    for (const name of ['Import statement', 'Money in', 'Money out', 'Transfer Funds', 'Make deposit']) {
      assert.match(screen.getByRole('button', { name }).className, /\bbtn-tonal\b/, name);
    }
    assert.match(screen.getByRole('button', { name: 'Connect Bank' }).className, /\bbtn-tonal\b/);
    cleanup();

    useLedgerStore.setState({ accounts: [], transactions: [], bankLines: [] });
    useDataNeedsStore.setState({ failed: { accounts: 'Offline' } });
    render(<Banking />);
    assert.match(screen.getByRole('button', { name: 'Try again' }).className, /\bbtn-primary\b/);
  });

  test('Bank-line details export uses the shared tonal button', () => {
    setComponentWorkspace('owner', 'USD');
    markComponentCollectionsLoaded('bankLines', 'accounts');
    useLedgerStore.setState({
      accounts: [bankAccount()],
      bankLines: [{ id: 'b1', workspaceId: 'component-workspace', date: '2026-10-01', description: 'Deposit', amountCents: 100, status: 'pending', accountId: 'bank-1' } as never],
      truncatedCollections: {},
    });
    render(<BankLineDetailsExport />);
    assert.match(screen.getByRole('button', { name: 'Export bank line details' }).className, /\bbtn-tonal\b/);
  });

  test('Connected banks uses shared tonal sync/retry and quiet disconnect, keeping the owner gate', async () => {
    setComponentWorkspace('owner');
    stubFetchWithBodies(200, {
      banks: [{ id: 'b2', institutionName: 'Chase', status: 'active', lastSyncedAt: '2026-10-01T10:00:00.000Z' }],
    });
    const view = render(<ConnectedBanks onSync={() => {}} />);
    const sync = await screen.findByRole('button', { name: /Sync Feed Chase/ });
    assert.match(sync.className, /\bbtn-tonal\b/);
    const disconnect = screen.getByRole('button', { name: 'Disconnect Chase' });
    assert.match(disconnect.className, /\bbtn-quiet\b/);
    assert.match(disconnect.className, /text-\[var\(--neg\)\]/);
    view.unmount();

    stubFetchWithBodies(500, { error: 'down' });
    render(<ConnectedBanks />);
    const retry = await screen.findByRole('button', { name: 'Try again' });
    assert.match(retry.className, /\bbtn-tonal\b/);
  });

  test('Journal print, row actions, reverse and cancel use shared buttons', () => {
    setComponentWorkspace('owner', 'USD');
    const entries = [journalEntry('b', '2026-10-02', 'Fix a typo'), journalEntry('a', '2026-09-30', 'September accrual')];
    render(<JournalView journalEntries={entries} formatCurrency={money} canEdit onReverse={() => {}} onDuplicate={() => {}} />);
    assert.match(screen.getByRole('button', { name: 'Print journal' }).className, /\bbtn-tonal\b/);
    const show = screen.getByRole('button', { name: 'Show the lines of Fix a typo on 2026-10-02' });
    assert.match(show.className, /\bbtn-quiet\b.*\bbtn-icon\b/);
    assert.match(screen.getByRole('button', { name: 'Duplicate Fix a typo of 2026-10-02' }).className, /\bbtn-quiet\b.*\bbtn-icon\b/);
    const reverse = screen.getByRole('button', { name: 'Reverse Fix a typo of 2026-10-02' });
    assert.match(reverse.className, /\bbtn-quiet\b.*\bbtn-icon\b/);
    fireEvent.click(reverse);
    assert.match(screen.getByRole('button', { name: 'Reverse it' }).className, /\bbtn-danger\b/);
    assert.match(screen.getByRole('button', { name: 'Cancel' }).className, /\bbtn-quiet\b/);
  });

  test('Chart of accounts archived toggle, export, row menu and viewer gate keep their shared classes', () => {
    setComponentWorkspace('owner');
    const accounts = [
      makeChartAccount({ id: 'rent', code: '6100', name: 'Rent', type: 'expense', category: 'Operating' }),
      makeChartAccount({ id: 'old', code: '6900', name: 'Old supplies', type: 'expense', isArchived: true, isActive: false }),
    ];
    const props = { accounts, searchTerm: '', formatCurrency: (c: number) => String(c), onDrillDown: () => {}, onDeleteAccount: () => {} };
    const view = render(<ChartOfAccountsView {...props} />);
    const archived = screen.getByRole('button', { name: 'Show archived accounts (1)' });
    assert.match(archived.className, /\boption-state\b.*\bbtn-quiet\b/);
    assert.equal(archived.getAttribute('aria-pressed'), 'false');
    fireEvent.click(archived);
    assert.equal(archived.getAttribute('aria-pressed'), 'true');
    assert.match(screen.getByRole('button', { name: /Export CSV/i }).className, /\bbtn-tonal\b/);
    const options = screen.getByRole('button', { name: 'Account options for Old supplies' });
    assert.match(options.className, /\bbtn-quiet\b.*\bbtn-icon\b/);
    fireEvent.click(options);
    assert.match(screen.getByRole('button', { name: 'Restore' }).className, /\bbtn-quiet\b/);
    assert.match(screen.getByRole('button', { name: 'Delete' }).className, /\bbtn-danger\b/);
    view.unmount();

    setComponentWorkspace('viewer');
    render(<ChartOfAccountsView {...props} />);
    assert.equal(screen.queryByRole('button', { name: /Account options/ }), null);
  });

  test('Account register cleared controls use the shared selected style and buttons', () => {
    setComponentWorkspace('bookkeeper', 'USD');
    stubFetch(404);
    useLedgerStore.setState({
      accounts: [makeChartAccount({ id: 'bank', name: 'Checking', type: 'asset' })],
      transactions: [makeTransaction({ id: 't1', date: '2026-05-01', description: 'Sale', lines: [{ accountId: 'bank', accountName: 'bank', amountCents: 50000 }, { accountId: 'sales', accountName: 'sales', amountCents: -50000 }] })],
      baseCurrency: 'USD',
    });
    render(<AccountRegisterView />);
    const toggle = document.getElementById('btn-register-uncleared-toggle')!;
    assert.match(toggle.className, /\boption-state\b.*\bbtn-quiet\b/);
    assert.equal(toggle.getAttribute('aria-pressed'), 'false');
    fireEvent.click(toggle);
    assert.equal(toggle.getAttribute('aria-pressed'), 'true');
    const mark = screen.getByRole('button', { name: 'Mark transaction as cleared' });
    assert.match(mark.className, /\bbtn-quiet\b.*\bbtn-icon\b/);
    fireEvent.click(mark);
    assert.match(screen.getByRole('button', { name: 'Mark cleared' }).className, /\bbtn-primary\b/);
    assert.match(screen.getByRole('button', { name: 'Cancel' }).className, /\bbtn-quiet\b/);
  });
});
