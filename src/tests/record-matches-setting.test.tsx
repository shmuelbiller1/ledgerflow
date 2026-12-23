/** Settings → Schedule, recording certain payments alone: off until an owner sets an amount, and changeable or off at any time. */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import RecordMatchesSetting from '../components/platform/RecordMatchesSetting';
import type { RecordMatchesSwitch } from '../lib/scheduledWork';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';

const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });
const patch = (over: object) => useAuthStore.setState(s => ({ workspaces: s.workspaces.map(w => ({ ...w, ...over })) }));
const saved = () => useAuthStore.getState().workspaces[0].scheduledWorkflows?.recordMatches;
const button = (name: string) => screen.queryByRole('button', { name }) as HTMLButtonElement | null;
const amount = () => screen.getByLabelText(/^Always ask me above/) as HTMLInputElement;
function server(status = 200) {
  const sent: Array<{ input: unknown }> = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify(status === 200 ? { ok: true, data: {} } : { message: 'Forbidden' }), { status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return sent;
}

for (const [currency, typed, units] of [['USD', '250.50', 25050], ['JPY', '250', 250], ['KWD', '250.125', 250125]] as const) test(`${currency}: an owner sets the amount, changes it and turns it off`, async () => {
  setComponentWorkspace('owner'); patch({ currency });
  const sent = server();
  render(<RecordMatchesSetting />);
  assert.ok(screen.getByText('Off. Every payment waits for you.'));
  assert.equal(amount().value, '', 'no amount is suggested');
  assert.equal(button('Turn on')!.disabled, true, 'not without an amount');
  assert.equal(button('Turn off'), null);
  await act(async () => { fireEvent.change(amount(), { target: { value: typed } }); });
  await act(async () => { fireEvent.click(button('Turn on')!); });
  await waitFor(() => assert.equal(saved()?.enabled, true));
  assert.deepEqual(sent[0].input, { work: 'recordMatches', on: true, askAboveCents: units });
  assert.deepEqual([saved()!.askAboveCents, saved()!.currency], [units, currency]);
  assert.match(screen.getByTestId('record-matches-state').textContent!, /^On\. It asks you about anything above/);
  assert.equal(button('Save amount')!.disabled, true, 'nothing to save yet');
  await act(async () => { fireEvent.change(amount(), { target: { value: '7' } }); });
  assert.equal(button('Save amount')!.disabled, false);
  await act(async () => { fireEvent.click(button('Turn off')!); });
  await waitFor(() => assert.equal(saved()?.enabled, false));
  assert.deepEqual(sent[1].input, { work: 'recordMatches', on: false });
});

test('a refusal changes nothing; others see it and cannot change it', async () => {
  setComponentWorkspace('owner'); patch({ currency: 'USD' });
  server(403);
  render(<RecordMatchesSetting />);
  await act(async () => { fireEvent.change(amount(), { target: { value: '10' } }); });
  await act(async () => { fireEvent.click(button('Turn on')!); });
  await waitFor(() => assert.equal(button('Turn on')!.disabled, false));
  assert.equal(saved(), undefined);
  cleanup();
  for (const role of ['accountant', 'bookkeeper', 'viewer'] as const) {
    setComponentWorkspace(role); patch({ currency: 'USD', scheduledWorkflows: { recordMatches: on() } });
    render(<RecordMatchesSetting />);
    assert.match(screen.getByTestId('record-matches-state').textContent!, /On\./, role);
    assert.equal(screen.queryAllByRole('button').length + screen.queryAllByRole('textbox').length, 0, role);
    assert.ok(screen.getByText('Only owners change this.'));
    cleanup();
  }
});

const ownerOf = () => useAuthStore.getState().workspaces[0].uid;
const on = (over: Partial<RecordMatchesSwitch> = {}): RecordMatchesSwitch => ({ enabled: true, byUid: ownerOf(), at: '2026-12-20T10:00:00.000Z', askAboveCents: 5000, currency: 'USD', ...over });

test('it says so when the switch is on but does nothing', () => {
  for (const [over, text] of [[{ currency: 'EUR' }, /amount was set in another currency/], [{ byUid: 'left' }, /no longer an owner/]] as const) {
    setComponentWorkspace('owner'); patch({ currency: 'USD', scheduledWorkflows: { recordMatches: on(over) } });
    render(<RecordMatchesSetting />);
    assert.match(screen.getByTestId('record-matches-state').textContent!, text);
    assert.ok(button('Turn on'));
    assert.ok(button('Turn off'));
    cleanup();
  }
});
