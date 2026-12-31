/**
 * ARCH-2 step 3a: the project pipeline matched a line to a Project only when the line's old `project` field held the
 * Project's id. Since step 1 a line labelled through the project node holds the node id there (and in its map), so
 * the pipeline's "Spent" left it out. It now uses the same matcher as the Projects screen (lib/projectLines).
 */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import ProjectPipeline from '../areas/work/ui/ProjectPipeline';
import { useProjectResults } from '../areas/work/ui/useProjectResults';
import { isProjectLine } from '../areas/work/domain/projectLines';
import { useLedgerStore } from '../stores/useLedgerStore';
import { setComponentWorkspace } from './helpers/componentFixtures';
import type { DimensionNode, Project, TransactionLine } from '../types';
import { makeTransaction } from './fixtures';

const nodes = [{ id: 'P1', dimensionId: 'project', description: 'Website', status: 'active' } as DimensionNode];
const project = { id: 'proj_1', workspaceId: 'w', name: 'Website', status: 'active', type: 'general', budgetCents: 100000 } as Project;
const nodeLine = { id: 'a', accountId: 'x', accountName: 'Software expense', amountCents: 2500, project: 'P1', dimensions: { project: 'P1' } } as TransactionLine;

afterEach(() => { cleanup(); });

test('a line labelled with the project node belongs to the Project of that name', () => {
  assert.equal(isProjectLine(nodeLine, project, nodes), true);
  assert.equal(isProjectLine({ ...nodeLine, project: 'proj_1', dimensions: {} }, project, []), true, 'by id in the old field');
  assert.equal(isProjectLine({ ...nodeLine, project: undefined, dimensions: { project: 'Website' } }, project, []), true, 'by name in the map');
  assert.equal(isProjectLine(nodeLine, project, []), false, 'a node id needs the nodes to resolve');
  assert.equal(isProjectLine({ ...nodeLine, project: 'P2', dimensions: { project: 'P2' } }, project, nodes), false);
});

test('the pipeline counts a node-labelled expense line in the project\'s Spent', () => {
  setComponentWorkspace('owner', 'USD');
  const tx = makeTransaction({ id: 't1', workspaceId: 'w', date: '2026-05-01', description: 'Hosting', totalAmountCents: 2500, status: 'completed',
    lines: [nodeLine, { id: 'b', accountId: 'bank', accountName: 'Checking', amountCents: -2500 } as TransactionLine] });
  useLedgerStore.setState({ transactions: [tx], dimensionNodes: nodes });
  const Board = () => <ProjectPipeline projects={[project]} projectStats={useProjectResults([project]).results} onUpdateProject={async () => {}} />;
  const { container } = render(<Board />);
  const text = container.textContent || '';
  assert.match(text, /Spent\s*\$25\.00/);
});
