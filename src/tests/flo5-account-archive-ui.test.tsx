import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import AccountArchive from '../components/platform/settings/AccountArchive';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';

afterEach(cleanup);

test('an archive that arrives after the person changed is never saved (Codex #1072)', async () => {
  setComponentWorkspace('owner');
  let answer: (r: Response) => void = () => {};
  globalThis.fetch = (() => new Promise<Response>(resolve => { answer = resolve; })) as typeof fetch;
  let saved = 0;
  const original = URL.createObjectURL;
  URL.createObjectURL = (() => { saved++; return 'blob:x'; }) as typeof URL.createObjectURL;
  try {
    render(<AccountArchive />);
    fireEvent.click(screen.getByRole('button', { name: /Download full archive/ }));
    // someone else signs in while the archive is on its way
    act(() => useAuthStore.setState({ user: { ...(useAuthStore.getState().user as object), uid: 'someone-else' } as never }));
    answer(Response.json({ kind: 'ledgerflow-account-archive', workspaces: [] }));
    await new Promise(r => setTimeout(r, 20));
    await waitFor(() => assert.equal(saved, 0));
  } finally {
    URL.createObjectURL = original;
  }
});
