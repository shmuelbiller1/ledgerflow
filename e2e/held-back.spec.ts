import { test, expect } from '@playwright/test';
import { mountJourney } from './support/journeyFixture';

/** BI-07: report 'held-back' (view 'HeldBackView'): what customers keep back until the work is done, on a computer and a phone. */
const workspaceId = 'held-back';
const mine = { uid: 'journey-user', workspaceId };
const invoices = [
  { ...mine, id: 'i1', number: 'INV-101', customerId: 'c1', customerName: 'Quay club', status: 'partially_paid', currency: 'USD', date: '2026-01-05', dueDate: '2026-02-04', amountCents: 100_000, amountPaidCents: 90_000, retainageCents: 10_000, metadata: { retainageDueDate: '2026-02-20' } },
  { ...mine, id: 'i2', number: 'INV-102', customerId: 'c1', customerName: 'Quay club', status: 'sent', currency: 'USD', date: '2026-01-15', dueDate: '2026-02-14', amountCents: 50_000, retainageCents: 5_000 },
];
for (const width of [1280, 390]) {
  test(`what customers hold back at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    const { errors } = await mountJourney(page, { workspaceId, ledger: { invoices, customers: [{ ...mine, id: 'c1', name: 'Quay club' }] }, mounts: [{ module: '/src/areas/sales/ui/HeldBackView.tsx' }] });
    const table = page.getByRole('table', { name: 'Held back by customers' });
    await expect(table.getByRole('row', { name: /INV-101/ })).toContainText('Late');
    await expect(table.getByRole('row', { name: /INV-102/ })).toContainText('No day yet');
    await expect(table.getByRole('row', { name: /Total in USD/ })).toContainText('$150.00');
    if (process.env.LF_PIC) await page.screenshot({ path: `${process.env.LF_PIC}/held-${width}.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  });
}
