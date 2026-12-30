import { test, expect } from '@playwright/test';
test('recent records reopen by typed link from another page', async ({ page }) => {
  await page.route('**/api/**', route => route.fulfill({ status: 200, json: {} }));
  await page.addInitScript(() => { localStorage.setItem('isGuest', 'true'); localStorage.setItem('has_seen_onboarding', 'true'); });
  await page.goto('/#transactions');
  await expect(page.getByRole('heading', { name: 'Journal Entries' })).toBeVisible({ timeout: 20000 });
  await page.evaluate(async () => {
    const { useUIStore } = await import('/src/stores/useUIStore.ts');
    useUIStore.getState().openRecord({ type: 'account', id: 'cash-recent' });
    useUIStore.getState().setActiveTab('transactions');
  });
  await page.keyboard.press('Control+k');
  const input = page.getByRole('textbox', { name: 'Search commands or enter a transaction' });
  await expect(input).toBeFocused();
  await expect(page.getByRole('dialog', { name: 'Command palette' })).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'Recent items', exact: true })).toBeVisible();
  await page.getByRole('button', { name: /Account cash-recent/ }).click();
  await expect(page).toHaveURL(/#ledger\/account\/cash-recent$/);
  await page.evaluate(async () => {
    const { useLedgerStore } = await import('/src/stores/useLedgerStore.ts');
    useLedgerStore.setState({ vendors: [{ id: 'vendor-he', uid: '', workspaceId: '', name: 'שלום Supply', category: 'Supplier' }], customers: [{ id: 'customer-he', uid: '', workspaceId: '', name: 'שלום Customer' }] });
  });
  await page.keyboard.press('Control+k'); await input.fill('שָׁלוֹם');
  await expect(page.getByRole('heading', { name: 'Customers', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Vendors', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
});

test('guest search stays in the browser in English and Hebrew and never asks /search', async ({ page }) => {
  const searchRequests: string[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname.endsWith('/search')) searchRequests.push(`${request.method()} ${url.pathname}`);
  });
  await page.route('**/api/**', route => route.fulfill({ status: 503, json: { error: 'Search is not available right now' } }));
  await page.addInitScript(() => {
    localStorage.setItem('isGuest', 'true');
    localStorage.setItem('has_seen_onboarding', 'true');
    localStorage.setItem('lf_language', 'en');
  });
  await page.goto('/#transactions');
  await expect(page.getByRole('heading', { name: 'Journal Entries' })).toBeVisible({ timeout: 20000 });
  await page.evaluate(async () => {
    const { useLedgerStore } = await import('/src/stores/useLedgerStore.ts');
    useLedgerStore.setState({ customers: [{ id: 'guest-search-customer', uid: '', workspaceId: '', name: 'Blue Harbor Guest', status: 'active', currency: 'USD' }], vendors: [], transactions: [] });
  });
  const cases = [
    { language: 'en', input: 'Search commands or enter a transaction', none: 'No results matched', unavailable: 'Search is not available right now', loading: 'Searching your books…' },
    { language: 'he', input: 'חיפוש פקודות או הזנת תנועה', none: 'אין תוצאות מתאימות', unavailable: 'החיפוש אינו זמין כרגע', loading: 'מחפש בספרים שלך…' },
  ] as const;
  for (const item of cases) {
    if (item.language === 'he') {
      await page.evaluate(async () => {
        const { useUIStore } = await import('/src/stores/useUIStore.ts');
        useUIStore.getState().setLanguage('he');
      });
    }
    await page.keyboard.press('Control+k');
    const input = page.getByRole('textbox', { name: item.input, exact: true });
    await expect(input).toBeFocused();
    await input.fill('Blue Harbor');
    await expect(page.getByRole('button', { name: /Blue Harbor Guest/ })).toBeVisible();
    await expect(page.getByText(item.unavailable, { exact: true })).toHaveCount(0);
    await expect(page.getByText(item.loading, { exact: true })).toHaveCount(0);
    await page.waitForTimeout(350);
    expect(searchRequests).toEqual([]);
    await input.fill('Zorblex quantum');
    await expect(page.getByText(item.none, { exact: true })).toBeVisible();
    await expect(page.getByText(item.unavailable, { exact: true })).toHaveCount(0);
    await expect(page.getByText(item.loading, { exact: true })).toHaveCount(0);
    await page.waitForTimeout(350);
    expect(searchRequests).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
});
