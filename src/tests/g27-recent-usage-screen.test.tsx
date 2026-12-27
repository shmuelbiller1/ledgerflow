import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import RecentAssistantTurns from '../components/platform/settings/RecentAssistantTurns';
import UsagePanel from '../components/platform/settings/UsagePanel';
import { useAuthStore } from '../stores/useAuthStore';
import { useUIStore } from '../stores/useUIStore';
import { loadAreaText } from '../locales/load';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { getSupabase } from '../lib/db/client';

const originalFetch = globalThis.fetch;
afterEach(async () => { cleanup(); globalThis.fetch = originalFetch; useUIStore.setState({ language: 'en' }); useAuthStore.setState({ user: null, currentWorkspaceId: null, workspaces: [] }); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });
const turns = [
  { at: '2026-12-06T12:00:00Z', path: 'rule', model: null, steps: 0, costCents: 0, providerCostCents: null, chargedCredits: 0, ok: false },
  { at: '2026-12-06T11:00:00Z', path: 'model', model: 'model-b', steps: 1, costCents: null, providerCostCents: 0.5, chargedCredits: null, ok: true },
  { at: '2026-12-06T10:00:00Z', path: 'cache', model: 'model-a', steps: 2, costCents: 0.004, providerCostCents: 0.1, chargedCredits: 1.2, ok: true },
  { at: '2026-12-06T09:00:00Z', path: 'model', model: 'model-a', steps: 1, costCents: null, providerCostCents: 21, chargedCredits: 0, ok: false },
];
const newTurns = [
  { at: '2026-12-06T12:00:00Z', path: 'rule', model: null, steps: 0, chargedCredits: 0, ok: false },
  { at: '2026-12-06T11:00:00Z', path: 'model', model: 'model-b', steps: 1, chargedCredits: null, ok: true },
  { at: '2026-12-06T10:00:00Z', path: 'cache', model: 'model-a', steps: 2, chargedCredits: 1.2, ok: true },
  { at: '2026-12-06T09:00:00Z', path: 'model', model: 'model-a', steps: 1, chargedCredits: 0, ok: false },
];

test('G-27: owners see only charged credits for old answers with cost fields; a missing figure reads Not reported', async () => {
  setComponentWorkspace('owner');
  const paths: string[] = [];
  globalThis.fetch = (async input => { paths.push(String(input)); return Response.json({ turns }); }) as typeof fetch;
  render(<RecentAssistantTurns />);
  assert.equal(paths.length, 0, 'does not load before the person asks');
  fireEvent.click(screen.getByRole('button', { name: 'Show recent turns' }));
  await screen.findAllByText('Not reported');
  assert.deepEqual(paths, ['/api/v1/workspaces/component-workspace/usage/assistant-turns?limit=20']);
  const rows = within(screen.getByRole('table', { name: 'Recent assistant turns' })).getAllByRole('row');
  assert.equal(rows[0].textContent?.includes('Provider cost'), false);
  assert.equal(rows[0].textContent?.includes('Cost (US cents)'), false);
  assert.match(rows[1].textContent || '', /Code.*0.*0.*Failed/);
  assert.match(rows[2].textContent || '', /Model.*model-b.*1.*Not reported.*Completed/);
  assert.match(rows[3].textContent || '', /Cache.*model-a.*2.*1\.2.*Completed/);
  assert.match(rows[4].textContent || '', /Model.*model-a.*1.*0.*Failed/);
  assert.equal((document.body.textContent || '').includes('20%'), false);
});

test('G-27: a new answer without cost fields never empties the list', async () => {
  setComponentWorkspace('owner');
  globalThis.fetch = (async () => Response.json({ turns: newTurns })) as typeof fetch;
  render(<RecentAssistantTurns />);
  fireEvent.click(screen.getByRole('button', { name: 'Show recent turns' }));
  await screen.findAllByText('Not reported');
  const rows = within(screen.getByRole('table', { name: 'Recent assistant turns' })).getAllByRole('row');
  assert.match(rows[3].textContent || '', /Cache.*model-a.*2.*1\.2.*Completed/);
  assert.equal(screen.queryByRole('alert'), null);
});

test('G-27: only owner and accountant are offered the read, including after a role downgrade', async () => {
  const workspace = setComponentWorkspace('accountant');
  let calls = 0;
  globalThis.fetch = (async () => { calls++; return Response.json({ turns }); }) as typeof fetch;
  render(<RecentAssistantTurns />);
  fireEvent.click(screen.getByRole('button', { name: 'Show recent turns' }));
  await screen.findByText('model-b');
  act(() => useAuthStore.setState({ workspaces: [{ ...workspace, roles: { 'test-user': 'bookkeeper' } }] }));
  assert.equal(screen.queryByText('model-b'), null);
  assert.equal(screen.queryByRole('button', { name: /recent turns/i }), null);
  act(() => useAuthStore.setState({ workspaces: [{ ...workspace, roles: { 'test-user': 'viewer' } }] }));
  assert.equal(calls, 1);
  assert.equal(screen.queryByRole('heading', { name: 'Recent assistant turns' }), null);
});

test('G-27: failures and malformed replies are visible and retryable rather than shown as empty', async () => {
  setComponentWorkspace('owner');
  let count = 0;
  globalThis.fetch = (async () => { count++; return count === 1 ? Response.json({ message: 'Forbidden' }, { status: 403 }) : count === 2 ? Response.json({ turns: [{ ...turns[0], chargedCredits: '0' }] }) : Response.json({ turns: [] }); }) as typeof fetch;
  render(<RecentAssistantTurns />);
  fireEvent.click(screen.getByRole('button', { name: 'Show recent turns' }));
  await screen.findByRole('alert');
  assert.equal(screen.queryByText('No finished assistant turns yet.'), null);
  fireEvent.click(screen.getByRole('button', { name: 'Retry recent turns' }));
  await waitFor(() => assert.match(screen.getByRole('alert').textContent || '', /incomplete/));
  fireEvent.click(screen.getByRole('button', { name: 'Retry recent turns' }));
  await screen.findByText('No finished assistant turns yet.');
});

test('G-27: an old workspace response cannot populate the new workspace even after returning', async () => {
  const workspace = setComponentWorkspace('owner');
  let finish!: (response: Response) => void;
  globalThis.fetch = (async () => new Promise<Response>(resolve => { finish = resolve; })) as typeof fetch;
  render(<RecentAssistantTurns />);
  fireEvent.click(screen.getByRole('button', { name: 'Show recent turns' }));
  await waitFor(() => assert.ok(finish));
  act(() => useAuthStore.setState({ currentWorkspaceId: 'other', workspaces: [workspace, { ...workspace, id: 'other' }] }));
  act(() => useAuthStore.setState({ currentWorkspaceId: workspace.id }));
  await act(async () => finish(Response.json({ turns })));
  assert.equal(screen.queryByText('model-b'), null);
  assert.ok(screen.getByRole('button', { name: 'Show recent turns' }));
});

test('G-27: recent turns are reachable on the billing usage screen', async () => {
  setComponentWorkspace('owner');
  globalThis.fetch = (async () => Response.json({ usage: { plan: 'free', unlimited: true, seats: { used: 1, limit: 1 }, storageMb: { used: 0, limit: 500 } } })) as typeof fetch;
  render(<UsagePanel />);
  assert.ok(await screen.findByRole('button', { name: 'Show recent turns' }));
});


test('G-27: the recent turns screen is translated to Hebrew', async () => {
  await loadAreaText('he', 'flo-quality');
  useUIStore.setState({ language: 'he' });
  setComponentWorkspace('owner');
  globalThis.fetch = (async () => Response.json({ turns })) as typeof fetch;
  render(<RecentAssistantTurns />);
  const show = await screen.findByRole('button', { name: 'הצגת תורות אחרונים' });
  assert.ok(screen.getByRole('heading', { name: 'תורות עוזר אחרונים' }));
  fireEvent.click(show);
  await screen.findAllByText('לא דווח');
  const table = within(screen.getByRole('table', { name: 'תורות עוזר אחרונים' }));
  assert.ok(table.getAllByText('הושלם').length > 0);
  assert.ok(table.getAllByText('נכשל').length > 0);
});

test('G-27: a response started before sign-out cannot return after the same person signs in', async () => {
  const workspace = setComponentWorkspace('owner');
  const user = useAuthStore.getState().user!;
  let finish!: (response: Response) => void;
  globalThis.fetch = (async () => new Promise<Response>(resolve => { finish = resolve; })) as typeof fetch;
  render(<RecentAssistantTurns />);
  fireEvent.click(screen.getByRole('button', { name: 'Show recent turns' }));
  await waitFor(() => assert.ok(finish));
  act(() => useAuthStore.getState().setUser(null));
  act(() => { useAuthStore.getState().setUser(user); useAuthStore.setState({ currentWorkspaceId: workspace.id, workspaces: [workspace] }); });
  await act(async () => finish(Response.json({ turns })));
  assert.equal(screen.queryByText('model-b'), null);
  assert.ok(screen.getByRole('button', { name: 'Show recent turns' }));
});
