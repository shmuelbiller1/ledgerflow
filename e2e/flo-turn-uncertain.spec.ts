import { expect, test } from '@playwright/test';
import { mountJourney } from './support/journeyFixture';

/** The HTTP boundary is stubbed; PostgreSQL claim and rollback are covered separately. */
test('an interrupted Flo turn warns and shows the saved draft without sending it again', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let sent = false;
  const sandboxId = 'draft-uncertain';
  const step = { id: 'step-1', command: 'tasks.create', state: 'pending', failureReason: null,
    preview: { title: 'Review overdue invoice', lines: [], accounts: [], effects: [] } };
  const { errors, requests } = await mountJourney(page, {
    workspaceId: 'flo-interrupted-browser', ledger: {},
    mounts: [{ module: '/src/components/intelligence/Copilot.tsx' }],
    api: request => {
      const path = new URL(request.url).pathname;
      if (path.endsWith('/sandboxes') && request.method === 'GET') return { json: { sandboxes: [{ id: sandboxId, pendingSteps: 0 }] } };
      if (path.endsWith(`/${sandboxId}/assistant/turn`) && request.method === 'POST') {
        sent = true;
        return { status: 503, json: { status: 'error', code: 'TURN_UNCERTAIN', message: 'The turn may have drafted changes. Review the draft before starting another turn.' } };
      }
      if (path.endsWith(`/${sandboxId}`) && request.method === 'GET') return { json: { id: sandboxId, revision: 'r1', steps: sent ? [step] : [] } };
      return { json: {} };
    },
  });
  await page.getByLabel('Your question').fill('Create a task');
  await page.getByRole('button', { name: 'Send question' }).click();
  await expect(page.getByRole('alert')).toContainText(/draft.*before retrying/i);
  await expect(page.getByText('Review overdue invoice')).toBeVisible();
  const posts = requests.filter(request => request.url.endsWith('/assistant/turn'));
  expect(posts).toHaveLength(1);
  expect((posts[0].body as { turnId: string }).turnId).toMatch(/^[\da-f-]{36}$/);
  expect(errors).toEqual([]);
});
