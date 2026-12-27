import { inlineEditName } from './helpers/inlineEditName';
import './helpers/dom';
import { moneyMatcher, expectedMoney } from './helpers/currencyExpectations';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ProjectInlineDetails } from '../components/projects/ProjectInlineDetails';
import { RecordInlineField } from '../components/ui/RecordInlineField';
import { setComponentWorkspace, markComponentCollectionsLoaded } from './helpers/componentFixtures';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { Project } from '../types';
const project: Project = { id: 'p', uid: 'test-user', workspaceId: 'component-workspace', name: 'שלום', type: 'general', status: 'active', budgetCents: 1250, createdAt: '2026-01-01', dimensions: [] };
const SAMPLE = {};
beforeEach(() => { setComponentWorkspace(); markComponentCollectionsLoaded('transactions'); useLedgerStore.setState({ projects: [project], transactions: [], truncatedCollections: {} }); });
afterEach(cleanup);
test('project client, budget and status can be edited; viewers read only', () => {
  render(<ProjectInlineDetails project={project} />);
  for (const name of ['Client', 'Budget', 'Status']) assert.ok(screen.getByRole('button', { name: inlineEditName(`Edit ${name} of שלום`) }));
  assert.ok(screen.getByText(moneyMatcher(expectedMoney(1250)))); cleanup(); setComponentWorkspace('viewer'); render(<ProjectInlineDetails project={project} />);
  assert.equal(screen.queryByRole('button', { name: /^Edit/ }), null);
});
test('Enter confirms a partial update and preserves a failed Hebrew draft for retry', async () => {
  let attempts = 0; const writes: unknown[] = [];
  const adapter = { session: () => ({ uid: 'test-user', workspaceId: 'component-workspace', writable: true }), read: async () => ({ ...project, ...Object.assign({}, ...writes) }), update: async (_target: unknown, fields: unknown) => { attempts++; if (attempts === 1) throw new Error('offline'); writes.push(fields); } };
  render(<RecordInlineField collection="projects" record={project} field="name" label="Project name" adapter={adapter} />);
  fireEvent.click(screen.getByRole('button', { name: inlineEditName('Edit Project name') })); fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'חדש Supply' } });
  await act(async () => { fireEvent.keyDown(screen.getByLabelText('Project name'), { key: 'Enter' }); });
  assert.match(screen.getByRole('alert').textContent || '', /offline/);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry Project name' })); });
  assert.deepEqual(writes, [{ name: 'חדש Supply' }]); assert.equal(useLedgerStore.getState().projects[0].name, 'חדש Supply');
});
test('a rename goes through in saved books: the server takes the entries that say the old name along, and a taken name gets a number', async () => {
  const { makeTransaction } = await import('./fixtures');
  const { projectResults } = await import('../lib/projectResults');
  const entry = makeTransaction({ lines: [{ accountId: 'x', accountName: 'Repairs', amountCents: 700, dimensions: { project: project.name } }] } as never);
  useLedgerStore.setState({ transactions: [entry], dimensionNodes: [], projects: [project, { ...project, id: 'q', name: 'Garden' }] });
  const writes: unknown[] = [];
  const adapter = { session: () => ({ uid: 'test-user', workspaceId: 'component-workspace', writable: true }), read: async () => ({ ...project, ...Object.assign({}, ...writes) }), update: async (_target: unknown, fields: unknown) => { writes.push(fields); } };
  render(<RecordInlineField collection="projects" record={project} field="name" label="Saved project name" adapter={adapter} />);
  fireEvent.click(screen.getByRole('button', { name: inlineEditName('Edit Saved project name') })); fireEvent.change(screen.getByLabelText('Saved project name'), { target: { value: 'Garden' } });
  await act(async () => { fireEvent.keyDown(screen.getByLabelText('Saved project name'), { key: 'Enter' }); });
  assert.deepEqual(writes, [{ name: 'Garden (2)' }]);
  const { projects, dimensionNodes } = useLedgerStore.getState();
  assert.equal(projects.find(p => p.id === 'p')?.name, 'Garden (2)');
  const results = projectResults(projects, [entry], [{ id: 'x', code: '5000', name: 'Repairs', type: 'expense' }] as never, dimensionNodes, 'USD');
  assert.deepEqual([results.p.expenseCents, results.q.expenseCents], [700, 0], 'the entry that says the old name is still this project\'s on the screen');
});
test('in a sample kept in this browser, a project linked by its name refuses a rename rather than dropping its entries', async () => {
  const { makeTransaction } = await import('./fixtures');
  useLedgerStore.setState({ transactions: [makeTransaction({ project: project.name })], truncatedCollections: {} });
  let writes = 0;
  const adapter = { session: () => ({ uid: 'test-user', workspaceId: 'component-workspace', writable: true, sampleSession: SAMPLE }), read: async () => ({ ...project }), update: async () => { writes++; } };
  render(<RecordInlineField collection="projects" record={project} field="name" label="Legacy project name" adapter={adapter} />);
  fireEvent.click(screen.getByRole('button', { name: inlineEditName('Edit Legacy project name') })); fireEvent.change(screen.getByLabelText('Legacy project name'), { target: { value: 'Changed' } });
  await act(async () => { fireEvent.keyDown(screen.getByLabelText('Legacy project name'), { key: 'Enter' }); });
  assert.match(screen.getByRole('alert').textContent || '', /Re-link/); assert.equal(writes, 0);
});
test('in a sample, project names cannot save before their reference history has loaded', async () => {
  const { useDataNeedsStore } = await import('../stores/useDataNeedsStore');
  useDataNeedsStore.getState().resetLoaded(); let writes = 0;
  const adapter = { session: () => ({ uid: 'test-user', workspaceId: 'component-workspace', writable: true, sampleSession: SAMPLE }), read: async () => ({ ...project }), update: async () => { writes++; } };
  render(<RecordInlineField collection="projects" record={project} field="name" label="Unloaded project name" adapter={adapter} />);
  fireEvent.click(screen.getByRole('button', { name: inlineEditName('Edit Unloaded project name') })); fireEvent.change(screen.getByLabelText('Unloaded project name'), { target: { value: 'Changed' } });
  await act(async () => { fireEvent.keyDown(screen.getByLabelText('Unloaded project name'), { key: 'Enter' }); });
  assert.match(screen.getByRole('alert').textContent || '', /Load complete project history/); assert.equal(writes, 0);
});
test('a rename that comes back after another company was opened changes nothing there', async () => {
  const { jobNameOnScreen } = await import('../areas/work/ui/jobNameOnScreen');
  const { useAuthStore } = await import('../stores/useAuthStore');
  useLedgerStore.setState({ dimensionNodes: [], projects: [project] });
  const job = jobNameOnScreen('Pantry', project.id), theirs = [{ id: project.id, dimensionId: 'project', description: 'Theirs' }] as never;
  const { workspaces } = useAuthStore.getState();
  useAuthStore.setState({ workspaces: [...workspaces, { ...workspaces[0], id: 'other-company' }], currentWorkspaceId: 'other-company' });
  useLedgerStore.setState({ dimensionNodes: theirs });
  await job.saved(async () => ({ name: 'Pantry' }));
  assert.equal(useLedgerStore.getState().dimensionNodes, theirs);
  useAuthStore.setState({ currentWorkspaceId: workspaces[0].id });
  await job.saved(async () => ({ name: 'Pantry' }));
  assert.equal(useLedgerStore.getState().dimensionNodes[0].description, 'Pantry', 'back in its own company it does');
});
test('a name somebody else took meanwhile is shown as the server kept it', async () => {
  const { recordDetailsAdapter } = await import('../lib/recordDetailsAdapter');
  const { getSupabase } = await import('../lib/db/client');
  const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const saved = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => answer(String(input).includes('/commands/record.fields')
    ? { ok: true, data: { collection: 'projects', id: project.id, fields: ['name'], updatedAt: '2026-12-26T00:00:00Z' } }
    : { id: project.id, data: { ...project, name: 'Garden (2)' } })) as typeof fetch;
  try {
    useLedgerStore.setState({ dimensionNodes: [], projects: [project] });
    const kept = await recordDetailsAdapter.update({ kind: 'projects', id: project.id }, { name: 'Garden' }, { name: project.name }, 'component-workspace');
    const { projects, dimensionNodes } = useLedgerStore.getState();
    assert.deepEqual([(kept as { name?: string }).name, projects[0].name, dimensionNodes[0].description, dimensionNodes[0].aliases], ['Garden (2)', 'Garden (2)', 'Garden (2)', [project.name]]);
  } finally { globalThis.fetch = saved; await getSupabase().auth.dispose(); }
});
