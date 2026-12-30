/** SF-56: the Tasks page and Watching can choose a lead or a deal, and their record list is filled. */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import TasksView from '../areas/work/ui/TasksView';
import WatchingPanel from '../components/collaboration/WatchingPanel';
import { useLedgerStore } from '../stores/useLedgerStore';
import { setComponentWorkspace } from './helpers/componentFixtures';

const realFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  useLedgerStore.setState({ leads: [], deals: [] } as never);
});

const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

function seedChoices() {
  setComponentWorkspace('owner', 'USD');
  useLedgerStore.setState({
    leads: [
      { id: 'lead-1', workspaceId: 'component-workspace', name: 'Dana Levi', companyName: 'Northwind Ltd', createdAt: '2026-12-02T00:00:00.000Z' },
      { id: 'lead-2', workspaceId: 'component-workspace', name: 'Older Lead', createdAt: '2026-12-01T00:00:00.000Z' },
    ],
    deals: [
      { id: 'deal-1', workspaceId: 'component-workspace', title: 'Office refit', createdAt: '2026-12-03T00:00:00.000Z', updatedAt: '2026-12-03T00:00:00.000Z' },
      { id: 'deal-2', workspaceId: 'component-workspace', title: 'Older deal', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' },
    ],
  } as never);
}

const optionLabels = (select: HTMLSelectElement) => [...select.options].map(option => option.textContent || '');

test('the Tasks page offers the loaded leads and deals as record choices', async () => {
  seedChoices();
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/tasks/watching')) return answer({ status: 'success', watches: [] });
    if (url.includes('/tasks')) return answer({ status: 'success', tasks: [], people: [] });
    return answer({ status: 'success' });
  }) as typeof fetch;
  render(<TasksView />);
  await waitFor(() => assert.ok(screen.getByRole('heading', { name: 'Tasks' })));
  const about = screen.getByLabelText('About') as HTMLSelectElement;
  fireEvent.change(about, { target: { value: 'lead' } });
  const leadSelect = screen.getByLabelText('Which one') as HTMLSelectElement;
  assert.ok(optionLabels(leadSelect).includes('Lead Northwind Ltd'), `lead choices: ${optionLabels(leadSelect).join(', ')}`);
  fireEvent.change(about, { target: { value: 'deal' } });
  const dealSelect = screen.getByLabelText('Which one') as HTMLSelectElement;
  assert.ok(optionLabels(dealSelect).includes('Deal Office refit'), `deal choices: ${optionLabels(dealSelect).join(', ')}`);
});

test('Watching offers the loaded leads and deals as record choices', async () => {
  seedChoices();
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/tasks/watching')) return answer({ status: 'success', watches: [] });
    return answer({ status: 'success', tasks: [], people: [] });
  }) as typeof fetch;
  render(<WatchingPanel />);
  fireEvent.click(screen.getByText(/Records I watch/));
  await waitFor(() => assert.ok(screen.getByText('You are not watching anything.')));
  const kind = screen.getByLabelText('Watch') as HTMLSelectElement;
  fireEvent.change(kind, { target: { value: 'lead' } });
  const leadSelect = screen.getByLabelText('Which one') as HTMLSelectElement;
  assert.ok(optionLabels(leadSelect).includes('Lead Northwind Ltd'), `lead choices: ${optionLabels(leadSelect).join(', ')}`);
  fireEvent.change(kind, { target: { value: 'deal' } });
  const dealSelect = screen.getByLabelText('Which one') as HTMLSelectElement;
  assert.ok(optionLabels(dealSelect).includes('Deal Office refit'), `deal choices: ${optionLabels(dealSelect).join(', ')}`);
});
