import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import RememberedChoices from '../components/platform/settings/RememberedChoices';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { getSupabase } from '../lib/db/client';

const originalFetch = globalThis.fetch;
const originalConfirm = window.confirm;
afterEach(async () => { cleanup(); globalThis.fetch = originalFetch; window.confirm = originalConfirm; getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });
const row = { command: 'bill.create', subject: 'vendorId:acme', field: 'accountId', cases: 6, choices: { 'account-1': 5 }, offered: null };

test('lists workspace choices and forgets only the selected key through the command', async () => {
  setComponentWorkspace('owner'); window.confirm = () => true;
  const calls: Array<{ path: string; method: string; body: unknown }> = [];
  let forgotten = false;
  globalThis.fetch = (async (input, init) => {
    const path = String(input), method = init?.method || 'GET';
    calls.push({ path, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (method === 'GET') return Response.json({ remembered: forgotten ? [] : [row] });
    forgotten = true; return Response.json({ status: 'success', data: { forgotten: 1 } });
  }) as typeof fetch;
  render(<RememberedChoices />);
  assert.equal(calls.length, 0);
  fireEvent.click(screen.getByRole('button', { name: 'Show remembered choices' }));
  await screen.findByText(/6 cases; not currently suggested/);
  assert.ok(screen.getByText(/account-1 \(5\)/));
  fireEvent.click(screen.getByRole('button', { name: 'Forget accountId for vendorId:acme (bill.create)' }));
  await screen.findByText('No remembered choices for these books.');
  assert.equal(calls[0].path, '/api/v1/workspaces/component-workspace/sandboxes/remembered');
  assert.match(calls[1].path, /\/commands\/assistant\.forgetremembered$/);
  assert.deepEqual(calls[1].body, { workspaceId: 'component-workspace', input: { command: 'bill.create', subject: 'vendorId:acme', field: 'accountId' } });
  assert.equal(calls.length, 3);
});

test('forget all requires confirmation; refusal preserves the list and reports the error', async () => {
  setComponentWorkspace('owner'); let writes = 0;
  globalThis.fetch = (async (_input, init) => {
    if ((init?.method || 'GET') === 'GET') return Response.json({ remembered: [row] });
    writes++; return Response.json({ status: 'error', message: 'Not permitted' }, { status: 403 });
  }) as typeof fetch;
  window.confirm = () => false;
  render(<RememberedChoices />);
  fireEvent.click(screen.getByRole('button', { name: 'Show remembered choices' }));
  await screen.findByText(/6 cases/);
  fireEvent.click(screen.getByRole('button', { name: 'Forget all' }));
  assert.equal(writes, 0);
  window.confirm = () => true;
  fireEvent.click(screen.getByRole('button', { name: 'Forget all' }));
  assert.match((await screen.findByRole('alert')).textContent || '', /Not permitted/);
  assert.ok(screen.getByText(/6 cases/));
  assert.equal(writes, 1);
});

test('viewers can read but cannot forget; a malformed or failed list is not presented as empty', async () => {
  setComponentWorkspace('viewer'); let reads = 0;
  globalThis.fetch = (async () => { reads++; return Response.json(reads === 1 ? {} : { remembered: [row] }); }) as typeof fetch;
  render(<RememberedChoices />);
  fireEvent.click(screen.getByRole('button', { name: 'Show remembered choices' }));
  assert.match((await screen.findByRole('alert')).textContent || '', /incomplete/);
  assert.equal(screen.queryByText('No remembered choices for these books.'), null);
  fireEvent.click(screen.getByRole('button', { name: 'Retry loading choices' }));
  await screen.findByText(/6 cases/);
  assert.equal(screen.queryByRole('button', { name: 'Forget all' }), null);
});

test('switching workspaces discards old choices even if the old read completes later', async () => {
  const workspace = setComponentWorkspace('owner');
  let finish: ((response: Response) => void) | undefined;
  globalThis.fetch = (async () => new Promise<Response>(resolve => { finish = resolve; })) as typeof fetch;
  render(<RememberedChoices />);
  fireEvent.click(screen.getByRole('button', { name: 'Show remembered choices' }));
  await waitFor(() => assert.ok(finish));
  act(() => useAuthStore.setState({ currentWorkspaceId: 'other', workspaces: [{ ...workspace, id: 'other' }] }));
  await act(async () => { finish!(Response.json({ remembered: [row] })); });
  assert.equal(screen.queryByText(/vendorId:acme/), null);
  assert.ok(screen.getByRole('button', { name: 'Show remembered choices' }));
});

test('forget all sends an empty input once, waits for the server, and refreshes', async () => {
  setComponentWorkspace('owner'); window.confirm = () => true;
  let finish: ((response: Response) => void) | undefined;
  const writes: unknown[] = [];
  let reads = 0;
  globalThis.fetch = (async (_input, init) => {
    if ((init?.method || 'GET') === 'GET') return Response.json({ remembered: ++reads === 1 ? [row] : [] });
    writes.push(JSON.parse(String(init?.body)));
    return new Promise<Response>(resolve => { finish = resolve; });
  }) as typeof fetch;
  render(<RememberedChoices />);
  fireEvent.click(screen.getByRole('button', { name: 'Show remembered choices' }));
  await screen.findByText(/6 cases/);
  const button = screen.getByRole('button', { name: 'Forget all' });
  fireEvent.click(button); fireEvent.click(button);
  await waitFor(() => assert.ok(finish));
  assert.deepEqual(writes, [{ workspaceId: 'component-workspace', input: {} }]);
  assert.ok(screen.getByText(/6 cases/));
  await act(async () => { finish!(Response.json({ status: 'success', data: { forgotten: 1 } })); });
  await screen.findByText('No remembered choices for these books.');
  assert.equal(reads, 2);
});

test('a committed forget with a failed refresh is not reported as a failed write', async () => {
  setComponentWorkspace('owner'); window.confirm = () => true;
  let reads = 0;
  globalThis.fetch = (async (_input, init) => {
    if ((init?.method || 'GET') === 'GET') return ++reads === 1 ? Response.json({ remembered: [row] }) : Response.json({ message: 'Offline' }, { status: 503 });
    return Response.json({ status: 'success', data: { forgotten: 1 } });
  }) as typeof fetch;
  render(<RememberedChoices />);
  fireEvent.click(screen.getByRole('button', { name: 'Show remembered choices' }));
  await screen.findByText(/6 cases/);
  fireEvent.click(screen.getByRole('button', { name: 'Forget all' }));
  await screen.findByText('The choice was forgotten, but the list could not be refreshed.');
  assert.equal(screen.queryByText(/6 cases/), null);
  assert.ok(screen.getByRole('button', { name: 'Retry loading choices' }));
});
