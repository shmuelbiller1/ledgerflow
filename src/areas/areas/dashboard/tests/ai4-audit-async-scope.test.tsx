import './helpers/dom';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import React from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { workspaceActionScope } from '../lib/workspaceActionScope';
import { stageEmailReceiptDraft } from '../lib/emailReceiptStaging';
import { endGuestDatabase, guestRows, initializeGuestDatabase, startGuestDatabase } from '../lib/db/guestDatabase';
import { useDraftCreditNoteFromInvoice } from '../hooks/useDraftCreditNoteFromInvoice';
import ReceiptEmailInboxModal from '../components/purchases/ReceiptEmailInboxModal';
import StagedAttachmentsField from '../components/common/StagedAttachmentsField';
import { useAuthStore } from '../stores/useAuthStore';
import { useUIStore } from '../stores/useUIStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import type { Invoice } from '../types';

const originalFetch = globalThis.fetch;
const originalDigest = crypto.subtle.digest;
afterEach(async () => {
  cleanup();
  globalThis.fetch = originalFetch;
  crypto.subtle.digest = originalDigest;
  endGuestDatabase();
  getSupabase().realtime.disconnect();
  await getSupabase().auth.dispose();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}

function switchAwayAndBack() {
  const original = useAuthStore.getState().currentWorkspaceId;
  useAuthStore.setState({ currentWorkspaceId: 'different-book' });
  useAuthStore.setState({ currentWorkspaceId: original });
}

test('an action scope stays invalid after an away-and-back book switch and aborts its request', () => {
  setComponentWorkspace();
  const scope = workspaceActionScope();
  assert.equal(scope.isCurrent(), true);
  switchAwayAndBack();
  assert.equal(scope.isCurrent(), false);
  assert.equal(scope.signal.aborted, true);
  scope.dispose();
});

test('receipt hashing cannot write into a replacement sample session', async () => {
  useAuthStore.setState({ user: null, isGuest: true, currentWorkspaceId: 'guest' });
  const openSample = () => {
    startGuestDatabase();
    initializeGuestDatabase({ workspaces: { guest: { id: 'guest' } } });
  };
  openSample();
  const hash = deferred<ArrayBuffer>();
  crypto.subtle.digest = () => hash.promise;
  const pending = stageEmailReceiptDraft('guest', { vendorId: 'v', currency: 'JPY', amountCents: 1100 }, {
    name: 'private.png', fileUrl: 'data:image/png;base64,aGVsbG8=', mimeType: 'image/png', sizeBytes: 5,
  });
  const rejected = assert.rejects(pending, /account, workspace or sample changed/);
  endGuestDatabase();
  openSample();
  hash.resolve(new ArrayBuffer(32));
  await rejected;
  assert.deepEqual(guestRows('bills'), []);
  assert.deepEqual(guestRows('documents'), []);
});

test('a book switch during receipt hashing prevents any server save, even after switching back', async () => {
  setComponentWorkspace();
  const calls: string[] = [];
  globalThis.fetch = (async input => { calls.push(String(input)); return new Response('{}'); }) as typeof fetch;
  const hash = deferred<ArrayBuffer>();
  crypto.subtle.digest = () => hash.promise;
  const pending = stageEmailReceiptDraft('component-workspace', { currency: 'KWD', amountCents: 11000 }, {
    name: 'receipt.png', fileUrl: 'data:image/png;base64,aGVsbG8=', mimeType: 'image/png', sizeBytes: 5,
  });
  const rejected = assert.rejects(pending, /account, workspace or sample changed/);
  switchAwayAndBack();
  hash.resolve(new ArrayBuffer(32));
  await rejected;
  assert.deepEqual(calls, []);
});

test('draft credit numbering cannot save or navigate after an away-and-back book switch', async () => {
  setComponentWorkspace('owner', 'KWD');
  markComponentCollectionsLoaded('creditNotes', 'customers');
  useLedgerStore.setState({ creditNotes: [], customers: [] });
  useUIStore.setState({ activeTab: 'sales' });
  const number = deferred<Response>();
  const calls: string[] = [];
  globalThis.fetch = (async input => {
    calls.push(String(input));
    if (String(input).endsWith('/next-number')) return number.promise;
    return new Response(JSON.stringify({ status: 'success' }));
  }) as typeof fetch;
  const { result } = renderHook(() => useDraftCreditNoteFromInvoice());
  let pending!: Promise<boolean>;
  act(() => { pending = result.current({ id: 'invoice', workspaceId: 'component-workspace', customerId: 'c',
    status: 'sent', currency: 'KWD', amountCents: 11000 } as Invoice); });
  await waitFor(() => assert.ok(calls.some(url => url.endsWith('/next-number'))));
  act(switchAwayAndBack);
  await act(async () => { number.resolve(new Response(JSON.stringify({ number: 'CN-42' }))); assert.equal(await pending, false); });
  assert.equal(calls.some(url => url.endsWith('/commands/creditnote.create')), false);
  assert.equal(useUIStore.getState().activeTab, 'sales');
});

test('receipt inbox clears private drafts and drops late file reads on an away-and-back switch', async () => {
  setComponentWorkspace();
  markComponentCollectionsLoaded('vendors');
  render(<ReceiptEmailInboxModal isOpen onClose={() => {}} />);
  fireEvent.change(screen.getByLabelText('Paste raw e-mail (.eml)'), { target: { value: 'Private draft from book A' } });
  const read = deferred<string>();
  const file = { name: 'receipt.eml', text: () => read.promise } as File;
  fireEvent.change(screen.getByLabelText('Upload .eml file'), { target: { files: [file] } });
  act(switchAwayAndBack);
  assert.equal((screen.getByLabelText('Paste raw e-mail (.eml)') as HTMLTextAreaElement).value, '');
  await act(async () => { read.resolve('From: private@book-a.example\n\nPrivate late receipt'); await read.promise; });
  assert.equal((screen.getByLabelText('Paste raw e-mail (.eml)') as HTMLTextAreaElement).value, '');
});

test('a late receipt upload does not overwrite raw text edited after the upload began', async () => {
  setComponentWorkspace();
  markComponentCollectionsLoaded('vendors');
  render(<ReceiptEmailInboxModal isOpen onClose={() => {}} />);
  const read = deferred<string>();
  fireEvent.change(screen.getByLabelText('Upload .eml file'), { target: { files: [{ name: 'slow.eml', text: () => read.promise }] } });
  fireEvent.change(screen.getByLabelText('Paste raw e-mail (.eml)'), { target: { value: 'The newer manual draft' } });
  await act(async () => { read.resolve('The older uploaded receipt'); await read.promise; });
  assert.equal((screen.getByLabelText('Paste raw e-mail (.eml)') as HTMLTextAreaElement).value, 'The newer manual draft');
});

test('staged preview keeps the latest request and cannot reopen after dismissal', async () => {
  const originalReader = globalThis.FileReader;
  const readers: ControlledReader[] = [];
  class ControlledReader {
    result = '';
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    readAsDataURL() { readers.push(this); }
    finish() { this.result = 'data:image/png;base64,aGVsbG8='; this.onload?.(); }
  }
  globalThis.FileReader = ControlledReader as unknown as typeof FileReader;
  try {
    const PageFile = (window as unknown as { File: typeof File }).File;
    function Harness() {
      const [files, setFiles] = React.useState([new PageFile(['a'], 'a.png', { type: 'image/png' }), new PageFile(['b'], 'b.png', { type: 'image/png' })]);
      return <StagedAttachmentsField inputId="race" label="Files" recordNoun="entry" files={files} setFiles={setFiles} />;
    }
    render(<React.StrictMode><Harness /></React.StrictMode>);
    fireEvent.click(screen.getByRole('button', { name: 'Preview a.png' }));
    fireEvent.click(screen.getByRole('button', { name: 'Preview b.png' }));
    await act(async () => { readers[1].finish(); });
    assert.ok(screen.getByRole('dialog', { name: 'b.png' }));
    await act(async () => { readers[0].finish(); });
    assert.ok(screen.getByRole('dialog', { name: 'b.png' }));
    fireEvent.click(screen.getByRole('button', { name: 'Preview a.png' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close preview' }));
    await act(async () => { readers[2].finish(); });
    assert.equal(screen.queryByRole('dialog'), null);
  } finally { cleanup(); globalThis.FileReader = originalReader; }
});
