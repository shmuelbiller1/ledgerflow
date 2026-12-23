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
    steps: [
      { documentId: 'd1', name: 'one.pdf', status: 'prepared', billId: 'bill_1', stages: {
        evidence: { state: 'linked', documentId: 'd1', sourceVersion: 'v1' }, proposal: { state: 'draft_created' },
        record: { state: 'draft', billId: 'bill_1' }, payment: { state: 'unpaid', amountPaidCents: 0, totalCents: 100 },
        delivery: { state: 'none', events: 0 },
      } },
      { documentId: 'd2', name: 'two.pdf', status: 'needs_reading' },
    ] };
  globalThis.fetch = (async (input: RequestInfo | URL) => new Response(JSON.stringify(new URL(String(input), 'http://localhost').pathname.endsWith('/agent-runs') ? { status: 'success', runs: [run] } : { status: 'success', run }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
  render(<EvidenceIntakePanel documents={[]} />);
  assert.ok(await screen.findByText('Evidence linked · Proposal turned into a draft · Draft bill (not posted) · Unpaid · Not delivered'));
  fireEvent.click(screen.getByRole('button', { name: 'Open the draft bill for one.pdf' }));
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

test('what finished while the person was away is still there: the last run with its reasons, and the ones before it', async () => {
  setComponentWorkspace();
  const done = { status: 'succeeded', phase: 'done', error: null, updatedAt: '', startedAt: '', pausedAt: null };
  const count = (total: number, prepared: number) => ({ phase: 'done', total, processed: total, prepared, skippedDuplicates: 0, failed: total - prepared, percent: 100 });
  const runs = [
    { ...done, id: 'new', createdAt: '2026-12-22T06:10:00.000Z', completedAt: '2026-12-22T06:12:00.000Z', progress: count(1, 0), steps: [{ documentId: 'd1', name: 'blurred.pdf', status: 'needs_reading', note: 'The total could not be read.' }] },
    { ...done, id: 'old', createdAt: '2026-12-21T06:10:00.000Z', completedAt: '2026-12-21T06:12:00.000Z', progress: count(2, 2), steps: [{ documentId: 'd2', name: 'older.pdf', status: 'prepared', billId: 'bill_2' }] },
  ];
  globalThis.fetch = (async () => new Response(JSON.stringify({ status: 'success', runs }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
  render(<EvidenceIntakePanel documents={[]} />);
  await screen.findByText('Finished');
  assert.ok(screen.getByText('The total could not be read.'));
  assert.equal(screen.queryByRole('button', { name: 'Stop' }), null);
  fireEvent.click(screen.getByText('Earlier runs (1)'));
  fireEvent.click(screen.getByText(/2 of 2 prepared/));
  assert.ok(screen.getByRole('button', { name: 'Open the draft bill for older.pdf' }));
  assert.equal(screen.queryByText('The total could not be read.'), null);
});
