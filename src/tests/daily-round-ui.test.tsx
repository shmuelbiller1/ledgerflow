/** Settings → Schedule: the daily round is off at the start, shows what Flo costs before turning it on, and runs by owner choice. */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import DailyRoundSetting from '../areas/assistant/ui/DailyRoundSetting';
import { FloDailyRoundOffer } from '../areas/assistant/ui/FloDailyRoundOffer';
import { useAuthStore } from '../stores/useAuthStore';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { DAILY_ROUND, scheduledWorkOn } from '../lib/scheduledWork';

const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const saved = () => useAuthStore.getState().workspaces[0];

test('the round starts off, says what a Flo round costs and what a connected-AI round costs, and the owner turns it on with time and days', async () => {
  setComponentWorkspace('owner');
  useAuthStore.setState(s => ({ workspaces: s.workspaces.map(w => ({ ...w, timezone: 'America/New_York' })) }));
  const sent: unknown[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('/commands/workspace.scheduledwork')) sent.push(JSON.parse(String(init?.body)));
    return answer({ ok: true, data: {} });
  }) as typeof fetch;

  render(<DailyRoundSetting />);
  const toggle = screen.getByTestId('daily-round-toggle') as HTMLInputElement;
  assert.equal(toggle.checked, false);
  assert.match(screen.getByTestId('daily-round-cost').textContent ?? '', /Flo.*15 AI credits/);
  assert.match(screen.getByTestId('daily-round-cost').textContent ?? '', /connected AI uses no AI credits/);
  assert.match(screen.getByText(/America\/New_York/).textContent ?? '', /Time zone of the books/);
  assert.match(screen.getByTestId('daily-round-approximate').textContent ?? '', /once a day.*around the hour you choose.*not at the exact time/i);

  await act(async () => { fireEvent.click(toggle); });
  await waitFor(() => assert.equal(toggle.checked, true));
  assert.deepEqual(sent, [{
    workspaceId: 'component-workspace',
    input: { work: DAILY_ROUND, on: true, time: '07:00', days: [1, 2, 3, 4, 5] },
  }]);
  assert.equal(scheduledWorkOn(saved(), DAILY_ROUND), true);
  assert.equal((saved().scheduledWorkflows as Record<string, Record<string, unknown>>)[DAILY_ROUND].timezone, 'America/New_York');
});

test('the screen runs the same round function now, and others cannot change the setting', async () => {
  setComponentWorkspace('owner');
  const paths: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    paths.push(String(input));
    return answer({ status: 'success', message: 'Checked 2 waiting bank lines.', completedAt: '2026-12-29T09:00:00.000Z' });
  }) as typeof fetch;
  render(<DailyRoundSetting />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Run now' })); });
  await waitFor(() => assert.ok(screen.getByText('Checked 2 waiting bank lines.')));
  assert.equal(paths.some(path => path.includes('/api/v1/workspaces/component-workspace/daily-round/run')), true);
  cleanup();

  setComponentWorkspace('accountant');
  render(<DailyRoundSetting />);
  assert.equal((screen.getByTestId('daily-round-toggle') as HTMLInputElement).disabled, true);
  assert.ok(screen.getByText('Only owners change this.'));
});

test('Flo chat shows the cost before it offers to run the round, then calls trigger flo', async () => {
  const calls: Array<{ url: string; body: unknown }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return answer({ status: 'success', message: 'Checked 2 waiting bank lines.', completedAt: '2026-12-29T09:00:00.000Z' });
  }) as typeof fetch;
  render(<FloDailyRoundOffer offer={{ costCredits: 15 }} workspaceId="component-workspace" />);
  assert.match(screen.getByTestId('flo-daily-round-cost').textContent ?? '', /Flo.*15 AI credits/);
  assert.equal(calls.length, 0, 'nothing runs before the person presses the button');
  await act(async () => { fireEvent.click(screen.getByTestId('flo-daily-round-run')); });
  await waitFor(() => assert.ok(screen.getByTestId('flo-daily-round-done')));
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/api\/v1\/workspaces\/component-workspace\/daily-round\/run$/);
  assert.deepEqual(calls[0].body, { trigger: 'flo' });
  assert.match(screen.getByTestId('flo-daily-round-done').textContent ?? '', /Checked 2 waiting bank lines/);
});
