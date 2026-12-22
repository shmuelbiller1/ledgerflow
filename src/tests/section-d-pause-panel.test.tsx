import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
