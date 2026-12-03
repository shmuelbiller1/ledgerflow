import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FloMemorySettings } from '../components/intelligence/FloMemorySettings';
import { setComponentWorkspace } from './helpers/componentFixtures';

afterEach(cleanup);
const base = '/api/v1/workspaces/component-workspace/sandboxes';

test('memory is off, loads only when opened, and the switch saves for this workspace', async () => {
  setComponentWorkspace('owner');
  const calls: Array<{ path: string; method: string; body?: unknown }> = [];
  let settings = { enabled: false, compressAfterDays: 1, budgetTokens: 16000 };
  globalThis.fetch = (async (input, init) => {
    const path = String(input), method = init?.method || 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ path, method, body });
    if (path.endsWith('/assistant.setmemory') && method === 'POST') { settings = body.input; return Response.json({ status: 'success', data: { settings } }); }
    if (path === `${base}/memory`) return Response.json({ settings, savedMessages: 0, extraTokensPerQuestion: { minTokens: 0, maxTokens: settings.budgetTokens / 2 }, retentionDays: 365 });
    return Response.json({ message: 'missing' }, { status: 404 });
  }) as typeof fetch;
  const { container } = render(<FloMemorySettings base={base} workspaceId="component-workspace" />);
  assert.equal(calls.length, 0, 'nothing is asked until the panel is opened');
  const details = container.querySelector('details')!;
  details.open = true;
  fireEvent(details, new window.Event('toggle'));
  const box = await screen.findByRole('checkbox', { name: 'Remember conversations across sessions' }) as HTMLInputElement;
  await waitFor(() => assert.equal(box.disabled, false));
  assert.equal(box.checked, false);
  assert.ok(screen.getByText(/8,000 extra tokens/));
  fireEvent.click(box);
  await waitFor(() => assert.ok(calls.some(c => c.method === 'POST')));
  assert.deepEqual(calls.find(c => c.method === 'POST')?.body, { workspaceId: 'component-workspace', input: { enabled: true, compressAfterDays: 1, budgetTokens: 16000 } });
  await waitFor(() => assert.equal((screen.getByRole('checkbox', { name: 'Remember conversations across sessions' }) as HTMLInputElement).checked, true));
});

test('a quick second change keeps the first one, even before the settings reload (Codex #1071)', async () => {
  setComponentWorkspace('owner');
  const puts: unknown[] = [];
  let gets = 0;
  globalThis.fetch = (async (input, init) => {
    const method = init?.method || 'GET';
    if (method === 'POST') { const body = JSON.parse(String(init?.body)).input; puts.push(body); return Response.json({ status: 'success', data: { settings: body } }); }
    // only the first load answers; the reloads after each save hang, as on a slow connection
    if (gets++ === 0) return Response.json({ settings: { enabled: true, compressAfterDays: 1, budgetTokens: 16000 }, savedMessages: 0, extraTokensPerQuestion: { minTokens: 0, maxTokens: 8000 }, retentionDays: 365 });
    return new Promise<Response>(() => {});
  }) as typeof fetch;
  const { container } = render(<FloMemorySettings base={base} workspaceId="component-workspace" />);
  const details = container.querySelector('details')!;
  details.open = true;
  fireEvent(details, new window.Event('toggle'));
  const days = await screen.findByLabelText(/Shorten messages older than/) as HTMLSelectElement;
  fireEvent.change(days, { target: { value: '7' } });
  await waitFor(() => assert.equal(puts.length, 1));
  const budget = screen.getByLabelText(/or when history passes/) as HTMLSelectElement;
  await waitFor(() => assert.equal(budget.disabled, false));
  fireEvent.change(budget, { target: { value: '8000' } });
  await waitFor(() => assert.equal(puts.length, 2));
  assert.deepEqual(puts[1], { enabled: true, compressAfterDays: 7, budgetTokens: 8000 });
});
