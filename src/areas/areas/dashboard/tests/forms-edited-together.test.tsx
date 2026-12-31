/**
 * What the forms send when they were opened before a colleague's save (#1659, "Several people at once"): the project form sends
 * only what the person changed and what it said when it was opened, not the list's newer words; a save sent again says the same.
 */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import Projects from '../components/projects/Projects';
import { useEntityOperations } from '../hooks/useEntityOperations';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import { openedRecord, rememberSaved } from '../lib/openedRecord';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';

type Sent = { name: string; input: Record<string, unknown> };
let sent: Sent[] = [];
let lineDown = false;
const oldFetch = globalThis.fetch;
const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const project = { id: 'p1', workspaceId: 'component-workspace', name: 'Fit-out', type: 'general', status: 'active', description: 'Two rooms', budgetCents: 990_000, metadata: { tasks: ['paint'] }, updatedAt: '2026-09-01T00:00:00.000Z' };

beforeEach(() => {
  sent = []; lineDown = false;
  setComponentWorkspace('owner', 'KWD');
  markComponentCollectionsLoaded('projects', 'transactions', 'accounts', 'bills', 'budgets', 'vendors', 'customers');
  useLedgerStore.setState({ projects: [project as never], transactions: [], accounts: [], bills: [], vendors: [], budgets: [], customers: [], truncatedCollections: {} });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const name = String(input).split('/commands/')[1];
    if (!name) return reply([]);
    sent.push({ name, input: JSON.parse(String(init?.body)).input });
    if (lineDown) throw new TypeError('Failed to fetch');
    return reply({ ok: true, data: { id: 'p1', updatedAt: new Date().toISOString() } });
  }) as typeof fetch;
});
afterEach(async () => { cleanup(); globalThis.fetch = oldFetch; getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

test('the project form sends what was changed in it, and what it said when it was opened', async () => {
  render(<Projects />);
  fireEvent.click(await screen.findByRole('tab', { name: /list/i }).catch(() => screen.getByRole('button', { name: /list/i })));
  fireEvent.click(await screen.findByRole('button', { name: 'Edit project Fit-out' }));
  const name = screen.getByDisplayValue('Fit-out');
  // the list brings a colleague's save while the form is open
  act(() => useLedgerStore.setState({ projects: [{ ...project, name: 'Fit-out north', metadata: { tasks: ['paint', 'floor'] }, updatedAt: '2026-09-02T00:00:00.000Z' } as never] }));
  fireEvent.change(name, { target: { value: 'Fit-out 2026' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /save modifications/i })); });
  await waitFor(() => assert.equal(sent.length, 1));
  const { data, opened } = sent[0].input as { data: Record<string, unknown>; opened: Record<string, unknown> };
  assert.deepEqual([data.name, 'metadata' in data, 'budgetCents' in data], ['Fit-out 2026', false, false]);
  assert.deepEqual(opened, { name: 'Fit-out', updatedAt: project.updatedAt });
});

test('a save that did not arrive is sent again with the same words, though the list is newer by then', async () => {
  // its own project: what a tab saved itself is remembered
  const other = { ...project, id: 'p2' };
  useLedgerStore.setState({ projects: [other as never] });
  const { result } = renderHook(() => useEntityOperations());
  lineDown = true;
  await act(async () => { await result.current.updateEntity('projects', 'p2', { name: 'Fit-out 2026' }).catch(() => undefined); });
  act(() => useLedgerStore.setState({ projects: [{ ...other, name: 'Fit-out north', updatedAt: '2026-09-02T00:00:00.000Z' } as never] }));
  lineDown = false;
  await act(async () => { await result.current.retryLastSave(); });
  assert.ok(sent.length >= 2);
  assert.deepEqual(sent.at(-1)!.input, sent[0].input);
  assert.deepEqual(sent[0].input.opened, { name: 'Fit-out', updatedAt: project.updatedAt });
});

test('what a tab saved itself is what it then says it saw, until the list is newer', () => {
  const shown = { id: 'c1', name: 'Alder', email: 'a@example.test', metadata: { vatNumber: 'A1' }, updatedAt: '2026-09-01T00:00:00.000Z' };
  assert.deepEqual(openedRecord('customers', 'c1', { ...shown, updatedAt: undefined }, { name: 'x' }), {}, 'a record without a version is not checked');
  assert.deepEqual(openedRecord('customers', 'c1', undefined, { name: 'x' }), {});
  rememberSaved('customers', 'c1', shown, { name: 'Alder & Co', metadata: { documentTerms: '30 days' } });
  assert.deepEqual(openedRecord('customers', 'c1', shown, { name: 'x', email: 'y', phone: 'z', metadata: {}, updatedAt: 'now' }),
    { opened: { name: 'Alder & Co', email: 'a@example.test', phone: null, metadata: { vatNumber: 'A1', documentTerms: '30 days' }, updatedAt: shown.updatedAt } });
  const newer = { ...shown, name: 'Alder Ltd', updatedAt: '2026-09-03T00:00:00.000Z' };
  assert.deepEqual(openedRecord('customers', 'c1', newer, { name: 'x' }), { opened: { name: 'Alder Ltd', updatedAt: newer.updatedAt } });
});
