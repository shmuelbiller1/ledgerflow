import { test, expect, type Locator } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { openTool } from './support/openTool';
import { mountJourney, remountJourney } from './support/journeyFixture';
test('phone navigation, transaction controls and selection targets are at least 44px', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/api/**', route => route.fulfill({ status: 200, json: {} }));
  await page.addInitScript(() => { localStorage.setItem('isGuest', 'true'); localStorage.setItem('has_seen_onboarding', 'true'); });
  await page.goto('/#transactions');
  await expect(page.getByRole('heading', { name: 'Journal Entries' })).toBeVisible({ timeout: 30_000 });
  for (const control of [page.getByRole('button', { name: 'Open navigation menu' }), page.getByRole('button', { name: 'Open Help' }), page.getByRole('button', { name: 'Open Notifications' }), page.getByRole('button', { name: 'Pin this page', exact: true }), page.getByRole('button', { name: 'Columns', exact: true }), page.getByRole('checkbox', { name: 'Select all transactions' })]) {
    await expect(control).toBeVisible();
    await expect.poll(async () => (await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await expect.poll(async () => (await control.boundingBox())!.width).toBeGreaterThanOrEqual(44);
  }
  await page.getByRole('button', { name: 'Pin this page', exact: true }).click();
  const pinned = page.getByRole('navigation', { name: 'Pinned pages' }).getByRole('button', { name: '1 Transactions', exact: true });
  await expect.poll(async () => (await pinned.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await openTool(page, 'Reports');
  await expect(page).toHaveURL(/#reports/);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  expect(overflow).toBe(false);
  await page.keyboard.press('Alt+1'); await expect(page).toHaveURL(/#transactions$/);
  await page.reload(); await expect(pinned).toBeVisible();
  await pinned.click(); await expect(page).toHaveURL(/#transactions$/);
  await page.getByRole('navigation', { name: 'Pinned pages' }).getByRole('button', { name: 'Unpin Transactions', exact: true }).click();
  await expect(pinned).toHaveCount(0);
});

for (const viewport of [
  { name: 'phone', width: 390, height: 844, hasStatusBar: false },
  { name: 'tablet', width: 768, height: 1024, hasStatusBar: true },
] as const) {
  test(`the bottom menu is fully tappable on ${viewport.name} (${viewport.width}px)`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.clock.setFixedTime(new Date('2026-04-15T12:00:00Z'));
    const { errors } = await mountJourney(page, {
      workspaceId: `bottom-nav-${viewport.name}-${randomUUID()}`,
      ledger: { accounts: [], transactions: [], invoices: [], customers: [] },
      mounts: [],
      api: ({ url }) => url.endsWith('/sandboxes') ? { json: { sandboxes: [] } } : null,
    });
    await page.evaluate(async () => {
      const { useUIStore } = await import('/src/stores/useUIStore.ts');
      useUIStore.getState().setSidebarOpen(false);
      useUIStore.setState({ activeTab: 'sales' });
      document.getElementById('root')!.classList.add('h-[100dvh]', 'w-full', 'overflow-hidden', 'flex', 'flex-col');
    });
    await remountJourney(page, [{ module: '/src/core/layout/RootLayout.tsx', exportName: 'RootLayout' }]);

    const nav = page.getByRole('navigation', { name: 'Phone navigation' });
    await expect(nav).toBeVisible({ timeout: 15_000 });
    const navBox = (await nav.boundingBox())!;
    expect(navBox.y).toBeGreaterThanOrEqual(0);
    expect(navBox.y + navBox.height).toBeLessThanOrEqual(viewport.height + 1);
    if (viewport.hasStatusBar) {
      const statusBar = page.getByRole('contentinfo', { name: 'Status bar' });
      await expect(statusBar).toBeVisible();
      const statusBox = (await statusBar.boundingBox())!;
      expect(navBox.y + navBox.height, 'the bottom menu sits above the status bar').toBeLessThanOrEqual(statusBox.y + 1);
    } else {
      await expect(page.getByRole('contentinfo', { name: 'Status bar' })).toBeHidden();
    }

    const controls = nav.getByRole('button');
    const count = await controls.count();
    expect(count).toBeGreaterThanOrEqual(5);
    for (let i = 0; i < count; i += 1) {
      const control = controls.nth(i);
      await expect(control).toBeVisible();
      const box = (await control.boundingBox())!;
      expect(box.width, `button ${i + 1} is at least 44px wide`).toBeGreaterThanOrEqual(44);
      expect(box.height, `button ${i + 1} is at least 44px tall`).toBeGreaterThanOrEqual(44);
      expect(box.y).toBeGreaterThanOrEqual(navBox.y - 1);
      expect(box.y + box.height).toBeLessThanOrEqual(navBox.y + navBox.height + 1);
      const hit = await control.evaluate(element => {
        const rect = element.getBoundingClientRect();
        const target = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return target === element || element.contains(target);
      });
      expect(hit, `button ${i + 1} is not covered`).toBe(true);
    }
    await nav.getByRole('button', { name: 'Home', exact: true }).click();
    await expect(nav.getByRole('button', { name: 'Home', exact: true })).toHaveAttribute('aria-current', 'page');
    expect(errors).toEqual([]);
  });
}

async function expectNotCoveredByFlo(page: import('@playwright/test').Page, control: Locator, label: string) {
  await expect(control).toBeVisible();
  await control.evaluate(element => element.scrollIntoView({ block: 'center' }));
  const flo = page.getByRole('button', { name: 'Ask Flo', exact: true });
  await expect(flo).toBeVisible();
  const controlBox = (await control.boundingBox())!;
  const floBox = (await flo.boundingBox())!;
  const overlaps = !(
    controlBox.x + controlBox.width <= floBox.x || floBox.x + floBox.width <= controlBox.x
    || controlBox.y + controlBox.height <= floBox.y || floBox.y + floBox.height <= controlBox.y
  );
  expect(overlaps, `${label} is not covered by Ask Flo`).toBe(false);
  const hit = await control.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const target = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return target === element || element.contains(target);
  });
  expect(hit, `${label} is tappable`).toBe(true);
}

test('on a phone Ask Flo does not cover Add Invoice or Download PDF, and the shell reserves its strip', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.setFixedTime(new Date('2026-04-15T12:00:00Z'));
  const workspaceId = `flo-cover-${randomUUID()}`;
  const invoiceNumber = `INV-FLO-${randomUUID().slice(0, 8)}`;
  const { errors } = await mountJourney(page, {
    workspaceId,
    ledger: {
      accounts: [],
      transactions: [],
      customers: [{ id: 'c1', uid: 'journey-user', workspaceId, name: 'Fern & Co', status: 'active', email: 'fern@example.test', balanceCents: 0 }],
      invoices: [{
        id: 'inv-flo', uid: 'journey-user', workspaceId, number: invoiceNumber, customerId: 'c1', customerName: 'Fern & Co',
        date: '2026-04-01', dueDate: '2026-04-30', status: 'sent', currency: 'USD', amountCents: 12000, amountPaidCents: 0,
        items: [{ id: 'line-1', description: 'Fictional design', quantity: 1, rateCents: 12000, amountCents: 12000, accountId: 'sales' }],
      }],
    },
    mounts: [],
    api: ({ url }) => url.endsWith('/sandboxes') ? { json: { sandboxes: [] } } : null,
  });
  await page.evaluate(async () => {
    const { useUIStore } = await import('/src/stores/useUIStore.ts');
    useUIStore.getState().setSidebarOpen(false);
    useUIStore.setState({ activeTab: 'sales' });
    document.getElementById('root')!.classList.add('h-[100dvh]', 'w-full', 'overflow-hidden', 'flex', 'flex-col');
  });
  await remountJourney(page, [{ module: '/src/core/layout/RootLayout.tsx', exportName: 'RootLayout' }]);
  const main = page.locator('#main-content');
  await page.getByRole('button', { name: 'Invoices', exact: true }).click();

  const reserve = await page.evaluate(() => {
    const mainElement = document.querySelector('main')!;
    const content = document.getElementById('main-content')!;
    const flo = [...document.querySelectorAll('button')].find(button => (button.textContent || '').includes('Ask Flo'))!;
    const nav = [...document.querySelectorAll('nav')].find(element => element.getAttribute('aria-label') === 'Phone navigation')!;
    const contentBox = content.getBoundingClientRect();
    const floBox = flo.getBoundingClientRect();
    const navBox = nav.getBoundingClientRect();
    return {
      contentBottom: contentBox.bottom,
      floBottom: floBox.bottom,
      navTop: navBox.top,
      navHeight: navBox.height,
      paddingBottom: Number.parseFloat(getComputedStyle(mainElement).paddingBottom),
    };
  });
  expect(reserve.navHeight, 'the phone navigation strip is really drawn').toBeGreaterThanOrEqual(64);
  expect(reserve.paddingBottom, 'the shell reserves the phone navigation strip').toBeGreaterThanOrEqual(reserve.navHeight);
  expect(reserve.contentBottom, 'content stops above the phone navigation').toBeLessThanOrEqual(reserve.navTop + 1);
  expect(reserve.floBottom, 'Ask Flo sits above the phone navigation').toBeLessThanOrEqual(reserve.navTop + 1);

  await expectNotCoveredByFlo(page, main.getByRole('button', { name: 'Add Invoice', exact: true }), 'Add Invoice');
  await main.getByRole('button', { name: invoiceNumber, exact: true }).click();
  await expect(main.getByRole('heading', { name: `Invoice ${invoiceNumber}` })).toBeVisible();
  await expectNotCoveredByFlo(page, main.getByRole('button', { name: 'Download PDF', exact: true }), 'Download PDF');
  expect(errors).toEqual([]);
});
