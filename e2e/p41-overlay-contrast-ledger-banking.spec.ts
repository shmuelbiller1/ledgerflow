import { test } from '@playwright/test';
import { clickVisible, goTo, overlayTests } from './helpers/p41OverlayMatrix';

/** P4.1 (OPEN-460): banking money dialogs and the ledger health report. */
test.describe('P4.1 overlay contrast: banking and health dialogs', () => {
  overlayTests('transfer funds dialog', {
    id: 'transfer-modal',
    component: 'TransferModal',
    selector: '[role="dialog"]',
    open: async page => {
      await goTo(page, 'banking');
      await clickVisible(page.getByRole('button', { name: /Transfer Funds/i }), 'transfer funds');
    },
  });

  overlayTests('make deposit dialog', {
    id: 'make-deposit-dialog',
    component: 'MakeDepositDialog',
    selector: '[role="dialog"]',
    open: async page => {
      await goTo(page, 'banking');
      await clickVisible(page.getByRole('button', { name: /Make deposit/i }), 'make deposit');
    },
  });

  overlayTests('cash movement dialog', {
    id: 'cash-movement-dialog',
    component: 'CashMovementDialog',
    selector: '[role="dialog"]',
    open: async page => {
      await goTo(page, 'banking');
      await clickVisible(page.getByRole('button', { name: /Money in/i }), 'money in');
    },
  });

  overlayTests('ledger health check dialog', {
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
  });
});
