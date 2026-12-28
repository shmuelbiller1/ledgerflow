import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import { mountJourney, type JourneyRequest } from './support/journeyFixture';

/**
 * Flo old chats: a signed-in person opens the list, opens an old chat, continues it, searches, renames,
 * deletes with a question first, deletes all and turns keeping off — with the keyboard only.
 * Also records the time to open a list of 500 chats and saves the 390/1280 light/dark en/he pictures.
 */
const WORKSPACE = 'flo-old-chats-journey';
const CHAT_BASE = `/api/v1/workspaces/${WORKSPACE}/sandboxes/chats`;
const screenshotDir = 'docs/verification/images/flo-old-chats';
fs.mkdirSync(screenshotDir, { recursive: true });

const initialChats = () => [
  { id: 'chat-march', title: 'March bills', createdAt: '2026-12-27T09:00:00.000Z', updatedAt: '2026-12-27T09:00:00.000Z' },
  { id: 'chat-cash', title: 'Cash flow', createdAt: '2026-12-28T09:00:00.000Z', updatedAt: '2026-12-28T09:00:00.000Z' },
  { id: 'chat-older', title: 'VAT question', createdAt: '2026-12-20T09:00:00.000Z', updatedAt: '2026-12-20T09:00:00.000Z' },
];

const messages = [
  { seq: 1, role: 'user', content: 'What is still open in March?', createdAt: '2026-12-27T09:00:00.000Z' },
  { seq: 2, role: 'assistant', content: 'Invoice INV-9 is open for $42.00.', createdAt: '2026-12-27T09:00:20.000Z' },
];

async function openFlo(page: Page) {
  const seen: Array<{ url: string; method: string; body: unknown }> = [];
  const { errors, requests } = await mountJourney(page, {
    workspaceId: WORKSPACE,
    ledger: {},
    role: 'viewer',
    mounts: [{ module: '/src/components/intelligence/Copilot.tsx' }],
    api: request => {
      seen.push({ url: request.url, method: request.method, body: request.body });
      return answerApi(request);
    },
  });
  return { errors, requests, seen };
}

let chats = initialChats();
let keepChats = true;
let memoryOn = false;

function answerApi({ url, method, body }: JourneyRequest) {
  const path = new URL(url).pathname;
  if (path.endsWith('/sandboxes/chats') && method === 'GET') {
    const q = (new URL(url).searchParams.get('q') || '').toLowerCase();
    return { json: { chats: chats.filter(c => c.title.toLowerCase().includes(q)), keepChats, retentionDays: 365 } };
  }
  const chatMatch = /\/sandboxes\/chats\/([^/]+)$/.exec(path);
  if (chatMatch && method === 'GET') {
    const chat = chats.find(c => c.id === decodeURIComponent(chatMatch[1]));
    return chat ? { json: { chat, messages } } : { status: 404, json: { status: 'error', code: 'CHAT_NOT_FOUND', message: 'Chat not found' } };
  }
  if (path.endsWith('/assistant/turn') && method === 'POST') {
    const input = body as { chatId?: string; question: string };
    return { json: { status: 'success', path: 'code', answer: `Answer for: ${input.question}`, chatId: input.chatId || 'new-chat', usage: null } };
  }
  if (path.endsWith('/commands/assistant.renamechat') && method === 'POST') {
    const input = (body as { input: { chatId: string; title: string } }).input;
    chats = chats.map(c => c.id === input.chatId ? { ...c, title: input.title } : c);
    return { json: { status: 'success', data: { chat: chats.find(c => c.id === input.chatId) } } };
  }
  if (path.endsWith('/commands/assistant.deletechat') && method === 'POST') {
    const input = (body as { input: { chatId: string } }).input;
    chats = chats.filter(c => c.id !== input.chatId);
    return { json: { status: 'success', data: { deleted: true } } };
  }
  if (path.endsWith('/commands/assistant.forgetmemory') && method === 'POST') {
    chats = [];
    return { json: { status: 'success', data: { deleted: 5 } } };
  }
  if (path.endsWith('/commands/assistant.setmemory') && method === 'POST') {
    const input = (body as { input: { keepChats?: boolean; enabled?: boolean } }).input;
    if (typeof input.keepChats === 'boolean') keepChats = input.keepChats;
    if (typeof input.enabled === 'boolean') memoryOn = input.enabled;
    return { json: { status: 'success', data: { settings: { enabled: memoryOn, compressAfterDays: 1, budgetTokens: 16000 }, keepChats } } };
  }
  if (path.endsWith('/sandboxes/memory') && method === 'GET') {
    return { json: { settings: { enabled: memoryOn, compressAfterDays: 1, budgetTokens: 16000 }, keepChats, savedMessages: 5, extraTokensPerQuestion: { minTokens: 0, maxTokens: 8000 }, retentionDays: 365 } };
  }
  return { status: 404, json: { status: 'error', code: 'NOT_FOUND', message: 'Not found' } };
}

async function press(page: Page, locator: ReturnType<Page['locator']>) {
  await locator.focus();
  await page.keyboard.press('Enter');
}

async function setLanguageAndTheme(page: Page, language: 'en' | 'he', theme: 'light' | 'dark') {
  await page.evaluate(async ({ language, tone }) => {
    const { useUIStore } = await import('/src/stores/useUIStore.ts');
    useUIStore.getState().setLanguage(language);
    useUIStore.getState().setTheme(tone);
    document.documentElement.lang = language;
    document.documentElement.dir = language === 'he' ? 'rtl' : 'ltr';
    document.documentElement.classList.remove('light', 'dark');
    document.documentElement.classList.add(tone);
  }, { language, tone: theme });
}

test.beforeEach(() => {
  chats = initialChats();
  keepChats = true;
  memoryOn = false;
});

test('signed-in person: keyboard-only open, continue one chat, search, rename, delete with a question, delete all, keep off', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.addInitScript(() => localStorage.clear());
  const { errors, seen } = await openFlo(page);
  await expect(page.getByRole('heading', { name: 'Your chats' })).toBeVisible();
  await expect(page.getByText(/Flo keeps your chats for 365 days, and only you can see them in these books/)).toBeVisible();

  // open one old chat with the keyboard: its answer shows its date and no live draft action
  await press(page, page.getByRole('button', { name: 'March bills', exact: true }));
  await expect(page.getByText('Invoice INV-9 is open for $42.00.')).toBeVisible();
  await expect(page.locator('time[datetime="2026-12-27T09:00:20.000Z"]')).toBeVisible();
  await expect(page.getByRole('button', { name: /Accept all/ })).toHaveCount(0);

  // continue it: the turn names this chat only
  const questionBox = page.getByLabel('Your question');
  await questionBox.focus();
  await page.keyboard.type('And April?');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Answer for: And April?')).toBeVisible();
  const continued = seen.find(item => item.url.endsWith('/assistant/turn') && item.method === 'POST');
  expect((continued?.body as { chatId?: string }).chatId).toBe('chat-march');

  // search my chats with the keyboard
  const search = page.getByLabel('Search my chats');
  await search.focus();
  await page.keyboard.type('cash');
  await expect(page.getByRole('button', { name: 'Cash flow', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'March bills', exact: true })).toHaveCount(0);
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Backspace');
  await expect(page.getByRole('button', { name: 'March bills', exact: true })).toBeVisible();

  // rename is behind each row's one "…" menu, keyboard only
  await press(page, page.getByRole('button', { name: 'Chat options for March bills' }));
  await press(page, page.getByRole('menuitem', { name: 'Rename chat March bills' }));
  const nameBox = page.getByLabel('Chat name');
  await nameBox.focus();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('Renamed March');
  await press(page, page.getByRole('button', { name: 'Save name' }));
  await expect(page.getByRole('button', { name: 'Renamed March', exact: true })).toBeVisible();
  expect((seen.find(item => item.url.endsWith('/commands/assistant.renamechat'))?.body as { input: unknown }).input).toEqual({ chatId: 'chat-march', title: 'Renamed March' });

  // delete one is behind the same menu: asks first, confirm with the keyboard
  await press(page, page.getByRole('button', { name: 'Chat options for Renamed March' }));
  await press(page, page.getByRole('menuitem', { name: 'Delete chat Renamed March' }));
  await expect(page.getByText(/Delete “Renamed March”\? This cannot be undone/)).toBeVisible();
  expect(seen.some(item => item.url.endsWith('/commands/assistant.deletechat'))).toBe(false);
  await press(page, page.getByRole('button', { name: 'Confirm delete' }));
  await expect(page.getByRole('button', { name: 'Renamed March', exact: true })).toHaveCount(0);

  // new chat starts fresh and sends no chat id
  await press(page, page.getByRole('button', { name: 'New chat' }));
  await expect(page.getByText('Invoice INV-9 is open for $42.00.')).toHaveCount(0);
  await questionBox.focus();
  await page.keyboard.type('Fresh question');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Answer for: Fresh question')).toBeVisible();
  const turns = seen.filter(item => item.url.endsWith('/assistant/turn') && item.method === 'POST');
  expect((turns.at(-1)?.body as { chatId?: string }).chatId).toBeUndefined();

  // delete all lives in Flo settings, where keeping is switched off; keyboard only
  await press(page, page.getByRole('button', { name: 'Flo settings' }));
  await page.locator('summary').filter({ hasText: /^Memory/ }).first().focus();
  await page.keyboard.press('Enter');
  const deleteAll = page.getByRole('button', { name: 'Delete all chats' });
  await expect(deleteAll).toBeEnabled();
  await press(page, deleteAll);
  await expect(page.getByText('Delete all your saved Flo chats and messages in this workspace? This cannot be undone.')).toBeVisible();
  expect(seen.some(item => item.url.endsWith('/commands/assistant.forgetmemory'))).toBe(false);
  await press(page, page.getByRole('button', { name: 'Confirm delete all' }));
  await expect(page.getByText(/No saved chats here yet/)).toBeVisible();
  const keep = page.getByRole('checkbox', { name: 'Keep new Flo chats for 365 days' });
  await expect(keep).toBeChecked();
  await keep.focus();
  await page.keyboard.press('Space');
  await expect(keep).not.toBeChecked();
  await expect(page.getByRole('checkbox', { name: 'Remember conversations across sessions' })).not.toBeChecked();
  expect((seen.find(item => item.url.endsWith('/commands/assistant.setmemory'))?.body as { input?: unknown }).input).toEqual({ keepChats: false });
  expect(errors).toEqual([]);
});

const matrix = [
  { width: 1280, height: 900, theme: 'light', lang: 'en' },
  { width: 1280, height: 900, theme: 'dark', lang: 'en' },
  { width: 390, height: 844, theme: 'light', lang: 'en' },
  { width: 390, height: 844, theme: 'dark', lang: 'en' },
  { width: 1280, height: 900, theme: 'light', lang: 'he' },
  { width: 1280, height: 900, theme: 'dark', lang: 'he' },
  { width: 390, height: 844, theme: 'light', lang: 'he' },
  { width: 390, height: 844, theme: 'dark', lang: 'he' },
] as const;

for (const { width, height, theme, lang } of matrix) {
  test(`old chats picture ${width}px ${theme} ${lang === 'he' ? 'Hebrew RTL' : 'English'}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.addInitScript(() => localStorage.clear());
    const { errors } = await openFlo(page);
    await setLanguageAndTheme(page, lang, theme);
    const title = lang === 'he' ? 'השיחות שלכם' : 'Your chats';
    // On a phone the list opens from one button; on a computer it stands beside the chat.
    if (width < 768) await press(page, page.getByRole('button', { name: title }));
    await expect(page.getByRole('heading', { name: title })).toBeVisible();
    await press(page, page.getByRole('button', { name: 'March bills', exact: true }));
    await expect(page.getByText('Invoice INV-9 is open for $42.00.')).toBeVisible();
    await expect(page.locator('html')).toHaveClass(new RegExp(theme));
    if (lang === 'he') await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    const overflow = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 1);
    await page.screenshot({ path: `${screenshotDir}/flo-old-chats-${width}-${theme}-${lang}.png`, fullPage: true });
    expect(errors).toEqual([]);
  });
}

test('500 chats: time to open the list', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  chats = Array.from({ length: 500 }, (_, i) => ({
    id: `bulk-${i}`, title: `Chat ${i}`,
    createdAt: new Date(Date.UTC(2026, 11, 28, 9, 0, 0) - i * 60_000).toISOString(),
    updatedAt: new Date(Date.UTC(2026, 11, 28, 9, 0, 0) - i * 60_000).toISOString(),
  }));
  const started = Date.now();
  const { errors } = await openFlo(page);
  await expect(page.getByRole('button', { name: 'Chat 0', exact: true })).toBeVisible();
  const elapsedMs = Date.now() - started;
  console.log(`[flo-old-chats] list with 500 chats visible in ${elapsedMs} ms`);
  testInfo.annotations.push({ type: 'measurement', description: `500 chats list visible in ${elapsedMs} ms` });
  await expect(page.getByRole('button', { name: /^Chat \d+$/ })).toHaveCount(500);
  expect(elapsedMs).toBeLessThan(5000);
  expect(errors).toEqual([]);
});
