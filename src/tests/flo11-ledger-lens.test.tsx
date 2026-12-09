import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import TwoLensesLedger from '../components/ledger/TwoLensesLedger';
import { useUIStore } from '../stores/useUIStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount } from './fixtures';
import { stubFetch } from './helpers/dom';

afterEach(() => { cleanup(); useUIStore.setState({ focusRecord: null, newRecord: null }); });
test('account links enter accountant lens and reveal their chart row, while other visits start in owner lens', async () => {
  stubFetch(404); setComponentWorkspace(); markComponentCollectionsLoaded('accounts', 'transactions');
  useUIStore.setState({ focusRecord: null, newRecord: null });
  useLedgerStore.setState({ accounts: [makeChartAccount({ id: 'a1', workspaceId: 'component-workspace', name: 'Linked account' })], transactions: [] });
  render(<TwoLensesLedger />);
  assert.ok(screen.getByText('Owner Lens').closest('button')?.className.includes('bg-gradient'));
  act(() => useUIStore.getState().openRecord({ type: 'account', id: 'a1' }));
  await waitFor(() => assert.equal(document.getElementById('record-account-a1')?.getAttribute('aria-current'), 'true'));
  assert.ok(screen.getByText('Accountant Lens').closest('button')?.className.includes('bg-gradient'));
});
