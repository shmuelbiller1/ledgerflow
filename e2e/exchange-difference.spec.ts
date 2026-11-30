import { test, expect, type Page } from '@playwright/test';

// Real editor and browser geometry, isolated authenticated fixture; not a live database posting test.
async function mount(page: Page, currency: string) {
  await page.route('**/api/**', route => route.fulfill({ json: { status: 'success', links: [], questions: [] } }));
  await page.route('**/rest/v1/**', route => route.fulfill({ json: [] }));
  await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ body: '' }));
  await page.route('**/exchange-difference-fixture', route => route.fulfill({ contentType: 'text/html',
    body: '<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Exchange difference review</title><link rel="stylesheet" href="/src/index.css"></head><body><main id="fixture"></main></body></html>' }));
  await page.goto('/exchange-difference-fixture');
  await page.evaluate(async currency => {
    const refresh = await import('/@react-refresh');
    refresh.default.injectIntoGlobalHook(window);
    Object.assign(window, { $RefreshReg$: () => {}, $RefreshSig$: () => (type: unknown) => type, __vite_plugin_react_preamble_installed__: true });
    const paths = ['/node_modules/.vite/deps/react.js', '/node_modules/.vite/deps/react-dom_client.js',
      '/src/components/transactions/TransactionEditModal.tsx', '/src/stores/useAuthStore.ts', '/src/stores/useLedgerStore.ts'];
    const [{ default: React }, { default: { createRoot } }, { default: Editor }, { useAuthStore }, { useLedgerStore }] = await Promise.all(paths.map(path => import(path)));
    const uid = 'fx-browser-user', workspaceId = 'fx-browser-books';
    useAuthStore.setState({ isGuest: false, user: { uid, getIdToken: async () => 'fixture-token' }, currentWorkspaceId: workspaceId,
      workspaces: [{ id: workspaceId, uid, currency, name: 'FX review books', dimensions: [] }] });
    const accounts = [
      { id: 'bank', name: 'Bank', type: 'asset', code: '1000', uid, workspaceId },
      { id: 'ar', name: 'Receivable', type: 'asset', code: '1100', uid, workspaceId },
      { id: 'fx', name: 'Realized exchange differences', type: 'income', code: '4900', uid, workspaceId },
    ];
    useLedgerStore.setState({ baseCurrency: currency, accounts, transactions: [], dimensionNodes: [], projects: [], lockException: null });
    const transaction = { id: 'browser-mixed-rates', uid, workspaceId, date: '2026-11-01', description: 'Mixed-rate settlement',
      status: 'pending', type: 'actual', currency: 'EUR', originalCurrency: 'EUR', exchangeRate: 1.08, totalAmountCents: 10000,
      lines: [{ accountId: 'bank', amountCents: 10000, exchangeRate: 1.08 }, { accountId: 'ar', amountCents: -10000, exchangeRate: 1.1 }] };
    const state = { saved: [] as unknown[], closed: 0 };
    Object.assign(window, { fxReviewFixture: state });
    function Fixture() {
      const [open, setOpen] = React.useState(false);
      return React.createElement(React.Fragment, null,
        React.createElement('button', { onClick: () => setOpen(true) }, 'Open mixed-rate entry'),
        open && React.createElement(Editor, { isOpen: true, transaction, accounts,
          onClose: () => { state.closed++; setOpen(false); },
          onUpdate: async (_id: string, update: unknown) => { state.saved.push(update); return true; } }));
    }
    createRoot(document.getElementById('fixture')).render(React.createElement(Fixture));
  }, currency);
  await page.getByRole('button', { name: 'Open mixed-rate entry' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
}

for (const width of [1280, 390]) {
  for (const [currency, amounts, difference] of [['USD', [10800, -11000, 200], '$2.00'], ['JPY', [108, -110, 2], '¥2'], ['KWD', [108000, -110000, 2000], 'KWD\u00a02.000']] as const) {
    test(`${currency} ${width}px: review, keyboard approval, exact save and bounded dialog`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
      await mount(page, currency);
      const review = page.getByRole('region', { name: 'Review exchange difference' });
      await review.scrollIntoViewIfNeeded();
      await expect(review).toContainText(difference);
      const account = review.getByLabel('Exchange gain/loss account');
      await account.selectOption('fx');
      const box = review.getByRole('checkbox', { name: 'Include the reviewed exchange-difference line' });
      await box.focus(); await page.keyboard.press('Space'); await expect(box).toBeChecked();
      expect((await account.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      const geometry = await page.evaluate(() => ({ viewport: innerWidth, width: document.documentElement.scrollWidth }));
      expect(geometry.width).toBeLessThanOrEqual(geometry.viewport);
      await page.getByRole('button', { name: 'Record synchronized changes' }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      const saved = await page.evaluate(() => (window as unknown as { fxReviewFixture: { saved: Array<{ currency: string; lines: Array<{ amountCents: number; baseAmountCents: number }> }> } }).fxReviewFixture.saved);
      expect(saved).toHaveLength(1); expect(saved[0].currency).toBe(currency);
      expect(saved[0].lines.map(line => line.amountCents)).toEqual(amounts);
      expect(saved[0].lines.map(line => line.baseAmountCents)).toEqual(amounts);
      await expect(page.getByRole('button', { name: 'Open mixed-rate entry' })).toBeFocused();
      expect(errors).toEqual([]);
    });
  }
}

test('Escape cancels review without posting and returns focus to the opener', async ({ page }) => {
  await mount(page, 'KWD');
  await page.getByLabel('Exchange gain/loss account').selectOption('fx');
  await page.getByRole('checkbox', { name: 'Include the reviewed exchange-difference line' }).check();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Open mixed-rate entry' })).toBeFocused();
  expect(await page.evaluate(() => (window as unknown as { fxReviewFixture: { saved: unknown[] } }).fxReviewFixture.saved.length)).toBe(0);
});
