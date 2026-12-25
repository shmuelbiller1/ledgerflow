/** Labels in and out on Settings → Labels: check a file (nothing saved), import it, undo it; download the values. */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LabelImportExport } from '../components/platform/settings/LabelImportExport';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { stubFetchWithBodies } from './helpers/dom';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { applyLabelImport, type LabelWrites } from '../lib/labelImportApply';
import { planLabelImport } from '../lib/labelImport';
import { DEFAULT_WORKSPACE_DIMENSIONS } from '../lib/dimensionUtils';
import type { DimensionDefinition, DimensionNode } from '../types';
import type { WorkspaceRole } from '../hooks/useCurrentRole';

const originalFetch = globalThis.fetch;
afterEach(async () => {
  cleanup(); globalThis.fetch = originalFetch;
  useLedgerStore.setState({ dimensionNodes: [], truncatedCollections: {} } as never);
  useDataNeedsStore.setState({ loaded: {}, loadedWorkspaceId: null } as never);
  const { getSupabase } = await import('../lib/db/client'); await getSupabase().auth.dispose();
});

const books = (): DimensionNode[] => [
  { id: 'C1', dimensionId: 'class', description: 'Retail' },
  { id: 'C2', dimensionId: 'class', description: 'Online', status: 'archived' },
];
const FILE = 'Label,Code,Name,Parent,Aliases\nClass,,Retail,,\nclass,,Wholesale,,Bulk; Trade\nCLASS,,Online,,\nRegion,N,North,,\nRegion,N-E,North East,N,\nRegion,,South,,\nClass,,Wholesale,,\n';

/** A fake database: what is saved, and every write in order. */
function fakeBooks(initial: DimensionNode[]) {
  const saved = { axes: [...DEFAULT_WORKSPACE_DIMENSIONS] as DimensionDefinition[], nodes: initial.map(node => ({ ...node })) };
  const writes: string[] = [];
  const io = {
    readSaved: async () => ({ axes: [...saved.axes], nodes: saved.nodes.map(node => ({ ...node })) }),
    writes: {
      saveAxes: async (_ws: string, axes: DimensionDefinition[]) => { writes.push(`axes: ${axes.map(axis => axis.id).join(' ')}`); saved.axes = [...axes]; },
      saveNodes: async (_ws: string, nodes: DimensionNode[]) => {
        writes.push(`values: ${nodes.map(node => `${node.dimensionId}/${node.id}/${node.status}`).join(' ')}`);
        for (const node of nodes) {
          const i = saved.nodes.findIndex(existing => existing.dimensionId === node.dimensionId && existing.id === node.id);
          if (i >= 0) saved.nodes[i] = { ...node }; else saved.nodes.push({ ...node });
        }
      },
    } satisfies LabelWrites,
  };
  return { saved, writes, io };
}

function show(role: WorkspaceRole, initial = books()) {
  setComponentWorkspace(role, 'USD');
  useLedgerStore.setState({ dimensionNodes: initial, truncatedCollections: {} } as never);
  const db = fakeBooks(initial);
  const axesSeen: string[][] = [];
  render(<LabelImportExport io={db.io} onAxesChanged={axes => axesSeen.push(axes.map(axis => axis.id))} />);
  return { ...db, axesSeen };
}

async function chooseFile(text: string, name = 'labels.csv') {
  const input = screen.getByLabelText('Label file (CSV)') as HTMLInputElement;
  await act(async () => { fireEvent.change(input, { target: { files: [{ name, type: 'text/csv', text: async () => text }] } }); });
}

test('labels in: the check says what would be added and saves nothing; import saves it; undo archives it again', async () => {
  const { writes, saved, axesSeen } = show('owner');
  await chooseFile(FILE);
  const check = await screen.findByTestId('label-import-check');
  assert.match(check.textContent || '', /Check of labels\.csv: 1 new label \(Region\), 4 new values, 1 archived value brought back, 2 rows already here\. Nothing has been saved yet\./);
  assert.deepEqual(writes, [], 'a check writes nothing');

  fireEvent.click(screen.getByRole('button', { name: 'Import' }));
  await screen.findByText(/Imported from labels\.csv: 1 new label \(Region\), 4 new values, 1 archived value brought back, 2 rows already here\./);
  assert.deepEqual(writes, [
    'axes: category world class location project region',
    'values: class/C3/active region/N/active region/N-E/active region/R1/active class/C2/active',
  ]);
  assert.deepEqual(axesSeen.at(-1), ['category', 'world', 'class', 'location', 'project', 'region'], 'the label list on the screen follows');
  assert.deepEqual(useLedgerStore.getState().dimensionNodes.map(node => `${node.id}:${node.status ?? ''}`), ['C1:', 'C2:active', 'C3:active', 'N:active', 'N-E:active', 'R1:active']);
  assert.equal(useAuthStore.getState().getCurrentWorkspace()?.dimensions?.at(-1)?.id, 'region');

  // the entries, invoices and bills of these books are all loaded, and none carries Region: undo may remove it
  useLedgerStore.setState({ transactions: [], invoices: [], bills: [] } as never);
  useDataNeedsStore.setState({ loaded: { transactions: true, invoices: true, bills: true }, loadedWorkspaceId: useAuthStore.getState().currentWorkspaceId } as never);
  writes.length = 0;
  fireEvent.click(screen.getByRole('button', { name: 'Undo this import' }));
  await screen.findByText('Import undone: 5 values archived.');
  assert.deepEqual(writes, [
    'values: class/C2/archived class/C3/archived region/N/archived region/N-E/archived region/R1/archived',
    'axes: category world class location project',
  ]);
  assert.equal(saved.nodes.find(node => node.id === 'C1')?.status, undefined, 'Retail, which was there before, is untouched');
  assert.equal(screen.queryByRole('button', { name: 'Undo this import' }), null);
});

test('labels in: rows that need fixing are listed by row, and Import stays off', async () => {
  const { writes } = show('owner');
  await chooseFile('Label,Name,Code\nClass,Retail,X9\n,Lost,\n');
  const check = await screen.findByTestId('label-import-check');
  assert.match(check.textContent || '', /2 rows need fixing before anything can be imported/);
  assert.ok(screen.getByText('Row 2: "Retail" is already a value in Class, with the code "C1".'));
  assert.ok(screen.getByText('Row 3: has no label (the Label column is empty).'));
  assert.equal((screen.getByRole('button', { name: 'Import' }) as HTMLButtonElement).disabled, true);
  assert.deepEqual(writes, []);
});

test('labels in: a bookkeeper may add values but not labels; a viewer may only download', async () => {
  show('bookkeeper');
  await chooseFile(FILE);
  assert.ok(await screen.findByText('Adding a label needs an owner or accountant.'));
  assert.equal((screen.getByRole('button', { name: 'Import' }) as HTMLButtonElement).disabled, true);
  cleanup();
  show('bookkeeper');
  await chooseFile('Label,Name\nClass,Wholesale\n');
  assert.equal((screen.getByRole('button', { name: 'Import' }) as HTMLButtonElement).disabled, false, 'values of an existing label');
  cleanup();
  show('viewer');
  assert.ok(screen.getByRole('button', { name: 'Download labels (CSV)' }));
  assert.equal(screen.queryByLabelText('Label file (CSV)'), null);
});

test('labels in: values that arrive after the check are read again before saving, and nothing is saved over them', async () => {
  // the screen's copy is still empty when the file is checked; the books already have C1 Retail and C2 Online
  setComponentWorkspace('owner', 'USD');
  useLedgerStore.setState({ dimensionNodes: [], truncatedCollections: {} } as never);
  const db = fakeBooks(books());
  render(<LabelImportExport io={db.io} onAxesChanged={() => {}} />);
  await chooseFile('Label,Name\nClass,Retail\nClass,Wholesale\n');
  assert.match((await screen.findByTestId('label-import-check')).textContent || '', /2 new values, 0 rows already here/);
  fireEvent.click(screen.getByRole('button', { name: 'Import' }));
  await screen.findByText(/The labels changed since the check, so nothing was imported/);
  assert.deepEqual(db.writes, [], 'C1 Retail was never written over by a new C1');
  assert.match(screen.getByTestId('label-import-check').textContent || '', /1 new value, 1 row already here/);
  fireEvent.click(screen.getByRole('button', { name: 'Import' }));
  await screen.findByText(/Imported from labels\.csv: 1 new value, 1 row already here/);
  assert.deepEqual(db.writes, ['values: class/C3/active']);
});

test('labels in: while not every value is loaded, importing is off', () => {
  setComponentWorkspace('owner', 'USD');
  useLedgerStore.setState({ dimensionNodes: books(), truncatedCollections: { dimensionNodes: true } } as never);
  render(<LabelImportExport onAxesChanged={() => {}} />);
  assert.equal((screen.getByLabelText('Label file (CSV)') as HTMLInputElement).disabled, true);
  assert.ok(screen.getByText('Not every label value is loaded, so importing is off until they are.'));
});

/** Presses Download and hands back the file, or nothing when none came within a second. */
async function downloadLabels(): Promise<{ file?: Blob; name: string }> {
  const anchor = window.HTMLAnchorElement.prototype;
  const originalClick = anchor.click;
  const originalUrl = URL.createObjectURL;
  let file: Blob | undefined; let name = '';
  try {
    anchor.click = function (this: HTMLAnchorElement) { name = this.download; };
    URL.createObjectURL = (blob: Blob) => { file = blob; return 'blob:labels'; };
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Download labels (CSV)' })); });
    for (let i = 0; i < 50 && !file; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  } finally { anchor.click = originalClick; URL.createObjectURL = originalUrl; }
  return { file, name };
}

test('labels out: the download lists every value with its code, parent, aliases and status', async () => {
  show('viewer', [...books(), { id: 'C10', dimensionId: 'class', description: 'Trade', parentId: 'C1', aliases: ['B2B'] }]);
  const { file, name } = await downloadLabels();
  assert.match(name, /^labels-\d{4}-\d{2}-\d{2}\.csv$/);
  assert.deepEqual((await file!.text()).replace(/^\uFEFF/, '').split('\r\n'), [
    '"Label","Code","Name","Parent","Aliases","Status"',
    '"Class","C1","Retail","","",""', '"Class","C2","Online","","","archived"', '"Class","C10","Trade","C1","B2B",""',
  ]);
});

test('labels in: the values go to the server in the command\'s chunks of 450 (1,000 values: 450, 450, 100)', async () => {
  setComponentWorkspace('owner', 'USD');
  const calls = stubFetchWithBodies(200, { ok: true });
  const rows = Array.from({ length: 1000 }, (_, i) => ({ row: i + 2, label: 'Class', name: `Value ${i + 1}` }));
  const plan = planLabelImport(rows, DEFAULT_WORKSPACE_DIMENSIONS, []);
  assert.deepEqual([plan.create[0].id, plan.create[999].id], ['C1', 'C1000']);
  await applyLabelImport(useAuthStore.getState().currentWorkspaceId!, plan, DEFAULT_WORKSPACE_DIMENSIONS);
  await waitFor(() => assert.ok(calls.length >= 3));
  const sent = calls.filter(call => call.url.includes('/api/v1/commands/workspace.dimensionnodes'));
  assert.deepEqual(sent.map(call => (call.body as { input: { nodes: unknown[] } }).input.nodes.length), [450, 450, 100]);
  assert.equal(calls.some(call => call.url.includes('workspace.dimensionaxes')), false, 'no new label, so the label list is not saved');
});

test('labels out: the download reads the saved values, not the screen\'s copy (capped or still loading); too many is refused', async () => {
  setComponentWorkspace('viewer', 'USD');
  useLedgerStore.setState({ dimensionNodes: [], truncatedCollections: { dimensionNodes: true } } as never);
  const db = fakeBooks(books());
  render(<LabelImportExport io={db.io} onAxesChanged={() => {}} />);
  const { file } = await downloadLabels();
  assert.deepEqual((await file!.text()).replace(/^\uFEFF/, '').split('\r\n').slice(1), ['"Class","C1","Retail","","",""', '"Class","C2","Online","","","archived"']);
  cleanup();
  render(<LabelImportExport io={{ ...db.io, readSaved: async () => null }} onAxesChanged={() => {}} />);
  assert.equal((await downloadLabels()).file, undefined);
  assert.ok(screen.getByText(/more than 10,000 label values, too many for one file\. Nothing was downloaded\./));
});

test('labels in: a check whose codes changed is refused even when its summary did not (Wholesale planned C2, now C3)', async () => {
  // the screen knows only C1 Retail, so the check plans Wholesale as C2; meanwhile C2 became Online (active)
  setComponentWorkspace('owner', 'USD');
  useLedgerStore.setState({ dimensionNodes: [books()[0]], truncatedCollections: {} } as never);
  const db = fakeBooks([books()[0], { id: 'C2', dimensionId: 'class', description: 'Online' }]);
  render(<LabelImportExport io={db.io} onAxesChanged={() => {}} />);
  await chooseFile('Label,Name\nClass,Wholesale\n');
  assert.match((await screen.findByTestId('label-import-check')).textContent || '', /1 new value, 0 rows already here/);
  fireEvent.click(screen.getByRole('button', { name: 'Import' }));
  await screen.findByText(/The labels changed since the check, so nothing was imported/);
  assert.deepEqual(db.writes, [], 'C2 Online was not written over');
  fireEvent.click(screen.getByRole('button', { name: 'Import' }));
  await screen.findByText(/Imported from labels\.csv: 1 new value/);
  assert.deepEqual(db.writes, ['values: class/C3/active']);
});

test('labels in: undo leaves the label type when the entries are not all loaded, and says why', async () => {
  const { writes } = show('owner');
  await chooseFile('Label,Name\nRegion,North\n');
  fireEvent.click(await screen.findByRole('button', { name: 'Import' }));
  await screen.findByText(/Imported from labels\.csv: 1 new label \(Region\), 1 new value/);
  fireEvent.click(screen.getByRole('button', { name: 'Undo this import' }));
  await screen.findByText('Import undone: 1 value archived; kept the label(s) region, which other values or records may still use.');
  assert.deepEqual(writes.slice(2), ['values: region/R1/archived'], 'the value is archived and the label list is not saved again');
});

test('labels in: an undo that finishes after the user moved to other books changes nothing there', async () => {
  const db = show('owner');
  await chooseFile('Label,Name\nClass,Wholesale\n');
  fireEvent.click(await screen.findByRole('button', { name: 'Import' }));
  await screen.findByText(/Imported from labels\.csv/);
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  const readSaved = db.io.readSaved;
  db.io.readSaved = async () => { await gate; return readSaved(); };
  const before = useLedgerStore.getState().dimensionNodes;
  const writesBefore = db.writes.length;
  fireEvent.click(screen.getByRole('button', { name: /Undo this import/ }));
  act(() => { useAuthStore.setState({ currentWorkspaceId: 'other-books' }); });
  await act(async () => { release(); await new Promise(resolve => setTimeout(resolve, 50)); });
  assert.equal(db.writes.length, writesBefore, 'nothing archived from the other books\' screen');
  assert.equal(useLedgerStore.getState().dimensionNodes, before);
  assert.equal(screen.queryByText(/Import undone/), null);
});

test('labels in: a check that planned a new value is refused when the fresh read brings that value back instead', async () => {
  // the screen knows only C1, so the check plans Wholesale as a new C2; the books already have C2 Wholesale, archived
  setComponentWorkspace('owner', 'USD');
  useLedgerStore.setState({ dimensionNodes: [books()[0]], truncatedCollections: {} } as never);
  const db = fakeBooks([books()[0], { id: 'C2', dimensionId: 'class', description: 'Wholesale', status: 'archived' }]);
  render(<LabelImportExport io={db.io} onAxesChanged={() => {}} />);
  await chooseFile('Label,Name\nClass,Wholesale\n');
  assert.match((await screen.findByTestId('label-import-check')).textContent || '', /1 new value, 0 rows already here/);
  fireEvent.click(screen.getByRole('button', { name: 'Import' }));
  await screen.findByText(/The labels changed since the check, so nothing was imported/);
  assert.deepEqual(db.writes, []);
  assert.match(screen.getByTestId('label-import-check').textContent || '', /0 new values, 1 archived value brought back/);
});
