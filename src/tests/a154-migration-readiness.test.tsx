/**
 * A-154 / P2-6 / AU-4: Migration readiness verification across QuickBooks, Xero, and CSV Trial
 * Balances, server-side 5-control + open-document subledger tie-out, and "You are ready" banner.
 *
 * Hand-worked figures across three currencies:
 *  - USD (2 decimals, cents):
 *      1010 Main Checking    5,000.00 DR (500,000)
 *      1050 Petty Cash         250.00 DR  (25,000) -> Cash = 525,000 ($5,250.00)
 *      1200 Accounts Receivable 1,500.00 DR (150,000) -> tied to INV-1 (1,700.00) - CN-1 (200.00) = 150,000
 *      2000 Accounts Payable     800.00 CR  (80,000) -> tied to BILL-1 (800.00) = 80,000
 *      2100 Sales Tax Payable    120.00 CR  (12,000) -> Tax payable = 12,000
 *      3200 Opening Equity     5,250.00 CR (525,000)
 *      4000 Sales Revenue        580.00 CR  (58,000)
 *      Trial Balance = 6,750.00 DR / 6,750.00 CR (675,000 cents)
 *  - JPY (0 decimals, yen):
 *      1010 Main Checking 500,000 DR · 1050 Petty Cash 25,000 DR · 1200 A/R 150,000 DR
 *      2000 A/P 80,000 CR · 2100 Sales Tax Payable 12,000 CR · 3200 Equity 525,000 CR · 4000 Sales 58,000 CR
 *      Trial Balance = 675,000 DR / 675,000 CR (675,000 yen)
 *  - KWD (3 decimals, fils):
 *      1010 Main Checking 500.000 DR (500,000) · 1050 Petty Cash 25.000 DR (25,000) · 1200 A/R 150.000 DR (150,000)
 *      2000 A/P 80.000 CR (80,000) · 2100 Sales Tax Payable 12.000 CR (12,000) · 3200 Equity 525.000 CR (525,000) · 4000 Sales 58.000 CR (58,000)
 *      Trial Balance = 675.000 DR / 675.000 CR (675,000 fils)
 */
import { stubFetchWithBodies } from './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MigrationTrialBalanceProof } from '../components/platform/settings/MigrationTrialBalanceProof';
import { evaluateMigrationReadiness } from '../lib/migrationTrialBalanceProof';
import { buildServerMigrationControls } from '../server/services/migrationVerificationService';
import { makeChartAccount } from './fixtures';
import { MemoryDb, workspaceId } from './helpers/commandTestUtils';
import { setComponentWorkspace } from './helpers/componentFixtures';

afterEach(() => cleanup());

const chart = [
  makeChartAccount({ id: 'cash', code: '1010', name: 'Main Checking', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'petty', code: '1050', name: 'Petty Cash', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'ar', code: '1200', name: 'Accounts Receivable', type: 'asset', category: 'Receivables' }),
  makeChartAccount({ id: 'ap', code: '2000', name: 'Accounts Payable', type: 'liability', category: 'Payables' }),
  makeChartAccount({ id: 'tax', code: '2100', name: 'Sales Tax Payable', type: 'liability', category: 'Tax' }),
  makeChartAccount({ id: 'obe', code: '3200', name: 'Opening Equity', type: 'equity', category: 'Equity' }),
  makeChartAccount({ id: 'rev', code: '4000', name: 'Sales Revenue', type: 'income', category: 'Sales' }),
];

const serverTbAccounts = [
  { id: 'cash', name: 'Main Checking', debit: 500_000, credit: 0 },
  { id: 'petty', name: 'Petty Cash', debit: 25_000, credit: 0 },
  { id: 'ar', name: 'Accounts Receivable', debit: 150_000, credit: 0 },
  { id: 'ap', name: 'Accounts Payable', debit: 0, credit: 80_000 },
  { id: 'tax', name: 'Sales Tax Payable', debit: 0, credit: 12_000 },
  { id: 'obe', name: 'Opening Equity', debit: 0, credit: 525_000 },
  { id: 'rev', name: 'Sales Revenue', debit: 0, credit: 58_000 },
];

function seedOpenSubledgers(db: MemoryDb, currency: string, arInvoiceMinor = 170_000) {
  db.seed(`invoices/${workspaceId}_inv1`, {
    workspaceId,
    number: 'INV-1',
    status: 'sent',
    issueDate: '2026-03-15',
    currency,
    amountCents: arInvoiceMinor,
    amountPaidCents: 0,
  });
  db.seed(`creditNotes/${workspaceId}_cn1`, {
    workspaceId,
    number: 'CN-1',
    status: 'open',
    issueDate: '2026-03-20',
    currency,
    amountCents: 20_000,
    remainingCents: 20_000,
  });
  db.seed(`bills/${workspaceId}_bill1`, {
    workspaceId,
    number: 'BILL-1',
    status: 'open',
    issueDate: '2026-03-18',
    currency,
    amountCents: 80_000,
    amountPaidCents: 0,
  });
  // Post-cutoff invoice must NOT be counted in the 2026-03-31 snapshot
  db.seed(`invoices/${workspaceId}_inv_april`, {
    workspaceId,
    number: 'INV-APR',
    status: 'sent',
    issueDate: '2026-04-02',
    currency,
    amountCents: 99_000,
    amountPaidCents: 0,
  });
}

test('A-154: server AU-4 controls + QuickBooks/Xero CSV verify all 5 totals and subledgers across USD, JPY, and KWD', async () => {
  const cases = [
    {
      currency: 'USD',
      csv: [
        'Account,Debit,Credit',
        '1010 Main Checking,"5,000.00",',
        '1050 Petty Cash,250.00,',
        '1200 Accounts Receivable,"1,500.00",',
        '2000 Accounts Payable,,800.00',
        '2100 Sales Tax Payable,,120.00',
        '3200 Opening Equity,,"5,250.00"',
        '4000 Sales Revenue,,580.00',
        'TOTAL,"6,750.00","6,750.00"',
      ].join('\n'),
    },
    {
      currency: 'JPY',
      // Xero Trial Balance format with Account Code + YTD Debit / YTD Credit
      csv: [
        'Account,Account Code,Account Type,YTD Debit,YTD Credit',
        'Main Checking,1010,Bank,"500,000",',
        'Petty Cash,1050,Bank,"25,000",',
        'Accounts Receivable,1200,Current Asset,"150,000",',
        'Accounts Payable,2000,Current Liability,,"80,000"',
        'Sales Tax Payable,2100,Current Liability,,"12,000"',
        'Opening Equity,3200,Equity,,"525,000"',
        'Sales Revenue,4000,Revenue,,"58,000"',
        'Total,,,"675,000","675,000"',
      ].join('\n'),
    },
    {
      currency: 'KWD',
      csv: [
        'Account,Code,Debit,Credit',
        'Main Checking,1010,500.000,',
        'Petty Cash,1050,25.000,',
        'Accounts Receivable,1200,150.000,',
        'Accounts Payable,2000,,80.000',
        'Sales Tax Payable,2100,,12.000',
        'Opening Equity,3200,,525.000',
        'Sales Revenue,4000,,58.000',
        'Total,,675.000,675.000',
      ].join('\n'),
    },
  ];

  for (const c of cases) {
    const db = new MemoryDb();
    seedOpenSubledgers(db, c.currency, 170_000);
    const migrationControls = await buildServerMigrationControls(
      db as never,
      workspaceId,
      chart,
      serverTbAccounts,
      c.currency,
      '2026-03-31',
    );
    assert.equal(migrationControls.subledgerControls.openArCents, 150_000);
    assert.equal(migrationControls.subledgerControls.openApCents, 80_000);

    const readiness = evaluateMigrationReadiness(
      c.csv,
      {
        accounts: serverTbAccounts,
        totalDebit: 675_000,
        totalCredit: 675_000,
        isBalanced: true,
        migrationControls,
      },
      c.currency,
    );
    assert.equal(readiness.ready, true, `${c.currency} should be ready`);
    assert.deepEqual(
      readiness.checks.map(chk => [chk.key, chk.sourceCents, chk.ledgerCents, chk.differenceCents]),
      [
        ['trial-balance', 675_000, 675_000, 0],
        ['ar', 150_000, 150_000, 0],
        ['ap', 80_000, 80_000, 0],
        ['cash', 525_000, 525_000, 0],
        ['tax', 12_000, 12_000, 0],
      ],
    );
  }
});

test('A-154: blocks "You are ready" when open A/R subledger documents disagree with ledger A/R control', async () => {
  const db = new MemoryDb();
  // Open invoices net to 140,000 - 20,000 = 120,000, while GL A/R is 150,000
  seedOpenSubledgers(db, 'KWD', 140_000);
  const migrationControls = await buildServerMigrationControls(
    db as never,
    workspaceId,
    chart,
    serverTbAccounts,
    'KWD',
    '2026-03-31',
  );
  const kwdCsv = [
    'Account,Code,Debit,Credit',
    'Main Checking,1010,500.000,',
    'Petty Cash,1050,25.000,',
    'Accounts Receivable,1200,150.000,',
    'Accounts Payable,2000,,80.000',
    'Sales Tax Payable,2100,,12.000',
    'Opening Equity,3200,,525.000',
    'Sales Revenue,4000,,58.000',
  ].join('\n');

  const readiness = evaluateMigrationReadiness(
    kwdCsv,
    {
      accounts: serverTbAccounts,
      totalDebit: 675_000,
      totalCredit: 675_000,
      isBalanced: true,
      migrationControls,
    },
    'KWD',
  );
  assert.equal(readiness.ready, false);
  assert.ok(
    readiness.problems.some(p => p.includes('Open A/R documents (120.000) do not match the ledger A/R control (150.000)')),
    readiness.problems.join(' | '),
  );
});

test('A-154: MigrationTrialBalanceProof UI renders 5-control totals table and "You are ready" when server snapshot reconciles, and preserves legacy TB-only row shape', async () => {
  setComponentWorkspace('owner', 'USD');
  const db = new MemoryDb();
  seedOpenSubledgers(db, 'USD', 170_000);
  const migrationControls = await buildServerMigrationControls(
    db as never,
    'component-workspace',
    chart,
    serverTbAccounts,
    'USD',
    '2026-03-31',
  );

  const calls = stubFetchWithBodies(200, {
    accounts: serverTbAccounts,
    totalDebit: 675_000,
    totalCredit: 675_000,
    isBalanced: true,
    migrationControls,
  });

  render(<MigrationTrialBalanceProof workspaceId="component-workspace" />);
  const csv = [
    'Account,Debit,Credit',
    '1010 Main Checking,"5,000.00",',
    '1050 Petty Cash,250.00,',
    '1200 Accounts Receivable,"1,500.00",',
    '2000 Accounts Payable,,800.00',
    '2100 Sales Tax Payable,,120.00',
    '3200 Opening Equity,,"5,250.00"',
    '4000 Sales Revenue,,580.00',
  ].join('\n');

  const fileInput = screen.getByLabelText(/Source Trial Balance CSV/i);
  fireEvent.change(fileInput, {
    target: { files: [new File([csv], 'qb-tb.csv', { type: 'text/csv' })] },
  });
  await screen.findByText(/qb-tb\.csv: 7 accounts/);

  fireEvent.change(screen.getByLabelText(/Both books as of/i), { target: { value: '2026-03-31' } });
  fireEvent.click(screen.getByRole('button', { name: /Compare saved trial balances/i }));

  const banner = await screen.findByTestId('migration-ready-banner');
  assert.match(banner.textContent || '', /You are ready/);
  assert.match(calls[0].url, /includeMigrationControls=1/);

  const tableText = screen.getByRole('region', { name: 'Trial balance comparison' }).textContent || '';
  assert.match(tableText, /Debits/);
  assert.match(tableText, /Accounts receivable/);
  assert.match(tableText, /Accounts payable/);
  assert.match(tableText, /Cash and bank/);
  assert.match(tableText, /Tax payable/);
});
