import { expect, test } from '@playwright/test';
import { mountJourney } from './support/journeyFixture';

// The browser fixture stubs the database; real workspace RLS is exercised separately in the PG test.
test('FLO-11 project: answer link opens a capped-list project at phone width', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const workspaceId = 'flo-project-phone';
  const { errors, requests } = await mountJourney(page, {
    workspaceId, ledger: {}, role: 'viewer',
    mounts: [
      { module: '/src/components/intelligence/AssistantMessage.tsx', exportName: 'AssistantMessage', props: { message: { id: 1, role: 'assistant', text: 'Here is the project.', links: [{ type: 'project', id: 'p1', label: 'Office fit-out' }] } } },
      { module: '/src/components/projects/Projects.tsx' },
    ],
  });
  await page.route('**/rest/v1/projects**', route => route.fulfill({ json: [{ id: 'p1', data: { workspaceId, name: 'Office fit-out', type: 'general', status: 'active', description: 'Renovation' } }] }));
  const link = page.getByRole('link', { name: 'Open Office fit-out in a new tab' });
  await expect(link).toHaveAttribute('target', '_blank');
  const href = await link.getAttribute('href');
  expect(href).toMatch(/#projects\/project\/p1$/);
  await page.evaluate(hash => { window.location.hash = hash; }, href!.slice(href!.indexOf('#')));
  await expect(page.getByRole('heading', { name: 'Office fit-out', level: 1 })).toBeVisible();
  await expect(page.getByText(/Figures are omitted/)).toBeVisible();
  const dimensions = await page.evaluate(() => ({ body: document.body.scrollWidth, viewport: document.documentElement.clientWidth }));
  expect(dimensions.body).toBeLessThanOrEqual(dimensions.viewport);
  await page.getByRole('button', { name: 'All projects' }).click();
  await expect(page.getByRole('heading', { name: 'Office fit-out', level: 1 })).toHaveCount(0);
  expect(errors).toEqual([]);
  expect(requests).toEqual([]);
});
