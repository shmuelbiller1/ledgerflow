import { test, expect } from '@playwright/test';
import { mountJourney } from './support/journeyFixture';

/** CF-02: the kinds of work of a project, on its panel in Projects ('ProjectActivities'). */
const workspaceId = 'kinds-of-work';
const project = { id: 'pier', uid: 'journey-user', workspaceId, name: 'Old pier', status: 'active', type: 'general', budgetCents: 0, dimensions: [], createdAt: '2026-01-02',
  laborBuckets: [{ id: 'draw', name: 'Drawings', estimatedHours: 10 }, { id: 'visit', name: 'Site visits and measuring', estimatedHours: 1 }] };
const entry = (id: string, minutes: number, activityId?: string) => ({ id, kind: 'timeEntry', workspaceId, person: 'u-ana', date: '2026-03-04', minutes, description: 'Work', projectId: 'pier', ...(activityId ? { activityId } : {}), billable: true, status: 'approved', createdAt: '2026-03-04T10:00:00Z' });

for (const width of [1280, 390]) {
  test(`kinds of work at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const { errors } = await mountJourney(page, {
      workspaceId, ledger: { projects: [project] },
      mounts: [{ module: '/src/areas/work/ui/ProjectActivities.tsx', props: { project, canWrite: true, onSave: '__fn:noop' } }],
      api: ({ url }) => (url.endsWith('/time') ? { json: { entries: [entry('a', 135, 'draw'), entry('b', 80, 'visit'), entry('c', 35)], canApprove: true } } : null),
    });
    const table = page.getByRole('table');
    await expect(table.getByRole('row', { name: /Drawings/ })).toContainText('7:45');
    await expect(table.getByRole('row', { name: /Site visits/ })).toContainText('0:20 over');
    await expect(page.getByRole('button', { name: 'Add', exact: true })).toBeVisible();
    if (process.env.LF_PIC) await page.screenshot({ path: `${process.env.LF_PIC}/act-${width}.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  });
}
