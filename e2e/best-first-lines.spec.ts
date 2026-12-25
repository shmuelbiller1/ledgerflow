/**
 * KBD-2: on an invoice line the arrow key opens the items this customer usually gets first, marked
 * "suggested", and Enter takes it; the next line then suggests the next one.
 */
import { expect, test } from '@playwright/test';
import { mountJourney } from './support/journeyFixture';

const item = (id: string, name: string, unitPriceCents: number) => ({ id, workspaceId: 'best-first', name, sku: '', unitPriceCents, unitCostCents: 0, quantityAtHand: 9, reorderLevel: 0 });
const sold = (id: string, customerId: string, ids: string[][]) => ({
  id, workspaceId: 'best-first', customerId, date: '2026-12-01', dueDate: '2026-12-31', status: 'sent', amountCents: 100,
  items: ids.map(([itemId, description], n) => ({ id: `${id}-${n}`, itemId, description, quantity: 1, rateCents: 100, amountCents: 100, accountId: 'sales' })),
});

for (const width of [1280, 390]) {
  test(`an invoice line suggests what this customer usually gets — ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const customers = [{ id: 'c-lake', workspaceId: 'best-first', name: 'Lake Café', email: '' }];
    const { errors } = await mountJourney(page, {
      workspaceId: 'best-first',
      ledger: {
        customers,
        inventory: [item('i-apron', 'Apron', 1500), item('i-bowl', 'Bowl', 900), item('i-mug', 'Mug', 700)],
        invoices: [sold('1', 'c-lake', [['i-mug', 'Mug'], ['i-bowl', 'Bowl']]), sold('2', 'c-lake', [['i-mug', 'Mug']])],
      },
      mounts: [{ module: '/src/components/sales/InvoiceModal.tsx', props: { isOpen: true, customers, accounts: [], onSave: '__capture:save' } }],
    });
    await page.evaluate(async path => { (await import(/* @vite-ignore */ path)).installKeyboardSuggest(); }, '/src/lib/keyboardSuggest.ts');
    const dialog = page.getByRole('dialog', { name: 'New invoice', exact: true });
    await dialog.locator('input[list="invoice-customer-list"], #inv-customer').first().fill('Lake Café');

    const line = dialog.locator('#inv-item-desc-0');
    await line.focus();
    await line.press('ArrowDown');
    const choices = page.getByRole('listbox').getByRole('option');
    await expect(choices.first()).toContainText('Mug');
    await expect(choices.first()).toContainText('suggested');
    await expect(choices).toHaveCount(3);
    await expect(choices.nth(1)).toHaveText('Bowl · $9.00 · stock 9');
    if (process.env.LF_PIC) await page.screenshot({ path: `${process.env.LF_PIC}/best-first-${width}.png` });
    await line.press('Enter');
    await expect(line).toHaveValue('Mug');

    await dialog.getByRole('button', { name: 'Add Item' }).first().click();
    const next = dialog.locator('#inv-item-desc-1');
    await next.focus();
    await next.press('ArrowDown');
    await expect(choices.first()).toContainText('Bowl');
    await expect(choices.first()).toContainText('suggested');
    expect(errors).toEqual([]);
  });
}
