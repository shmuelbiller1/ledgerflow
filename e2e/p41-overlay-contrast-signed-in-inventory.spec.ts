import { test } from '@playwright/test';
import { clickVisible, goTo, runOverlayCase } from './helpers/p41OverlayMatrix';

/** P4.1 (OPEN-460) signed-in seeded local workspace: inventory, fixed assets and saved filters. */
test.describe('P4.1 overlay contrast: signed-in inventory and assets', () => {
  test('stock adjust dialog', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'stock-adjust-dialog',
      component: 'StockAdjustDialog',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await goTo(page, 'inventory');
        await clickVisible(page.getByRole('button', { name: 'Adjust stock of Valve ברז' }), 'adjust stock');
      },
    });
  });

  test('stock count dialog', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'stock-count-dialog',
      component: 'StockCountDialog',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await goTo(page, 'inventory');
        await clickVisible(page.getByRole('button', { name: 'Stock count', exact: true }), 'stock count');
      },
    });
  });

  test('stock revalue dialog', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'stock-revalue-dialog',
      component: 'StockRevalueDialog',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await goTo(page, 'inventory');
        await clickVisible(page.getByRole('button', { name: 'Revalue Valve ברז' }), 'revalue stock');
      },
    });
  });

  test('category manager dialog', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'category-manager-dialog',
      component: 'CategoryManagerDialog',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await goTo(page, 'inventory');
        await clickVisible(page.getByRole('button', { name: 'Manage categories', exact: true }), 'manage categories');
      },
    });
  });

  test('dispose asset dialog', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'dispose-asset-dialog',
      component: 'DisposeAssetDialog',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await goTo(page, 'assets');
        await clickVisible(page.getByRole('button', { name: /Sell or scrap/ }), 'sell or scrap asset');
      },
    });
  });

  test('transfer asset dialog', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'transfer-asset-dialog',
      component: 'TransferAssetDialog',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await goTo(page, 'assets');
        await clickVisible(page.getByRole('button', { name: /Move/ }), 'move asset');
      },
    });
  });

  test('list saved filters menu', async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'list-saved-filters-menu',
      component: 'ListSavedFiltersMenu',
      selector: '[role="dialog"]',
      signedIn: true,
      open: async page => {
        await goTo(page, 'sales');
        await clickVisible(page.getByRole('button', { name: /Saved filters/ }), 'saved filters');
      },
    });
  });
});
