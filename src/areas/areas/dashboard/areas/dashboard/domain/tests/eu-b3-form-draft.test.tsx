/**
 * EU-B3: typed work is kept. A form with unsaved changes is kept per person, form and workspace; opening it again
 * offers "Continue your unsaved invoice?" — Continue puts the typed values back, Discard clears it; a save clears
 * it; another workspace's draft is never offered; a draft older than two weeks is dropped.
 * MA16: another person signed into this browser is never offered the first one's draft.
 */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DRAFT_MAX_AGE_MS, draftKey } from '../lib/formDrafts';
import { useFormDraft } from '../hooks/useFormDraft';
import { useAuthStore } from '../stores/useAuthStore';

beforeEach(() => {
  localStorage.clear();
  useAuthStore.setState({ user: null });
});
afterEach(() => cleanup());

function Form({ ws, open, onSaved }: { ws: string; open: boolean; onSaved?: () => void }) {
  const [text, setText] = useState('');
  const draft = useFormDraft({ form: 'invoice', workspaceId: ws, open, dirty: text !== '', value: { text }, restore: (k: { text: string }) => setText(k.text),
    valid: (v: unknown): v is { text: string } => typeof (v as { text?: unknown } | null)?.text === 'string' });
  if (!open) return null;
  return (
    <div>
      {draft.banner}
      <input aria-label="Memo" value={text} onChange={e => setText(e.target.value)} />
      <button type="button" onClick={() => { draft.clear(); onSaved?.(); }}>Save</button>
    </div>
  );
}

test('EU-B3: closing without saving keeps it; reopening offers it; Continue restores the typed value', async () => {
  const view = render(<Form ws="w1" open />);
  fireEvent.change(screen.getByLabelText('Memo'), { target: { value: 'Half paid, rest on delivery' } });
  view.rerender(<Form ws="w1" open={false} />);
  assert.ok(localStorage.getItem(draftKey('invoice', 'w1')), 'kept in this browser');
  cleanup();
  render(<Form ws="w1" open />);
  assert.ok(screen.getByText(/Continue your unsaved invoice\?/));
  assert.equal((screen.getByLabelText('Memo') as HTMLInputElement).value, '', 'not filled in until asked');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue' })); });
  assert.equal((screen.getByLabelText('Memo') as HTMLInputElement).value, 'Half paid, rest on delivery');
  assert.equal(screen.queryByText(/Continue your unsaved/), null);
});

test('EU-B3: Discard and Save clear it; another workspace sees nothing', async () => {
  localStorage.setItem(draftKey('invoice', 'w1'), JSON.stringify({ savedAt: Date.now(), value: { text: 'kept' } }));
  render(<Form ws="w2" open />);
  assert.equal(screen.queryByText(/Continue your unsaved/), null, "w1's draft is not offered in w2");
  cleanup();
  render(<Form ws="w1" open />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Discard' })); });
  assert.equal(localStorage.getItem(draftKey('invoice', 'w1')), null, 'Discard clears it');
  cleanup();
  render(<Form ws="w1" open />);
  fireEvent.change(screen.getByLabelText('Memo'), { target: { value: 'typed' } });
  assert.ok(localStorage.getItem(draftKey('invoice', 'w1')));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
  assert.equal(localStorage.getItem(draftKey('invoice', 'w1')), null, 'a save clears it');
});

test('EU-B3: a draft older than two weeks is not offered', () => {
  localStorage.setItem(draftKey('invoice', 'w1'), JSON.stringify({ savedAt: Date.now() - DRAFT_MAX_AGE_MS - 1, value: { text: 'old' } }));
  render(<Form ws="w1" open />);
  assert.equal(screen.queryByText(/Continue your unsaved/), null);
  assert.equal(localStorage.getItem(draftKey('invoice', 'w1')), null, 'and it is removed');
});

test('EU-B3: a kept value of the wrong shape is removed, never offered', () => {
  localStorage.setItem(draftKey('invoice', 'w1'), JSON.stringify({ savedAt: Date.now(), value: null }));
  render(<Form ws="w1" open />);
  assert.equal(screen.queryByText(/Continue your unsaved/), null);
  assert.equal(localStorage.getItem(draftKey('invoice', 'w1')), null);
});

test('MA16: drafts are per person — another account on this browser is never offered them', async () => {
  const signInAs = async (uid: string | null) => act(async () => { useAuthStore.setState({ user: uid ? ({ uid } as never) : null }); });
  await signInAs('user-a');
  const view = render(<Form ws="w1" open />);
  fireEvent.change(screen.getByLabelText('Memo'), { target: { value: 'Awaiting the supplier' } });
  view.rerender(<Form ws="w1" open={false} />);
  assert.ok(localStorage.getItem(draftKey('invoice', 'w1', undefined, 'user-a')), "kept under A's key");
  assert.equal(localStorage.getItem(draftKey('invoice', 'w1')), null, 'not under the browser-wide key');
  cleanup();

  // B signs in on the same browser: A's typed work is never offered
  await signInAs('user-b');
  render(<Form ws="w1" open />);
  assert.equal(screen.queryByText(/Continue your unsaved/), null, "B is not offered A's draft");
  cleanup();

  // A comes back: their own draft is still there
  await signInAs('user-a');
  render(<Form ws="w1" open />);
  assert.ok(screen.getByText(/Continue your unsaved invoice\?/));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue' })); });
  assert.equal((screen.getByLabelText('Memo') as HTMLInputElement).value, 'Awaiting the supplier');
  await signInAs(null);
});
