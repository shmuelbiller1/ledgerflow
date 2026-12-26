import { expect, test, type Page } from '@playwright/test';
import { clickVisible, goTo, signedInOverlay, signedInOverlayTests } from './helpers/p41OverlayMatrix';

const openJournalEntry = async (page: Page) => {
  await goTo(page, 'ledger');
  await clickVisible(page.getByRole('button', { name: 'Accountant Lens', exact: true }), 'accountant lens');
  await expect(page.getByRole('button', { name: 'New journal entry', exact: true })).toBeVisible({ timeout: 15_000 });
  await clickVisible(page.getByRole('button', { name: 'New journal entry', exact: true }), 'new journal entry');
};

const openMergeAccount = async (page: Page) => {
  await goTo(page, 'ledger');
  await clickVisible(page.getByRole('button', { name: 'Accountant Lens', exact: true }), 'accountant lens');
  await expect(page.getByRole('button', { name: /Account options for Petty cash/ })).toBeVisible({ timeout: 15_000 });
  await clickVisible(page.getByRole('button', { name: /Account options for Petty cash/ }), 'account options');
  await clickVisible(page.getByRole('button', { name: 'Merge into…', exact: true }), 'merge into');
};

const openTransactionEdit = async (page: Page) => {
  await goTo(page, 'transactions');
  await clickVisible(page.getByRole('button', { name: 'Edit Transaction Details' }), 'edit transaction');
};

const openTransactionToolbarMore = async (page: Page) => {
  await goTo(page, 'transactions');
  await clickVisible(page.getByRole('button', { name: 'More', exact: true }), 'more actions');
};

const openTransactionRecordLoad = async (page: Page) => {
  await page.evaluate(async () => {
    const mod = '/src/stores/useUIStore.ts';
    const { useUIStore } = await import(/* @vite-ignore */ mod) as typeof import('../src/stores/useUIStore');
    useUIStore.getState().openRecord({ type: 'transaction', id: 'missing-fictional-entry' });
  });
};

const openBankLineAction = async (page: Page) => {
  await goTo(page, 'reconciliation');
  await clickVisible(page.getByTitle('Split this bank line').or(page.getByRole('button', { name: /^Split$/ })).first(), 'split bank line');
};

const openLedgerInterrupt = async (page: Page) => {
  await goTo(page, 'ledger');
  await page.evaluate(async () => {
    const mod = '/src/stores/useLedgerStore.ts';
    const { useLedgerStore } = await import(/* @vite-ignore */ mod) as typeof import('../src/stores/useLedgerStore');
    useLedgerStore.getState().runFullAudit();
  });
  await expect(page.locator('[role="dialog"]').last()).toBeVisible({ timeout: 15_000 });
};

const openDrillDown = async (page: Page) => {
  await goTo(page, 'reports', 'trial-balance');
  await clickVisible(page.getByTitle('Open every posted line behind the total debit column'), 'report drill-down');
};

/** P4.1 (OPEN-460) signed-in seeded local workspace: ledger, transactions and reconciliation overlays. */
test.describe('P4.1 overlay contrast: signed-in ledger', () => {
  signedInOverlayTests([
    signedInOverlay('journal entry modal', 'journal-entry-modal', 'JournalEntryModal', openJournalEntry),
    signedInOverlay('merge account dialog', 'merge-account-dialog', 'MergeAccountDialog', openMergeAccount),
    signedInOverlay('transaction edit modal', 'transaction-edit-modal', 'TransactionEditModal', openTransactionEdit),
    signedInOverlay('transaction toolbar more actions menu', 'transaction-toolbar-more-menu', 'TransactionGridToolbar More actions menu', openTransactionToolbarMore, { selector: '[role="menu"]' }),
    signedInOverlay('transaction record load dialog', 'transaction-record-load-dialog', 'TransactionRecordLoadDialog', openTransactionRecordLoad),
    signedInOverlay('bank line action dialog', 'bank-line-action-dialog', 'BankLineActionDialog', openBankLineAction),
    signedInOverlay('ledger interrupt overlay', 'ledger-interrupt-overlay', 'LedgerInterruptOverlay', openLedgerInterrupt, {
      signedInSample: {
        extraRows: {
          transactions: [{
            id: 'tampered-entry',
            workspaceId: 'monthly-books',
            uid: '11111111-1111-4111-8111-111111111111',
            date: '2026-02-21',
            type: 'expense',
            status: 'completed',
            totalAmountCents: 100,
            description: 'Fictional tampered entry',
            lines: [
              { accountId: 'ar', accountName: 'Receivables', category: 'Receivables', amountCents: 100, debitCents: 100, creditCents: 0 },
              { accountId: 'rev', accountName: 'Sales', category: 'Revenue', amountCents: -50, debitCents: 0, creditCents: 50 },
            ],
          }],
        },
      },
    }),
    signedInOverlay('drill-down modal', 'drill-down-modal', 'DrillDownModal', openDrillDown),
  ]);
});
