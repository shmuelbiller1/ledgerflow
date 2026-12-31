/** Settings → Schedule and the Vault show the switches for daily work; only an owner can turn them. */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ScheduledWorkSetting from '../components/platform/ScheduledWorkSetting';
import AutomationStopSetting from '../components/platform/AutomationStopSetting';
import ScheduleSettings from '../components/platform/settings/ScheduleSettings';
import EvidenceIntakePanel from '../components/forensics/EvidenceIntakePanel';
import { SCHEDULED_WORK, scheduledWorkOn } from '../lib/scheduledWork';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import type { CloudDocument } from '../types';

const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });
const box = (name: RegExp) => screen.getByRole('checkbox', { name }) as HTMLInputElement;
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const saved = () => useAuthStore.getState().workspaces[0];

test('an owner turns on one kind of work; the workspace keeps it and the others stay off', async () => {
  setComponentWorkspace('owner');
  const sent: unknown[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('/commands/workspace.scheduledwork')) sent.push(JSON.parse(String(init?.body)));
    return answer({ ok: true, data: {} });
  }) as typeof fetch;
  render(<ScheduledWorkSetting works={SCHEDULED_WORK} />);
  assert.equal(screen.getAllByRole('checkbox').length, 5);
  await act(async () => { fireEvent.click(box(/^Bank matches/)); });
  await waitFor(() => assert.equal(box(/^Bank matches/).checked, true));
  assert.deepEqual(sent, [{ workspaceId: 'component-workspace', input: { work: 'bankMatching', on: true } }]);
  assert.deepEqual(SCHEDULED_WORK.filter(work => scheduledWorkOn(saved(), work)), ['bankMatching']);
});

test('a refusal leaves the switch as it was', async () => {
  setComponentWorkspace('owner');
  globalThis.fetch = (async () => answer({ message: 'Forbidden' }, 403)) as typeof fetch;
  render(<ScheduledWorkSetting works={['bankMatching']} />);
  await act(async () => { fireEvent.click(box(/^Bank matches/)); });
  await waitFor(() => assert.equal(box(/^Bank matches/).disabled, false));
  assert.equal(box(/^Bank matches/).checked, false);
  assert.equal(saved().scheduledWorkflows, undefined);
});

test('others see what is on and cannot change it', () => {
  for (const role of ['accountant', 'bookkeeper', 'viewer'] as const) {
    setComponentWorkspace(role);
    useAuthStore.setState(s => ({ workspaces: s.workspaces.map(w => ({ ...w, scheduledWorkflows: { utilityBills: { enabled: true } } })) }));
    render(<ScheduledWorkSetting works={SCHEDULED_WORK} />);
    assert.deepEqual([box(/^Utility bills/).checked, box(/^Bank matches/).checked], [true, false], role);
    assert.ok(screen.getAllByRole('checkbox').every(item => (item as HTMLInputElement).disabled), role);
    assert.ok(screen.getByText('Only owners change this.'));
    cleanup();
  }
});

test('Settings → Schedule has all five kinds of work and the one daily round, also when the last run cannot be read; the Vault has the one for bills', async () => {
  setComponentWorkspace('owner');
  globalThis.fetch = (async () => answer({ message: 'No' }, 500)) as typeof fetch;
  render(<ScheduleSettings />);
  await screen.findByRole('alert');
  assert.equal(screen.getAllByRole('checkbox').length, 6);
  cleanup();
  globalThis.fetch = (async () => answer({ runs: [] })) as typeof fetch;
  const file = { id: 'd1', name: 'a.pdf', source: 'vault', metadata: { ocrText: 'Vendor: Acme' } } as unknown as CloudDocument;
  await act(async () => { render(<EvidenceIntakePanel documents={[file]} />); });
  assert.ok(box(/^Prepare draft bills from new files/));
  assert.equal(screen.queryByRole('checkbox', { name: /^Bank matches/ }), null);
});

test('an owner stops everything that works by itself and lets it go on; others only see it', async () => {
  setComponentWorkspace('owner');
  const sent: unknown[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('/commands/workspace.automationstop')) sent.push((JSON.parse(String(init?.body)) as { input: unknown }).input);
    return answer({ ok: true, data: {} });
  }) as typeof fetch;
  useAuthStore.setState(s => ({ workspaces: s.workspaces.map(w => ({ ...w, scheduledWorkflows: { bankMatching: { enabled: true } } })) }));
  render(<AutomationStopSetting />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stop it all' })); });
  await waitFor(() => assert.ok(screen.getByRole('heading', { name: 'Everything that works by itself is stopped' })));
  assert.equal(scheduledWorkOn(saved(), 'bankMatching'), true, 'the single switches stay as they were');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Let it go on' })); });
  await waitFor(() => assert.ok(screen.getByRole('button', { name: 'Stop it all' })));
  assert.deepEqual(sent, [{ stopped: true }, { stopped: false }]);
  cleanup();
  setComponentWorkspace('bookkeeper');
  render(<AutomationStopSetting />);
  assert.equal(screen.queryByRole('button'), null);
  assert.ok(screen.getByText('Only owners change this.'));
});
