import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import Sales from '../components/sales/Sales';
import Purchases from '../components/purchases/Purchases';
import { useUIStore } from '../stores/useUIStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useAuthStore } from '../stores/useAuthStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { setComponentWorkspace, markComponentCollectionsLoaded } from './helpers/componentFixtures';
import { makeCustomer, makeVendor } from './fixtures';
import { stubFetch } from './helpers/dom';

const originalFetch = globalThis.fetch;
beforeEach(() => {
  stubFetch(404); setComponentWorkspace('owner');
  markComponentCollectionsLoaded('accounts', 'auditLogs', 'bills', 'creditNotes', 'customers', 'invoices', 'inventory', 'payments', 'recurring', 'taxRates', 'vendors');
  useLedgerStore.setState({ customers: [makeCustomer({ id: 'c1', name: 'Acme', workspaceId: 'component-workspace' })], vendors: [makeVendor({ id: 'v1', name: 'Power Co', workspaceId: 'component-workspace' })], invoices: [], bills: [], payments: [], accounts: [], creditNotes: [], recurring: [], truncatedCollections: {} });
  useUIStore.setState({ language: 'en', focusRecord: null, newRecord: null });
});
afterEach(() => { cleanup(); globalThis.fetch = originalFetch; useUIStore.setState({ focusRecord: null }); window.history.replaceState(null, '', '#dashboard'); });

for (const [type, tab, id, name] of [['customer', 'sales', 'c1', 'Acme'], ['vendor', 'purchases', 'v1', 'Power Co']] as const) {
  test(`FLO-11: ${type} answer link opens the record and back clears the hash`, () => {
    act(() => useUIStore.getState().openRecord({ type, id }));
    assert.equal(window.location.hash, `#${tab}/${type}/${id}`);
    render(type === 'customer' ? <Sales /> : <Purchases />);
    assert.ok(screen.getByRole('heading', { name, level: 1 }));
    fireEvent.click(screen.getByRole('button', { name: type === 'customer' ? 'Back to Customers' : 'Back to Vendors' }));
    assert.equal(useUIStore.getState().focusRecord, null);
    assert.equal(window.location.hash, `#${tab}`);
  });

  test(`FLO-11: ${type} links do not expose old-workspace data or claim a capped list is complete`, () => {
    act(() => useUIStore.getState().openRecord({ type, id }));
    const view = render(type === 'customer' ? <Sales /> : <Purchases />);
    assert.ok(screen.getByRole('heading', { name, level: 1 }));
    act(() => useAuthStore.setState({ currentWorkspaceId: 'other-workspace' }));
    assert.equal(screen.queryByRole('heading', { name, level: 1 }), null);
    assert.ok(screen.getByText(`Loading ${type}…`));
    act(() => { useDataNeedsStore.setState({ loadedWorkspaceId: 'other-workspace' }); useLedgerStore.setState({ truncatedCollections: { [type === 'customer' ? 'customers' : 'vendors']: true } }); });
    assert.equal(screen.queryByRole('heading', { name, level: 1 }), null);
    assert.ok(screen.getByText(`Loading ${type}…`), 'the missing record is checked directly without exposing the old workspace');
    view.unmount();
  });
}

test('FLO-11: guest transition cannot reveal an old customer from the prior workspace', () => {
  act(() => useUIStore.getState().openRecord({ type: 'customer', id: 'c1' }));
  render(<Sales />);
  assert.ok(screen.getByRole('heading', { name: 'Acme', level: 1 }));
  act(() => useAuthStore.setState({ user: null, isGuest: true, currentWorkspaceId: 'guest' }));
  assert.equal(screen.queryByRole('heading', { name: 'Acme', level: 1 }), null);
  assert.ok(screen.getByText('Loading customer…'));
  act(() => useDataNeedsStore.setState({ loadedWorkspaceId: 'guest', loaded: {} }));
  assert.ok(screen.getByText('Loading customer…'));
  act(() => useDataNeedsStore.setState({ loaded: { customers: true } }));
  assert.equal(screen.queryByRole('heading', { name: 'Acme', level: 1 }), null);
  assert.ok(screen.getByRole('heading', { name: 'Customer not found' }));
});
