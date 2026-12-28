/**
 * C-66: name and reuse a list's filters, per user — the invoices, bills and payments lists.
 *
 * Three contracts:
 *  - one save/apply/delete round trip on each of the three lists, restoring the list's real
 *    filter controls (search on all three, plus the bills' waiting-approval toggle);
 *  - storage is keyed per user + workspace + list, so two people on one browser stay apart;
 *  - the file is read defensively: duplicate or malformed entries are dropped, not rendered.
 */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import ListSavedFiltersMenu from '../components/ui/ListSavedFiltersMenu';
import Sales from '../components/sales/Sales';
import Purchases from '../components/purchases/Purchases';
import PaymentsView from '../components/finance/PaymentsView';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import {
  MAX_SAVED_LIST_FILTERS,
  listSavedFiltersKey,
  parseListSavedFilters,
  pruneFilterPayload,
  saveListFilterEntry,
} from '../lib/listSavedFilters';
import { makeBill, makeCustomer, makeInvoice, makePayment, makeVendor } from './fixtures';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { stubFetch } from './helpers/dom';

const storedAt = (list: string, user = 'test-user', workspace = 'component-workspace') =>
  parseListSavedFilters(localStorage.getItem(listSavedFiltersKey(user, workspace, list)));

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  window.history.replaceState(null, '', '');
});

describe('C-66 saved filter storage', () => {
  test('the key separates user, workspace and list', () => {
    const base = listSavedFiltersKey('u1', 'w1', 'invoices');
    assert.notEqual(base, listSavedFiltersKey('u2', 'w1', 'invoices'));
    assert.notEqual(base, listSavedFiltersKey('u1', 'w2', 'invoices'));
    assert.notEqual(base, listSavedFiltersKey('u1', 'w1', 'bills'));
    assert.equal(base, listSavedFiltersKey('u1', 'w1', 'invoices'));
  });

  test('parse keeps valid entries and drops duplicates, wrong versions and empty payloads', () => {
    const good = { version: 1, filters: [
      { name: 'Alpha', payload: { search: 'acme' }, createdAt: '2026-12-07T00:00:00.000Z' },
      { name: 'alpha', payload: { search: 'second' }, createdAt: '' }, // case-insensitive duplicate
      { name: 'Held', payload: { heldOnly: 'true' }, createdAt: '' },
      { name: 'Nothing', payload: { search: '' }, createdAt: '' }, // nothing left to reuse
      { name: 'x'.repeat(61), payload: { search: 'long' }, createdAt: '' }, // over the name cap
      { name: 'Bad', payload: { search: 42 as unknown as string }, createdAt: '' }, // not a string
      { name: 'Held again', payload: { heldOnly: 'true' }, createdAt: '' },
    ] };
    const parsed = parseListSavedFilters(JSON.stringify(good));
    assert.deepEqual(parsed.map(row => row.name), ['Alpha', 'Held', 'Held again']);
    assert.equal(parseListSavedFilters(JSON.stringify({ version: 2, filters: [] })).length, 0);
    assert.equal(parseListSavedFilters('not json').length, 0);
    assert.equal(parseListSavedFilters(null).length, 0);
  });

  test('parse keeps what two joined browsers hold, up to a hundred, and prune drops empty or foreign keys', () => {
    const filters = Array.from({ length: 120 }, (_, index) => ({
      name: `Filter ${index}`, payload: { search: `s${index}` }, createdAt: '',
    }));
    assert.equal(parseListSavedFilters(JSON.stringify({ version: 1, filters })).length, 100);
    assert.deepEqual(pruneFilterPayload({ search: '', heldOnly: 'true', 'Bad-Key': 'x', note: 'ok' }), { heldOnly: 'true', note: 'ok' });
  });

  test('a save is refused without a name, without filters, on a duplicate and when full', () => {
    assert.deepEqual(saveListFilterEntry([], '  ', { search: 'x' }), { ok: false, reason: 'empty-name' });
    assert.deepEqual(saveListFilterEntry([], 'Name', { search: '' }), { ok: false, reason: 'empty' });
    assert.deepEqual(saveListFilterEntry([{ name: 'Taken', payload: { search: 'a' }, createdAt: '' }], 'taken', { search: 'b' }), { ok: false, reason: 'duplicate' });
    const full = Array.from({ length: MAX_SAVED_LIST_FILTERS }, (_, index) => ({
      name: `F${index}`, payload: { search: 'x' }, createdAt: '',
    }));
    assert.deepEqual(saveListFilterEntry(full, 'One more', { search: 'y' }), { ok: false, reason: 'full' });
    assert.equal(saveListFilterEntry([], 'Fresh', { search: 'ok' }).ok, true);
  });
});

describe('C-66 saved filters menu', () => {
  const mountMenu = (current: Record<string, string>) => {
    const applied: Record<string, string>[] = [];
    const view = render(
      <ListSavedFiltersMenu listId="invoices" current={current} onApply={payload => applied.push(payload)} />,
    );
    return { applied, view };
  };
  const nameField = () => screen.getByLabelText('Name these filters') as HTMLInputElement;
  const saveAs = (name: string) => {
    fireEvent.change(nameField(), { target: { value: name } });
    fireEvent.click(screen.getByRole('button', { name: /Save current/ }));
  };

  test('one person never sees another person saved names', () => {
    setComponentWorkspace();
    const { applied } = mountMenu({ search: 'acme' });
    openAsSavedFilters();
    saveAs('My acme search');
    assert.equal(screen.getByRole('button', { name: 'My acme search' }) !== null, true);
    assert.deepEqual(storedAt('invoices').map(row => [row.name, row.payload]), [['My acme search', { search: 'acme' }]]);

    // another person on the same browser and workspace starts empty
    act(() => { useAuthStore.setState({ user: { uid: 'someone-else' } as never }); });
    assert.match(screen.getByRole('button', { name: /^Saved filters/ }).textContent || '', /Saved filters \(0\)/);
    assert.equal(screen.queryByRole('button', { name: 'My acme search' }), null);

    // and the first person's names come back when they do
    act(() => { setComponentWorkspace(); });
    assert.match(screen.getByRole('button', { name: /^Saved filters/ }).textContent || '', /Saved filters \(1\)/);
    openAsSavedFilters();
    fireEvent.click(screen.getByRole('button', { name: 'My acme search' }));
    assert.deepEqual(applied, [{ search: 'acme' }]);
  });

  test('duplicate names and empty filter sets are refused with a status line', () => {
    setComponentWorkspace();
    const { view } = mountMenu({ search: 'acme' });
    openAsSavedFilters();
    saveAs('Acme');
    assert.match(screen.getByRole('status').textContent || '', /Saved\./);
    saveAs('acme');
    assert.match(screen.getByRole('status').textContent || '', /already used/);
    view.rerender(<ListSavedFiltersMenu listId="invoices" current={{ search: '' }} onApply={() => {}} />);
    saveAs('Empty');
    assert.match(screen.getByRole('status').textContent || '', /Set at least one filter/);
    assert.deepEqual(storedAt('invoices').map(row => row.name), ['Acme']);
  });

  test('a refused write never claims Saved and keeps the name typed', () => {
    setComponentWorkspace();
    render(<ListSavedFiltersMenu listId="invoices" current={{ search: 'acme' }} onApply={() => {}} />);
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = () => { throw new Error('quota exceeded'); };
    try {
      openAsSavedFilters();
      fireEvent.change(screen.getByLabelText('Name these filters'), { target: { value: 'Keep me' } });
      fireEvent.click(screen.getByRole('button', { name: /Save current/ }));
      assert.match(screen.getByRole('status').textContent || '', /storage is full or blocked/);
      assert.equal((screen.getByLabelText('Name these filters') as HTMLInputElement).value, 'Keep me', 'the draft name is retained');
      assert.match(screen.getByRole('button', { name: /^Saved filters/ }).textContent || '', /Saved filters \(0\)/, 'nothing was stored');
    } finally {
      Storage.prototype.setItem = original;
    }
  });

  test('the panel is a portaled dialog: Escape from any control, focus back on the trigger', () => {
    setComponentWorkspace();
    render(<ListSavedFiltersMenu listId="invoices" current={{ search: 'acme' }} onApply={() => {}} />);
    const trigger = screen.getByRole('button', { name: /^Saved filters/ }) as HTMLButtonElement;
    trigger.focus();

    openAsSavedFilters();
    const dialog = screen.getByRole('dialog', { name: 'Saved filters' });
    assert.equal(dialog.parentElement, document.body, 'the panel lives outside the clipping list card');

    const saveButton = screen.getByRole('button', { name: /Save current/ });
    saveButton.focus();
    fireEvent.keyDown(saveButton, { key: 'Escape' });
    assert.equal(screen.queryByRole('dialog'), null, 'Escape from an inner control closes the panel');
    assert.equal(document.activeElement, trigger, 'focus returns to the trigger');

    openAsSavedFilters();
    fireEvent.change(screen.getByLabelText('Name these filters'), { target: { value: 'Acme only' } });
    fireEvent.click(screen.getByRole('button', { name: /Save current/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Acme only' }));
    assert.equal(screen.queryByRole('dialog'), null, 'applying closes the panel');
    assert.equal(document.activeElement, trigger, 'focus returns to the trigger after apply');
  });
});

describe('C-66 on the three lists', () => {
  test('invoices: save the search, clear it, reuse the saved filter', () => {
    stubFetch(404);
    setComponentWorkspace();
    useUIStore.setState({ language: 'en', activeTab: 'sales', focusRecord: null, newRecord: null });
    window.history.replaceState(null, '', '#sales');
    markComponentCollectionsLoaded('accounts', 'auditLogs', 'bills', 'creditNotes', 'customers', 'invoices', 'inventory', 'payments', 'recurring', 'taxRates', 'vendors');
    useLedgerStore.setState({
      customers: [
        makeCustomer({ id: 'c1', workspaceId: 'component-workspace', name: 'Alpha Corp' }),
        makeCustomer({ id: 'c2', workspaceId: 'component-workspace', name: 'Beta LLC' }),
      ],
      invoices: [
        makeInvoice({ id: 'i1', workspaceId: 'component-workspace', number: 'INV-1', customerId: 'c1' }),
        makeInvoice({ id: 'i2', workspaceId: 'component-workspace', number: 'INV-2', customerId: 'c2' }),
      ],
      bills: [], vendors: [], payments: [], accounts: [], creditNotes: [], estimates: [],
      recurring: [], auditLogs: [], inventory: [], taxRates: [],
    });
    render(<Sales />);
    const search = screen.getByPlaceholderText('Search invoices by customer or number...') as HTMLInputElement;

    fireEvent.change(search, { target: { value: 'INV-1' } });
    assert.equal(screen.queryByText('INV-2'), null, 'the other invoice is filtered out');

    openAsSavedFilters();
    saveNamed('First invoice');
    assert.deepEqual(storedAt('invoices').map(row => [row.name, row.payload]), [['First invoice', { search: 'INV-1' }]]);

    fireEvent.change(search, { target: { value: '' } });
    assert.ok(screen.getByText('INV-2'), 'clearing the search shows every invoice again');

    openAsSavedFilters();
    fireEvent.click(screen.getByRole('button', { name: 'First invoice' }));
    assert.equal(search.value, 'INV-1', 'the saved search is back on the input');
    assert.equal(screen.queryByText('INV-2'), null, 'and it filters the list again');

    openAsSavedFilters();
    fireEvent.click(screen.getByRole('button', { name: 'Delete saved filter First invoice' }));
    assert.equal(storedAt('invoices').length, 0, 'deleting writes through to storage');
  });

  test('bills: the waiting-approval toggle and the search are saved and reused together', () => {
    stubFetch(404);
    setComponentWorkspace();
    useUIStore.setState({ language: 'en', activeTab: 'purchases', focusRecord: null, newRecord: null });
    window.history.replaceState(null, '', '#purchases');
    markComponentCollectionsLoaded('accounts', 'auditLogs', 'bills', 'creditNotes', 'customers', 'invoices', 'inventory', 'payments', 'recurring', 'taxRates', 'vendors');
    useLedgerStore.setState({
      bills: [
        makeBill({ id: 'b-alpha', workspaceId: 'component-workspace', number: 'B-ALPHA', vendorName: 'Alpha Supplies', status: 'draft', amountCents: 10000 }),
        makeBill({ id: 'b-beta', workspaceId: 'component-workspace', number: 'B-BETA', vendorName: 'Beta Goods', status: 'draft', amountCents: 10000 }),
        makeBill({ id: 'b-held', workspaceId: 'component-workspace', number: 'H-1', vendorName: 'Held Vendor', status: 'pending', amountCents: 750000, splits: [{ amountCents: 750000, accountId: 'exp-1', description: 'Big' }] }),
      ],
      vendors: [makeVendor({ id: 'v1', workspaceId: 'component-workspace', name: 'Alpha Supplies' })],
      customers: [], invoices: [], payments: [], accounts: [], creditNotes: [], estimates: [],
      recurring: [], auditLogs: [], inventory: [], taxRates: [],
    });
    render(<Purchases />);
    const search = screen.getByPlaceholderText('Search bills...') as HTMLInputElement;
    const heldToggle = screen.getByRole('button', { name: 'Waiting for approval only (1)' });

    fireEvent.change(search, { target: { value: 'Alpha' } });
    fireEvent.click(heldToggle);
    assert.equal(heldToggle.getAttribute('aria-pressed'), 'true');

    openAsSavedFilters();
    saveNamed('Alpha under approval');
    assert.deepEqual(
      storedAt('bills').map(row => [row.name, row.payload]),
      [['Alpha under approval', { search: 'Alpha', heldOnly: 'true' }]],
    );

    fireEvent.change(search, { target: { value: '' } });
    fireEvent.click(heldToggle);
    assert.equal(heldToggle.getAttribute('aria-pressed'), 'false');
    assert.ok(screen.getByRole('button', { name: 'Open bill B-BETA' }), 'both regular bills are back');

    openAsSavedFilters();
    fireEvent.click(screen.getByRole('button', { name: 'Alpha under approval' }));
    assert.equal(search.value, 'Alpha', 'the saved search is restored');
    assert.equal(heldToggle.getAttribute('aria-pressed'), 'true', 'and so is the waiting-approval toggle');
  });

  test('payments: a saved search comes back after the list is cleared', () => {
    stubFetch(404);
    setComponentWorkspace();
    useUIStore.setState({ language: 'en', activeTab: 'payments' });
    markComponentCollectionsLoaded('accounts', 'payments');
    useLedgerStore.setState({
      payments: [
        makePayment({ id: 'p1', workspaceId: 'component-workspace', contactName: 'Alpha Trading', date: '2026-05-02' }),
        makePayment({ id: 'p2', workspaceId: 'component-workspace', contactName: 'Beta Freight', date: '2026-05-01' }),
      ],
      invoices: [], bills: [], customers: [], vendors: [], accounts: [], creditNotes: [],
      recurring: [], auditLogs: [], inventory: [], taxRates: [],
    });
    render(<PaymentsView />);
    const search = screen.getByLabelText('Search payments by entity, method, or reference') as HTMLInputElement;

    fireEvent.change(search, { target: { value: 'Alpha' } });
    assert.equal(screen.queryByText('Beta Freight'), null, 'the other payment is filtered out');

    openAsSavedFilters();
    saveNamed('Alpha receipts');
    assert.deepEqual(storedAt('payments').map(row => [row.name, row.payload]), [['Alpha receipts', { search: 'Alpha' }]]);

    fireEvent.change(search, { target: { value: '' } });
    assert.ok(screen.getByText('Beta Freight'), 'clearing the search shows every payment again');

    openAsSavedFilters();
    fireEvent.click(screen.getByRole('button', { name: 'Alpha receipts' }));
    assert.equal(search.value, 'Alpha');
    assert.equal(screen.queryByText('Beta Freight'), null);
  });
});

function openAsSavedFilters(): void {
  const trigger = screen.getByRole('button', { name: /^Saved filters/ });
  if (trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger);
}

function saveNamed(name: string): void {
  fireEvent.change(screen.getByLabelText('Name these filters'), { target: { value: name } });
  fireEvent.click(screen.getByRole('button', { name: /Save current/ }));
  const dialog = screen.getByRole('dialog', { name: 'Saved filters' });
  assert.match(within(dialog).getByRole('status').textContent || '', /Saved\./);
}
