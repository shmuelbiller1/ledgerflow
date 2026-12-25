import { expect, test } from '@playwright/test';
import { clickVisible, goTo, overlayTests } from './helpers/p41OverlayMatrix';
import { words } from './helpers/words';

/**
 * P4.1 (OPEN-460): left side of #1333. Every dialog and menu is opened in the app's own guest
 * sample (or the small sample where the owner action needs it), then checked for text contrast in
 * light/dark x 390/1280 x EN/HE through the shared phase-9 matrix contract.
 *
 * The split across five spec files keeps the new matrix inside the existing five browser shards.
 */
test.describe('P4.1 overlay contrast: shell menus and drawer (A)', () => {
  overlayTests('command palette', {
    id: 'command-palette',
    component: 'CommandPalette',
    selector: '[role="dialog"]',
    open: async page => {
      await page.keyboard.press('Control+k');
    },
  });

  overlayTests('quick create menu', {
    id: 'quick-create-menu',
    component: 'QuickCreateMenu',
    selector: '[role="dialog"]',
    useSmallSample: true,
    open: async page => {
      const openers = page.locator('button[aria-haspopup="dialog"]').and(page.getByRole('button', { name: 'New', exact: true }));
      await clickVisible(openers, 'quick create');
    },
  });

  overlayTests('notifications drawer', {
    id: 'notifications-drawer',
    component: 'NotificationDrawer',
    selector: '[role="dialog"]',
    open: async page => {
      await clickVisible(page.getByRole('button', { name: /Open Notifications/ }), 'open notifications');
      const choose = page.getByRole('button', { name: 'Choose notifications', exact: true });
      await expect(choose).toBeVisible({ timeout: 15_000 });
      await choose.click();
    },
    assertState: async (_page, surface, cell) => {
      // Guest has no profile row: the drawer keeps its loading state for notification choices.
      await expect(surface.getByText(words(cell.language, 'layout', 'mainViewSwitcher.loading'), { exact: true })).toBeVisible();
    },
  });

  overlayTests('feedback dialog', {
    id: 'feedback-dialog',
    component: 'FeedbackWidget',
    selector: '[role="dialog"]',
    open: async page => {
      await page.evaluate(() => window.dispatchEvent(new Event('ledgerflow:feedback')));
    },
  });

  overlayTests('saved views manager', {
    id: 'saved-views-manager',
    component: 'SavedViewsManagerModal',
    selector: '[role="dialog"]',
    open: async page => {
      await goTo(page, 'dashboard');
      await clickVisible(page.getByRole('button', { name: /Manage All Views/ }), 'manage all views');
    },
  });
});
