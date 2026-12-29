/**
 * Search results in the command palette: browser results at once, server record groups, marked
 * word, where it was found, "See all results" with filters, and "Nothing found" offering Flo.
 */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import CommandPalette from '../components/layout/CommandPalette';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useAuthStore } from '../stores/useAuthStore';
import { useUIStore } from '../stores/useUIStore';
import { calendarDateISO } from '../lib/calendarDate';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { stubFetchWithBodies } from './helpers/dom';

const hit = {
  collection: 'invoices', id: 'inv-old', type: 'invoice', title: 'INV-2025-004 · Acme Hardware',
  field: 'line', line: 2, snippet: 'Green valve kit', mark: 'green', nav: { recordType: 'invoice' },
};

beforeEach(() => {
  setComponentWorkspace('viewer', 'USD');
  markComponentCollectionsLoaded('transactions', 'bills', 'customers', 'invoices', 'vendors', 'recurring', 'inventory', 'bankLines', 'accounts', 'projects');
  useUIStore.setState({ language: 'en', activeTab: 'dashboard', filterCriteria: null, floDraft: null });
  useLedgerStore.setState({
    baseCurrency: 'USD', accounts: [], transactions: [], customers: [], vendors: [], invoices: [], bills: [],
    projects: [], inventory: [], dimensionNodes: [], truncatedCollections: {},
  } as never);
});

afterEach(() => { cleanup(); });

async function settle(ms = 240) {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });
}

test('server record results are grouped, marked, say where they were found, and open the filtered all-results page', async () => {
  const calls = stubFetchWithBodies(200, { hits: [hit], count: 1, terms: [] });
  render(<CommandPalette isOpen onClose={() => {}} />);
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Search commands or enter a transaction'), { target: { value: 'green valve' } });
  });
  // Server search starts after its short pause; wait for it before checking the call.
  await settle();
  const searchCall = calls.find(call => call.url.includes('/search'));
  assert.equal(searchCall?.url, '/api/v1/workspaces/component-workspace/search');
  assert.equal(searchCall?.method, 'POST');
  assert.deepEqual(searchCall?.body, { query: 'green valve' });
  assert.ok(screen.getByText('INV-2025-004 · Acme Hardware'));
  assert.match(document.body.textContent || '', /Invoice · line 2/);
  const marks = Array.from(document.querySelectorAll('mark')).map(node => node.textContent);
  assert.ok(marks.some(text => /green/i.test(text || '')), 'the found word is marked');

  const paletteDialog = screen.getByRole('dialog');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'See all results' })); });
  const dialog = screen.getByRole('dialog', { name: 'Search results' });
  assert.ok(dialog);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Your records \(1\)/ })); });
  assert.ok(screen.getByText('INV-2025-004 · Acme Hardware'));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Back to search' })); });
  const input = screen.getByLabelText('Search commands or enter a transaction');
  assert.ok(input);
  assert.equal(screen.getByRole('dialog'), paletteDialog, 'the palette dialog stays mounted so its focus trap still works');
  assert.ok(paletteDialog.contains(document.activeElement), 'focus is inside the palette after Back so Tab is not stuck');
});

test('nothing found says so and offers Flo with the same words', async () => {
  const calls = stubFetchWithBodies(200, { hits: [], count: 0, terms: [] });
  render(<CommandPalette isOpen onClose={() => {}} />);
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Search commands or enter a transaction'), { target: { value: 'Zorblex quantum' } });
  });
  await settle();
  assert.equal(calls.filter(call => call.url.includes('/search')).length, 1);
  assert.match(document.body.textContent || '', /No results matched/);
  const ask = screen.getByRole('button', { name: 'Ask Flo with these words' });
  await act(async () => { fireEvent.click(ask); });
  assert.equal(useUIStore.getState().floDraft?.text, 'Zorblex quantum');
});

test('a guest searches only the browser, asks the server never, and gets No results when nothing matches', async () => {
  useAuthStore.setState({ isGuest: true, user: null } as never);
  const calls = stubFetchWithBodies(503, { error: 'Search is not available right now' });
  useLedgerStore.setState({ customers: [{ id: 'guest-search-customer', name: 'Blue Harbor Guest' }] } as never);
  render(<CommandPalette isOpen onClose={() => {}} />);
  const input = screen.getByLabelText('Search commands or enter a transaction');
  await act(async () => { fireEvent.change(input, { target: { value: 'Blue Harbor' } }); });
  await settle();
  assert.equal(calls.filter(call => call.url.includes('/search')).length, 0, 'a guest sends no search request');
  assert.ok(screen.getByText('Blue Harbor Guest'));
  assert.doesNotMatch(document.body.textContent || '', /Search is not available right now/);
  assert.doesNotMatch(document.body.textContent || '', /Searching your books/);

  await act(async () => { fireEvent.change(input, { target: { value: 'Zorblex quantum' } }); });
  await settle();
  assert.equal(calls.filter(call => call.url.includes('/search')).length, 0, 'a guest still sends no search request');
  assert.match(document.body.textContent || '', /No results matched/);
  assert.doesNotMatch(document.body.textContent || '', /Search is not available right now/);
});

test('a figure question opens the report for that period and shows no calculated number', async () => {
  stubFetchWithBodies(200, { hits: [], count: 0, terms: [] });
  render(<CommandPalette isOpen onClose={() => {}} />);
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Search commands or enter a transaction'), { target: { value: 'profit last month' } });
  });
  await settle();
  const report = screen.getAllByRole('button').find(button => /^Report: .*Profit/.test(button.textContent || ''));
  assert.ok(report, 'the report result is offered');
  assert.doesNotMatch(report!.textContent || '', /\$|€|₪|USD|ILS/, 'the search shows no figure');
  window.history.replaceState(null, '', '/?report=balance&y=2024#reports');
  await act(async () => { fireEvent.click(report!); });
  const request = useUIStore.getState().reportPeriodRequest;
  assert.ok(request);
  assert.equal(request!.sub, 'pnl');
  assert.equal(new URLSearchParams(window.location.search).get('report'), 'pnl', 'opening a report replaces the older ?report= link');
  assert.equal(new URLSearchParams(window.location.search).get('y'), null, 'older report period params are cleared');
  assert.equal(request!.startDate, calendarDateISO(new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1)));
  assert.equal(useUIStore.getState().activeTab, 'reports');
});

test('a program question offers the help article and the setting, and the article opens the help screen', async () => {
  stubFetchWithBodies(200, { hits: [], count: 0, terms: [] });
  render(<CommandPalette isOpen onClose={() => {}} />);
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Search commands or enter a transaction'), { target: { value: 'how do I undo a payment' } });
  });
  await settle();
  const helpSection = screen.getByRole('region', { name: 'Help' });
  const helpButton = helpSection.querySelector('button');
  assert.ok(helpButton, 'a help article is offered');
  await act(async () => { fireEvent.click(helpButton!); });
  assert.ok(useUIStore.getState().helpFocus?.articleId, 'help opens on a specific article');
  assert.equal(useUIStore.getState().activeTab, 'help');
});


test('a broken search says it is not available and offers Try again, never "No results"', async () => {
  const calls = stubFetchWithBodies(503, { error: 'Search is not available right now' });
  render(<CommandPalette isOpen onClose={() => {}} />);
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Search commands or enter a transaction'), { target: { value: 'green valve' } });
  });
  await settle();
  assert.match(document.body.textContent || '', /Search is not available right now/);
  assert.doesNotMatch(document.body.textContent || '', /No results matched/);
  const retry = screen.getByRole('button', { name: 'Try again' });
  await act(async () => { fireEvent.click(retry); });
  await settle();
  assert.equal(calls.filter(call => call.url.includes('/search')).length, 2, 'Try again asks the server again');
});

test('incomplete search says there are more results in the list and on the results page', async () => {
  stubFetchWithBodies(200, { hits: [hit], count: 1, terms: [], incomplete: true });
  render(<CommandPalette isOpen onClose={() => {}} />);
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Search commands or enter a transaction'), { target: { value: 'green valve' } });
  });
  await settle();
  assert.ok(screen.getByText('There are more results; add a word'));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'See all results' })); });
  const dialog = screen.getByRole('dialog', { name: 'Search results' });
  assert.ok(dialog);
  assert.ok(screen.getAllByText('There are more results; add a word').length >= 1, 'results page shows the incomplete message');
});
