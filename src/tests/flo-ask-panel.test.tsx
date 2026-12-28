import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
