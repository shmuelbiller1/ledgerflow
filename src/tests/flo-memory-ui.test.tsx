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
    if (path === `${base}/memory` && method === 'PUT') { settings = body; return Response.json({ settings }); }
    if (path === `${base}/memory`) return Response.json({ settings, savedMessages: 0, extraTokensPerQuestion: { minTokens: 0, maxTokens: settings.budgetTokens / 2 }, retentionDays: 365 });
    return Response.json({ message: 'missing' }, { status: 404 });
  }) as typeof fetch;
  const { container } = render(<FloMemorySettings base={base} />);
  assert.equal(calls.length, 0, 'nothing is asked until the panel is opened');
  const details = container.querySelector('details')!;
  details.open = true;
  fireEvent(details, new window.Event('toggle'));
  const box = await screen.findByRole('checkbox', { name: 'Remember conversations across sessions' }) as HTMLInputElement;
  await waitFor(() => assert.equal(box.disabled, false));
  assert.equal(box.checked, false);
  assert.ok(screen.getByText(/8,000 extra tokens/));
  fireEvent.click(box);
  await waitFor(() => assert.ok(calls.some(c => c.method === 'PUT')));
  assert.deepEqual(calls.find(c => c.method === 'PUT')?.body, { enabled: true, compressAfterDays: 1, budgetTokens: 16000 });
  await waitFor(() => assert.equal((screen.getByRole('checkbox', { name: 'Remember conversations across sessions' }) as HTMLInputElement).checked, true));
});
