import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mountJourney } from './support/journeyFixture';
import { settleAnimations } from './support/a11yGate';

const workspaceId = 'dark-bank-review';
const bank = { id: 'bank-1000', uid: 'journey-user', workspaceId, code: '1000', name: 'Operating Bank', type: 'asset', subtype: 'bank', category: 'Cash' };
const lines = [
  { id: 'pending', uid: 'journey-user', workspaceId, accountId: bank.id, status: 'pending', date: '2026-09-03', description: 'ACME SUPPLIES', amountCents: -42000, currency: 'USD' },
  { id: 'matched', uid: 'journey-user', workspaceId, accountId: bank.id, status: 'matched', date: '2026-09-04', description: 'CUSTOMER PAYMENT', amountCents: 118000, currency: 'USD' },
];

async function dark(page: Page) {
  await page.evaluate(() => { document.documentElement.classList.replace('light', 'dark'); document.body.style.background = 'var(--bg)'; });
  await settleAnimations(page, 500);
}
async function noContrastViolations(page: Page) {
  const results = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze();
  expect(results.violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => ({ target: n.target, summary: n.failureSummary })) }))).toEqual([]);
}

test('H-14: populated banking in dark mode', async ({ page }) => {
  test.setTimeout(120_000);
  const { errors } = await mountJourney(page, { workspaceId, ledger: { accounts: [bank], bankLines: lines }, mounts: [{ module: '/src/components/banking/Banking.tsx' }] });
  await dark(page);
  await expect(page.getByText('Operating Bank', { exact: true })).toBeVisible();
  await noContrastViolations(page);
  expect(errors).toEqual([]);
});

test('H-14: populated reconciliation review and matched history in dark mode', async ({ page }) => {
  test.setTimeout(120_000);
  const { errors } = await mountJourney(page, { workspaceId, ledger: { accounts: [bank], bankLines: lines, transactions: [] }, mounts: [{ module: '/src/components/ledger/Reconciliation.tsx' }] });
  await dark(page);
  const row = page.getByRole('button', { name: /ACME SUPPLIES/ }).first();
  await expect(row).toBeVisible();
  await row.click();
  await expect(row).toHaveAttribute('aria-pressed', 'true');
  await settleAnimations(page, 1500);
  await noContrastViolations(page);
  await page.getByRole('button', { name: 'Matched (1)' }).click();
  await expect(page.getByText('CUSTOMER PAYMENT', { exact: true })).toBeVisible();
  await settleAnimations(page, 1500);
  await noContrastViolations(page);
  expect(errors).toEqual([]);
});

test('H-14: suggested bank match is readable in dark mode', async ({ page }) => {
  test.setTimeout(120_000);
  const expense = { id: 'expense-5000', uid: 'journey-user', workspaceId, code: '5000', name: 'Office expense', type: 'expense', category: 'Expenses' };
  // One $420 payment: cash decreases $420 and expense increases $420.
  const transaction = { id: 'tx-acme', uid: 'journey-user', workspaceId, date: '2026-09-03', description: 'ACME SUPPLIES', totalAmountCents: 42000, currency: 'USD', status: 'posted', lines: [
    { accountId: bank.id, amountCents: -42000 }, { accountId: expense.id, amountCents: 42000 },
  ] };
  const { errors } = await mountJourney(page, { workspaceId, ledger: { accounts: [bank, expense], bankLines: [lines[0]], transactions: [transaction] }, mounts: [{ module: '/src/components/ledger/Reconciliation.tsx' }] });
  await dark(page);
  await expect(page.getByRole('button', { name: /Review 1 suggested matches/ })).toBeVisible();
  await page.getByRole('button', { name: /ACME SUPPLIES/ }).first().click();
  await settleAnimations(page, 1500);
  await noContrastViolations(page);
  await page.getByRole('button', { name: /Sep 03.*Operating Bank.*ACME SUPPLIES/ }).click({ timeout: 10_000 });
  await expect(page.getByRole('button', { name: 'Confirm match' })).toBeVisible();
  await page.getByRole('button', { name: 'Confirm match' }).hover();
  await settleAnimations(page, 1500);
  await noContrastViolations(page);
  expect(errors).toEqual([]);
});

test('H-14: banking money and transfer dialogs in dark mode', async ({ page }) => {
  test.setTimeout(120_000);
  const { errors } = await mountJourney(page, { workspaceId, ledger: { accounts: [bank], bankLines: lines }, mounts: [{ module: '/src/components/banking/Banking.tsx' }] });
  await dark(page);
  for (const name of ['Money in', 'Money out', 'Transfer Funds', 'Make deposit']) {
    await page.getByRole('button', { name, exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await settleAnimations(page, 500);
    await noContrastViolations(page);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  }
  expect(errors).toEqual([]);
});

test('H-14: suggested-match batch review dialog in dark mode', async ({ page }) => {
  test.setTimeout(120_000);
  const expense = { id: 'expense-5000', uid: 'journey-user', workspaceId, code: '5000', name: 'Office expense', type: 'expense', category: 'Expenses' };
  const transaction = { id: 'tx-acme', uid: 'journey-user', workspaceId, date: '2026-09-03', description: 'ACME SUPPLIES', totalAmountCents: 42000, currency: 'USD', status: 'posted', lines: [
    { accountId: bank.id, amountCents: -42000 }, { accountId: expense.id, amountCents: 42000 },
  ] };
  const { errors } = await mountJourney(page, { workspaceId, ledger: { accounts: [bank, expense], bankLines: [lines[0]], transactions: [transaction] }, mounts: [{ module: '/src/components/ledger/Reconciliation.tsx' }] });
  await dark(page);
  await page.getByRole('button', { name: /Review 1 suggested matches/ }).click();
  await expect(page.getByRole('dialog', { name: 'Review suggested matches' })).toBeVisible();
  await settleAnimations(page, 1500);
  await noContrastViolations(page);
  await page.getByRole('button', { name: 'Apply selected matches' }).hover();
  await settleAnimations(page, 500);
  await noContrastViolations(page);
  expect(errors).toEqual([]);
});
