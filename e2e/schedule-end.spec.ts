import { test, expect } from '@playwright/test';
import { mountJourney } from './support/journeyFixture';

/** CD-01: the last day of a repeating schedule on the Recurring page, and an entry of the journal scheduled again. */
const workspaceId = 'schedule-end';
const mine = { uid: 'journey-user', workspaceId };
const plan = { ...mine, id: 'r1', description: 'Van loan', payee: 'Harbor Credit', type: 'entry', frequency: 'monthly', nextOccurrence: '2027-01-31', anchorDay: 31, endDate: '2027-04-30', isActive: true, status: 'active', amountCents: 70_000, template: {}, createdAt: '2026-01-01' };

for (const width of [1280, 390]) {
  test(`when a schedule ends, at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    const { errors } = await mountJourney(page, {
      workspaceId, ledger: { recurring: [plan, { ...plan, id: 'r2', description: 'Old plan', isActive: false, status: 'completed', nextOccurrence: '2027-05-31' }, { ...plan, id: 'r3', description: 'Studio rent', endDate: undefined }] },
      mounts: [{ module: '/src/components/ledger/RecurringTransactionsView.tsx' }],
    });
    await expect(page.getByRole('row', { name: /Van loan/ })).toContainText('4 more');
    await expect(page.getByRole('row', { name: /Studio rent/ })).toContainText('No end');
    await expect(page.getByRole('row', { name: /Old plan/ })).toContainText('Finished');
    if (process.env.LF_PIC) await page.screenshot({ path: `${process.env.LF_PIC}/end-${width}.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  });

  test(`scheduling an entry again, at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    const { errors } = await mountJourney(page, { workspaceId, ledger: {}, mounts: [{ module: '/src/areas/accounting/ui/RepeatEntryForm.tsx', props: { foreign: true, onSave: '__capture:saved', onCancel: '__fn:noop' } }] });
    await expect(page.getByRole('button', { name: 'Schedule it' })).toBeDisabled();
    await page.getByLabel('From').fill('2099-01-31');
    await page.getByLabel('Until (may stay empty)').fill('2099-06-30');
    await expect(page.getByRole('button', { name: 'Schedule it' })).toBeEnabled();
    await expect(page.getByText("It keeps this entry's exchange rate.")).toBeVisible();
    if (process.env.LF_PIC) await page.screenshot({ path: `${process.env.LF_PIC}/again-${width}.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  });
}
