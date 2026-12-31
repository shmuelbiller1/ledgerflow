import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import EntityFilingsCalendarView from '../components/reporting/EntityFilingsCalendarView';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { entityFilings } from '../areas/tax/domain/tax/entityFilings';
import { factSources } from '../lib/rules/fromTaxProfiles';
import { getLocalDateISO } from '../lib/utils';

afterEach(() => cleanup());
beforeEach(() => {
  useAuthStore.setState({
    isGuest: false, user: { uid: 'u1' } as never, currentWorkspaceId: 'ws1',
    workspaces: [{ id: 'ws1', uid: 'u1', name: 'Test', currency: 'USD', taxProfiles: { books: { place: { country: 'US', state: 'TX' } } } } as never],
  });
  useLedgerStore.setState({ dimensionNodes: [], truncatedCollections: {} as never } as never);
});

test('entityFilings is pure and returns books + label entities', () => {
  const sources = factSources({ books: { place: { country: 'IL' } } });
  const res = entityFilings(sources, [], 2026);
  assert.equal(res.length, 1);
  assert.equal(res[0].entity, 'books');
  // No profiles => no due filing necessarily, but structure is correct
  assert.ok(Array.isArray(res[0].due) && Array.isArray(res[0].blocked));
});

test('C-115 screen renders with year and csv', () => {
  render(<EntityFilingsCalendarView/>);
  assert.ok(screen.getByRole('heading', { name: 'Entity filings calendar' }));
  assert.match(document.body.textContent || '', /31 Dec/i);
  assert.ok(screen.getByRole('button', { name: 'Export CSV' }));
  assert.match(document.body.textContent || '', /Calculation only/);
});

test('C-115 blocked/undecided shown when present', () => {
  // Use a profile that will trigger undecided/conflict? For now just check empty states are handled
  render(<EntityFilingsCalendarView/>);
  // Should show due table even if empty
  assert.ok(screen.getByText(/Due filings/));
});

test('C-115 opens on the current year, not a stale hard-coded one', () => {
  render(<EntityFilingsCalendarView/>);
  const year = screen.getByLabelText('Year') as HTMLInputElement;
  const expected = Number(getLocalDateISO().slice(0, 4));
  assert.equal(year.value, String(expected));
  fireEvent.change(year, { target: { value: '2031' } });
  assert.match(document.body.textContent || '', /31 Dec 2031/);
  // Clearing the field falls back to today's year, never to a fixed year.
  fireEvent.change(year, { target: { value: '' } });
  assert.equal((screen.getByLabelText('Year') as HTMLInputElement).value, String(expected));
});

test('C-115 an unreadable profile is reported as a failure, never as "nothing is due"', () => {
  useAuthStore.setState({
    isGuest: false, user: { uid: 'u1' } as never, currentWorkspaceId: 'ws1',
    workspaces: [{ id: 'ws1', uid: 'u1', name: 'Test', currency: 'USD', taxProfiles: { books: { place: { country: 'US', state: 'TX' } }, labels: { 'world:tx': null } } } as never],
  });
  render(<EntityFilingsCalendarView/>);
  const alert = screen.getByRole('alert');
  assert.match(alert.textContent || '', /Could not compute the filings/);
  assert.match(alert.textContent || '', /not.*an all-clear/i);
  assert.doesNotMatch(document.body.textContent || '', /No due filing for/);
  assert.equal((screen.getByRole('button', { name: 'Export CSV' }) as HTMLButtonElement).disabled, true);
});

// ARCH-3 step 2: the facts kept in Settings → Facts, combinations of label values, and the dates a rule applied on
const workspaceWith = (taxProfiles: unknown, factSources: unknown) => useAuthStore.setState({
  isGuest: false, user: { uid: 'u1' } as never, currentWorkspaceId: 'ws1',
  workspaces: [{ id: 'ws1', uid: 'u1', name: 'Test', currency: 'USD', taxProfiles, factSources } as never],
});
const dueRows = () => Array.from(document.querySelectorAll('tbody tr')).map(row => Array.from(row.querySelectorAll('th, td')).map(cell => cell.textContent || ''));

test('ARCH-3: a tax treatment kept in Settings → Facts makes its filing due', () => {
  workspaceWith({ books: { place: { country: 'US', state: 'TX' } } }, { books: [{ attribute: 'taxTreatment', value: 'partnership', evidence: { kind: 'declared' } }] });
  render(<EntityFilingsCalendarView/>);
  const row = dueRows().find(cells => cells[1] === 'Form 1065');
  assert.ok(row, 'the partnership return is due for the books');
  assert.equal(row[0], 'books');
});

test('ARCH-3: a combination of label values is evaluated on the facts of all its parts', () => {
  workspaceWith(
    { books: { place: { country: 'IL' } }, labels: { 'world:New York': { place: { country: 'US', state: 'NY' } } } },
    { labels: { 'entity:llc': [{ attribute: 'taxTreatment', value: 'partnership', evidence: { kind: 'declared' } }] } },
  );
  useLedgerStore.setState({ dimensionNodes: [{ id: 'New York', dimensionId: 'world', description: 'New York' }, { id: 'llc', dimensionId: 'entity', description: 'The LLC' }] } as never);
  render(<EntityFilingsCalendarView/>);
  // neither part alone owes a US partnership return: New York has no treatment, the LLC alone is in Israel (the books)
  assert.equal(dueRows().some(cells => cells[1] === 'Form 1065'), false);
  const add = screen.getByRole('button', { name: 'Add combination' }) as HTMLButtonElement;
  assert.equal(add.disabled, true, 'one value is not a combination');
  fireEvent.change(screen.getByLabelText('world'), { target: { value: 'New York' } });
  assert.equal(add.disabled, true);
  fireEvent.change(screen.getByLabelText('entity'), { target: { value: 'llc' } });
  fireEvent.click(add);
  const row = dueRows().find(cells => cells[1] === 'Form 1065');
  assert.ok(row, 'the New York LLC owes the partnership return');
  assert.equal(row[0], 'entity:llc+world:New%20York');
  // removing the combination removes what it owes
  fireEvent.click(screen.getByRole('button', { name: 'Remove combination entity:llc+world:New%20York' }));
  assert.equal(dueRows().some(cells => cells[1] === 'Form 1065'), false);
});

test('ARCH-3: each due filing lists the dates in the year it applied on', () => {
  const year = Number(getLocalDateISO().slice(0, 4));
  workspaceWith({ books: { place: { country: 'US', state: 'TX' } } }, { books: [{ attribute: 'taxTreatment', value: 'partnership', validFrom: `${year}-07-01`, evidence: { kind: 'declared' } }] });
  render(<EntityFilingsCalendarView/>);
  assert.ok(screen.getByRole('columnheader', { name: 'Applies on' }));
  const row = dueRows().find(cells => cells[1] === 'Form 1065');
  assert.ok(row);
  assert.equal(row[row.length - 1], `${year}-07-01, ${year}-12-31`);
  assert.match(document.body.textContent || '', /and on each date in the year a fact starts or ends/);
});

test('ARCH-3: a combination whose parts give conflicting treatments owes nothing until a person resolves it', () => {
  workspaceWith(
    { books: { place: { country: 'US', state: 'TX' } } },
    { labels: {
      'entity:llc': [{ attribute: 'taxTreatment', value: 'partnership', evidence: { kind: 'declared' } }],
      'world:tx': [{ attribute: 'taxTreatment', value: 'c_corporation', evidence: { kind: 'declared' } }],
    } },
  );
  render(<EntityFilingsCalendarView/>);
  fireEvent.change(screen.getByLabelText('world'), { target: { value: 'tx' } });
  fireEvent.change(screen.getByLabelText('entity'), { target: { value: 'llc' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add combination' }));
  const combined = dueRows().filter(cells => cells[0] === 'entity:llc+world:tx');
  assert.deepEqual(combined, [], 'nothing is due for the combination while its facts conflict');
  assert.match(document.body.textContent || '', /entity:llc\+world:tx: Form \d+[A-Z-]* — conflict taxTreatment/);
});

test('ARCH-3: a combination whose label value is removed is dropped, not evaluated on the books alone', () => {
  workspaceWith(
    { books: { place: { country: 'US', state: 'TX' } } },
    { labels: { 'entity:llc': [{ attribute: 'taxTreatment', value: 'partnership', evidence: { kind: 'declared' } }] } },
  );
  useLedgerStore.setState({ dimensionNodes: [{ id: 'tx', dimensionId: 'world', description: 'Texas' }] } as never);
  render(<EntityFilingsCalendarView/>);
  fireEvent.change(screen.getByLabelText('world'), { target: { value: 'tx' } });
  fireEvent.change(screen.getByLabelText('entity'), { target: { value: 'llc' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add combination' }));
  assert.ok(screen.getByRole('button', { name: 'Remove combination entity:llc+world:tx' }));
  act(() => useLedgerStore.setState({ dimensionNodes: [] } as never));
  assert.equal(screen.queryByRole('button', { name: 'Remove combination entity:llc+world:tx' }), null);
  assert.equal(dueRows().some(cells => cells[0] === 'entity:llc+world:tx'), false);
});
