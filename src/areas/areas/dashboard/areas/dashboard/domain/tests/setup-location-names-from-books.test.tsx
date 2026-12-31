import './helpers/dom';
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { stubFetchWithBodies } from './helpers/dom';
import { setComponentWorkspace, markComponentCollectionsLoaded } from './helpers/componentFixtures';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import SetupWizard from '../components/onboarding/SetupWizard';

const SHOPS = ['Harbour Gate', 'Mill Square', 'Station Arcade', 'Orchard Row', 'Lantern Yard'];

beforeEach(() => {
  stubFetchWithBodies(200, { status: 'success' });
  setComponentWorkspace('owner');
  useLedgerStore.setState({
    accounts: [],
    transactions: [],
    dimensionNodes: SHOPS.map((description, i) => ({ id: `LOC-${i + 1}`, dimensionId: 'location', description, status: 'active' })),
  });
  markComponentCollectionsLoaded('accounts', 'transactions');
  useDataNeedsStore.setState({ loadedWorkspaceId: 'component-workspace' });
});
afterEach(() => cleanup());

test('five shop names already in the books are filled in once and not typed again', async () => {
  const calls = stubFetchWithBodies(200, { status: 'success' });
  render(<SetupWizard onStarted={() => {}} onDone={() => {}} />);
  fireEvent.click(screen.getByLabelText('Shop'));
  const names = screen.getByLabelText('Location: names (optional)') as HTMLInputElement;
  assert.equal(names.value, SHOPS.join(', '));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next' })); });
  const made = calls.filter(c => c.url.includes('/commands/workspace.dimensionnode'));
  assert.equal(made.length, 0, 'names already in the books are not made twice');
  const axes = calls.find(c => c.url.includes('/commands/workspace.dimensionaxes'))?.body as { input: { dimensions: Array<{ id: string }> } } | undefined;
  assert.deepEqual(axes?.input.dimensions.map(d => d.id), ['location']);
});
