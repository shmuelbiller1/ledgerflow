import { expect, type Page } from '@playwright/test';

/** Follow the user-facing discovery route for non-daily screens; no private store/URL shortcut. */
export async function openTool(page: Page, name: string) {
  const nav = page.getByRole('navigation', { name: 'Main navigation', exact: true });
  const input = nav.getByLabel('Find a tool');
  if (!await input.isVisible().catch(() => false)) {
    const more = page.getByRole('button', { name: 'More', exact: true });
    if (await more.isVisible().catch(() => false)) await more.click();
    else {
      const expand = nav.getByRole('button', { name: 'Show all tools', exact: true });
      if (await expand.isVisible().catch(() => false)) await expand.click();
      else await page.getByRole('button', { name: 'Open navigation menu', exact: true }).click();
    }
  }
  await expect(input).toBeVisible();
  await input.fill(name);
  const target = nav.getByRole('navigation', { name: 'All tools', exact: true }).getByRole('button', { name, exact: true });
  await expect(target).toBeVisible();
  await target.click();
  if (await input.isVisible().catch(() => false)) await input.fill('');
}
