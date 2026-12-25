/** The card in Settings that makes a connection key, and finding it by the words people type. */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ConnectionKeyCard from '../components/platform/settings/ConnectionKeyCard';
import { menuRows } from '../locales/both/menu';
import { foldForSearch, pageIndex } from '../config/pageIndex';

afterEach(cleanup);

test('make a key: only reading is ticked, the key is shown once, the list is read again', async () => {
  let sent: { name?: string; operations?: string[]; expiresInDays?: number } = {};
  let listed = 0;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    sent = JSON.parse(String(init?.body)).connectionKey;
    return new Response(JSON.stringify({ status: 'success', key: 'lfk_grant_x.secret', grant: { clientName: 'My app' } }), { status: 201, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  render(<ConnectionKeyCard workspaceId="w1" onMade={async () => { listed += 1; }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Make a connection key' }));
  assert.ok(!screen.queryByText(/Record the work it prepared/), 'recording by itself is not offered');
  assert.equal((screen.getByLabelText(/Read everything in these books/) as HTMLInputElement).checked, false);
  fireEvent.change(screen.getByLabelText('Which app is it for?'), { target: { value: ' My app ' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Make the key' })); });
  await waitFor(() => assert.ok(screen.getByText('lfk_grant_x.secret')));
  assert.deepEqual(sent, { name: 'My app', operations: ['capabilities.read', 'reports.read', 'status.read'], expiresInDays: 30 });
  assert.equal(listed, 1);
  fireEvent.click(screen.getByRole('button', { name: 'I copied it' }));
  assert.equal(screen.queryByText('lfk_grant_x.secret'), null);
  fireEvent.click(screen.getByRole('button', { name: 'Make a connection key' }));
  fireEvent.click(screen.getByLabelText(/Read everything in these books/));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  fireEvent.click(screen.getByRole('button', { name: 'Make a connection key' }));
  assert.equal((screen.getByLabelText(/Read everything in these books/) as HTMLInputElement).checked, false, 'the next key starts with reading totals only');
});

test('an answer lost on the way does not ask for a second key, and a revoked key is not offered any more', async () => {
  let listed = 0;
  const onMade = async () => { listed += 1; };
  globalThis.fetch = (async () => new Response('{"status":"success","key":"lfk_gr', { status: 201, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
  const { rerender } = render(<ConnectionKeyCard workspaceId="w1" onMade={onMade} />);
  const makeOne = async () => { await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Make the key' })); }); };
  fireEvent.click(screen.getByRole('button', { name: 'Make a connection key' }));
  fireEvent.change(screen.getByLabelText('Which app is it for?'), { target: { value: 'My app' } });
  await makeOne();
  await waitFor(() => assert.match(screen.getByRole('alert').textContent ?? '', /look for it below, revoke it/));
  assert.equal(listed, 1, 'the list below shows the key that was made');
  globalThis.fetch = (async () => new Response(JSON.stringify({ status: 'success', key: 'lfk_grant_y.secret', grant: { id: 'grant_y', clientName: 'My app' } }), { status: 201, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
  await makeOne();
  await waitFor(() => assert.ok(screen.getByText('lfk_grant_y.secret')));
  rerender(<ConnectionKeyCard workspaceId="w1" onMade={onMade} revokedId="grant_x" />);
  assert.ok(screen.getByText('lfk_grant_y.secret'), 'another connection was revoked');
  rerender(<ConnectionKeyCard workspaceId="w1" onMade={onMade} revokedId="grant_y" />);
  assert.equal(screen.queryByText('lfk_grant_y.secret'), null);
  assert.ok(screen.getByRole('button', { name: 'Make a connection key' }));
});

test('a refusal is shown and nothing is made', async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ status: 'error', code: 'RECENT_SIGN_IN_REQUIRED', message: 'For your security, sign out and sign in again, then try this once more.' }), { status: 403, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
  render(<ConnectionKeyCard workspaceId="w1" onMade={async () => assert.fail('nothing was made')} />);
  fireEvent.click(screen.getByRole('button', { name: 'Make a connection key' }));
  fireEvent.change(screen.getByLabelText('Which app is it for?'), { target: { value: 'My app' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Make the key' })); });
  await waitFor(() => assert.match(screen.getByRole('alert').textContent ?? '', /sign in again/));
});

test('the search finds the setting by the words people type', () => {
  const developer = pageIndex('en').find(entry => entry.page.sub === 'developer')!;
  for (const words of ['connected apps', 'revoke', 'connection key', 'bearer token', 'mcp', 'claude', 'chatgpt', 'gemini', 'freebuff', 'stop access']) {
    assert.ok(foldForSearch(words).split(' ').every(word => developer.keywords.includes(word)), words);
  }
  assert.ok(pageIndex('he').find(entry => entry.page.sub === 'developer')!.keywords.includes(foldForSearch(menuRows['registry.developer.searchWords'].he)));
});
