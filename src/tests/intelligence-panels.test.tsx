import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ProjectProfitMatrix } from '../components/intelligence/ProjectProfitMatrix';
import { D3LedgerVisualizer } from '../components/intelligence/D3LedgerVisualizer';
import { setComponentWorkspace } from './helpers/componentFixtures';

globalThis.ResizeObserver = window.ResizeObserver;

afterEach(cleanup);

test('profit matrix shows empty state, then mixed-language project names and original margins', () => {
  const onAction = () => {};
  const view = render(<ProjectProfitMatrix projectStats={[]} onAction={onAction} />);
  assert.ok(view.getByText(/No entries carry a project yet/));
  view.rerender(<ProjectProfitMatrix projectStats={[{ id: 'p1', name: 'Project ירושלים', profit: 120, margin: 40, expense: 180 }]} onAction={onAction} />);
  assert.ok(view.getByText('Project ירושלים'));
  assert.ok(view.getByText('40.0% Margin'));
  assert.ok(view.getByText('EFFICIENT'));
  assert.equal(view.queryByText(/No entries carry a project yet/), null);
});

test('profit matrix chart selects projects by keyboard, filters on Enter, and clears on Escape', () => {
  setComponentWorkspace('owner', 'USD');
  const calls: Array<{ action: string; payload: unknown }> = [];
  render(<ProjectProfitMatrix
    projectStats={[
      { id: 'p1', name: 'Alpha', profit: 120, margin: 40, expense: 180 },
      { id: 'p2', name: 'Beta', profit: 300, margin: 50, expense: 300 },
    ]}
    onAction={(action, payload) => calls.push({ action, payload })} />);
  const chart = screen.getByRole('region', { name: 'Income and profit per project keyboard chart' });
  assert.equal(chart.getAttribute('tabindex'), '0');
  chart.focus();
  fireEvent.keyDown(chart, { key: 'ArrowRight' });
  fireEvent.keyDown(chart, { key: 'ArrowRight' });
  assert.match(screen.getByRole('status').getAttribute('aria-label') || '', /Beta/);
  fireEvent.keyDown(chart, { key: 'Enter' });
  assert.deepEqual(calls, [{ action: 'filter_project', payload: { projectId: 'p2' } }]);
  fireEvent.keyDown(chart, { key: 'Escape' });
  assert.equal(screen.queryByRole('status'), null);
});

test('the keyboard-selected project has an accessible name with its profit value and unit', () => {
  setComponentWorkspace('owner', 'USD');
  render(<ProjectProfitMatrix
    projectStats={[{ id: 'p1', name: 'Project ירושלים', profit: 120, margin: 40, expense: 180 }]} onAction={() => {}} />);
  const chart = screen.getByRole('region', { name: 'Income and profit per project keyboard chart' });
  chart.focus();
  fireEvent.keyDown(chart, { key: 'ArrowRight' });
  assert.ok(screen.getByRole('status', { name: 'Project ירושלים: Profit $120.00' }));
});

test('D3 visualizer renders its transaction-volume panel with an empty ledger', () => {
  const view = render(<D3LedgerVisualizer data={[]} />);
  assert.ok(view.getByText('Recent Transaction Volume'));
  assert.ok(view.getByText('Hover series peaks to scope ledger context'));
});
