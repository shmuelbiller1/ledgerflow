import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Copilot from '../components/intelligence/Copilot';
import FloatingAssistant from '../components/intelligence/FloatingAssistant';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { getSupabase } from '../lib/db/client';

const drafts = [1, 2].map(n => ({ id: `draft-${n}`, createdAt: '2026-11-23T00:00:00Z', expiresAt: '2026-11-24T00:00:00Z', pendingSteps: 0 }));
const originalFetch = globalThis.fetch;
afterEach(async () => { cleanup(); useAuthStore.setState({ user: null, currentWorkspaceId: null, workspaces: [] }); globalThis.fetch = originalFetch; getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

test('FLO-13: floating and full page share draft, question and an in-flight turn across unmounts', async () => {
  setComponentWorkspace('owner');
  let finish!: (result: Response) => void;
  const calls: string[] = [];
  globalThis.fetch = (async (input, init) => {
    const path = String(input);
    if (path.endsWith('/sandboxes')) return Response.json({ sandboxes: drafts });
    if (path.endsWith('/assistant/turn')) { calls.push(path); return new Promise<Response>(resolve => { finish = resolve; }); }
    if (init?.method === 'GET' || !init?.method) return Response.json({ message: 'none' }, { status: 404 });
    return Response.json({});
  }) as typeof fetch;
  const full = render(<Copilot />);
  const select = await screen.findByLabelText('Draft workspace');
  fireEvent.change(select, { target: { value: 'draft-2' } });
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'Check the draft' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send question' }));
  await waitFor(() => assert.equal(calls.length, 1));
  assert.match(calls[0], /draft-2\/assistant\/turn$/);
  full.unmount();
  render(<FloatingAssistant />);
  fireEvent.click(screen.getByRole('button', { name: 'Ask Flo' }));
  const panel = screen.getByRole('dialog', { name: 'Flo · your AI assistant' });
  await within(panel).findByLabelText('Draft workspace');
  assert.equal((within(panel).getByLabelText('Draft workspace') as HTMLSelectElement).value, 'draft-2');
  assert.ok((within(panel).getByLabelText('Your question') as HTMLTextAreaElement).disabled);
  assert.ok(within(panel).getByText('Check the draft', { selector: 'p' }));
  await act(async () => finish(Response.json({ status: 'success', answer: 'Here is the answer.', path: 'code' })));
  await within(panel).findByText('Here is the answer.');
  assert.equal(calls.length, 1);
  const newFull = render(<Copilot />);
  const fullChat = newFull.container;
  await within(fullChat).findByText('Here is the answer.');
  assert.equal((within(fullChat).getByLabelText('Draft workspace') as HTMLSelectElement).value, 'draft-2');
  fireEvent.change(within(panel).getByLabelText('Your question'), { target: { value: 'Unsaved next question' } });
  assert.equal((within(fullChat).getByLabelText('Your question') as HTMLTextAreaElement).value, 'Unsaved next question');
  fireEvent.change(within(fullChat).getByLabelText('Draft workspace'), { target: { value: 'draft-1' } });
  assert.equal((within(panel).getByLabelText('Draft workspace') as HTMLSelectElement).value, 'draft-1');
  assert.equal(within(panel).queryByText('Here is the answer.'), null);
});

test('FLO-13: switching books discards old chat and ignores a delayed turn, including after returning', async () => {
  const workspace = setComponentWorkspace('owner');
  let finish!: (result: Response) => void;
  globalThis.fetch = (async (input) => {
    const path = String(input);
    if (path.endsWith('/sandboxes')) return Response.json({ sandboxes: drafts });
    if (path.endsWith('/assistant/turn')) return new Promise<Response>(resolve => { finish = resolve; });
    return Response.json({}, { status: 404 });
  }) as typeof fetch;
  render(<Copilot />);
  await screen.findByLabelText('Draft workspace');
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'Sensitive old question' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send question' }));
  await waitFor(() => assert.ok(finish));
  act(() => useAuthStore.setState({ currentWorkspaceId: 'other', workspaces: [workspace, { ...workspace, id: 'other' }] }));
  await screen.findByLabelText('Draft workspace');
  await act(async () => finish(Response.json({ status: 'success', answer: 'Old private answer' })));
  assert.equal(screen.queryByText('Sensitive old question'), null);
  assert.equal(screen.queryByText('Old private answer'), null);
  act(() => useAuthStore.setState({ currentWorkspaceId: workspace.id }));
  await screen.findByLabelText('Draft workspace');
  assert.equal(screen.queryByText('Old private answer'), null);
  assert.equal((screen.getByLabelText('Your question') as HTMLTextAreaElement).value, '');
});

test('FLO-13: changing to viewer clears writer chat even when workspace is unchanged', async () => {
  const ws = setComponentWorkspace('bookkeeper');
  globalThis.fetch = (async (input) => String(input).endsWith('/sandboxes') ? Response.json({ sandboxes: drafts }) : Response.json({}, { status: 404 })) as typeof fetch;
  render(<Copilot />);
  await screen.findByLabelText('Draft workspace');
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'Private draft question' } });
  act(() => useAuthStore.setState({ workspaces: [{ ...ws, roles: { 'test-user': 'viewer' } }] }));
  await waitFor(() => assert.equal(screen.queryByLabelText('Draft workspace'), null));
  assert.equal((screen.getByLabelText('Your question') as HTMLTextAreaElement).value, '');
});

test('FLO-13: accepting a step locks both views and refreshes both after the response', async () => {
  setComponentWorkspace('owner');
  let finish!: (result: Response) => void;
  let accepted = false;
  let writes = 0;
  const review = (state: 'pending' | 'accepted') => ({ id: 'draft-1', revision: state === 'pending' ? 'r1' : 'r2', steps: [{ id: 'step-1', command: 'customer.create', state, preview: { title: 'Create customer', lines: ['Name: Acme'] }, failureReason: null }] });
  globalThis.fetch = (async (input, init) => {
    const path = String(input);
    if (path.endsWith('/sandboxes')) return Response.json({ sandboxes: [drafts[0]] });
    if (path.endsWith('/draft-1/accept')) { writes++; return new Promise<Response>(resolve => { finish = resolve; }); }
    if (path.endsWith('/draft-1') && (!init?.method || init.method === 'GET')) return Response.json(review(accepted ? 'accepted' : 'pending'));
    return Response.json({}, { status: 404 });
  }) as typeof fetch;
  const full = render(<Copilot />);
  render(<FloatingAssistant />);
  fireEvent.click(screen.getByRole('button', { name: 'Ask Flo' }));
  const panel = screen.getByRole('dialog', { name: 'Flo · your AI assistant' });
  const fullAccept = await within(full.container).findByRole('button', { name: /^Accept$/ });
  const floatAccept = await within(panel).findByRole('button', { name: /^Accept$/ });
  fireEvent.click(fullAccept);
  await waitFor(() => assert.equal(writes, 1));
  assert.equal((floatAccept as HTMLButtonElement).disabled, true);
  fireEvent.click(floatAccept);
  assert.equal(writes, 1);
  accepted = true;
  await act(async () => finish(Response.json(review('accepted'))));
  await waitFor(() => {
    assert.equal(within(panel).queryByRole('button', { name: /^Accept$/ }), null);
    assert.equal(within(full.container).queryByRole('button', { name: /^Accept$/ }), null);
  });
});

test('FLO-13: switching workspaces while opening a draft never starts a turn in the old workspace', async () => {
  const workspace = setComponentWorkspace('owner');
  let finish!: (result: Response) => void;
  const turns: string[] = [];
  globalThis.fetch = (async (input, init) => {
    const path = String(input);
    if (path.endsWith('/sandboxes') && init?.method === 'POST') return new Promise<Response>(resolve => { finish = resolve; });
    if (path.endsWith('/sandboxes')) return Response.json({ sandboxes: [] });
    if (path.endsWith('/assistant/turn')) { turns.push(path); return Response.json({ status: 'success', answer: 'ok' }); }
    return Response.json({}, { status: 404 });
  }) as typeof fetch;
  render(<Copilot />);
  await screen.findByRole('button', { name: 'Start assistant' });
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'Draft something' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send question' }));
  await waitFor(() => assert.ok(finish));
  act(() => useAuthStore.setState({ currentWorkspaceId: 'other', workspaces: [workspace, { ...workspace, id: 'other' }] }));
  await act(async () => finish(Response.json({ sandbox: drafts[0] })));
  assert.deepEqual(turns, []);
  assert.equal(screen.queryByText('Draft something'), null);
});

test('FLO-13: an old draft-list response cannot change the active draft during a turn', async () => {
  setComponentWorkspace('owner');
  let listReads = 0;
  let finishList!: (result: Response) => void;
  let finishTurn!: (result: Response) => void;
  globalThis.fetch = (async (input) => {
    const path = String(input);
    if (path.endsWith('/sandboxes')) {
      listReads++;
      if (listReads === 2) return new Promise<Response>(resolve => { finishList = resolve; });
      return Response.json({ sandboxes: drafts });
    }
    if (path.endsWith('/assistant/turn')) return new Promise<Response>(resolve => { finishTurn = resolve; });
    return Response.json({}, { status: 404 });
  }) as typeof fetch;
  render(<Copilot />);
  const select = await screen.findByLabelText('Draft workspace');
  fireEvent.change(select, { target: { value: 'draft-2' } });
  fireEvent.click(screen.getByRole('button', { name: 'Refresh drafts' }));
  await waitFor(() => assert.ok(finishList));
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'Still working' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send question' }));
  await waitFor(() => assert.ok(finishTurn));
  await act(async () => finishList(Response.json({ sandboxes: [] })));
  assert.equal((screen.getByLabelText('Draft workspace') as HTMLSelectElement).value, 'draft-2');
  assert.ok(screen.getByText('Still working', { selector: 'p' }));
  await act(async () => finishTurn(Response.json({ status: 'success', answer: 'Completed' })));
  await screen.findByText('Completed');
  assert.equal((screen.getByLabelText('Draft workspace') as HTMLSelectElement).value, 'draft-2');
});

test('FLO-13: a token refresh for the same person preserves an in-flight conversation', async () => {
  setComponentWorkspace('owner');
  let finish!: (result: Response) => void;
  globalThis.fetch = (async (input) => {
    const path = String(input);
    if (path.endsWith('/sandboxes')) return Response.json({ sandboxes: drafts });
    if (path.endsWith('/assistant/turn')) return new Promise<Response>(resolve => { finish = resolve; });
    return Response.json({}, { status: 404 });
  }) as typeof fetch;
  render(<Copilot />);
  await screen.findByLabelText('Draft workspace');
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'Keep this question' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send question' }));
  await waitFor(() => assert.ok(finish));
  const user = useAuthStore.getState().user!;
  // Auth forwards TOKEN_REFRESHED to setUser, with the same uid and books.
  act(() => useAuthStore.getState().setUser({ ...user }));
  assert.ok(screen.getByText('Keep this question', { selector: 'p' }));
  assert.ok((screen.getByLabelText('Your question') as HTMLTextAreaElement).disabled);
  await act(async () => finish(Response.json({ status: 'success', answer: 'Still here' })));
  await screen.findByText('Still here');
});

test('FLO-13: sign-out removes chat and drops an answer even if the same person signs in again', async () => {
  const workspace = setComponentWorkspace('owner');
  const user = useAuthStore.getState().user!;
  let finish!: (result: Response) => void;
  globalThis.fetch = (async (input) => {
    const path = String(input);
    if (path.endsWith('/sandboxes')) return Response.json({ sandboxes: drafts });
    if (path.endsWith('/assistant/turn')) return new Promise<Response>(resolve => { finish = resolve; });
    return Response.json({}, { status: 404 });
  }) as typeof fetch;
  render(<Copilot />);
  await screen.findByLabelText('Draft workspace');
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'Old session question' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send question' }));
  await waitFor(() => assert.ok(finish));
  act(() => useAuthStore.setState({ user: null }));
  act(() => useAuthStore.setState({ user, currentWorkspaceId: workspace.id, workspaces: [workspace] }));
  await screen.findByLabelText('Draft workspace');
  await act(async () => finish(Response.json({ status: 'success', answer: 'Old session answer' })));
  assert.equal(screen.queryByText('Old session question'), null);
  assert.equal(screen.queryByText('Old session answer'), null);
});
