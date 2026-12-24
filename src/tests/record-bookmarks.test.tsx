/**
 * EASY-7: the star on a record's own page bookmarks that record. The browser keeps its kind and id only; the name is
 * read from the open books, so no customer name is left behind on a shared computer.
 */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import BookmarksGroup from '../components/layout/BookmarksGroup';
import CustomerRecordPage from '../components/sales/CustomerRecordPage';
import { BOOKMARK_REGISTRY } from '../hooks/useBookmarks';
import { bookmarkKey, bookmarkStorageKey, parseBookmarks, validBookmark } from '../lib/bookmarks';
import { useAuthStore } from '../stores/useAuthStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';

beforeEach(() => {
  localStorage.clear();
  setComponentWorkspace('owner');
  markComponentCollectionsLoaded('customers', 'invoices', 'payments', 'transactions', 'creditNotes', 'estimates');
  useLedgerStore.setState({ customers: [{ id: 'c1', name: 'Cedar Studio', workspaceId: 'component-workspace' }] as never });
  useUIStore.setState({ language: 'en', activeTab: 'sales' as never, focusRecord: null, shownRecord: null });
});
afterEach(cleanup);

test('the star on a customer page keeps that customer, by id only, and opens it again', () => {
  const page = render(<CustomerRecordPage customerId="c1" onBack={() => undefined} />);
  render(<BookmarksGroup expanded />);
  fireEvent.click(screen.getByRole('button', { name: 'Bookmark this page: Customer Cedar Studio' }));
  const kept = localStorage.getItem(bookmarkStorageKey(useAuthStore.getState().user!.uid, 'component-workspace')) || '';
  assert.match(kept, /"id":"c1"/);
  assert.doesNotMatch(kept, /Cedar/, 'the name stays out of the browser');
  assert.ok(screen.getByRole('button', { name: 'Bookmarked: Customer Cedar Studio' }));

  act(() => page.unmount());
  assert.ok(screen.getByRole('button', { name: /^Bookmark this page: Sales/ }), 'away from the record, the star is the page’s again');
  fireEvent.click(screen.getByRole('button', { name: 'Open bookmark Customer Cedar Studio' }));
  assert.deepEqual(useUIStore.getState().focusRecord, { type: 'customer', id: 'c1' });
  act(() => useLedgerStore.setState({ customers: [] }));
  assert.ok(screen.getByRole('button', { name: 'Open bookmark Customer' }), 'without the list it still says what it is');
});

test('a kept value that is not a known record is ignored, and page bookmarks keep the key they had', () => {
  const ok = { tab: 'sales', record: { type: 'invoice', id: 'i1' } };
  assert.deepEqual(validBookmark(ok, BOOKMARK_REGISTRY), ok);
  for (const record of [{ type: 'invoice' }, { type: 'invoice', id: '' }, { type: 'secret', id: 'x' }, { type: 'bill', id: 'b1' }, null, 'i1']) {
    assert.equal(validBookmark({ tab: 'sales', record }, BOOKMARK_REGISTRY), null, JSON.stringify(record));
  }
  assert.equal(bookmarkKey({ tab: 'sales' }), '["sales","",""]');
  assert.equal(parseBookmarks(JSON.stringify({ version: 1, pages: [ok, ok, { tab: 'sales' }] }), BOOKMARK_REGISTRY).length, 2);
});

test('only the lists the bookmarked names are in are loaded', () => {
  const askedFor = (pages: unknown[]) => {
    localStorage.setItem(bookmarkStorageKey(useAuthStore.getState().user!.uid, 'component-workspace'), JSON.stringify({ version: 1, pages }));
    useDataNeedsStore.setState({ asked: [] });
    render(<BookmarksGroup expanded />);
    cleanup();
    return useDataNeedsStore.getState().asked;
  };
  assert.deepEqual(askedFor([{ tab: 'sales' }]), []);
  assert.deepEqual(askedFor([{ tab: 'purchases', record: { type: 'vendor', id: 'v1' } }]), ['vendors']);
});
