import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import EmailSettings from '../components/platform/settings/EmailSettings';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { getSupabase } from '../lib/db/client';
import { getLocalDateISO } from '../lib/utils';
import type { Workspace } from '../types';

afterEach(async () => { cleanup(); await getSupabase().auth.dispose(); });

function setup() {
  const a = { ...setComponentWorkspace('owner', 'USD'), invoiceApproval: { enabled: true, thresholdCents: 100000 }, members: ['test-user', 'helper'], roles: { 'test-user': 'owner', helper: 'bookkeeper' } } as Workspace;
  const b = { ...a, id: 'workspace-b', name: 'Other books', invoiceApproval: { enabled: true, thresholdCents: 700000 } };
  useAuthStore.setState({ currentWorkspaceId: a.id, workspaces: [a, b] });
  return { a, b };
}
function switchTo(id: string) { act(() => useAuthStore.setState({ currentWorkspaceId: id })); }

test('H-15 drafts reset when books change, including away and back', () => {
  const { a, b } = setup();
  globalThis.fetch = (async () => Response.json({ people: [] })) as typeof fetch;
  render(<EmailSettings />);
  const amount = () => screen.getByLabelText(/The amount, in/) as HTMLInputElement;
  assert.equal(amount().value, '1000');
  fireEvent.change(amount(), { target: { value: '1234' } });
  switchTo(b.id);
  assert.equal(amount().value, '7000');
  switchTo(a.id);
  assert.equal(amount().value, '1000');
});

test('H-15 ignores a late settings save after switching away and back; sends only once', async () => {
  const { a, b } = setup();
  let finish: ((r: Response) => void) | undefined;
  let calls = 0;
  globalThis.fetch = (async (u: RequestInfo | URL) => String(u).includes('/commands/workspace.settings')
    ? (calls++, await new Promise<Response>(resolve => { finish = resolve; }))
    : Response.json({ people: [] })) as typeof fetch;
  render(<EmailSettings />);
  const amount = () => screen.getByLabelText(/The amount, in/) as HTMLInputElement;
  fireEvent.change(amount(), { target: { value: '2000' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save approval rule' }));
  await waitFor(() => assert.equal(calls, 1));
  switchTo(b.id); switchTo(a.id);
  assert.equal(amount().value, '1000');
  await act(async () => finish!(Response.json({ status: 'success', data: {} })));
  assert.equal(useAuthStore.getState().getCurrentWorkspace()?.invoiceApproval?.thresholdCents, 100000);
  assert.equal(amount().value, '1000');
  assert.equal(calls, 1);
});

test('H-15 late delegation reply cannot update another session', async () => {
  const { a, b } = setup();
  let finish: ((r: Response) => void) | undefined;
  let calls = 0;
  globalThis.fetch = (async (u: RequestInfo | URL) => String(u).includes('/approval-delegate')
    ? (calls++, await new Promise<Response>(resolve => { finish = resolve; }))
    : Response.json({ people: [{ uid: 'helper', role: 'bookkeeper', email: 'helper@example.test' }] })) as typeof fetch;
  render(<EmailSettings />);
  await screen.findByRole('option', { name: 'helper@example.test' });
  fireEvent.change(screen.getByRole('combobox', { name: 'Who' }), { target: { value: 'helper' } });
  fireEvent.change(screen.getByLabelText('Until (that day included)'), { target: { value: getLocalDateISO() } });
  fireEvent.click(screen.getByRole('button', { name: 'Hand over' }));
  await waitFor(() => assert.equal(calls, 1));
  switchTo(b.id); switchTo(a.id);
  await act(async () => finish!(Response.json({ approvalDelegates: [{ from: 'test-user', to: 'helper', until: getLocalDateISO() }] })));
  assert.equal(useAuthStore.getState().getCurrentWorkspace()?.approvalDelegates, undefined);
  assert.equal(screen.queryByRole('button', { name: 'Take it back' }), null);
});

test('H-15 updates the latest workspace list after a successful same-session save', async () => {
  const { a, b } = setup();
  let finish: ((r: Response) => void) | undefined;
  globalThis.fetch = (async (u: RequestInfo | URL) => String(u).includes('/commands/workspace.settings')
    ? await new Promise<Response>(resolve => { finish = resolve; }) : Response.json({ people: [] })) as typeof fetch;
  render(<EmailSettings />);
  fireEvent.change(screen.getByLabelText(/The amount, in/), { target: { value: '2000' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save approval rule' }));
  await waitFor(() => assert.ok(finish));
  act(() => useAuthStore.setState(s => ({ workspaces: s.workspaces.map(w => w.id === b.id ? { ...w, name: 'Updated elsewhere' } : w) })));
  await act(async () => finish!(Response.json({ status: 'success', data: {} })));
  assert.equal(useAuthStore.getState().workspaces.find(w => w.id === b.id)?.name, 'Updated elsewhere');
  assert.equal(useAuthStore.getState().workspaces.find(w => w.id === a.id)?.invoiceApproval?.thresholdCents, 200000);
});
