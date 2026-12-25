import { expect, test } from '@playwright/test';
import { clickVisible, goTo, runOverlayCase } from './helpers/p41OverlayMatrix';

/** P4.1 (OPEN-460) signed-in seeded local workspace: ledger, transactions and reconciliation overlays. */
test.describe('P4.1 overlay contrast: signed-in ledger', () => {
  test('journal entry modal', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'journal-entry-modal',
      component: 'JournalEntryModal',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await goTo(page, 'ledger');
        await clickVisible(page.getByRole('button', { name: 'Accountant Lens', exact: true }), 'accountant lens');
        await expect(page.getByRole('button', { name: 'New journal entry', exact: true })).toBeVisible({ timeout: 15_000 });
        await clickVisible(page.getByRole('button', { name: 'New journal entry', exact: true }), 'new journal entry');
      },
    });
  });

  test('merge account dialog', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'merge-account-dialog',
      component: 'MergeAccountDialog',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await goTo(page, 'ledger');
        await clickVisible(page.getByRole('button', { name: 'Accountant Lens', exact: true }), 'accountant lens');
        await expect(page.getByRole('button', { name: /Account options for Petty cash/ })).toBeVisible({ timeout: 15_000 });
        await clickVisible(page.getByRole('button', { name: /Account options for Petty cash/ }), 'account options');
        await clickVisible(page.getByRole('button', { name: 'Merge into…', exact: true }), 'merge into');
      },
    });
  });

  test('transaction edit modal', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'transaction-edit-modal',
      component: 'TransactionEditModal',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await goTo(page, 'transactions');
        await clickVisible(page.getByRole('button', { name: 'Edit Transaction Details' }), 'edit transaction');
      },
    });
  });

  test('transaction toolbar more actions menu', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'transaction-toolbar-more-menu',
      component: 'TransactionGridToolbar More actions menu',
      selector: '[role="menu"]',
      signedIn: true,
      open: async page => {
        await goTo(page, 'transactions');
        await clickVisible(page.getByRole('button', { name: 'More', exact: true }), 'more actions');
      },
    });
  });

  test('transaction record load dialog', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'transaction-record-load-dialog',
      component: 'TransactionRecordLoadDialog',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await page.evaluate(async () => {
          const mod = '/src/stores/useUIStore.ts';
          const { useUIStore } = await import(/* @vite-ignore */ mod) as typeof import('../src/stores/useUIStore');
          useUIStore.getState().openRecord({ type: 'transaction', id: 'missing-fictional-entry' });
        });
      },
    });
  });

  test('bank line action dialog', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'bank-line-action-dialog',
      component: 'BankLineActionDialog',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await goTo(page, 'reconciliation');
        await clickVisible(page.getByTitle('Split this bank line').or(page.getByRole('button', { name: /^Split$/ })).first(), 'split bank line');
      },
    });
  });

  test('ledger interrupt overlay', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'ledger-interrupt-overlay',
      component: 'LedgerInterruptOverlay',
      selector: '[role="dialog"]',
      signedIn: true,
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
      open: async page => {
        await goTo(page, 'ledger');
        await page.evaluate(async () => {
          const mod = '/src/stores/useLedgerStore.ts';
          const { useLedgerStore } = await import(/* @vite-ignore */ mod) as typeof import('../src/stores/useLedgerStore');
          useLedgerStore.getState().runFullAudit();
        });
        await expect(page.locator('[role="dialog"]').last()).toBeVisible({ timeout: 15_000 });
      },
    });
  });

  test('drill-down modal', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'drill-down-modal',
      component: 'DrillDownModal',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await goTo(page, 'reports', 'trial-balance');
        await clickVisible(page.getByTitle('Open every posted line behind the total debit column'), 'report drill-down');
      },
    });
  });
});
