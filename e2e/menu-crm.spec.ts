import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { initGuest, setThemeAndLanguage } from './helpers/phase9Matrix';

test.use({ reducedMotion: 'reduce', timezoneId: 'UTC' });

const SHOTS = path.resolve('docs/verification/images/menu-crm');
const TOPIC_NAMES = ['Every day', 'Sales', 'Purchases', 'Bank', 'Bookkeeping', 'Month end', 'Payroll and loans', 'Reports', 'Settings and help'];

async function openSidebar(page: Page) {
  if (await page.getByLabel('Find a tool').isVisible().catch(() => false)) return;
  const more = page.getByRole('button', { name: 'More', exact: true });
  if (await more.isVisible().catch(() => false)) { await more.click(); return; }
  const rail = page.getByRole('navigation', { name: 'Main navigation', exact: true }).getByRole('button', { name: 'Show all tools', exact: true });
  if (await rail.isVisible().catch(() => false)) { await rail.click(); return; }
  const open = page.getByRole('button', { name: 'Open navigation menu', exact: true });
  if (await open.isVisible().catch(() => false)) await open.click();
}

test('a guest can add a lead, make a deal and move it in the sample CRM; no server is called', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  const apiRequests: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', route => {
    const request = route.request();
    const url = new URL(request.url());
    apiRequests.push(`${request.method()} ${url.pathname}`);
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
  await initGuest(page, true, true);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/#crm');
  const crm = page.getByRole('region', { name: 'CRM' });
  await expect(crm.getByRole('heading', { name: 'CRM', exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(crm.getByText('Northwind spring order', { exact: true })).toBeVisible();
  await expect(crm.getByText('Harborlight signs', { exact: true })).toBeVisible();
  await expect(crm.getByText('Cedar & Pine yearly supply', { exact: true })).toBeVisible();
  await expect(crm.getByRole('note')).toContainText('Making an estimate or invoice needs a signed-in workspace.');
  const subtitle = crm.getByText(/Leads and deals\. Expected money is not real money/);
  await expect(subtitle).toHaveCount(1);

  // Add a lead, make a deal from it, then move the deal to another stage.
  await crm.getByRole('button', { name: 'New lead', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill('E2E Guest Lead');
  await page.getByLabel('Company name', { exact: true }).fill('Trial Works');
  await page.getByLabel('Email', { exact: true }).fill('trial@example.test');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Make deal', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Make deal', exact: true }).click();
  const dealForm = page.getByRole('region', { name: 'New deal' });
  await expect(dealForm).toBeVisible();
  await dealForm.getByLabel('Expected amount', { exact: true }).fill('1200');
  await dealForm.getByLabel('Expected amount', { exact: true }).press('Tab');
  await dealForm.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(crm.getByRole('button', { name: 'Trial Works', exact: true })).toBeVisible();
  const move = crm.getByLabel('Move to… Trial Works');
  await move.selectOption('qualified');
  await expect(move).toHaveValue('qualified');
  await expect(crm.getByRole('status').filter({ hasText: /Trial Works/ })).toBeVisible();

  // The server-only action says so before the press and the button is disabled.
  await crm.getByRole('button', { name: 'Trial Works', exact: true }).click();
  const dealRegion = page.getByRole('region', { name: 'Trial Works', exact: true });
  await expect(dealRegion.getByRole('heading', { name: 'Trial Works' })).toBeVisible();
  await expect(dealRegion.getByText('Making an estimate or invoice needs a signed-in workspace.', { exact: true })).toBeVisible();
  await expect(dealRegion.getByRole('button', { name: 'Make estimate', exact: true })).toBeDisabled();
  await expect(dealRegion.getByRole('button', { name: 'Make invoice', exact: true })).toBeDisabled();

  expect(apiRequests, 'guest CRM actions stay in the browser').toEqual([]);
  expect(errors).toEqual([]);
});

test('menu by topic: keyboard, persistence, one heading each, widths, themes and languages; proof pictures', async ({ page }) => {
  test.setTimeout(180_000);
  fs.mkdirSync(SHOTS, { recursive: true });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await initGuest(page, true, true);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/#crm');
  await expect(page.getByRole('region', { name: 'CRM' }).getByRole('heading', { name: 'CRM', exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('Northwind spring order', { exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(SHOTS, 'crm-1280-light-en.png'), fullPage: true });

  // Desktop menu button: keyboard reachable, named, remembered on this device, and the page takes the freed room.
  const nav = page.getByRole('navigation', { name: 'Main navigation', exact: true });
  const closeMenu = page.getByRole('button', { name: 'Close menu', exact: true });
  await expect(closeMenu).toBeVisible();
  await expect(closeMenu).toHaveAttribute('aria-expanded', 'true');
  const main = page.locator('#main-content');
  const openNavBox = await nav.boundingBox();
  const openMainBox = await main.boundingBox();
  await closeMenu.focus();
  await expect(closeMenu).toBeFocused();
  await page.keyboard.press('Enter');
  const openMenu = page.getByRole('button', { name: 'Open menu', exact: true });
  await expect(openMenu).toBeFocused();
  await expect(openMenu).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(async () => (await nav.boundingBox())?.width ?? 0).toBeLessThan(100);
  const closedNavBox = await nav.boundingBox();
  const closedMainBox = await main.boundingBox();
  expect(closedNavBox!.width).toBeLessThan(openNavBox!.width - 100);
  expect(closedMainBox!.width).toBeGreaterThan(openMainBox!.width + 100);
  await page.reload();
  await expect(page.getByRole('region', { name: 'CRM' }).getByRole('heading', { name: 'CRM', exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Open menu', exact: true })).toBeVisible();
  await expect.poll(async () => (await nav.boundingBox())?.width ?? 0).toBeLessThan(100);
  await page.getByRole('button', { name: 'Open menu', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Close menu', exact: true })).toBeFocused();
  await expect(nav).toBeVisible();
  await expect.poll(async () => (await nav.boundingBox())?.width ?? 0).toBeGreaterThan(200);

  await openSidebar(page);
  const showAll = nav.locator('summary').filter({ hasText: 'Show all tools' });
  await expect(showAll).toBeVisible();
  await expect(nav.locator('details').first()).not.toHaveAttribute('open', '');
  await page.screenshot({ path: path.join(SHOTS, 'menu-closed-1280-light-en.png'), fullPage: true });

  // Keyboard: Enter opens Show all tools. Only the open page's topic (Sales, for CRM) starts open.
  await showAll.focus();
  await page.keyboard.press('Enter');
  const summaryTexts = await nav.locator('summary').allTextContents();
  for (const topic of TOPIC_NAMES) {
    expect(summaryTexts.filter(text => text.trim() === topic).length, `${topic} heading appears once`).toBe(1);
  }
  const topicDetails = (name: string) => nav.locator('details').filter({ has: page.locator('summary', { hasText: name }) }).last();
  await expect(topicDetails('Sales')).toHaveAttribute('open', '');
  await expect(topicDetails('Purchases')).not.toHaveAttribute('open', '');
  await expect(topicDetails('Bookkeeping')).not.toHaveAttribute('open', '');
  const visibleTools = page.getByRole('navigation', { name: 'All tools', exact: true }).getByRole('button');
  await expect(visibleTools.filter({ hasText: 'CRM' })).toBeVisible();
  await expect(visibleTools.filter({ hasText: 'Purchases' })).toHaveCount(0);
  await showAll.locator('..').evaluate(el => el.scrollIntoView({ block: 'start' }));
  await page.screenshot({ path: path.join(SHOTS, 'menu-open-1280-light-en.png'), fullPage: true });

  // Keyboard opens Purchases, closes it again, then opens Bookkeeping and remembers across reload.
  const purchases = nav.locator('summary').filter({ hasText: 'Purchases' });
  await purchases.focus();
  await page.keyboard.press('Enter');
  await expect(topicDetails('Purchases')).toHaveAttribute('open', '');
  await expect(page.getByRole('navigation', { name: 'All tools', exact: true }).getByRole('button', { name: 'Purchases', exact: true })).toBeVisible();
  await purchases.focus();
  await page.keyboard.press('Enter');
  await expect(topicDetails('Purchases')).not.toHaveAttribute('open', '');
  const bookkeeping = nav.locator('summary').filter({ hasText: 'Bookkeeping' });
  await bookkeeping.focus();
  await page.keyboard.press('Enter');
  await expect(topicDetails('Bookkeeping')).toHaveAttribute('open', '');
  await expect(page.getByRole('navigation', { name: 'All tools', exact: true }).getByRole('button', { name: 'Transactions', exact: true })).toBeVisible();

  await page.reload();
  await expect(page.getByRole('region', { name: 'CRM' }).getByRole('heading', { name: 'CRM', exact: true })).toBeVisible({ timeout: 15_000 });
  await openSidebar(page);
  const navAfter = page.getByRole('navigation', { name: 'Main navigation', exact: true });
  const showAllAfter = navAfter.locator('summary').filter({ hasText: 'Show all tools' });
  await showAllAfter.focus();
  await page.keyboard.press('Enter');
  const topicAfter = (name: string) => navAfter.locator('details').filter({ has: page.locator('summary', { hasText: name }) }).last();
  await expect(topicAfter('Bookkeeping')).toHaveAttribute('open', '');
  await expect(topicAfter('Sales')).toHaveAttribute('open', '');
  await expect(topicAfter('Purchases')).not.toHaveAttribute('open', '');

  // Typing finds a tool whatever is closed (Purchases is closed; Inventory is in it).
  const find = page.getByLabel('Find a tool');
  await find.fill('Inventory');
  await expect(page.getByRole('navigation', { name: 'All tools', exact: true }).getByRole('button', { name: 'Inventory', exact: true })).toBeVisible();
  await find.fill('');

  // 390px: CRM with sample deals, menu closed and open; keyboard still works.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('region', { name: 'CRM' }).getByRole('heading', { name: 'CRM', exact: true })).toBeVisible();
  await expect(page.getByText('Northwind spring order', { exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(SHOTS, 'crm-390-light-en.png'), fullPage: true });
  await openSidebar(page);
  const mobileNav = page.getByRole('navigation', { name: 'Main navigation', exact: true });
  await expect(mobileNav.locator('summary').filter({ hasText: 'Show all tools' })).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS, 'menu-closed-390-light-en.png'), fullPage: true });
  const mobileShowAll = mobileNav.locator('summary').filter({ hasText: 'Show all tools' });
  await mobileShowAll.focus();
  await page.keyboard.press('Enter');
  await expect(mobileNav.locator('summary').filter({ hasText: 'Bookkeeping' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  await mobileShowAll.locator('..').evaluate(el => el.scrollIntoView({ block: 'start' }));
  await page.screenshot({ path: path.join(SHOTS, 'menu-open-390-light-en.png'), fullPage: true });

  // Languages and themes: the topic headings translate and nothing overflows sideways.
  const labels = {
    en: { sales: 'Sales', settings: 'Settings and help', showAll: 'Show all tools', closeMenu: 'Close menu' },
    he: { sales: 'מכירות', settings: 'הגדרות ועזרה', showAll: 'הצג את כל הכלים', closeMenu: 'סגירת תפריט' },
    es: { sales: 'Ventas', settings: 'Configuración y ayuda', showAll: 'Mostrar todas las herramientas', closeMenu: 'Cerrar menú' },
  } as const;
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    for (const theme of ['light', 'dark'] as const) {
      for (const language of ['en', 'he', 'es'] as const) {
        await test.step(`${width} ${theme} ${language}`, async () => {
          await setThemeAndLanguage(page, theme, language);
          await expect(page.locator('html')).toHaveAttribute('lang', language);
          await expect(page.locator('html')).toHaveAttribute('dir', language === 'he' ? 'rtl' : 'ltr');
          await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /\bdark\b/ : /\blight\b/);
          await page.evaluate(async (viewportWidth) => {
            const { useUIStore } = await import('/src/stores/useUIStore.ts');
            useUIStore.getState().setSidebarOpen(viewportWidth >= 1024);
          }, width);
          await page.evaluate(() => document.fonts.ready);
          await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
          await page.screenshot({ path: path.join(SHOTS, `crm-${width}-${theme}-${language}.png`), fullPage: true });

          await page.evaluate(async () => {
            const { useUIStore } = await import('/src/stores/useUIStore.ts');
            useUIStore.getState().setSidebarOpen(true);
          });
          if (width >= 1024) {
            await expect(page.getByRole('button', { name: labels[language].closeMenu, exact: true })).toBeVisible();
          }
          const sheet = page.locator('[data-mobile-sheet]');
          const outerDetails = sheet.locator('details').first();
          const outerSummary = outerDetails.locator('summary').first();
          if ((await outerDetails.getAttribute('open')) !== null) {
            await outerSummary.click();
            await expect(outerDetails).not.toHaveAttribute('open', '');
          }
          await expect(outerSummary).toContainText(labels[language].showAll);
          await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
          await page.screenshot({ path: path.join(SHOTS, `menu-closed-${width}-${theme}-${language}.png`), fullPage: true });

          await outerSummary.click();
          await expect(outerDetails).toHaveAttribute('open', '');
          await expect(sheet.locator('summary').filter({ hasText: labels[language].sales })).toBeVisible();
          await expect(sheet.locator('summary').filter({ hasText: labels[language].settings })).toBeVisible();
          await outerSummary.locator('..').evaluate(el => el.scrollIntoView({ block: 'start' }));
          await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
          await page.screenshot({ path: path.join(SHOTS, `menu-open-${width}-${theme}-${language}.png`), fullPage: true });
        });
      }
    }
  }
  expect(errors).toEqual([]);
});
