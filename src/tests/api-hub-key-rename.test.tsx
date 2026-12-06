/**
 * I-22 (edit in place): an API key's name changes in the key list by typing; only an owner sees it editable, and
 * the request is the server's rename (PATCH /api/v1/keys/:keyId).
 */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { ApiHubKeys } from '../components/platform/ApiHubKeys';
import { useApiHubModel } from '../components/platform/useApiHubModel';
import type { PublicKeyRow } from '../components/platform/ApiHubShared';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { getSupabase } from '../lib/db/client';

afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

const key: PublicKeyRow = {
  id: 'lf_id_component-workspace_0011', name: 'Reporting', scopes: ['read:transactions'], expiresAt: 'never',
  createdAt: '2026-11-01T00:00:00Z', totalRequests: 0, lastUsedAt: null,
};

function mountKeys(renameKey: (id: string, name: string) => Promise<void>) {
  const { result } = renderHook(() => useApiHubModel());
  render(<ApiHubKeys model={{ ...result.current, publicKeys: [key, { ...key, id: 'lf_id_component-workspace_0022', name: 'Payroll export' }], renameKey }} />);
}

test('I-22: an owner renames a key in place, with the other keys\' names suggested', async t => {
  setComponentWorkspace('owner');
  t.mock.method(globalThis, 'fetch', async () => new Response('[]', { status: 200 }));
  const calls: Array<[string, string]> = [];
  mountKeys(async (id, name) => { calls.push([id, name]); });
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`Edit Name of the API key ${key.id}`) }));
  const input = screen.getByLabelText(new RegExp(`Name of the API key ${key.id}`)) as HTMLInputElement;
  const offered = [...(input.list?.querySelectorAll('option') || [])].map(o => o.getAttribute('value'));
  assert.ok(offered.includes('Payroll export'));
  fireEvent.change(input, { target: { value: 'Reporting (read only)' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => assert.deepEqual(calls, [[key.id, 'Reporting (read only)']]));
});

test('I-22: a viewer sees the name as text, with nothing to edit', async t => {
  setComponentWorkspace('viewer');
  t.mock.method(globalThis, 'fetch', async () => new Response('[]', { status: 200 }));
  mountKeys(async () => { throw new Error('not reached'); });
  assert.ok(screen.getAllByText('Reporting').length >= 1);
  assert.equal(screen.queryByRole('button', { name: new RegExp(`Edit Name of the API key ${key.id}`) }), null);
});

test('I-22: renameKey sends the server\'s rename for that key', async t => {
  setComponentWorkspace('owner');
  const requests: Array<{ url: string; method?: string; body?: string }> = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('/api/v1/keys/')) {
      requests.push({ url, method: init?.method, body: String(init?.body) });
      return new Response(JSON.stringify({ status: 'success', key: { id: key.id, name: 'Reporting (read only)' } }), { status: 200 });
    }
    return new Response('[]', { status: 200 });
  });
  const { result } = renderHook(() => useApiHubModel());
  await act(async () => { await result.current.renameKey(key.id, ' Reporting (read only) '); });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, `/api/v1/keys/${key.id}`);
  assert.equal(requests[0].method, 'PATCH');
  assert.deepEqual(JSON.parse(requests[0].body || '{}'), { name: ' Reporting (read only) ' });
});

test('I-22: a refused rename throws, so the box stays open with the server\'s reason', async t => {
  setComponentWorkspace('owner');
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => String(input).startsWith('/api/v1/keys/')
    ? new Response(JSON.stringify({ status: 'error', message: 'Only an owner renames this workspace\'s API keys.' }), { status: 403 })
    : new Response('[]', { status: 200 }));
  const { result } = renderHook(() => useApiHubModel());
  await assert.rejects(async () => { await act(async () => { await result.current.renameKey(key.id, 'New'); }); }, /Only an owner/);
});

test('silent-catch: keys that could not be loaded say so with a retry, never "no active keys"', async t => {
  setComponentWorkspace('owner');
  t.mock.method(globalThis, 'fetch', async () => new Response('[]', { status: 200 }));
  const { result } = renderHook(() => useApiHubModel());
  let retried = 0;
  render(<ApiHubKeys model={{ ...result.current, publicKeys: [], keysError: 'Network down', loadWorkspaceKeys: async () => { retried += 1; } }} />);
  assert.match(screen.getByRole('alert').textContent || '', /could not be loaded: Network down/);
  assert.equal(screen.queryByText(/No active integration keys/), null);
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => assert.equal(retried, 1));
});

test('silent-catch: a failed read of the keys or the request log is kept as an error, not dropped', async t => {
  setComponentWorkspace('owner');
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/rest/v1/apiKeys')) return new Response(JSON.stringify({ message: 'keys table unavailable' }), { status: 503 });
    if (url.startsWith('/api/v1/logs')) return new Response(JSON.stringify({ status: 'error', message: 'Log store unavailable' }), { status: 503 });
    return new Response('[]', { status: 200 });
  });
  const { result } = renderHook(() => useApiHubModel());
  await act(async () => { await result.current.loadWorkspaceKeys(); await result.current.fetchLogs(); });
  assert.ok(result.current.keysError, 'the keys error is kept');
  assert.match(result.current.logsError || '', /Log store unavailable/);
});
