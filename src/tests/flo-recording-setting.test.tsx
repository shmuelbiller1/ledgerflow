/** #1470 E18: the owner's Flo recording switch on Settings → Developer saves and stays after reload. */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import DeveloperSettings from '../components/platform/settings/DeveloperSettings';
import type { RecordMatchesSwitchWithDaily } from '../lib/scheduledWork';
import { setComponentWorkspace } from './helpers/componentFixtures';

const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

test('an owner saves Flo recording and it stays after reload', async () => {
  setComponentWorkspace('owner', 'USD');
  let saved: RecordMatchesSwitchWithDaily | null = null;
  let patchBody: Record<string, unknown> | null = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method || 'GET';
    if (url.includes('/workspaces/component-workspace/flo-recording')) {
      if (method === 'GET') return json({ status: 'success', recordAlone: saved });
      if (method === 'PATCH') {
        patchBody = JSON.parse(String(init?.body));
        const at = '2026-12-24T10:00:00.000Z';
        saved = patchBody && patchBody.enabled === true
          ? { enabled: true, askAboveCents: Number(patchBody.askAboveCents), currency: 'USD', byUid: 'test-user', at }
          : { ...(saved ?? { byUid: 'test-user', at, askAboveCents: 0, currency: 'USD' }), enabled: false };
        return json({ status: 'success', recordAlone: saved });
      }
    }
    if (url.includes('/workspaces/component-workspace/connected-apps') && method === 'GET') return json({ grants: [] });
    return json({ status: 'error', message: `No answer for ${method} ${url}` }, 404);
  }) as typeof fetch;

  render(<DeveloperSettings />);
  await waitFor(() => assert.match(screen.getByTestId('flo-recording-state').textContent!, /^Off\./));
  const amount = () => screen.getByLabelText(/^Always ask me above/) as HTMLInputElement;
  const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
  assert.equal(amount().value, '', 'no amount is suggested');
  assert.equal(button('Turn on').disabled, true, 'not without an amount');

  await act(async () => { fireEvent.change(amount(), { target: { value: '75' } }); });
  await act(async () => { fireEvent.click(button('Turn on')); });
  await waitFor(() => assert.deepEqual(patchBody, { enabled: true, askAboveCents: 7500 }));
  await waitFor(() => assert.match(screen.getByTestId('flo-recording-state').textContent!, /^On\. Flo records allowed work alone up to/));
  assert.ok(button('Turn off'));

  // Reload: a fresh screen reads the saved switch from the server and shows it still on.
  cleanup();
  render(<DeveloperSettings />);
  await waitFor(() => assert.match(screen.getByTestId('flo-recording-state').textContent!, /^On\./));
  assert.ok(button('Turn off'));
  assert.notEqual(amount().value, '', 'the saved amount comes back');
});
