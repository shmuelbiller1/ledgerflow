import { expect, test } from '@playwright/test';
import { clickVisible, goTo, openWorkspaceSwitcher, overlayTests } from './helpers/p41OverlayMatrix';

/** P4.1 (OPEN-460): shell listboxes, help, shortcut help and the new-books dialog. */
test.describe('P4.1 overlay contrast: shell menus and help (B)', () => {
  overlayTests('workspace switcher listbox', {
    id: 'workspace-switcher',
    component: 'WorkspaceSwitcher',
    selector: '[role="listbox"]',
    open: async (page, width) => {
      await goTo(page, 'dashboard');
      await openWorkspaceSwitcher(page, width);
    },
  });

  overlayTests('keyboard shortcuts overlay', {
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
  });

  overlayTests('screen help dialog', {
    id: 'screen-help-dialog',
    component: 'ScreenHelpDialog',
    selector: '[role="dialog"]',
    open: async page => {
      await goTo(page, 'reports', 'financial-ratios');
      await clickVisible(page.getByRole('button', { name: 'Help for Financial Ratios', exact: true }), 'screen help');
    },
  });

  overlayTests('snap receipt dialog: disabled state', {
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
  });

  overlayTests('new workspace dialog', {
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
  });
});
