import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import AccountArchive from '../components/platform/settings/AccountArchive';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';

afterEach(cleanup);

/** Starts a download whose answer is held until `release` is called; returns how many files were saved. */
async function heldDownload(changePerson: boolean): Promise<number> {
  setComponentWorkspace('owner');
  let answer: ((r: Response) => void) | null = null;
  globalThis.fetch = (() => new Promise<Response>(resolve => { answer = resolve; })) as typeof fetch;
  let saved = 0;
  const original = URL.createObjectURL;
  URL.createObjectURL = (() => { saved++; return 'blob:x'; }) as typeof URL.createObjectURL;
  try {
    render(<AccountArchive />);
    const button = screen.getByRole('button', { name: /Download full archive/ });
    fireEvent.click(button);
    // the request is really on its way (the token is read first) before anything changes (CodeRabbit #1072)
    await waitFor(() => assert.ok(answer, 'the archive request was sent'));
    if (changePerson) act(() => useAuthStore.setState({ user: { ...(useAuthStore.getState().user as object), uid: 'someone-else' } as never }));
    await act(async () => { answer!(Response.json({ kind: 'ledgerflow-account-archive', workspaces: [] })); });
    // the download handler has finished: the button is usable again
    await waitFor(() => assert.ok(!(screen.getByRole('button', { name: /Download full archive/ }) as HTMLButtonElement).disabled));
    return saved;
  } finally {
    URL.createObjectURL = original;
  }
}

test('an archive that arrives after the person changed is never saved (Codex #1072)', async () => {
  assert.equal(await heldDownload(true), 0);
});

test('the same person still signed in gets the archive saved once', async () => {
  assert.equal(await heldDownload(false), 1);
});

test('a file whose workspace list holds a broken entry is refused, not shown (CodeRabbit #1072)', async () => {
  setComponentWorkspace('owner');
  render(<AccountArchive />);
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  const file = new File([JSON.stringify({ kind: 'ledgerflow-account-archive', workspaces: [null] })], 'a.json', { type: 'application/json' });
  fireEvent.change(input, { target: { files: [file] } });
  await waitFor(() => screen.getByRole('alert'));
  assert.match(screen.getByRole('alert').textContent ?? '', /not a full account archive/);
});
