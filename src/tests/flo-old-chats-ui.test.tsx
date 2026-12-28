import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Copilot from '../components/intelligence/Copilot';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { getSupabase } from '../lib/db/client';

const originalFetch = globalThis.fetch;
afterEach(async () => {
  cleanup();
  localStorage.clear();
  useAuthStore.setState({ user: null, currentWorkspaceId: null, workspaces: [] });
  globalThis.fetch = originalFetch;
  getSupabase().realtime.disconnect();
  await getSupabase().auth.stopAutoRefresh();
});

const now = '2026-12-28T09:00:00.000Z';
const earlier = '2026-12-27T09:00:00.000Z';

test('old chats in the Flo window: calm first-time line, list by day, search, open with date, continue only that chat, rename, delete with a question, delete all, keep switch', async () => {
  setComponentWorkspace('viewer');
  localStorage.clear();
  let chats = [
    { id: 'c1', title: 'March bills', createdAt: earlier, updatedAt: earlier },
    { id: 'c2', title: 'Cash flow', createdAt: now, updatedAt: now },
  ];
  const calls: Array<{ path: string; method: string; body?: unknown }> = [];
  let keepChats = true;
  globalThis.fetch = (async (input, init) => {
    const url = new URL(String(input), 'http://local');
    const path = url.pathname, method = init?.method || 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ path: `${path}${url.search}`, method, body });
    if (path.endsWith('/chats') && method === 'GET') {
      const q = (url.searchParams.get('q') || '').toLowerCase();
      return Response.json({ chats: chats.filter(c => c.title.toLowerCase().includes(q)), keepChats, retentionDays: 365 });
    }
    if (path.endsWith('/chats/c1') && method === 'GET') {
      return Response.json({ chat: chats.find(c => c.id === 'c1'), messages: [
        { seq: 1, role: 'user', content: 'What is in March?', createdAt: earlier },
        { seq: 2, role: 'assistant', content: 'INV-9 is open for $42.', createdAt: earlier },
      ] });
    }
    if (path.endsWith('/assistant/turn') && method === 'POST') {
      return Response.json({ status: 'success', answer: 'Follow-up answer', path: 'code', chatId: (body as { chatId?: string }).chatId || 'new-chat' });
    }
    if (path.endsWith('/commands/assistant.renamechat') && method === 'POST') {
      const input = (body as { input: { chatId: string; title: string } }).input;
      chats = chats.map(c => c.id === input.chatId ? { ...c, title: input.title } : c);
      return Response.json({ status: 'success', data: { chat: chats.find(c => c.id === input.chatId) } });
    }
    if (path.endsWith('/commands/assistant.deletechat') && method === 'POST') {
      const input = (body as { input: { chatId: string } }).input;
      chats = chats.filter(c => c.id !== input.chatId);
      return Response.json({ status: 'success', data: { deleted: true } });
    }
    if (path.endsWith('/commands/assistant.forgetmemory') && method === 'POST') {
      chats = [];
      return Response.json({ status: 'success', data: { deleted: 2 } });
    }
    if (path.endsWith('/commands/assistant.setmemory') && method === 'POST') {
      const input = (body as { input: { keepChats?: boolean } }).input;
      if (typeof input.keepChats === 'boolean') keepChats = input.keepChats;
      return Response.json({ status: 'success', data: { settings: { enabled: false, compressAfterDays: 1, budgetTokens: 16000 }, keepChats } });
    }
    if (path.endsWith('/memory') && method === 'GET') {
      return Response.json({ settings: { enabled: false, compressAfterDays: 1, budgetTokens: 16000 }, keepChats, savedMessages: 2, extraTokensPerQuestion: { minTokens: 0, maxTokens: 8000 }, retentionDays: 365 });
    }
    return Response.json({ message: 'missing' }, { status: 404 });
  }) as typeof fetch;

  render(<Copilot />);
  await screen.findByRole('heading', { name: 'Your chats' });
  assert.match((await screen.findByText(/Flo keeps your chats for 365 days, and only you can see them in these books/)).textContent || '', /only you can see/);
  assert.ok(screen.getByRole('button', { name: 'Turn keeping off' }));
  await waitFor(() => assert.ok(screen.getByRole('button', { name: 'March bills' })));
  const listItems = within(screen.getByRole('region', { name: 'Your chats' })).getAllByRole('listitem');
  assert.deepEqual(listItems.map(li => (within(li).getAllByRole('button')[0].textContent || '').trim()), ['Cash flow', 'March bills'], 'newest first');

  // search my chats
  fireEvent.change(screen.getByLabelText('Search my chats'), { target: { value: 'cash' } });
  await waitFor(() => assert.ok(calls.some(c => c.path.includes('/chats?q=cash'))));
  await waitFor(() => assert.equal(screen.queryByRole('button', { name: 'March bills' }), null));
  assert.ok(screen.getByRole('button', { name: 'Cash flow' }));
  fireEvent.change(screen.getByLabelText('Search my chats'), { target: { value: '' } });

  // open one: shows its answer with its date and no live action buttons
  fireEvent.click(await screen.findByRole('button', { name: 'March bills' }));
  await screen.findByText('INV-9 is open for $42.');
  assert.ok(document.querySelector('time[datetime="2026-12-27T09:00:00.000Z"]'), 'old answer shows its date');
  assert.equal(screen.queryByRole('button', { name: 'Accept all' }), null, 'no old draft button');
  assert.equal(screen.queryByRole('button', { name: 'Open this page' }), null);

  // continuing sends that chat id; a new chat sends none
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'And April?' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send question' }));
  await screen.findByText('Follow-up answer');
  const firstTurn = calls.filter(c => c.path.endsWith('/assistant/turn'))[0].body as { chatId?: string; question: string };
  assert.equal(firstTurn.chatId, 'c1');
  assert.equal(firstTurn.question, 'And April?');
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  await waitFor(() => assert.equal(screen.queryByText('INV-9 is open for $42.'), null));
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'Fresh question' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send question' }));
  await waitFor(() => assert.equal(calls.filter(c => c.path.endsWith('/assistant/turn')).length, 2));
  const secondTurn = calls.filter(c => c.path.endsWith('/assistant/turn'))[1].body as { chatId?: string };
  assert.equal(secondTurn.chatId, undefined, 'New chat starts a new chat');

  // rename, with Save in the inline form
  fireEvent.click(screen.getByRole('button', { name: 'Rename chat March bills' }));
  const nameInput = screen.getByLabelText('Chat name');
  fireEvent.change(nameInput, { target: { value: 'Renamed March' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
  await waitFor(() => assert.ok(calls.some(c => c.path.endsWith('/commands/assistant.renamechat'))));
  assert.deepEqual((calls.find(c => c.path.endsWith('/commands/assistant.renamechat'))?.body as { input: unknown }).input, { chatId: 'c1', title: 'Renamed March' });
  await screen.findByRole('button', { name: 'Renamed March' });

  // delete asks first, then sends
  fireEvent.click(screen.getByRole('button', { name: 'Delete chat Renamed March' }));
  assert.match(screen.getByText(/Delete “Renamed March”\? This cannot be undone/).textContent || '', /cannot be undone/);
  assert.equal(calls.some(c => c.path.endsWith('/commands/assistant.deletechat')), false, 'no delete before confirmation');
  fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }));
  await waitFor(() => assert.ok(calls.some(c => c.path.endsWith('/commands/assistant.deletechat'))));
  assert.deepEqual((calls.find(c => c.path.endsWith('/commands/assistant.deletechat'))?.body as { input: unknown }).input, { chatId: 'c1' });
  await waitFor(() => assert.equal(screen.queryByRole('button', { name: 'Renamed March' }), null));

  // delete all also asks first
  fireEvent.click(screen.getByRole('button', { name: 'Delete all chats' }));
  assert.ok(screen.getByText('Delete all your saved Flo chats? This cannot be undone.'));
  assert.equal(calls.some(c => c.path.endsWith('/commands/assistant.forgetmemory')), false);
  fireEvent.click(screen.getByRole('button', { name: 'Confirm delete all' }));
  await waitFor(() => assert.ok(calls.some(c => c.path.endsWith('/commands/assistant.forgetmemory'))));
  assert.ok(await screen.findByText(/No saved chats here yet/));

  // the settings panel has the separate keeping switch and turns it off without touching memory use
  fireEvent.click(screen.getByRole('button', { name: 'Flo settings' }));
  for (const details of Array.from(document.querySelectorAll('details'))) { details.open = true; fireEvent(details, new window.Event('toggle')); }
  const keepBox = await screen.findByRole('checkbox', { name: 'Keep new Flo chats for 365 days' }) as HTMLInputElement;
  await waitFor(() => assert.equal(keepBox.disabled, false));
  assert.equal(keepBox.checked, true);
  const memoryBox = screen.getByRole('checkbox', { name: 'Remember conversations across sessions' }) as HTMLInputElement;
  assert.equal(memoryBox.checked, false, 'keeping chats does not turn memory use on');
  fireEvent.click(keepBox);
  await waitFor(() => assert.ok(calls.some(c => c.path.endsWith('/commands/assistant.setmemory') && (c.body as { input?: { keepChats?: boolean } }).input?.keepChats === false)));
  await waitFor(() => assert.equal((screen.getByRole('checkbox', { name: 'Keep new Flo chats for 365 days' }) as HTMLInputElement).checked, false));
  assert.equal((screen.getByRole('checkbox', { name: 'Remember conversations across sessions' }) as HTMLInputElement).checked, false);
  const panel = screen.getByRole('region', { name: 'Flo settings' });
  assert.ok(within(panel).getByText(/Only you can see them, not the books owner or another member/));
});
