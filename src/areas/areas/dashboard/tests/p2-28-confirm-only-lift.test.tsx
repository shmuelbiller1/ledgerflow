/** P2-28: a confirm question only comes before something destroyed. Putting a legal hold on destroys nothing; lifting it does. */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import RetentionSettingsPanel from '../components/platform/settings/RetentionSettingsPanel';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { getSupabase } from '../lib/db/client';

afterEach(async () => { cleanup(); await getSupabase().auth.dispose(); });

function setRetention(legalHold: boolean) {
  setComponentWorkspace('owner');
  const store = useAuthStore.getState();
  const workspace = store.getCurrentWorkspace()!;
  const next = { ...workspace, retention: { deletionGraceDays: 30, emailLogDays: 90, errorLogDays: 30, legalHold } };
  useAuthStore.setState({ workspaces: [next] });
}

test('putting a legal hold on saves without a confirm question', async () => {
  setRetention(false);
  let asked = 0;
  const confirm = window.confirm;
  window.confirm = () => { asked++; return false; };
  const calls: Array<{ method?: string; body?: Record<string, unknown> }> = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    calls.push({ method: init?.method, body });
    return new Response(JSON.stringify({ retention: body }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  try {
    render(<RetentionSettingsPanel />);
    fireEvent.click(screen.getByLabelText('Legal hold'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save retention' })); });
    await waitFor(() => assert.equal(calls.length, 1));
    assert.equal(calls[0].method, 'PUT');
    assert.equal(calls[0].body?.legalHold, true);
    assert.equal(asked, 0, 'no confirm when nothing is destroyed');
  } finally {
    window.confirm = confirm;
    globalThis.fetch = realFetch;
  }
});

test('lifting a legal hold asks first; cancelling the question saves nothing', async () => {
  setRetention(true);
  let asked = 0;
  const confirm = window.confirm;
  window.confirm = () => { asked++; return false; };
  let calls = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => { calls++; return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }); }) as typeof fetch;
  try {
    render(<RetentionSettingsPanel />);
    fireEvent.click(screen.getByLabelText('Legal hold'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save retention' })); });
    assert.equal(asked, 1);
    assert.match(String(confirm), /function|\(/);
    assert.equal(calls, 0, 'a declined confirm does not save');
  } finally {
    window.confirm = confirm;
    globalThis.fetch = realFetch;
  }
});
