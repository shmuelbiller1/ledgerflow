import { test, type Page } from '@playwright/test';
import { clickVisible, goTo, signedInOverlay, signedInOverlayTests } from './helpers/p41OverlayMatrix';

const openStockAdjust = async (page: Page) => {
  await goTo(page, 'inventory');
  await clickVisible(page.getByRole('button', { name: 'Adjust stock of Valve ברז' }), 'adjust stock');
};

const openStockCount = async (page: Page) => {
  await goTo(page, 'inventory');
  await clickVisible(page.getByRole('button', { name: 'Stock count', exact: true }), 'stock count');
};

const openStockRevalue = async (page: Page) => {
  await goTo(page, 'inventory');
  await clickVisible(page.getByRole('button', { name: 'Revalue Valve ברז' }), 'revalue stock');
};

const openCategoryManager = async (page: Page) => {
  await goTo(page, 'inventory');
  await clickVisible(page.getByRole('button', { name: 'Manage categories', exact: true }), 'manage categories');
};

const openDisposeAsset = async (page: Page) => {
  await goTo(page, 'assets');
  await clickVisible(page.getByRole('button', { name: /Sell or scrap/ }), 'sell or scrap asset');
};

const openTransferAsset = async (page: Page) => {
  await goTo(page, 'assets');
  await clickVisible(page.getByRole('button', { name: /Move/ }), 'move asset');
};

const openSavedFilters = async (page: Page) => {
  await goTo(page, 'sales');
  await clickVisible(page.getByRole('button', { name: /Saved filters/ }), 'saved filters');
};

/** P4.1 (OPEN-460) signed-in seeded local workspace: inventory, fixed assets and saved filters. */
test.describe('P4.1 overlay contrast: signed-in inventory and assets', () => {
  signedInOverlayTests([
    signedInOverlay('stock adjust dialog', 'stock-adjust-dialog', 'StockAdjustDialog', openStockAdjust),
    signedInOverlay('stock count dialog', 'stock-count-dialog', 'StockCountDialog', openStockCount),
    signedInOverlay('stock revalue dialog', 'stock-revalue-dialog', 'StockRevalueDialog', openStockRevalue),
    signedInOverlay('category manager dialog', 'category-manager-dialog', 'CategoryManagerDialog', openCategoryManager),
    signedInOverlay('dispose asset dialog', 'dispose-asset-dialog', 'DisposeAssetDialog', openDisposeAsset),
    signedInOverlay('transfer asset dialog', 'transfer-asset-dialog', 'TransferAssetDialog', openTransferAsset),
    signedInOverlay('list saved filters menu', 'list-saved-filters-menu', 'ListSavedFiltersMenu', openSavedFilters),
  ]);
});
