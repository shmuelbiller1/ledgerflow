import { test, expect } from '@playwright/test';
import { mountJourney } from './support/journeyFixture';

/** CF-04, on report 'time-by-project' (view 'TimeByProjectReportView'): the hours each person has and what they logged of them. */
const workspaceId = 'people-capacity';
const people = [{ uid: 'journey-user', email: 'owner@example.test', role: 'owner' }, { uid: 'u-ana', email: 'ana@example.test', role: 'bookkeeper' }, { uid: 'u-ben', email: 'ben@example.test', role: 'viewer' }];
const entry = (id: string, person: string, minutes: number, billable: boolean) => ({ id, kind: 'timeEntry', workspaceId, person, date: '2026-03-04', minutes, description: 'Work', projectId: 'ramp', billable, status: 'approved', createdAt: '2026-03-04T10:00:00Z' });

for (const width of [1280, 390]) {
  test(`hours by person at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.clock.setFixedTime(new Date('2026-04-15T12:00:00Z'));
    let weekMinutes: Record<string, number> = { 'u-ana': 2_400 };
    const { errors, requests } = await mountJourney(page, {
      workspaceId, ledger: { projects: [{ id: 'ramp', uid: 'journey-user', workspaceId, name: 'Boat ramp', status: 'active', type: 'general', budgetCents: 0, dimensions: [], createdAt: '2026-01-02' }] },
      mounts: [{ module: '/src/components/reporting/TimeByProjectReportView.tsx' }],
      api: ({ url, method, body }) => {
        if (url.endsWith('/tasks')) return { json: { tasks: [], people } };
        if (url.endsWith('/time/rates') && method === 'PUT') { weekMinutes = (body as { rates: { weekMinutes: Record<string, number> } }).rates.weekMinutes; return { json: { rates: { weekMinutes } } }; }
        if (url.endsWith('/time')) return { json: { entries: [entry('a', 'u-ana', 12_000, true), entry('b', 'u-ben', 90, false)], rates: { weekMinutes }, canApprove: true } };
        return null;
      },
    });
    await page.getByLabel('Month', { exact: true }).fill('2026-03');
    // March has 31 days: 40 hours a week is 177:09, so 200:00 is 22:51 over
    const table = page.getByRole('table', { name: 'Hours by person' });
    await expect(table.getByRole('row', { name: /ana@example\.test/ })).toContainText('22:51 over');
    await table.getByRole('textbox', { name: 'Hours a week of ben@example.test' }).fill('20');
    await page.keyboard.press('Enter');
    await expect(table.getByRole('row', { name: /ben@example\.test/ })).toContainText('88:34');
    expect(requests.find(r => r.url.endsWith('/time/rates'))?.body).toMatchObject({ rates: { weekMinutes: { 'u-ana': 2_400, 'u-ben': 1_200 } } });
    if (process.env.LF_PIC) await page.screenshot({ path: `${process.env.LF_PIC}/cap-${width}.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  });
}
