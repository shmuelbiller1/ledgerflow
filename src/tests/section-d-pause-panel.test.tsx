import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import EvidenceIntakePanel from '../components/forensics/EvidenceIntakePanel';
import { getSupabase } from '../lib/db/client';
import { setComponentWorkspace } from './helpers/componentFixtures';

const realFetch = globalThis.fetch;
afterEach(async () => { cleanup(); globalThis.fetch = realFetch; await getSupabase().auth.dispose(); });

test('a run can be paused, continued and stopped from the Vault, and the screen says which it is', async () => {
  setComponentWorkspace();
  const progress = { phase: 'prepare', total: 3, processed: 1, prepared: 1, skippedDuplicates: 0, failed: 0, percent: 33 };
  let run = { id: 'run_1', status: 'running', phase: 'prepare', progress, steps: [], error: null, createdAt: '', updatedAt: '', startedAt: '', completedAt: null, pausedAt: null as string | null };
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    const action = /\/agent-runs\/run_1\/(\w+)$/.exec(path)?.[1];
    if (action) asked.push(action);
    if (action === 'pause') run = { ...run, status: 'queued', pausedAt: '2026-12-22T10:00:00.000Z' };
    if (action === 'resume') run = { ...run, status: 'queued', pausedAt: null };
    if (action === 'cancel') run = { ...run, status: 'cancelled', pausedAt: null };
    return new Response(JSON.stringify(path.endsWith('/agent-runs') ? { status: 'success', runs: [run] } : { status: 'success', run }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;

  render(<EvidenceIntakePanel documents={[]} />);
  await screen.findByText('Working');
  fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
  await screen.findByText('Paused');
  assert.equal(screen.queryByRole('button', { name: 'Pause' }), null);
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  await screen.findByText('Waiting to start');
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
  await screen.findByText('Stopped');
  assert.equal(screen.queryByRole('button', { name: 'Continue' }), null);
  assert.deepEqual(asked, ['pause', 'resume', 'cancel']);
});

test('a prepared draft opens from the run list', async () => {
  setComponentWorkspace();
  const run = { id: 'run_2', status: 'running', phase: 'prepare', progress: { phase: 'prepare', total: 2, processed: 1, prepared: 1, skippedDuplicates: 0, failed: 0, percent: 50 }, error: null, createdAt: '', updatedAt: '', startedAt: '', completedAt: null, pausedAt: null,
    steps: [{ documentId: 'd1', name: 'one.pdf', status: 'prepared', billId: 'bill_1' }, { documentId: 'd2', name: 'two.pdf', status: 'needs_reading' }] };
  globalThis.fetch = (async (input: RequestInfo | URL) => new Response(JSON.stringify(new URL(String(input), 'http://localhost').pathname.endsWith('/agent-runs') ? { status: 'success', runs: [run] } : { status: 'success', run }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
  render(<EvidenceIntakePanel documents={[]} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Open the draft bill for one.pdf' }));
  assert.match(window.location.hash, /purchases\/bill\/bill_1$/);
  assert.equal(screen.queryByRole('button', { name: /two\.pdf/ }), null);
});

test('only scanned files can be picked, linked ones come last, and a file from a supplier is not listed', async () => {
  setComponentWorkspace();
  let sent: unknown;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') sent = JSON.parse(String(init.body));
    return new Response(JSON.stringify({ status: 'success', runs: [], run: null }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  const file = (id: string, extra: Record<string, unknown> = {}) => ({ id, uid: 'u', workspaceId: 'w', name: `${id}.pdf`, fileUrl: 'data:application/pdf;base64,QQ==', mimeType: 'application/pdf', sizeBytes: 1, createdAt: '', source: 'vault', metadata: { ocrText: 'Total: $1.00' }, ...extra });
  const scanned = Array.from({ length: 11 }, (_, i) => file(`scan${i}`));
  render(<EvidenceIntakePanel documents={[file('linked', { linkedTransactionId: 't1' }), ...scanned, file('supplier', { source: 'vendor_portal' }), file('unread', { metadata: {} })] as never} />);
  // the file boxes, without the daily switch below them
  const names = () => screen.getAllByRole('checkbox', { name: /\.pdf/ }).map(box => box.closest('label')!.textContent);
  assert.equal(names().length, 10);
  fireEvent.click(screen.getByRole('button', { name: 'Show all 12 files' }));
  assert.deepEqual([names().length, names()[0], names()[11]], [12, 'scan0.pdf', 'linked.pdfLinked already']);
  assert.ok(screen.getByText(/^1 file has not been scanned yet/));
  fireEvent.click(screen.getAllByRole('checkbox')[0]);
  fireEvent.click(screen.getByRole('button', { name: 'Prepare bills (1)' }));
  await waitFor(() => assert.deepEqual((sent as { documentIds?: string[] })?.documentIds, ['scan0']));
});
