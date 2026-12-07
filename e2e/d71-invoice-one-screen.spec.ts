import { test, expect, type Page } from '@playwright/test';
import { mountJourney, captured, settleStyles } from './support/journeyFixture';

/**
 * D-71: on a 390 × 844 phone the whole create-invoice flow fits one screen. Customer, invoice date,
 * due date, one line (description, quantity, rate), the total and Save & Close are all on screen as
 * the form opens, and an invoice is filled in and saved without scrolling, in light and dark.
 * Hand-worked: 2 × 12.50 = USD 25.00, saved as 2500 minor units.
 */

const PHONE = { width: 390, height: 844 };
const FIELDS = ['#inv-customer', '#inv-date', '#inv-due-date', '#inv-item-desc-0', '#inv-item-qty-0', '#inv-item-rate-0'];

/** Fully on screen, inside the form's own scroll area, at least 44 px tall, and not covered. */
async function fullyShown(page: Page, selector: string) {
  const problem = await page.locator(selector).evaluate((el, viewport) => {
    const r = el.getBoundingClientRect();
    const scroller = el.closest('form');
    const area = scroller ? scroller.getBoundingClientRect() : { top: 0, bottom: viewport.height };
    if (r.height < 44) return `only ${r.height}px tall`;
    if (r.left < 0 || r.right > viewport.width) return `outside the screen sideways (${r.left}…${r.right})`;
    if (r.top < area.top || r.bottom > area.bottom) return `needs scrolling (${r.top}…${r.bottom}, visible ${area.top}…${area.bottom})`;
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (!hit || !(hit === el || el.contains(hit))) return 'covered';
    return '';
  }, PHONE);
  expect(problem, `${selector}`).toBe('');
}

for (const theme of ['light', 'dark'] as const) {
  test(`D-71: a whole invoice fits one 390 px screen and saves without scrolling in ${theme}`, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('ledgerflow-cookie-consent', 'essential'));
    await page.setViewportSize(PHONE);
    const { errors } = await mountJourney(page, {
      workspaceId: 'd71-invoice', ledger: {},
      mounts: [{ module: '/src/components/sales/InvoiceModal.tsx', props: { isOpen: true, customers: [], accounts: [], onSave: '__capture:save' } }],
    });
    await page.evaluate(dark => {
      document.documentElement.classList.toggle('light', !dark);
      document.documentElement.classList.toggle('dark', dark);
    }, theme === 'dark');
    const dialog = page.getByRole('dialog', { name: 'New invoice', exact: true });
    await expect(dialog).toBeVisible();
    await settleStyles(page);

    const save = dialog.getByRole('button', { name: 'Save & Close', exact: true });
    for (const selector of FIELDS) await fullyShown(page, selector);
    await expect(save).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByText('Total', { exact: true })).toBeInViewport({ ratio: 1 });

    await page.locator('#inv-customer').fill('Acme Ltd');
    await page.locator('#inv-item-desc-0').fill('Consulting');
    await page.locator('#inv-item-qty-0').fill('2');
    await page.locator('#inv-item-rate-0').fill('12.50');
    // the total, worked by hand: 2 × 12.50 = 25.00
    await expect(dialog.getByText('$25.00', { exact: true }).last()).toBeInViewport({ ratio: 1 });
    // filling in never scrolled the form, and the page never scrolls sideways
    expect(await page.locator('#invoice-form-sheet').evaluate(form => form.scrollTop)).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    for (const selector of FIELDS) await fullyShown(page, selector);

    await save.click();
    await expect.poll(async () => (await captured(page, 'save')).length).toBe(1);
    expect((await captured(page, 'save'))[0][0]).toMatchObject({ amountCents: 2500, customerName: 'Acme Ltd', status: 'pending' });
    expect(errors).toEqual([]);
  });
}
