import { expect, test } from '@playwright/test';
import { clickVisible, goTo, runOverlayCase } from './helpers/p41OverlayMatrix';

/** P4.1 (OPEN-460) signed-in seeded local workspace: estimate orders, parties and receipt inbox. */
test.describe('P4.1 overlay contrast: signed-in orders and parties', () => {
  const openEstimates = async (page: import('@playwright/test').Page) => {
    await goTo(page, 'sales');
    await clickVisible(page.getByRole('button', { name: 'Estimates', exact: true }), 'estimates tab');
    await expect(page.getByRole('button', { name: /Take a deposit for estimate/ })).toBeVisible({ timeout: 15_000 });
  };

  test('estimate deposit dialog', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'estimate-deposit-dialog',
      component: 'EstimateDepositDialog',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await openEstimates(page);
        await clickVisible(page.getByRole('button', { name: /Take a deposit for estimate/ }), 'take deposit');
      },
    });
  });

  test('order delivery dialog', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'order-delivery-dialog',
      component: 'OrderDeliveryDialog',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await openEstimates(page);
        await clickVisible(page.getByRole('button', { name: /Deliver order/ }), 'deliver order');
      },
    });
  });

  test('order invoice dialog', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'order-invoice-dialog',
      component: 'OrderInvoiceDialog',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await openEstimates(page);
        await clickVisible(page.getByRole('button', { name: /Invoice order/ }), 'invoice order');
      },
    });
  });

  test('party modal', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'party-modal',
      component: 'PartyModal',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await page.evaluate(async () => {
          const mod = '/src/stores/useUIStore.ts';
          const { useUIStore } = await import(/* @vite-ignore */ mod) as typeof import('../src/stores/useUIStore');
          useUIStore.getState().openRecord({ type: 'customer', id: 'c' });
        });
        await expect(page.getByRole('button', { name: /^Edit customer$/ })).toBeVisible({ timeout: 20_000 });
        await clickVisible(page.getByRole('button', { name: /^Edit customer$/ }), 'edit customer');
      },
    });
  });

  test('merge party dialog', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'merge-party-dialog',
      component: 'MergePartyDialog',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await page.evaluate(async () => {
          const mod = '/src/stores/useUIStore.ts';
          const { useUIStore } = await import(/* @vite-ignore */ mod) as typeof import('../src/stores/useUIStore');
          useUIStore.getState().openRecord({ type: 'customer', id: 'c' });
        });
        await expect(page.getByRole('button', { name: 'Merge a duplicate', exact: true })).toBeVisible({ timeout: 20_000 });
        await clickVisible(page.getByRole('button', { name: 'Merge a duplicate', exact: true }), 'merge duplicate');
      },
    });
  });

  test('receipt email inbox modal', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'receipt-email-inbox-modal',
      component: 'ReceiptEmailInboxModal',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await goTo(page, 'purchases');
        await clickVisible(page.getByRole('button', { name: 'Record Bill', exact: true }), 'record bill');
        await expect(page.getByRole('button', { name: 'Receipt inbox', exact: true })).toBeVisible({ timeout: 20_000 });
        await clickVisible(page.getByRole('button', { name: 'Receipt inbox', exact: true }), 'receipt inbox');
      },
    });
  });
});
