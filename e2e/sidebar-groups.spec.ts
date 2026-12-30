import { words } from './helpers/words';
import { tabTo } from './support/tabTo';
import { installSmallSample } from './helpers/sampleFixture';
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test.use({ reducedMotion: 'reduce' });

for (const width of [390, 1280]) for (const theme of ['light', 'dark']) {
  test(`sidebar categories preserve routes and keyboard access ${width} ${theme}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 850 });
    await page.clock.setFixedTime(new Date('2026-09-30T12:00:00Z'));
    const he = (width === 390) === (theme === 'light');
    const lang = he ? 'he' : 'en';
    await page.addInitScript(({ theme, he }) => {
      localStorage.setItem('isGuest', 'true'); localStorage.setItem('has_seen_onboarding', 'true');
      localStorage.setItem('ledgerflow-cookie-consent', 'accepted'); localStorage.setItem('lf_theme', theme);
      localStorage.setItem('lf_language', he ? 'he' : 'en');
    }, { theme, he });
    await installSmallSample(page);
    await page.goto('/#dashboard', { waitUntil: 'networkidle' });
    await expect(page.getByRole('heading', { name: he ? 'לוח בקרה' : 'Dashboard', exact: true })).toBeVisible();
    const layout = (id: string) => words(lang, 'layout', id);
    const topic = (id: string) => words(lang, 'feature-search', `topic.${id}`);
    const label = (key: 'overview' | 'sales' | 'reports') => he
      ? { overview: 'סקירה', sales: 'מכירות', reports: 'דוחות' }[key]
      : { overview: 'Overview', sales: 'Sales', reports: 'Reports' }[key];
    const opener = page.getByRole('button', { name: layout('header.openNavigationMenu'), exact: true });
    if (width < 1024) { await tabTo(page, opener); await page.keyboard.press('Enter'); }
    const nav = page.getByRole('navigation', { name: layout('sidebar.mainNavigation'), exact: true });
    const all = nav.getByRole('navigation', { name: layout('allToolsMenu.allTools'), exact: true });
    await expect(nav.getByLabel(layout('allToolsMenu.findTool'))).toBeVisible();
    const bookmarks = nav.getByRole('region', { name: layout('bookmarksGroup.bookmarks'), exact: true });
    await expect(bookmarks).toBeVisible();
    expect(await bookmarks.evaluate((bookmark, categories) => Boolean(bookmark.compareDocumentPosition(categories!) & Node.DOCUMENT_POSITION_FOLLOWING), await all.elementHandle())).toBe(true);
    const topics = ['sales', 'purchases', 'bank', 'bookkeeping', 'monthEnd', 'payrollLoans', 'reports', 'settingsHelp'];
    const summaries = all.locator('summary');
    await expect(summaries).toHaveCount(topics.length);
    await expect(all.locator('summary').filter({ hasText: topic('everyDay') })).toHaveCount(0);
    for (const id of topics) {
      const summary = all.locator('summary').filter({ hasText: topic(id) });
      await expect(summary).toHaveCount(1);
      await expect(summary.locator('svg').first()).toBeVisible();
    }
    const primary = all.getByTestId('menu-primary');
    await expect(primary.locator('[data-reorder-item]')).toHaveCount(2);
    const firstCategory = all.locator('details').first();
    expect(await primary.evaluate((list, categories) => Boolean(list.compareDocumentPosition(categories!) & Node.DOCUMENT_POSITION_FOLLOWING), await firstCategory.elementHandle())).toBe(true);
    const overview = primary.locator('[data-reorder-item="dashboard"]');
    const review = primary.locator('[data-reorder-item="inbox"]');
    await expect(overview).toHaveAttribute('aria-current', 'page');
    await expect(overview).toHaveAttribute('title', label('overview'));
    await expect(review).toHaveAttribute('title', words(lang, 'menu', 'registry.inbox.label'));
    expect(Number((await overview.boundingBox())!.height.toFixed(3))).toBeGreaterThanOrEqual(44);
    const clipped = await all.locator('summary span.break-words, [data-testid="menu-primary"] button > span').evaluateAll(spans =>
      spans.filter(span => {
        const element = span as HTMLElement;
        return element.classList.contains('truncate') || element.scrollWidth > element.clientWidth + 1;
      }).map(span => span.textContent),
    );
    expect(clipped, 'long names wrap and are not cut off').toEqual([]);
    await expect(nav.getByRole('heading', { name: layout('sidebar.balancesAccountType'), exact: true })).toHaveCount(1);
    await expect(nav.getByText(layout('sidebar.totalEveryAccountEachType'), { exact: true })).toHaveCount(1);
    await expect(nav.getByText('Worlds', { exact: true })).toHaveCount(0);
    const scan = await new AxeBuilder({ page }).include(`[aria-label="${layout('sidebar.mainNavigation')}"]`).analyze();
    expect(scan.violations.filter(v => ['serious', 'critical'].includes(v.impact || ''))).toEqual([]);

    // Keyboard opens the Sales category, then opens Sales. The phone sheet closes and focus returns.
    const salesSummary = all.locator('summary').filter({ hasText: topic('sales') });
    await tabTo(page, salesSummary, width < 1024); await page.keyboard.press('Enter');
    const salesDetails = all.locator('details').filter({ has: page.locator('summary', { hasText: topic('sales') }) });
    await expect(salesDetails).toHaveAttribute('open', '');
    const sales = all.locator('[data-reorder-item="sales"]');
    await tabTo(page, sales); await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/#sales$/);
    await page.waitForLoadState('networkidle');
    await expect(page.locator('#main-content').getByRole('heading', { name: label('sales'), exact: true })).toBeVisible();
    if (width < 1024) {
      await expect(nav).toBeHidden();
      await expect(page.locator('#main-content')).toBeFocused();
      await tabTo(page, opener, true); await page.keyboard.press('Enter');
    }
    await expect(sales).toHaveAttribute('aria-current', 'page');
    await page.screenshot({ path: testInfo.outputPath(`sidebar-${width}-${theme}.png`) });
    const search = nav.getByRole('button', { name: layout('sidebar.searchPages'), exact: true });
    await expect(search).toHaveAttribute('title', layout('sidebar.searchPagesCtrlK'));
    await tabTo(page, search); await page.keyboard.press('Enter');
    const palette = page.getByRole('dialog', { name: layout('commandPalette.commandPalette'), exact: true });
    await expect(palette).toHaveCount(1);
    await expect(palette.getByRole('textbox', { name: layout('commandPalette.searchCommandsEnterTransaction'), exact: true })).toBeFocused();
    await page.keyboard.press('Escape'); await expect(palette).toHaveCount(0);
    if (width >= 1024) {
      await page.evaluate(async () => {
        const modulePath = '/src/stores/useUIStore.ts';
        const { useUIStore } = await import(/* @vite-ignore */ modulePath) as typeof import('../src/stores/useUIStore');
        useUIStore.getState().setSidebarOpen(false);
      });
      await expect(nav.getByRole('button', { name: label('reports'), exact: true })).toBeVisible();
      const reports = nav.locator('[data-testid="nav-reports"]');
      await expect(reports).toHaveAttribute('title', label('reports'));
      await expect(reports).toHaveClass(/justify-center/);
      await tabTo(page, reports); await page.keyboard.press('Enter'); await expect(page).toHaveURL(/#reports$/);
      await expect(reports).toHaveAttribute('aria-current', 'page');
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}
