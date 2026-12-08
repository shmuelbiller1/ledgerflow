/**
 * Labels in (AI #5 batch): a label file is planned whole (dry run), written in one go, and taken back by undo.
 * Every expected value below is worked out by hand from the file next to it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { LABEL_VALUES_EXPORT_HEADERS, labelValueKey, labelValuesCsvRows, planLabelImport, readLabelCsv } from '../lib/labelImport';
import { applyLabelImport, LabelImportError, undoLabelImport, type LabelWrites } from '../lib/labelImportApply';
import { toCsv } from '../lib/csvExport';
import { DEFAULT_WORKSPACE_DIMENSIONS } from '../lib/dimensionUtils';
import type { DimensionDefinition, DimensionNode } from '../types';

const axes = DEFAULT_WORKSPACE_DIMENSIONS; // category, world, class, location, project
const books: DimensionNode[] = [
  { id: 'C1', dimensionId: 'class', description: 'Retail' },
  { id: 'C2', dimensionId: 'class', description: 'Online', status: 'archived' },
];

const FILE = [
  'Label,Code,Name,Parent,Aliases', //  1
  'Class,,Retail,,', //                 2  already there (C1): unchanged
  'class,,Wholesale,,Bulk; Trade', //   3  new: the next C code after C1, C2 is C3
  'CLASS,,Online,,', //                 4  archived C2 comes back
  'Region,N,North,,', //                5  new label Region, value N
  'Region,N-E,North East,N,', //        6  under N
  'Region,,South,,', //                 7  no code: Region's first R code, R1
  'Class,,Wholesale,,', //              8  named again: unchanged
].join('\n');

test('labels in: the plan adds the new label and values, brings back an archived one, and leaves the rest', () => {
  const plan = planLabelImport(readLabelCsv(FILE), axes, books);
  assert.deepEqual(plan.problems, []);
  assert.deepEqual(plan.addAxes, [{ id: 'region', name: 'Region', sortOrder: 5 }]);
  assert.deepEqual(plan.create, [
    { id: 'C3', dimensionId: 'class', description: 'Wholesale', status: 'active', aliases: ['Bulk', 'Trade'] },
    { id: 'N', dimensionId: 'region', description: 'North', status: 'active' },
    { id: 'N-E', dimensionId: 'region', description: 'North East', status: 'active', parentId: 'N' },
    { id: 'R1', dimensionId: 'region', description: 'South', status: 'active' },
  ]);
  assert.deepEqual(plan.reactivate, [{ id: 'C2', dimensionId: 'class', description: 'Online', status: 'active' }]);
  assert.equal(plan.unchanged, 2, 'rows 2 and 8');
  assert.equal(plan.valueIds.get(labelValueKey('class', 'retail')), 'C1');
  assert.equal(plan.valueIds.get(labelValueKey('region', 'North East')), 'N-E');
  assert.equal(books[1].status, 'archived', 'planning never changes the books it was given');
});

test('labels in: every row that cannot be imported is named, and nothing is planned to be written around it', () => {
  const file = [
    'Name,Label,Code,Parent', //  1  columns in another order
    'Retail,Class,X9,', //        2  Retail is C1 already
    'Other,Class,C1,', //         3  C1 is Retail
    'Lost,,,', //                 4  no label
    ',Class,,', //                5  no value name
    'Kid,Class,,Nowhere', //      6  no such parent
    'Loop A,Class,LA,LB', //      7  LA under LB …
    'Loop B,Class,LB,LA', //      8  … and LB under LA
    'Bad,Class,a/b,', //          9  a code with a slash
  ].join('\n');
  const plan = planLabelImport(readLabelCsv(file), axes, books);
  assert.deepEqual(plan.problems.map(p => p.row), [2, 3, 4, 5, 6, 7, 8, 9]);
  assert.match(plan.problems[0].message, /"Retail" is already a value in Class, with the code "C1"/);
  assert.match(plan.problems[1].message, /the code "C1" is already the value "Retail"/);
  assert.match(plan.problems[4].message, /the parent "Nowhere" is not a value of the same label/);
  assert.match(plan.problems[5].message, /go round in a circle/);
});

test('labels in: the reader takes CRLF, a BOM, quoted line breaks and guarded formulas; it skips archived rows', () => {
  const rows = readLabelCsv('\uFEFFLabel,Name,Aliases,Status\r\nProject,"Tower\r\nNorth",T; TN\r\n\r\nProject,\'=SUM,,\r\nProject,Old,,archived\r\n');
  assert.deepEqual(rows, [
    { row: 2, label: 'Project', name: 'Tower\r\nNorth', aliases: ['T', 'TN'] },
    { row: 5, label: 'Project', name: '=SUM' },
  ]);
  assert.throws(() => readLabelCsv('Kind,Value\nClass,Retail'), /at least the columns Label and Name/);
});

test('labels out → in: the values file reads back as nothing to do, and never revives an archived value', () => {
  const text = toCsv([...LABEL_VALUES_EXPORT_HEADERS], labelValuesCsvRows(axes, [...books, { id: 'C10', dimensionId: 'class', description: 'Trade', parentId: 'C1', aliases: ['B2B', 'Resale'] }]));
  assert.equal(text.split('\r\n')[3], '"Class","C10","Trade","C1","B2B; Resale",""', 'codes in number order: C1, C2, C10');
  const plan = planLabelImport(readLabelCsv(text), axes, [...books, { id: 'C10', dimensionId: 'class', description: 'Trade', parentId: 'C1' }]);
  assert.deepEqual([plan.create.length, plan.reactivate.length, plan.unchanged, plan.problems.length], [0, 0, 2, 0]);
});

function recorder(failOnNodes = false) {
  const calls: Array<{ kind: 'axes' | 'nodes'; value: unknown }> = [];
  const writes: LabelWrites = {
    saveAxes: async (_ws, list) => { calls.push({ kind: 'axes', value: list.map(axis => axis.id) }); },
    saveNodes: async (_ws, list) => {
      if (failOnNodes) throw new Error('Offline');
      calls.push({ kind: 'nodes', value: list.map(node => `${node.dimensionId}/${node.id}/${node.status}`) });
    },
  };
  return { calls, writes };
}

test('labels in: apply writes the label types, then the values; undo archives them and drops the unused label', async () => {
  const plan = planLabelImport(readLabelCsv(FILE), axes, books);
  const { calls, writes } = recorder();
  const undo = await applyLabelImport('ws-1', plan, axes, writes);
  assert.deepEqual(calls, [
    { kind: 'axes', value: ['category', 'world', 'class', 'location', 'project', 'region'] },
    { kind: 'nodes', value: ['class/C3/active', 'region/N/active', 'region/N-E/active', 'region/R1/active', 'class/C2/active'] },
  ]);
  const now: DimensionNode[] = [...books.filter(n => n.id !== 'C2'), ...plan.create, ...plan.reactivate, { id: 'C4', dimensionId: 'class', description: 'Added by hand later' }];
  const axesNow: DimensionDefinition[] = [...axes, ...plan.addAxes];
  calls.length = 0;
  assert.deepEqual(await undoLabelImport(undo, axesNow, now, writes), { keptAxisIds: [] });
  assert.deepEqual(calls, [
    { kind: 'nodes', value: ['class/C3/archived', 'region/N/archived', 'region/N-E/archived', 'region/R1/archived', 'class/C2/archived'] },
    { kind: 'axes', value: ['category', 'world', 'class', 'location', 'project'] },
  ], 'C1 and the later C4 are left alone');
});

test('labels in: undo keeps a label someone has since given another value; a plan with problems writes nothing', async () => {
  const plan = planLabelImport(readLabelCsv(FILE), axes, books);
  const { calls, writes } = recorder();
  const undo = await applyLabelImport('ws-1', plan, axes, writes);
  calls.length = 0;
  const now = [...books, ...plan.create, { id: 'W', dimensionId: 'region', description: 'West, added by hand' }];
  assert.deepEqual(await undoLabelImport(undo, [...axes, ...plan.addAxes], now, writes), { keptAxisIds: ['region'] });
  assert.equal(calls.filter(call => call.kind === 'axes').length, 0);

  const bad = planLabelImport(readLabelCsv('Label,Name\n,Nameless'), axes, books);
  calls.length = 0;
  await assert.rejects(applyLabelImport('ws-1', bad, axes, writes), /Nothing was imported: 1 row/);
  assert.deepEqual(calls, []);
});

test('labels in: a write that stops part-way hands back what to undo', async () => {
  const plan = planLabelImport(readLabelCsv(FILE), axes, books);
  const { writes } = recorder(true);
  const error = await applyLabelImport('ws-1', plan, axes, writes).catch(e => e);
  assert.ok(error instanceof LabelImportError);
  assert.match(error.message, /stopped part-way: Offline/);
  assert.deepEqual(error.undo.addedAxisIds, ['region']);
  assert.equal(error.undo.values.length, 5);
});
