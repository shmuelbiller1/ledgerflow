import { test } from '@playwright/test';
import { clickVisible, goTo, P41_WIDTHS, runOverlayCase } from './helpers/p41OverlayMatrix';

/** P4.1 (OPEN-460): banking money dialogs and the ledger health report. */
test.describe('P4.1 overlay contrast: banking and health dialogs', () => {
  for (const width of P41_WIDTHS) test(`transfer funds dialog (${width}px)`, async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'transfer-modal',
      component: 'TransferModal',
      selector: '[role="dialog"]',
      open: async page => {
        await goTo(page, 'banking');
        await clickVisible(page.getByRole('button', { name: /Transfer Funds/i }), 'transfer funds');
      },
    }, width);
  });

  for (const width of P41_WIDTHS) test(`make deposit dialog (${width}px)`, async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'make-deposit-dialog',
      component: 'MakeDepositDialog',
      selector: '[role="dialog"]',
      open: async page => {
        await goTo(page, 'banking');
        await clickVisible(page.getByRole('button', { name: /Make deposit/i }), 'make deposit');
      },
    }, width);
  });

  for (const width of P41_WIDTHS) test(`cash movement dialog (${width}px)`, async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'cash-movement-dialog',
      component: 'CashMovementDialog',
      selector: '[role="dialog"]',
      open: async page => {
        await goTo(page, 'banking');
        await clickVisible(page.getByRole('button', { name: /Money in/i }), 'money in');
      },
    }, width);
  });

  for (const width of P41_WIDTHS) test(`ledger health check dialog (${width}px)`, async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'health-check-modal',
      component: 'HealthCheckModal',
      selector: '[role="dialog"]',
      open: async page => {
        await page.evaluate(async () => {
          const mod = '/src/stores/useUIStore.ts';
          const { useUIStore } = await import(/* @vite-ignore */ mod) as typeof import('../src/stores/useUIStore');
          useUIStore.getState().setHealthCheckOpen(true);
        });
      },
    }, width);
  });
});
