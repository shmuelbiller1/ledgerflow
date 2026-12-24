import './helpers/dom';
import { stubFetchWithBodies } from './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import NewWorkspaceDialog from '../components/layout/NewWorkspaceDialog';
import TemplateSelector from '../components/layout/TemplateSelector';
import { useSystemActions } from '../hooks/useSystemActions';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { CustomTemplate } from '../types';
import { setComponentWorkspace } from './helpers/componentFixtures';

const saved = {
  id: 'saved-1', uid: 'test-user', name: 'Bakery accounts', description: 'Ovens and flour', createdAt: '2026-01-01',
  accounts: [{ code: '5100', name: 'Flour', type: 'expense' }],
} as unknown as CustomTemplate;

beforeEach(() => {
  setComponentWorkspace('owner', 'JPY');
  useLedgerStore.setState({ customTemplates: [saved] });
});
afterEach(() => cleanup());

test('new books ask for a name and a currency, and start on the currency of the open books', async () => {
  const asked: string[][] = [];
  let closed = 0;
  render(<NewWorkspaceDialog onClose={() => { closed += 1; }} onCreate={async (name, currency) => { asked.push([name, currency]); return true; }} />);
  const create = screen.getByRole('button', { name: 'Create books' }) as HTMLButtonElement;
  const currency = screen.getByLabelText('Main currency') as HTMLSelectElement;
  assert.equal(create.disabled, true, 'books need a name');
  assert.equal(currency.value, 'JPY');
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: '  Harbour Bakery ' } });
  fireEvent.change(currency, { target: { value: 'KWD' } });
  fireEvent.click(create);
  await waitFor(() => assert.equal(closed, 1));
  assert.deepEqual(asked, [['Harbour Bakery', 'KWD']]);
});

test('when the books could not be created, the window stays open with what was typed', async () => {
  let closed = 0;
  render(<NewWorkspaceDialog onClose={() => { closed += 1; }} onCreate={async () => false} />);
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Harbour Bakery' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create books' }));
  await waitFor(() => assert.equal((screen.getByRole('button', { name: 'Create books' }) as HTMLButtonElement).disabled, false));
  assert.equal(closed, 0);
  assert.equal((screen.getByLabelText('Name') as HTMLInputElement).value, 'Harbour Bakery');
});

test('the chosen currency reaches the server', async () => {
  const calls = stubFetchWithBodies(200, { data: { workspace: { id: 'new-books' } } });
  const { result } = renderHook(() => useSystemActions());
  let done = false;
  await act(async () => { done = await result.current.createWorkspace('Harbour Bakery', 'KWD'); });
  assert.equal(done, true);
  const sent = calls.find(call => call.method === 'POST');
  assert.deepEqual(sent?.body, { input: { name: 'Harbour Bakery', businessType: 'generic', currency: 'KWD' } });
  assert.equal(useAuthStore.getState().currentWorkspaceId, 'new-books');
});

test('a saved template can be chosen, and its own accounts are sent', async () => {
  const picked: string[] = [];
  render(<TemplateSelector isOpen onClose={() => {}} onSelect={id => { picked.push(id); }} onOpenAI={() => {}} currentType="" customTemplates={[saved]} />);
  fireEvent.click(screen.getByRole('button', { name: /Bakery accounts Ovens and flour/ }));
  assert.ok(screen.getAllByText('Flour').length >= 1);
  await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Use “Bakery accounts”' })[0]); });
  assert.deepEqual(picked, ['saved-1']);

  const calls = stubFetchWithBodies(200, { created: 1, removed: 0 });
  const { result } = renderHook(() => useSystemActions());
  await act(async () => { await result.current.handleSelectTemplate('saved-1'); });
  const sent = calls.find(call => call.url.includes('/apply-template'));
  assert.deepEqual(sent?.body, { accounts: saved.accounts });
});

test('a template name that could not be saved stays in the box', async () => {
  render(<TemplateSelector isOpen onClose={() => {}} onSelect={() => {}} onOpenAI={() => {}} currentType="" onSaveCurrent={async () => false} />);
  const box = screen.getByLabelText('Save the accounts of these books as a template') as HTMLInputElement;
  fireEvent.change(box, { target: { value: 'My shop' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save as a template' })); });
  assert.equal(box.value, 'My shop');
});

test('templates that arrive after somebody else signed in are not shown to them', async () => {
  const before = globalThis.fetch;
  let leaves = false;
  useLedgerStore.setState({ customTemplates: [] });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes('workspace.savetemplate')) return new Response(JSON.stringify({ id: 'saved-2' }), { status: 200, headers: { 'content-type': 'application/json' } });
    // the list is read again: by the time it answers, another person may be signed in on this computer
    if (leaves) { useAuthStore.setState({ user: { ...useAuthStore.getState().user!, uid: 'somebody-else' } }); useLedgerStore.setState({ customTemplates: [] }); }
    return new Response(JSON.stringify([{ id: saved.id, data: saved }]), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  try {
    const { result } = renderHook(() => useSystemActions());
    await act(async () => { await result.current.handleSaveCurrentTemplate('Bakery accounts'); });
    assert.deepEqual(useLedgerStore.getState().customTemplates.map(x => x.id), ['saved-1'], 'their own list is there at once');
    leaves = true;
    await act(async () => { await result.current.handleSaveCurrentTemplate('Bakery accounts'); });
    assert.deepEqual(useLedgerStore.getState().customTemplates, []);
  } finally { globalThis.fetch = before; }
});
