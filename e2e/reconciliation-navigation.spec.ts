import { test, expect, type Page } from '@playwright/test';

interface ProbeLine {
  id: string;
  date: string;
  description: string;
  amountCents: number;
  status: 'pending' | 'matched';
  source?: string;
  matchedTransactionId?: string;
  suggestion?: { ruleIds: string[]; tags: string[]; dimensions: Record<string, string> };
}

/** Mount the real screen without leaving the full app's guest seeder active behind the probe. */
async function mountReconciliation(page: Page, lines: ProbeLine[] = []) {
  await page.route('**/api/**', route => route.fulfill({ status: 200, json: {} }));
  await page.addInitScript(() => {
    localStorage.setItem('isGuest', 'true');
    localStorage.setItem('has_seen_onboarding', 'true');
  });
  await page.goto('/');
  await page.evaluate(async (bankLines) => {
    const reactPath = '/node_modules/.vite/deps/react.js';
    const domPath = '/node_modules/.vite/deps/react-dom_client.js';
    const screenPath = '/src/components/ledger/Reconciliation.tsx';
    const authPath = '/src/stores/useAuthStore.ts';
    const ledgerPath = '/src/stores/useLedgerStore.ts';
    const [{ default: React }, { default: { createRoot } }, { default: Reconciliation }, { useAuthStore }, { useLedgerStore }] = await Promise.all([
      import(reactPath), import(domPath), import(screenPath), import(authPath), import(ledgerPath),
    ]);
    useAuthStore.getState().setIsGuest(false);
    useAuthStore.setState({ user: null, isGuest: false, currentWorkspaceId: null, workspaces: [] });
    useLedgerStore.setState({ transactions: [], accounts: [], bankLines, autoRules: [] });
    const host = document.createElement('div');
    host.id = 'reconciliation-navigation-probe';
    host.style.cssText = 'position:fixed;inset:0;z-index:999999;background:var(--surface);overflow:auto';
    document.body.append(host);
    createRoot(host).render(React.createElement(Reconciliation));
  }, lines);
  return page.locator('#reconciliation-navigation-probe');
}

test('reconciliation retains mixed-language search between empty streams and matched history', async ({ page }) => {
  const screen = await mountReconciliation(page);
  await expect(screen.getByText('Nothing to review')).toBeVisible();
  const search = screen.getByRole('textbox', { name: 'Search reconciliation amounts or descriptions' });
  await search.fill('קבלה receipt');
  await screen.getByRole('button', { name: 'Matched (0)' }).click();
  await expect(screen.getByText('No matched items yet')).toBeVisible();
  await expect(search).toHaveValue('קבלה receipt');
  await screen.getByRole('button', { name: 'To review (0)' }).click();
  await expect(screen.getByText('Nothing to review')).toBeVisible();
});

test('B-3 age review groups loaded pending lines oldest first without losing search or selection', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-11-20T12:00:00Z') });
  const probe = await mountReconciliation(page, [
    { id: 'young', date: '2026-11-14', description: 'Young statement', amountCents: -100, status: 'pending' },
    { id: 'middle', date: '2026-11-13', description: 'Middle statement', amountCents: -200, status: 'pending' },
    { id: 'old', date: '2026-10-20', description: 'Old statement', amountCents: -300, status: 'pending' },
    { id: 'matched', date: '2026-01-01', description: 'Matched statement', amountCents: -400, status: 'matched' },
  ]);
  await probe.getByRole('combobox', { name: 'Bank line review order' }).selectOption('age');
  await expect(probe.locator('[data-bank-line-id]')).toHaveCount(3);
  expect(await probe.locator('[data-bank-line-id]').evaluateAll(rows => rows.map(row => row.getAttribute('data-bank-line-id')))).toEqual(['old', 'middle', 'young']);
  for (const heading of ['Over 30 days', '7–30 days', 'Under 7 days']) {
    await expect(probe.getByRole('heading', { name: heading, exact: true })).toBeVisible();
  }
  await probe.getByRole('button', { name: /Old statement/, pressed: false }).click();
  await expect(probe.getByRole('button', { name: /Old statement/, pressed: true })).toHaveAttribute('aria-pressed', 'true');
  await probe.getByRole('textbox', { name: 'Search reconciliation amounts or descriptions' }).fill('Young');
  await expect(probe.locator('[data-bank-line-id]')).toHaveCount(1);
  await expect(probe.getByRole('heading', { name: 'Under 7 days', exact: true })).toBeVisible();
  await expect(probe.getByRole('heading', { name: 'Over 30 days', exact: true })).toHaveCount(0);
});


test('B-5 details show recorded provenance without inventing a file, and keep matched entries reachable', async ({ page }) => {
  const probe = await mountReconciliation(page, [
    { id: 'pending', date: '2026-11-20', description: 'Feed purchase', amountCents: -5000, status: 'pending', source: 'plaid', suggestion: { ruleIds: ['office-rule'], tags: [], dimensions: {} } },
    { id: 'matched', date: '2026-11-19', description: 'Feed deposit', amountCents: 9000, status: 'matched', source: 'plaid', matchedTransactionId: 'deposit-1' },
  ]);
  await probe.getByRole('button', { name: /Feed purchase/, pressed: false }).click();
  const pending = probe.getByRole('region', { name: 'Details of Feed purchase' });
  await expect(pending).toContainText('Bank feed (Plaid)');
  await expect(pending).toContainText('reported by the import, not verified');
  await expect(pending).toContainText('File not recorded, row not recorded');
  await expect(pending).toContainText('office-rule');
  await expect(pending).toContainText('Matched entry: None recorded');
  await probe.getByRole('button', { name: 'Matched (1)' }).click();
  await probe.getByRole('button', { name: /Feed deposit/ }).click();
  const matched = probe.getByRole('region', { name: 'Details of Feed deposit' });
  await expect(matched.getByRole('button', { name: 'deposit-1 (not in loaded entries)' })).toBeVisible();
});
