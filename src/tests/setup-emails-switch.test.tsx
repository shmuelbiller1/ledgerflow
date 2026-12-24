import './helpers/dom';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import SetupEmailsSwitch from '../components/support/SetupEmailsSwitch';

const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

/** The person's books, created by them or by somebody else. */
function open(createdByThem = true) {
  setComponentWorkspace('owner');
  const { user, workspaces } = useAuthStore.getState();
  act(() => useAuthStore.setState({ workspaces: workspaces.map(w => ({ ...w, uid: createdByThem ? user!.uid : 'somebody-else' })), userProfile: null }));
}

function answer(ok: boolean) {
  const sent: Array<Record<string, unknown>> = [];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body || '{}')) as { input?: Record<string, unknown> } & Record<string, unknown>;
    sent.push((body.input ?? body) as Record<string, unknown>);
    return new Response(JSON.stringify(ok ? { ok: true, result: { changed: [] } } : { error: 'no' }), { status: ok ? 200 : 500, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return sent;
}

test('#1223 the emails are off until the owner turns them on, and the language is theirs to choose', async () => {
  open();
  const sent = answer(true);
  render(<SetupEmailsSwitch />);
  const box = screen.getByRole('checkbox') as HTMLInputElement;
  assert.equal(box.checked, false);
  assert.equal(screen.queryByRole('combobox'), null);

  fireEvent.click(box);
  await waitFor(() => assert.equal((screen.getByRole('checkbox') as HTMLInputElement).checked, true));
  fireEvent.change(screen.getByRole('combobox', { name: 'Language of the emails' }), { target: { value: 'he' } });
  await waitFor(() => assert.equal((screen.getByRole('combobox') as HTMLSelectElement).value, 'he'));
  fireEvent.click(screen.getByRole('checkbox'));
  await waitFor(() => assert.ok(screen.getByText(/Turned off/)));

  const choices = JSON.stringify(sent);
  for (const part of ['"on":true,"language":"en"', '"on":true,"language":"he"', '"on":false,"language":"he"']) assert.ok(choices.includes(part), `${part} in ${choices}`);
});

test('#1223 a save that fails changes nothing on the screen', async () => {
  open();
  answer(false);
  render(<SetupEmailsSwitch />);
  fireEvent.click(screen.getByRole('checkbox'));
  await waitFor(() => assert.ok(screen.getByRole('alert')));
  assert.equal((screen.getByRole('checkbox') as HTMLInputElement).checked, false);
});

test('#1223 a member who did not create the books is told who gets the emails', () => {
  open(false);
  render(<SetupEmailsSwitch />);
  assert.equal(screen.queryByRole('checkbox'), null);
  assert.ok(screen.getByText(/created these books/));
});
