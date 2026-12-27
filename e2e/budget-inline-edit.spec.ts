import { test, expect, type Locator, type Page } from '@playwright/test';
import { inlineEditName } from '../src/tests/helpers/inlineEditName';
import { installSmallSample } from './helpers/sampleFixture';

/** P4.2: edit a budget amount in place on the Budgets screen. */
const BUDGET_ID = 'budget-hosting-plan';
const BUDGET_NAME = 'Cloud Server Hosting';
const AMOUNT_LABEL = `Amount of budget ${BUDGET_NAME}`;
const AMOUNT_BUTTON = `Edit ${AMOUNT_LABEL}`;

const BUDGETS = {
  [BUDGET_ID]: {
    id: BUDGET_ID,
    uid: 'owner-sample',
    workspaceId: 'guest',
    targetId: 'acc_demo_exp_guest',
    targetType: 'account',
    amountCents: 250_000,
    period: 'monthly',
    startDate: '2026-01-01',
    createdAt: '2026-01-01T00:00:00.000Z',
  },
};

async function openBudgets(page: Page) {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.addInitScript(() => {
    localStorage.setItem('isGuest', 'true');
    localStorage.setItem('has_seen_onboarding', 'true');
    localStorage.setItem('ledgerflow-cookie-consent', 'accepted');
  });
  await installSmallSample(page, false, { budgets: BUDGETS });
  await page.goto('/#budgets');
  await expect(page.getByRole('heading', { name: 'Budgets', exact: true })).toBeVisible();
  const amount = page.getByRole('button', { name: inlineEditName(AMOUNT_BUTTON) });
  await expect(amount).toContainText('$2,500.00');
  return amount;
}

async function tabUntilFocused(page: Page, target: Locator) {
  for (let i = 0; i < 80; i++) {
    await page.keyboard.press('Tab');
    if (await target.evaluate(el => el === document.activeElement)) return;
  }
  throw new Error('The budget amount was not reached by Tab');
}

test('P4.2: editing a budget amount in place saves it and it stays after reload', async ({ page }) => {
  let amount = await openBudgets(page);
  await amount.click();
  const input = page.getByRole('textbox', { name: AMOUNT_LABEL });
  await expect(input).toBeFocused();
  await input.fill('3250');
  await input.press('Enter');
  await expect(page.getByRole('textbox', { name: AMOUNT_LABEL })).toHaveCount(0);
  amount = page.getByRole('button', { name: inlineEditName(AMOUNT_BUTTON) });
  await expect(amount).toContainText('$3,250.00');

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Budgets', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: inlineEditName(AMOUNT_BUTTON) })).toContainText('$3,250.00');
});

test('P4.2: a refused budget amount shows a clear message next to the field, keeps the old value and does not save', async ({ page }) => {
  const amount = await openBudgets(page);
  await amount.click();
  const input = page.getByRole('textbox', { name: AMOUNT_LABEL });
  await input.fill('abc');
  await input.press('Enter');

  const alert = input.locator('..').getByRole('alert');
  await expect(alert).toBeVisible();
  await expect(alert).toHaveText('Enter a number');
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await expect(input).toHaveValue('abc');

  await input.press('Escape');
  await expect(page.getByRole('textbox', { name: AMOUNT_LABEL })).toHaveCount(0);
  await expect(amount).toContainText('$2,500.00');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Budgets', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: inlineEditName(AMOUNT_BUTTON) })).toContainText('$2,500.00');
});

test('P4.2: a budget amount saves with Enter and Escape cancels using only the keyboard', async ({ page }) => {
  const amount = await openBudgets(page);
  await tabUntilFocused(page, amount);
  await expect(amount).toBeFocused();
  await page.keyboard.press('Enter');
  const input = page.getByRole('textbox', { name: AMOUNT_LABEL });
  await expect(input).toBeFocused();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('4100');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('textbox', { name: AMOUNT_LABEL })).toHaveCount(0);
  const saved = page.getByRole('button', { name: inlineEditName(AMOUNT_BUTTON) });
  await expect(saved).toContainText('$4,100.00');

  await tabUntilFocused(page, saved);
  await expect(saved).toBeFocused();
  await page.keyboard.press('Enter');
  const secondInput = page.getByRole('textbox', { name: AMOUNT_LABEL });
  await expect(secondInput).toBeFocused();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('9999');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('textbox', { name: AMOUNT_LABEL })).toHaveCount(0);
  await expect(saved).toContainText('$4,100.00');
  await expect(saved).toBeFocused();
});
