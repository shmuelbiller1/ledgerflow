import { test, expect } from '@playwright/test';
import { mountJourney } from './support/journeyFixture';

const floating = { module: '/src/components/intelligence/FloatingAssistant.tsx' };

async function addUsablePage(page: import('@playwright/test').Page) {
  await page.evaluate(() => {
    const main = document.createElement('main');
    main.id = 'main-content';
    main.innerHTML = '<h1>Invoice page</h1><label for="ask-panel-note">Invoice note</label><input id="ask-panel-note" value="Draft stays"><button type="button" id="ask-panel-action">Page action</button>';
    document.body.prepend(main);
  });
}

test('computer: keyboard opens a side panel beside a usable page, closes and reopens the same chat, and keeps cost and model hidden', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 850 });
  let draftOpened = false;
  const draft = { id: 'draft-1', createdAt: '2026-12-28T00:00:00Z', expiresAt: '2026-12-29T00:00:00Z', pendingSteps: 0 };
  const { errors } = await mountJourney(page, {
    workspaceId: 'flo-ask-panel-desktop', ledger: {}, mounts: [floating],
    api: ({ url, method }) => {
      if (url.endsWith('/sandboxes') && method === 'GET') return { json: { sandboxes: draftOpened ? [draft] : [] } };
      if (url.endsWith('/sandboxes') && method === 'POST') { draftOpened = true; return { json: { sandbox: draft } }; }
      if (url.endsWith('/assistant/turn') && method === 'POST') return { json: {
        status: 'success', answer: 'Sales this month are 12,000 USD.', path: 'model',
        model: 'model-should-not-show', costCents: 9876, providerCostCents: 7654, chargedCredits: 4321,
      } };
      return null;
    },
  });
  await addUsablePage(page);
  await page.evaluate(async () => {
    const { useUIStore } = await import('/src/stores/useUIStore.ts');
    useUIStore.setState({ activeTab: 'dashboard', language: 'en' });
  });

  // Keyboard only: Tab reaches Ask Flo, Enter opens the panel.
  await page.getByRole('button', { name: 'Ask Flo' }).focus();
  await page.keyboard.press('Enter');
  const panel = page.getByRole('dialog', { name: 'Flo · your AI assistant' });
  await expect(panel).toBeVisible();
  const box = await panel.boundingBox();
  expect(box!.x).toBeGreaterThan(1280 / 2);
  expect(box!.x + box!.width).toBeLessThanOrEqual(1280);
  expect(box!.y + box!.height).toBeLessThanOrEqual(850);
  expect(box!.height).toBeGreaterThan(780);

  // The page beside it stays usable while Flo is open.
  await page.getByLabel('Invoice note').fill('Edited beside Flo');
  await expect(page.getByLabel('Invoice note')).toHaveValue('Edited beside Flo');
  await page.getByRole('button', { name: 'Page action' }).click();
  await expect(panel).toBeVisible();

  // Empty chat: one large box and dashboard examples, all buttons reachable by keyboard.
  await expect(panel.getByRole('heading', { name: 'Ask anything about your books' })).toBeVisible();
  const questionBox = await panel.getByLabel('Your question').boundingBox();
  for (const example of ['What were my sales this month?', 'What were my total expenses this month?', 'What is my cash balance?', 'Who owes me money?']) {
    const button = panel.getByRole('button', { name: example });
    await expect(button).toBeVisible();
    const exampleBox = await button.boundingBox();
    expect(exampleBox!.y).toBeGreaterThanOrEqual(box!.y);
    expect(exampleBox!.y + exampleBox!.height).toBeLessThanOrEqual(questionBox!.y);
  }
  // Small print opens on request; the four panel actions sit behind one menu.
  await expect(panel.getByText(/Employee records and payroll drafts are unavailable/)).toBeHidden();
  await panel.getByText('How Flo works').click();
  await expect(panel.getByText(/Employee records and payroll drafts are unavailable/)).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Flo settings' })).toBeHidden();
  await panel.getByRole('button', { name: 'More assistant options' }).click();
  await expect(panel.getByRole('button', { name: 'Flo settings' })).toBeVisible();
  await expect(panel.getByRole('link', { name: 'Assistant drafts' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Start assistant' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Refresh drafts' })).toBeVisible();
  await page.keyboard.press('Escape');
  // The file sentence is shown when the paper clip is pressed, before a file is sent.
  await expect(panel.getByTestId('attach-notice')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Attach a receipt or bill' }).click();
  await expect(panel.getByTestId('attach-notice')).toBeVisible();
  await expect(panel.getByTestId('attach-notice')).toContainText('The file is sent to the AI provider');
  await expect(panel.getByLabel('Choose a file')).toBeAttached();
  await panel.getByRole('button', { name: 'Attach a receipt or bill' }).click();
  await panel.getByRole('button', { name: 'What were my sales this month?' }).focus();
  await page.keyboard.press('Enter');
  await expect(panel.getByLabel('Your question')).toHaveValue('What were my sales this month?');
  await panel.getByRole('button', { name: 'Send question' }).focus();
  await page.keyboard.press('Enter');
  await expect(panel.getByText('Sales this month are 12,000 USD.')).toBeVisible();
  await expect(panel).not.toContainText('model-should-not-show');
  await expect(panel).not.toContainText('9876');
  await expect(panel).not.toContainText('7654');
  await expect(panel).not.toContainText('4321');

  // Keyboard close and reopen keeps the chat and its messages.
  await panel.getByRole('button', { name: 'Minimize assistant' }).focus();
  await page.keyboard.press('Enter');
  await expect(panel).toBeHidden();
  await page.getByRole('button', { name: 'Ask Flo' }).focus();
  await page.keyboard.press('Enter');
  await expect(panel).toBeVisible();
  await expect(panel.getByText('Sales this month are 12,000 USD.')).toBeVisible();
  await expect(panel.getByText('What were my sales this month?')).toBeVisible();
  await page.getByLabel('Invoice note').fill('Still usable after reopen');
  await expect(page.getByLabel('Invoice note')).toHaveValue('Still usable after reopen');
  expect(errors).toEqual([]);
});

test('phone: keyboard opens Flo full screen with invoice examples on the invoice page', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 850 });
  await mountJourney(page, {
    workspaceId: 'flo-ask-panel-phone', ledger: {}, mounts: [floating],
    api: ({ url }) => url.endsWith('/sandboxes') ? { json: { sandboxes: [] } } : null,
  });
  await page.evaluate(async () => {
    const { useUIStore } = await import('/src/stores/useUIStore.ts');
    useUIStore.setState({ activeTab: 'sales', language: 'en' });
  });
  await page.getByRole('button', { name: 'Ask Flo' }).focus();
  await page.keyboard.press('Enter');
  const panel = page.getByRole('dialog', { name: 'Flo · your AI assistant' });
  await expect(panel).toBeVisible();
  const box = await panel.boundingBox();
  expect(box).toEqual({ x: 0, y: 0, width: 390, height: 850 });
  await expect(panel.getByRole('heading', { name: 'Ask anything about your books' })).toBeVisible();
  const questionBox = await panel.getByLabel('Your question').boundingBox();
  for (const example of ['Which invoices are overdue?', 'How many invoices are overdue?', 'Who owes me money?', 'What were my sales this month?']) {
    const button = panel.getByRole('button', { name: example });
    await expect(button).toBeVisible();
    const exampleBox = await button.boundingBox();
    expect(exampleBox!.y).toBeGreaterThanOrEqual(box!.y);
    expect(exampleBox!.y + exampleBox!.height).toBeLessThanOrEqual(questionBox!.y);
  }
  await panel.getByRole('button', { name: 'Minimize assistant' }).focus();
  await page.keyboard.press('Enter');
  await expect(panel).toBeHidden();
});

for (const width of [390, 1280]) test(`panel head holds chats, new chat and more options together, and twenty chats keep the question box visible at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 850 });
  const chats = Array.from({ length: 20 }, (_, i) => ({
    id: `chat-${i}`, title: `Chat ${i + 1}`,
    createdAt: `2026-12-${String(28 - Math.floor(i / 2)).padStart(2, '0')}T09:00:00.000Z`,
    updatedAt: `2026-12-${String(28 - Math.floor(i / 2)).padStart(2, '0')}T09:00:00.000Z`,
  }));
  await mountJourney(page, {
    workspaceId: `flo-ask-panel-chats-${width}`, ledger: {}, mounts: [floating],
    api: ({ url }) => {
      const path = new URL(url).pathname;
      if (path.endsWith('/sandboxes')) return { json: { sandboxes: [] } };
      if (path.endsWith('/sandboxes/chats')) return { json: { chats, keepChats: false, retentionDays: 365 } };
      return null;
    },
  });
  await page.evaluate(async () => {
    const { useUIStore } = await import('/src/stores/useUIStore.ts');
    useUIStore.setState({ activeTab: 'dashboard', language: 'en' });
  });
  await page.getByRole('button', { name: 'Ask Flo' }).click();
  const panel = page.getByRole('dialog', { name: 'Flo · your AI assistant' });
  const box = (await panel.boundingBox())!;
  const head = panel.getByTestId('flo-panel-head');
  const headBox = (await head.boundingBox())!;
  const chatsButton = panel.getByRole('button', { name: 'Your chats' });
  const newChat = panel.getByRole('button', { name: 'New chat' });
  const options = panel.getByRole('button', { name: 'More assistant options' });
  const move = panel.getByRole('button', { name: /Move assistant/ });
  await expect(chatsButton).toBeVisible();
  await expect(newChat).toBeVisible();
  await expect(options).toBeVisible();
  for (const control of [chatsButton, newChat, options, move]) {
    const controlBox = (await control.boundingBox())!;
    const center = controlBox.y + controlBox.height / 2;
    expect(center).toBeGreaterThanOrEqual(headBox.y);
    expect(center).toBeLessThanOrEqual(headBox.y + headBox.height);
    expect(controlBox.x).toBeGreaterThanOrEqual(box.x);
    expect(controlBox.x + controlBox.width).toBeLessThanOrEqual(box.x + box.width);
  }
  const overflow = await head.evaluate(el => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 1);

  // Old chats start closed behind the one head button; the question box is visible.
  await expect(panel.getByRole('heading', { name: 'Your chats' })).toBeHidden();
  await expect(panel.getByLabel('Your question')).toBeVisible();
  await chatsButton.click();
  await expect(panel.getByRole('heading', { name: 'Your chats' })).toBeVisible();
  await expect(panel.getByRole('button', { name: /^Chat \d+$/ })).toHaveCount(20);

  // Twenty chats scroll in the list; the question box stays inside the panel and visible.
  const question = panel.getByLabel('Your question');
  await expect(question).toBeVisible();
  const questionBox = (await question.boundingBox())!;
  expect(questionBox.y).toBeGreaterThanOrEqual(box.y);
  expect(questionBox.y + questionBox.height).toBeLessThanOrEqual(box.y + box.height);
  const listBox = (await panel.getByRole('heading', { name: 'Your chats' }).boundingBox())!;
  expect(questionBox.y).toBeGreaterThan(listBox.y);
  await expect(newChat).toBeVisible();
  await newChat.click();
  await expect(panel.getByRole('heading', { name: 'Your chats' })).toBeHidden();
  await expect(panel.getByLabel('Your question')).toBeVisible();
});
