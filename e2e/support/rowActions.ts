import { expect, type Locator, type Page } from '@playwright/test';

/** Open one row's actions menu and return the open menu. */
export async function openRowActions(page: Page, row: Locator): Promise<Locator> {
  const trigger = row.getByRole('button', { name: /^(?:Actions for bill|More actions for invoice) / }).first();
  await expect(trigger).toBeVisible();
  const label = await trigger.getAttribute('aria-label');
  expect(label, 'the row actions trigger has an aria-label').toBeTruthy();
  await row.getByRole('button', { name: label!, exact: true }).click();
  const menu = page.getByRole('menu', { name: label! });
  await expect(menu).toBeVisible();
  return menu;
}

/** Open one row's actions menu and return its action with exactly this name. */
export async function rowAction(page: Page, row: Locator, name: string): Promise<Locator> {
  const menu = await openRowActions(page, row);
  const action = menu.getByRole('menuitem', { name, exact: true });
  await expect(action).toBeVisible();
  return action;
}
