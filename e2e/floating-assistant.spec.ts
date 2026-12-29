import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mountJourney, remountJourney } from './support/journeyFixture';

for (const width of [390, 1280]) test(`floating assistant preserves page work and can be moved and resized ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 850 });
  const { errors, requests } = await mountJourney(page, {
    workspaceId: 'floating-assistant', ledger: {},
    mounts: [{ module: '/src/components/intelligence/FloatingAssistant.tsx' }],
    api: ({ url }) => url.endsWith('/sandboxes') ? { json: { sandboxes: [] } } : null,
  });
  await page.evaluate(() => {
    const input = document.createElement('input'); input.setAttribute('aria-label', 'Unsaved invoice note');
    document.body.prepend(input);
  });
  const invoice = page.getByLabel('Unsaved invoice note');
  await invoice.fill('A draft that stays here');
  await page.getByRole('button', { name: 'Ask Flo' }).click();
  const panel = page.getByRole('dialog', { name: 'Flo · your AI assistant' });
  await panel.getByRole('button', { name: 'More assistant options' }).click();
  await expect(panel.getByRole('button', { name: 'Start assistant' })).toBeVisible();
  await page.keyboard.press('Escape');
  await panel.getByLabel('Your question').fill('open sales');
  await panel.getByRole('button', { name: 'Send question' }).click();
  const link = panel.getByRole('link', { name: 'Open sales in a new tab' });
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(invoice).toHaveValue('A draft that stays here');
  const before = await panel.boundingBox();
  await panel.getByRole('button', { name: 'Make assistant smaller' }).click();
  const smaller = await panel.boundingBox();
  expect(smaller!.width).toBeLessThan(before!.width);
  const move = panel.getByRole('button', { name: /Move assistant/ });
  const dragBox = await move.boundingBox();
  const panelBeforeDrag = await panel.boundingBox();
  await page.mouse.move(dragBox!.x + 15, dragBox!.y + 20);
  await page.mouse.down();
  await page.mouse.move(dragBox!.x + 45, dragBox!.y + 30, { steps: 4 });
  await page.mouse.up();
  expect((await panel.boundingBox())!.x).not.toBe(panelBeforeDrag!.x);
  await move.focus();
  await page.keyboard.press('ArrowLeft');
  const moved = await panel.boundingBox();
  expect(moved!.x).toBeGreaterThanOrEqual(0);
  expect(moved!.x + moved!.width).toBeLessThanOrEqual(width);
  await panel.getByRole('button', { name: 'Minimize assistant' }).click();
  await expect(invoice).toHaveValue('A draft that stays here');
  await page.getByRole('button', { name: 'Ask Flo' }).click();
  await expect(panel.getByRole('link', { name: 'Open sales in a new tab' })).toBeVisible();
  expect(requests).toEqual([]); // a page shortcut never sends the page, form or question to the model
  expect(errors).toEqual([]);
});

test('page context is optional, reviewable and never captures the form value', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 850 });
  const { requests } = await mountJourney(page, {
    workspaceId: 'page-context', ledger: {}, mounts: [{ module: '/src/components/intelligence/FloatingAssistant.tsx' }],
    api: ({ url }) => {
      if (url.endsWith('/sandboxes')) return { json: { sandboxes: [{ id: 'draft-1', createdAt: '2026-11-23T00:00:00Z', expiresAt: '2026-11-24T00:00:00Z', pendingSteps: 0 }] } };
      if (url.endsWith('/assistant/turn')) return { json: { status: 'success', answer: 'Check that invoice.', path: 'model' } };
      return null;
    },
  });
  await page.evaluate(() => {
    const main = document.createElement('main'); main.id = 'main-content';
    main.innerHTML = '<h1>Invoice INV-123</h1><p>Acme owes 100</p><input aria-label="Private note" value="unsaved secret">';
    document.body.prepend(main);
  });
  await page.getByRole('button', { name: 'Ask Flo' }).click();
  const panel = page.getByRole('dialog', { name: 'Flo · your AI assistant' });
  await expect(panel.getByLabel('Draft workspace')).toBeVisible();
  await panel.getByLabel('Share page text with the assistant').check();
  await panel.getByRole('button', { name: 'Capture page text' }).click();
  const preview = panel.getByLabel('Page text to share');
  await expect(preview).toHaveValue(/Invoice INV-123/);
  await expect(preview).not.toHaveValue(/unsaved secret/);
  await preview.fill('Invoice INV-123, Acme owes 100');
  await panel.getByLabel('Your question').fill('What is this invoice?');
  await panel.getByRole('button', { name: 'Send question' }).click();
  await expect(panel.getByText('Check that invoice.')).toBeVisible();
  const body = requests.find(request => request.url.endsWith('/assistant/turn'))?.body as { question: string };
  expect(body.question).toContain('Invoice INV-123, Acme owes 100');
  expect(body.question).not.toContain('unsaved secret');
});

test('a viewer can ask about live books without starting a draft', async ({ page }) => {
  const { requests, errors } = await mountJourney(page, {
    workspaceId: 'viewer-books', ownerUid: 'another-owner', role: 'viewer', ledger: {},
    mounts: [{ module: '/src/components/intelligence/FloatingAssistant.tsx' }],
    api: ({ url }) => url.endsWith('/sandboxes/assistant/turn') ? { json: { status: 'success', answer: 'Acme is a customer.', path: 'code' } } : null,
  });
  await page.getByRole('button', { name: 'Ask Flo' }).click();
  const panel = page.getByRole('dialog', { name: 'Flo · your AI assistant' });
  await panel.getByText('How Flo works').click();
  await expect(panel.getByText(/Employee records are unavailable/)).toBeVisible();
  await panel.getByRole('button', { name: 'More assistant options' }).click();
  await expect(panel.getByRole('button', { name: 'Start assistant' })).toHaveCount(0);
  await panel.getByLabel('Your question').fill('Find customer Acme');
  await panel.getByRole('button', { name: 'Send question' }).click();
  await expect(panel.getByText('Acme is a customer.')).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(requests[0].url).toContain('/viewer-books/sandboxes/assistant/turn');
  // each turn carries its own id, so its reply can be fetched after a dropped connection
  expect(requests[0].body).toEqual({ question: 'Find customer Acme', turnId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
  expect(errors).toEqual([]);
});

for (const width of [390, 1280]) test(`question is visible on opening and survives starting a draft at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 850 });
  let opened = false;
  const draft = { id: 'draft-1', createdAt: '2026-11-23T00:00:00Z', expiresAt: '2026-11-24T00:00:00Z', pendingSteps: 0 };
  await mountJourney(page, { workspaceId: 'assistant-ready', ledger: {}, mounts: [{ module: '/src/components/intelligence/FloatingAssistant.tsx' }],
    api: ({ url, method }) => {
      if (url.endsWith('/sandboxes') && method === 'GET') return { json: { sandboxes: opened ? [draft] : [] } };
      if (url.endsWith('/sandboxes') && method === 'POST') { opened = true; return { json: { sandbox: draft } }; }
      return null;
    },
  });
  await page.getByRole('button', { name: 'Ask Flo' }).click();
  const panel = page.getByRole('dialog', { name: 'Flo · your AI assistant' });
  await panel.getByRole('button', { name: 'More assistant options' }).click();
  await expect(panel.getByRole('button', { name: 'Start assistant' })).toBeEnabled();
  await page.keyboard.press('Escape');
  const box = await panel.boundingBox();
  const field = await panel.getByLabel('Your question').boundingBox();
  expect(field!.y).toBeGreaterThanOrEqual(box!.y);
  expect(field!.y + field!.height).toBeLessThanOrEqual(box!.y + box!.height);
  await panel.getByLabel('Your question').fill('Draft an invoice for Acme');
  await panel.getByRole('button', { name: 'More assistant options' }).click();
  await panel.getByRole('button', { name: 'Start assistant' }).click();
  await expect(panel.getByLabel('Draft workspace')).toBeVisible();
  await expect(panel.getByLabel('Your question')).toHaveValue('Draft an invoice for Acme');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

for (const theme of ['light', 'dark'] as const) test(`floating assistant accessibility in ${theme} mode`, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 850 });
  await mountJourney(page, { workspaceId: 'assistant-a11y', ledger: {}, mounts: [{ module: '/src/components/intelligence/FloatingAssistant.tsx' }],
    api: ({ url }) => url.endsWith('/sandboxes') ? { json: { sandboxes: [] } } : null,
  });
  await page.evaluate(theme => { document.documentElement.classList.remove('light', 'dark'); document.documentElement.classList.add(theme); }, theme);
  await page.getByRole('button', { name: 'Ask Flo' }).click();
  const panel = page.getByRole('dialog', { name: 'Flo · your AI assistant' });
  await panel.getByRole('button', { name: 'More assistant options' }).waitFor();
  const result = await new AxeBuilder({ page }).include('#floating-assistant').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(result.violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target) }))).toEqual([]);
});

test('FLO-13: floating and full assistant keep the same draft and conversation when switching', async ({ page }) => {
  const drafts = [1, 2].map(n => ({ id: `draft-${n}`, createdAt: '2026-11-23T00:00:00Z', expiresAt: '2026-11-24T00:00:00Z', pendingSteps: 0 }));
  const floating = { module: '/src/components/intelligence/FloatingAssistant.tsx' };
  const full = { module: '/src/components/intelligence/Copilot.tsx' };
  const { errors, requests } = await mountJourney(page, {
    workspaceId: 'flo-shared', ledger: {}, mounts: [floating],
    api: ({ url, method }) => {
      if (url.endsWith('/sandboxes')) return { json: { sandboxes: drafts } };
      if (url.endsWith('/assistant/turn') && method === 'POST') return { json: { status: 'success', answer: 'Shared answer.', path: 'code' } };
      return { status: 404, json: { message: 'not found' } };
    },
  });
  await page.getByRole('button', { name: 'Ask Flo' }).click();
  const panel = page.getByRole('dialog', { name: 'Flo · your AI assistant' });
  await panel.getByLabel('Draft workspace').selectOption('draft-2');
  await panel.getByLabel('Your question').fill('Tell me about the books');
  await panel.getByRole('button', { name: 'Send question' }).click();
  await expect(panel.getByText('Shared answer.')).toBeVisible();
  await remountJourney(page, [full]);
  await expect(page.getByText('Shared answer.')).toBeVisible();
  await expect(page.getByLabel('Draft workspace')).toHaveValue('draft-2');
  await page.getByLabel('Your question').fill('Another question');
  await remountJourney(page, [floating]);
  await page.getByRole('button', { name: 'Ask Flo' }).click();
  const returned = page.getByRole('dialog', { name: 'Flo · your AI assistant' });
  await expect(returned.getByText('Shared answer.')).toBeVisible();
  await expect(returned.getByLabel('Draft workspace')).toHaveValue('draft-2');
  await expect(returned.getByLabel('Your question')).toHaveValue('Another question');
  const turns = requests.filter(request => request.url.endsWith('/assistant/turn'));
  expect(turns).toHaveLength(1);
  expect(turns[0].url).toContain('/draft-2/assistant/turn');
  expect(errors).toEqual([]);
});
