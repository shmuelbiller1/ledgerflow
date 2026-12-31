import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import VendorUploadsInbox from '../components/purchases/VendorUploadsInbox';
import { pendingVendorUploads } from '../lib/vendorUploads';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { getSupabase } from '../lib/db/client';

/**
 * G-17 (#1207) step 4b: the inbox of files vendors sent. It shows only pending rows of this workspace, hides
 * itself when nothing waits, accepts into a draft bill and opens it, and will not reject without a reason.
 */
const realFetch = globalThis.fetch;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const text = (_key: string, fallback: string) => fallback;
const upload = (id: string, extra: Record<string, unknown> = {}) => ({
  id, data: { workspaceId: 'component-workspace', vendorId: 'v1', status: 'pending', fileName: `${id}.pdf`, documentId: `doc-${id}`, reference: `REF-${id}`, receivedAt: '2026-12-01T10:00:00.000Z', ...extra },
});
let calls: Array<{ url: string; body: unknown }> = [];

beforeEach(() => { setComponentWorkspace(); calls = []; });
afterEach(async () => { cleanup(); globalThis.fetch = realFetch; getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

/** reads answer with `rows`; a command answers with `command(name)` */
function serve(rows: unknown[] | 'fail', command: (name: string) => Response | Promise<Response> = () => json({ status: 'ok', data: {} })) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/commands/')) {
      calls.push({ url, body: JSON.parse(String(init?.body)) });
      return command(url.split('/commands/')[1]);
    }
    if (url.includes('/rpc/')) return json(null);
    return rows === 'fail' ? json({ message: 'refused' }, 403) : json(rows);
  }) as typeof fetch;
}

test('pendingVendorUploads keeps pending rows with an id and vendor, oldest first, and ignores the rest', () => {
  const rows = pendingVendorUploads([
    { id: 'b', vendorId: 'v', status: 'pending', receivedAt: '2026-12-02T00:00:00Z' },
    { id: 'a', vendorId: 'v', status: 'pending', receivedAt: '2026-12-01T00:00:00Z' },
    { id: 'c', vendorId: 'v', status: 'accepted', receivedAt: '2026-11-01T00:00:00Z' },
    { id: 'd', vendorId: '', status: 'pending' },
    { vendorId: 'v', status: 'pending' },
  ]);
  assert.deepEqual(rows.map(row => row.id), ['a', 'b']);
  const locked = pendingVendorUploads([{ id: 'l', vendorId: 'v', status: 'pending', receivedAt: '2026-12-01T00:00:00Z', pdfLocked: true }]);
  assert.equal(locked[0].pdfLocked, true);
});

test('shows nothing while the list is read, then the files when they arrive', async () => {
  let release!: (response: Response) => void;
  const waiting = new Promise<Response>(resolve => { release = resolve; });
  globalThis.fetch = (async () => waiting) as typeof fetch;
  const { container } = render(<VendorUploadsInbox workspaceId="component-workspace" vendors={[{ id: 'v1', name: 'Acme' }]} purchasesText={text} onOpenBill={() => {}} />);
  assert.equal(container.textContent, '');
  assert.equal(screen.queryByRole('status'), null);
  release(json([upload('u1')]));
  await screen.findByTestId('vendor-uploads-inbox');
  assert.ok(screen.getByText('u1.pdf'));
});

test('pending files are listed with the vendor name and what the vendor typed, as text', async () => {
  serve([upload('u1', { invoiceNumber: 'INV-7', amountText: '1,200', note: 'March work' })]);
  render(<VendorUploadsInbox workspaceId="component-workspace" vendors={[{ id: 'v1', name: 'Acme' }]} purchasesText={text} onOpenBill={() => {}} />);
  await screen.findByTestId('vendor-uploads-inbox');
  assert.ok(screen.getByText('Acme'));
  assert.ok(screen.getByText('u1.pdf'));
  assert.ok(screen.getByText('Their number: INV-7'));
  assert.ok(screen.getByText('Amount they wrote: 1,200'));
  assert.ok(screen.getByText('March work'));
});

test('nothing is shown when no file waits', async () => {
  let read = false;
  serve([]);
  const inner = globalThis.fetch;
  globalThis.fetch = (async (...args: Parameters<typeof fetch>) => { read = true; return inner(...args); }) as typeof fetch;
  const { container } = render(<VendorUploadsInbox workspaceId="component-workspace" vendors={[]} purchasesText={text} onOpenBill={() => {}} />);
  await waitFor(() => assert.equal(read, true));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(container.textContent, '');
});

test('a failed read says so instead of showing an empty inbox', async () => {
  serve('fail');
  render(<VendorUploadsInbox workspaceId="component-workspace" vendors={[]} purchasesText={text} onOpenBill={() => {}} />);
  const alert = await screen.findByRole('alert');
  assert.match(alert.textContent || '', /could not be loaded/);
});

test('shows the locked PDF warning from the upload row without another read', async () => {
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    if (url.includes('/rpc/')) return json(null);
    return json([upload('u1', { pdfLocked: true })]);
  }) as typeof fetch;
  render(<VendorUploadsInbox workspaceId="component-workspace" vendors={[{ id: 'v1', name: 'Acme' }]} purchasesText={text} onOpenBill={() => {}} />);
  await screen.findByText('This PDF is locked, so we could not check what is inside. Open it only if you know who sent it.');
  assert.equal(urls.some(url => url.includes('/documents')), false);
});

test('accept sends vendorupload.accept for this workspace, removes the row and opens the draft bill', async () => {
  serve([upload('u1'), upload('u2', { receivedAt: '2026-12-02T10:00:00.000Z' })], () => json({ status: 'ok', data: { billId: 'bill-9' } }));
  const opened: string[] = [];
  render(<VendorUploadsInbox workspaceId="component-workspace" vendors={[{ id: 'v1', name: 'Acme' }]} purchasesText={text} onOpenBill={id => opened.push(id)} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Accept as draft bill: u1.pdf' }));
  await waitFor(() => assert.deepEqual(opened, ['bill-9']));
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/commands\/vendorupload\.accept$/);
  assert.deepEqual(calls[0].body, { workspaceId: 'component-workspace', input: { uploadId: 'u1' } });
  await waitFor(() => assert.equal(screen.queryByText('u1.pdf'), null));
  assert.ok(screen.getByText('u2.pdf'));
});

test('accept shows a waiting label and busy state until the command answers', async () => {
  let release!: (response: Response) => void;
  serve([upload('u1')], () => new Promise<Response>(resolve => { release = resolve; }));
  render(<VendorUploadsInbox workspaceId="component-workspace" vendors={[{ id: 'v1', name: 'Acme' }]} purchasesText={text} onOpenBill={() => {}} />);
  const accept = await screen.findByRole('button', { name: 'Accept as draft bill: u1.pdf' }) as HTMLButtonElement;
  fireEvent.click(accept);
  await waitFor(() => assert.equal(accept.textContent, 'Accepting…'));
  assert.equal(accept.getAttribute('aria-busy'), 'true');
  assert.equal(accept.disabled, true);
  release(json({ status: 'ok', data: {} }));
  await waitFor(() => assert.equal(screen.queryByText('u1.pdf'), null));
});

test('reject needs a reason before anything is sent, then sends it and removes the row', async () => {
  serve([upload('u1'), upload('u2', { receivedAt: '2026-12-02T10:00:00.000Z' })]);
  render(<VendorUploadsInbox workspaceId="component-workspace" vendors={[{ id: 'v1', name: 'Acme' }]} purchasesText={text} onOpenBill={() => {}} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Reject: u1.pdf' }));
  assert.equal(document.activeElement, screen.getByPlaceholderText('Why is it rejected?'), 'the reason field takes focus when it opens');
  const confirm = screen.getByRole('button', { name: 'Reject' }) as HTMLButtonElement;
  assert.equal(confirm.disabled, true);
  fireEvent.change(screen.getByPlaceholderText('Why is it rejected?'), { target: { value: '   ' } });
  assert.equal(confirm.disabled, true);
  fireEvent.submit(confirm.closest('form')!);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(calls.length, 0);
  fireEvent.change(screen.getByPlaceholderText('Why is it rejected?'), { target: { value: 'Not our invoice' } });
  fireEvent.click(confirm);
  await waitFor(() => assert.equal(calls.length, 1));
  assert.match(calls[0].url, /\/commands\/vendorupload\.reject$/);
  assert.deepEqual(calls[0].body, { workspaceId: 'component-workspace', input: { uploadId: 'u1', reason: 'Not our invoice' } });
  await waitFor(() => assert.equal(screen.queryByText('u1.pdf'), null));
  assert.ok(screen.getByText('u2.pdf'));
});

test('a refused accept keeps the row and opens nothing', async () => {
  serve([upload('u1')], () => json({ error: { code: 'CONFLICT', message: 'Already decided' } }, 409));
  const opened: string[] = [];
  render(<VendorUploadsInbox workspaceId="component-workspace" vendors={[{ id: 'v1', name: 'Acme' }]} purchasesText={text} onOpenBill={id => opened.push(id)} />);
  const accept = await screen.findByRole('button', { name: 'Accept as draft bill: u1.pdf' }) as HTMLButtonElement;
  fireEvent.click(accept);
  await waitFor(() => assert.equal(calls.length, 1));
  await waitFor(() => assert.equal(accept.disabled, false));
  assert.ok(screen.getByText('u1.pdf'));
  assert.deepEqual(opened, []);
});
