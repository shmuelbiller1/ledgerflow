/**
 * #1477 Q7 (classes): the IIF !CLASS section — the books' Class label, never a list record.
 *
 * The section reads the classes the file names, shows what the books already hold, and writes the
 * missing ones through the same label-import path the QBO/Xero importers use. Nothing is written
 * when the plan refuses: a class with a bad parent is a problem of the whole add.
 */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import ImportIifClasses from '../components/platform/settings/ImportIifClasses';
import { setComponentWorkspace, markComponentCollectionsLoaded } from './helpers/componentFixtures';
import { stubFetch } from './helpers/dom';
import { DEFAULT_WORKSPACE_DIMENSIONS } from '../lib/dimensionUtils';
import type { DimensionDefinition, DimensionNode } from '../types';

const IN_BOOKS_RETAIL: DimensionNode = { id: 'C1', dimensionId: 'class', description: 'Retail', status: 'active' };

/** The saved labels the plan reads (and what the write writes), injected into the component. */
function labelsIo(existing: DimensionNode[] = []) {
  const written = { axes: [] as DimensionDefinition[][], nodes: [] as DimensionNode[][] };
  return {
    written,
    io: {
      canAddLabelType: true,
      readSaved: async () => ({ axes: DEFAULT_WORKSPACE_DIMENSIONS, nodes: [...existing] }),
      writes: {
        saveAxes: async (_ws: string, axes: DimensionDefinition[]) => { written.axes.push(axes); },
        saveNodes: async (_ws: string, nodes: DimensionNode[]) => { written.nodes.push(nodes); },
      },
    },
  };
}

const classes = (rows: Array<{ row: number; name: string; parent?: string }>) =>
  rows.map(({ row, name, parent }) => ({ row, name, parent: parent ?? '', description: '' }));

beforeEach(() => {
  stubFetch(404);
  setComponentWorkspace('owner');
  markComponentCollectionsLoaded('accounts', 'transactions');
});
afterEach(() => cleanup());

test('the classes section lists the file’s classes and adds the values the books lack', async () => {
  const { written, io } = labelsIo([IN_BOOKS_RETAIL]);
  render(<ImportIifClasses
    workspaceId="component-workspace"
    classes={classes([
      { row: 1, name: 'Retail' },
      { row: 2, name: 'Online', parent: 'Retail' },
    ])}
    labelsIo={io}
  />);

  const section = await screen.findByTestId('iif-classes-section');
  // the file’s classes are listed with their parent
  assert.match(within(section).getByText('Online').textContent || '', /Online/);
  assert.match(section.textContent || '', /under Retail/);
  // one of the two classes is already in the books
  await screen.findByText(/1 value missing from the books/i);

  fireEvent.click(screen.getByRole('button', { name: /Add 1 missing class value/i }));
  await act(async () => { await new Promise(r => setTimeout(r, 300)); });

  const saved = written.nodes.flat();
  assert.equal(saved.length, 1, 'only the class the books lack is written');
  assert.equal(saved[0].dimensionId, 'class');
  assert.equal(saved[0].description, 'Online');
  assert.equal(saved[0].parentId, 'C1', 'the parent (Retail, already in the books) is kept');
});

test('a refused plan refuses the whole add: no class is written, the problems are named', async () => {
  const { written, io } = labelsIo([IN_BOOKS_RETAIL]);
  render(<ImportIifClasses
    workspaceId="component-workspace"
    classes={classes([
      { row: 1, name: 'Retail' },
      { row: 2, name: 'Online', parent: 'Nonexistent' },
    ])}
    labelsIo={io}
  />);

  const section = await screen.findByTestId('iif-classes-section');
  await screen.findByText(/cannot be used/i);
  const alert = within(section).getByRole('alert', { name: /cannot be used/i });
  assert.match(alert.textContent || '', /Line 2/);
  assert.match(alert.textContent || '', /parent/);
  // the button stays disabled — a bad parent refuses the whole add
  assert.equal(screen.getByRole('button', { name: /Add|already/i }).hasAttribute('disabled'), true);
  assert.equal(written.nodes.length, 0, 'nothing is written');
});

test('classes the books already hold are not re-added', async () => {
  const { written, io } = labelsIo([IN_BOOKS_RETAIL]);
  render(<ImportIifClasses
    workspaceId="component-workspace"
    classes={classes([
      { row: 1, name: 'Retail' },
      { row: 2, name: 'Retail' },
    ])}
    labelsIo={io}
  />);

  await screen.findByTestId('iif-classes-section');
  await screen.findByText(/^Every class in the file is already in the books\.$/i);
  const button = screen.getByRole('button', { name: /already in the books/i });
  assert.equal(button.hasAttribute('disabled'), true);
  assert.equal(written.nodes.length, 0);
});

test('nothing is rendered when the file carries no classes', () => {
  render(<ImportIifClasses workspaceId="component-workspace" classes={[]} />);
  assert.equal(screen.queryByTestId('iif-classes-section'), null);
});

test('labels that cannot be read are said, and can be read again; nothing claims the classes are there', async () => {
  const { io } = labelsIo([IN_BOOKS_RETAIL]);
  let fail = true;
  const flaky = { ...io, readSaved: async () => { if (fail) throw new Error('The labels are being moved. Try again in a minute.'); return io.readSaved(); } };
  render(<ImportIifClasses workspaceId="component-workspace" classes={classes([{ row: 1, name: 'Online' }])} labelsIo={flaky} />);
  assert.equal(screen.queryByRole('button', { name: /already in the books/i }), null, 'not before they are read');
  await screen.findByText(/being moved/);
  assert.equal(screen.queryByText(/already in the books/i), null);
  fail = false;
  fireEvent.click(screen.getByRole('button', { name: 'Read the labels again' }));
  await screen.findByRole('button', { name: /Add 1 missing class value/i });
});
