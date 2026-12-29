import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import FloatingAssistant from '../components/intelligence/FloatingAssistant';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useUIStore } from '../stores/useUIStore';
import { getSupabase } from '../lib/db/client';

const originalWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');
const originalHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight');
function viewport(width: number, height: number) {
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: height, configurable: true });
}

afterEach(async () => {
  cleanup();
  if (originalWidth) Object.defineProperty(window, 'innerWidth', originalWidth);
  if (originalHeight) Object.defineProperty(window, 'innerHeight', originalHeight);
  useUIStore.setState({ language: 'en', activeTab: 'dashboard' });
  getSupabase().realtime.disconnect();
  await getSupabase().auth.dispose();
});

test('Flo opens as a side panel on a computer and fills the screen on a phone', () => {
  setComponentWorkspace('owner');
  globalThis.fetch = (async () => Response.json({ sandboxes: [] })) as typeof fetch;

  viewport(1280, 850);
  render(<FloatingAssistant />);
  fireEvent.click(screen.getByRole('button', { name: 'Ask Flo' }));
  const desktop = screen.getByRole('dialog', { name: 'Flo · your AI assistant' });
  assert.equal(desktop.style.width, '440px');
  assert.equal(desktop.style.height, '834px');
  assert.equal(desktop.style.left, '824px');
  assert.equal(desktop.style.top, '8px');
  cleanup();

  viewport(390, 850);
  render(<FloatingAssistant />);
  fireEvent.click(screen.getByRole('button', { name: 'Ask Flo' }));
  const phone = screen.getByRole('dialog', { name: 'Flo · your AI assistant' });
  assert.equal(phone.style.width, '390px');
  assert.equal(phone.style.height, '850px');
  assert.equal(phone.style.left, '0px');
  assert.equal(phone.style.top, '0px');
});

test('the empty chat shows the large question box and examples that fit the page and language', async () => {
  setComponentWorkspace('owner');
  globalThis.fetch = (async () => Response.json({ sandboxes: [] })) as typeof fetch;
  useUIStore.setState({ activeTab: 'dashboard', language: 'en' });
  render(<FloatingAssistant />);
  fireEvent.click(screen.getByRole('button', { name: 'Ask Flo' }));
  assert.ok(screen.getByRole('heading', { name: 'Ask anything about your books' }));
  assert.equal(screen.getByPlaceholderText('Ask anything about your books').tagName, 'TEXTAREA');
  for (const example of ['What were my sales this month?', 'What were my total expenses this month?', 'What is my cash balance?', 'Who owes me money?']) {
    assert.ok(screen.getByRole('button', { name: example }), `dashboard example: ${example}`);
  }

  useUIStore.setState({ activeTab: 'sales' });
  await waitFor(() => assert.ok(screen.getByRole('button', { name: 'Which invoices are overdue?' })));
  assert.ok(screen.getByRole('button', { name: 'How many invoices are overdue?' }));
  assert.equal(screen.queryByRole('button', { name: 'What is my inventory worth?' }), null);

  useUIStore.setState({ language: 'he' });
  await waitFor(() => assert.ok(screen.getByRole('heading', { name: 'שאלו כל דבר על הספרים שלכם' })));
  assert.ok(screen.getByRole('button', { name: 'אילו חשבוניות באיחור?' }));

  useUIStore.setState({ language: 'es' });
  await waitFor(() => assert.ok(screen.getByRole('heading', { name: 'Pregunta lo que quieras sobre tus libros' })));
  assert.ok(screen.getByRole('button', { name: '¿Qué facturas están vencidas?' }));
});

test('the panel keeps its options, small print and file notice hidden until asked', async () => {
  setComponentWorkspace('owner');
  globalThis.fetch = (async () => Response.json({ sandboxes: [] })) as typeof fetch;
  useUIStore.setState({ activeTab: 'dashboard', language: 'en' });
  render(<FloatingAssistant />);
  fireEvent.click(screen.getByRole('button', { name: 'Ask Flo' }));
  const panel = screen.getByRole('dialog', { name: 'Flo · your AI assistant' });
  await waitFor(() => assert.equal(within(panel).queryByText('Loading assistant…'), null));

  // One calm line for the explanation; the three notes sit behind "How Flo works".
  const how = within(panel).getByText('How Flo works');
  assert.equal(how.closest('details')?.open, false);
  assert.equal(within(panel).queryByRole('button', { name: 'Flo settings' }), null);
  assert.equal(within(panel).queryByRole('button', { name: 'Start assistant' }), null);

  // The question box is one box: the field, paper clip, voice icon, and Send.
  const field = within(panel).getByLabelText('Your question');
  const box = field.parentElement!;
  assert.ok(within(box).getByRole('button', { name: 'Attach a receipt or bill' }));
  assert.ok(within(box).getByRole('button', { name: 'Send question' }));

  // The page-sharing line starts off and sits outside the box.
  const share = within(panel).getByLabelText('Share page text with the assistant') as HTMLInputElement;
  assert.equal(share.checked, false);
  assert.equal(box.contains(share), false);

  // The file sentence appears when the paper clip is pressed, before a file is chosen.
  assert.equal(within(panel).queryByLabelText('Choose a file'), null);
  const attach = within(panel).getByRole('button', { name: 'Attach a receipt or bill' });
  assert.equal(attach.getAttribute('aria-expanded'), 'false');
  fireEvent.click(attach);
  assert.equal(attach.getAttribute('aria-expanded'), 'true');
  assert.match(within(panel).getByTestId('attach-notice').textContent || '', /The file is sent to the AI provider/);
  assert.ok(within(panel).getByLabelText('Choose a file'));

  // The four panel actions live behind one "…" menu.
  fireEvent.click(within(panel).getByRole('button', { name: 'More assistant options' }));
  assert.ok(within(panel).getByRole('button', { name: 'Flo settings' }));
  assert.ok(within(panel).getByRole('link', { name: 'Assistant drafts' }));
  assert.ok(within(panel).getByRole('button', { name: 'Start assistant' }));
  assert.ok(within(panel).getByRole('button', { name: 'Refresh drafts' }));
});



test('panel head holds Chats, New chat and more options together, and old chats open behind Chats with twenty chats', async () => {
  setComponentWorkspace('owner');
  const chats = Array.from({ length: 20 }, (_, i) => ({
    id: `c-${i}`, title: `Chat ${i + 1}`,
    createdAt: `2026-12-${String(28 - Math.floor(i / 2)).padStart(2, '0')}T09:00:00.000Z`,
    updatedAt: `2026-12-${String(28 - Math.floor(i / 2)).padStart(2, '0')}T09:00:00.000Z`,
  }));
  globalThis.fetch = (async (input) => {
    if (String(input).endsWith('/chats')) return Response.json({ chats, keepChats: true, retentionDays: 365 });
    return Response.json({ sandboxes: [] });
  }) as typeof fetch;
  useUIStore.setState({ activeTab: 'dashboard', language: 'en' });
  render(<FloatingAssistant />);
  fireEvent.click(screen.getByRole('button', { name: 'Ask Flo' }));
  const panel = screen.getByRole('dialog', { name: 'Flo · your AI assistant' });
  const head = within(panel).getByTestId('flo-panel-head');
  const chatsButton = within(head).getByRole('button', { name: 'Your chats' });
  assert.ok(within(chatsButton).getByText('Chats'), 'the head button says Chats');
  assert.ok(within(head).getByRole('button', { name: 'New chat' }));
  assert.ok(within(head).getByRole('button', { name: 'More assistant options' }));
  assert.ok(within(head).getByRole('button', { name: /Move assistant/ }));

  const chatsPanel = document.getElementById(chatsButton.getAttribute('aria-controls') || '')!;
  assert.ok(chatsPanel.className.includes('hidden'), 'old chats start behind the Chats button');
  const question = within(panel).getByLabelText('Your question');
  assert.equal(chatsPanel.contains(question), false, 'the question box stays outside the chats list');

  fireEvent.click(chatsButton);
  assert.equal(chatsButton.getAttribute('aria-expanded'), 'true');
  assert.ok(chatsPanel.className.includes('flex'));
  await waitFor(() => assert.equal(within(chatsPanel).getAllByRole('listitem').length, 20));
  assert.ok(within(panel).getByLabelText('Your question'), 'the question box stays when chats are open');
  assert.equal(within(head).getAllByRole('button', { name: 'New chat' }).length, 1, 'one New chat in the head');

  fireEvent.click(within(head).getByRole('button', { name: 'New chat' }));
  assert.equal(chatsButton.getAttribute('aria-expanded'), 'false');
  assert.ok(chatsPanel.className.includes('hidden'), 'New chat closes the chats list');
});
