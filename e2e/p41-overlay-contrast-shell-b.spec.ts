import { expect, test } from '@playwright/test';
import { clickVisible, goTo, openWorkspaceSwitcher, P41_WIDTHS, runOverlayCase } from './helpers/p41OverlayMatrix';

/** P4.1 (OPEN-460): shell listboxes, help, shortcut help and the new-books dialog. */
test.describe('P4.1 overlay contrast: shell menus and help (B)', () => {
  for (const width of P41_WIDTHS) test(`workspace switcher listbox (${width}px)`, async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'workspace-switcher',
      component: 'WorkspaceSwitcher',
      selector: '[role="listbox"]',
      open: async (page, width) => {
        await goTo(page, 'dashboard');
        await openWorkspaceSwitcher(page, width);
      },
    }, width);
  });

  for (const width of P41_WIDTHS) test(`keyboard shortcuts overlay (${width}px)`, async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'shortcut-overlay',
      component: 'ShortcutOverlay',
      selector: '[role="dialog"]',
      open: async page => {
        await page.evaluate(async () => {
          const mod = '/src/stores/useUIStore.ts';
          const { useUIStore } = await import(/* @vite-ignore */ mod) as typeof import('../src/stores/useUIStore');
          useUIStore.getState().setShortcutOverlayOpen(true);
        });
      },
    }, width);
  });

  for (const width of P41_WIDTHS) test(`screen help dialog (${width}px)`, async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'screen-help-dialog',
      component: 'ScreenHelpDialog',
      selector: '[role="dialog"]',
      open: async page => {
        await goTo(page, 'reports', 'financial-ratios');
        await clickVisible(page.getByRole('button', { name: 'Help for Financial Ratios', exact: true }), 'screen help');
      },
    }, width);
  });

  for (const width of P41_WIDTHS) test(`snap receipt dialog: disabled state (${width}px)`, async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'snap-receipt-dialog',
      component: 'SnapReceiptDialog',
      selector: '[role="dialog"]',
      useSmallSample: true,
      open: async page => {
        const openers = page.locator('button[aria-haspopup="dialog"]').and(page.getByRole('button', { name: 'New', exact: true }));
        await clickVisible(openers, 'quick create');
        const menu = page.locator('[role="dialog"]').last();
        await expect(menu).toBeVisible({ timeout: 15_000 });
        await clickVisible(menu.getByRole('button', { name: 'Snap a receipt', exact: true }), 'snap a receipt');
      },
      assertState: async (_page, surface) => {
        await expect(surface.locator('button:disabled').first()).toBeVisible();
      },
    }, width);
  });

  for (const width of P41_WIDTHS) test(`new workspace dialog (${width}px)`, async ({ page }, testInfo) => {
    await runOverlayCase(page, testInfo, {
      id: 'new-workspace-dialog',
      component: 'NewWorkspaceDialog',
      selector: '[role="dialog"]',
      open: async (page, width) => {
        await goTo(page, 'dashboard');
        await openWorkspaceSwitcher(page, width);
        await clickVisible(page.getByRole('button', { name: /New Workspace/i }), 'new workspace');
      },
      assertState: async (page, surface) => {
        await expect(surface.locator('button[type="submit"]:disabled')).toHaveCount(1);
      },
    }, width);
  });
});
