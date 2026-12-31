/**
 * #1319 Trust (line 90): the month-end close shows each company's lock for the month being closed.
 *
 * - Path A: the members of a group of books, from the same workspace record and `monthCloseState` the close uses;
 *   a member this person cannot open is "not known", never guessed.
 * - Path B: each world value in one book shows its own close state (per-world locks), not a whole-book-only claim.
 *
 * Deliberately different dates per company, so a state read from the wrong workspace cannot pass.
 */
import './helpers/dom';
import test, { afterEach, describe, mock } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import GroupCloseStatus from '../components/ledger/GroupCloseStatus';
import { groupCloseRows, worldCloseRows, worldValuesInUse } from '../lib/groupClose';
import { getSupabase } from '../lib/db/client';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { setComponentWorkspace } from './helpers/componentFixtures';
import type { Transaction, Workspace } from '../types';

const auth = getSupabase().auth;
afterEach(async () => { cleanup(); mock.restoreAll(); getSupabase().realtime.disconnect(); await auth.dispose(); });

const group = { id: 'g1', name: 'Holding group', workspaceIds: ['component-workspace', 'sub-east', 'sub-west', 'not-mine'] };

function seed(opts: { groups?: unknown; status?: number; transactions?: Partial<Transaction>[]; worldAxis?: boolean } = {}) {
  const own = setComponentWorkspace('owner');
  const workspaces: Workspace[] = [
    { ...own, name: 'Holding', lockDate: '2026-10-31', ...(opts.worldAxis ? { dimensions: [{ id: 'world', name: 'Entity', isWorld: true }] } : {}) },
    { ...own, id: 'sub-east', name: 'East LLC', lockDate: '2026-09-30', softLockDate: '2026-10-31' },
    { ...own, id: 'sub-west', name: 'West LLC', lockDate: '2026-11-30', lockException: { fromDate: '2026-10-05', toDate: '2026-10-06', reason: 'fix', grantedBy: 'x', grantedAt: '2026-11-01' } as never },
  ];
  useAuthStore.setState({ workspaces });
  useLedgerStore.setState({ transactions: (opts.transactions || []) as Transaction[] } as never);
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Response(JSON.stringify(opts.groups ?? { status: 'success', groups: [group] }), { status: opts.status ?? 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return { workspaces, calls };
}

describe('groupCloseRows', () => {
  test('each member is read from its own record; a member that cannot be opened is not known', () => {
    const { workspaces } = seed();
    const rows = groupCloseRows(group, '2026-10', workspaces);
    assert.deepEqual(rows.map(r => [r.workspaceId, r.state, r.closedThrough]), [
      ['component-workspace', 'hard', '2026-10-31'],
      ['sub-east', 'soft', '2026-10-31'],
      ['sub-west', 'partly-open', '2026-11-30'],
      ['not-mine', null, ''],
    ]);
    // another month, other answers: November is closed only in West
    assert.deepEqual(groupCloseRows(group, '2026-11', workspaces).map(r => r.state), ['open', 'open', 'hard', null]);
  });

  test('Path B: per-world lock state is read per world; the whole-book lock still counts for every world', () => {
    const ws = {
      lockDate: '2026-09-30', softLockDate: '2026-09-30',
      worldPeriodLocks: {
        east: { softLockDate: '2026-10-31', lockDate: '2026-10-31', updatedAt: '2026-11-01' },
        west: { softLockDate: '2026-10-31', updatedAt: '2026-11-01' },
        south: { softLockDate: '2026-10-31', updatedAt: '2026-11-01', lockException: { fromDate: '2026-10-05', toDate: '2026-10-06', reason: 'fix', by: 'x', at: '2026-11-02' } },
      },
    };
    const txs = [
      { id: 't1', dimensions: { world: 'east' }, lines: [] },
      { id: 't2', dimensions: { world: 'west' }, lines: [] },
      { id: 't3', dimensions: { world: 'south' }, lines: [] },
      { id: 't4', dimensions: { world: 'north' }, lines: [] },
    ] as unknown as Transaction[];
    const rows = worldCloseRows(ws, '2026-10', 'world', txs);
    assert.deepEqual(rows.map(r => [r.worldId, r.state, r.closedThrough]), [
      ['east', 'hard', '2026-10-31'],
      ['north', 'open', '2026-09-30'],
      ['south', 'partly-open', '2026-10-31'],
      ['west', 'soft', '2026-10-31'],
    ]);
    // A whole-book October close covers east and north too (the book lock counts for every world).
    const bookClosed = { ...ws, lockDate: '2026-10-31', softLockDate: '2026-10-31' };
    assert.deepEqual(worldCloseRows(bookClosed, '2026-10', 'world', txs).map(r => r.state), ['hard', 'hard', 'hard', 'hard']);
  });

  test('world values are counted on entries and their lines', () => {
    const txs = [
      { id: 't1', dimensions: { world: 'east' }, lines: [] },
      { id: 't2', lines: [{ accountId: 'a', amountCents: 1, dimensions: { world: 'west' } }, { accountId: 'b', amountCents: -1, dimensions: { world: 'east' } }] },
      { id: 't3', dimensions: { class: 'ops' } },
    ] as unknown as Transaction[];
    assert.equal(worldValuesInUse(txs, 'world'), 2);
    assert.equal(worldValuesInUse(txs, 'other'), 0);
  });
});

describe('the close across companies on the month-end close', () => {
  test('Path A: the group\'s companies with their state for the month, and a summary that counts only what is known', async () => {
    const { calls } = seed();
    render(<GroupCloseStatus workspaceId="component-workspace" month="2026-10" />);
    const summary = await screen.findByText(/^Holding group: 1 of 4 companies closed through Oct 31, 2026 \(1 you cannot open, so not known\)\.$/);
    assert.ok(summary);
    assert.ok(calls.some(url => url.endsWith('/api/v1/account/groups')));
    const table = screen.getByRole('table', { name: /Holding group for October 2026/ });
    const row = (name: RegExp) => within(table).getByRole('row', { name });
    assert.match(row(/Holding \(these books\)/).textContent || '', /ClosedOct 31, 2026/);
    assert.match(row(/East LLC/).textContent || '', /Soft-closedOct 31, 2026/);
    assert.match(row(/West LLC/).textContent || '', /Closed, with dates unlockedNov 30, 2026/);
    assert.match(row(/A company you cannot open/).textContent || '', /Not known—/);
  });

  test('one company and one entity: nothing extra is shown', async () => {
    const { calls } = seed({ groups: { status: 'success', groups: [] } });
    const { container } = render(<GroupCloseStatus workspaceId="component-workspace" month="2026-10" />);
    await waitFor(() => assert.ok(calls.length > 0));
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(container.textContent, '');
  });

  test('Path B: several world values in one book show each world\'s own close state', async () => {
    const { workspaces } = seed({
      groups: { status: 'success', groups: [] }, worldAxis: true,
      transactions: [{ id: 't1', dimensions: { world: 'east' } }, { id: 't2', dimensions: { world: 'west' } }, { id: 't3', dimensions: { world: 'north' } }],
    });
    workspaces[0] = {
      ...workspaces[0], lockDate: '2026-09-30', softLockDate: '2026-09-30',
      worldPeriodLocks: { east: { lockDate: '2026-10-31', softLockDate: '2026-10-31', updatedAt: '2026-11-01' }, north: { softLockDate: '2026-10-31', updatedAt: '2026-11-01' } },
    } as typeof workspaces[0];
    useAuthStore.setState({ workspaces });
    render(<GroupCloseStatus workspaceId="component-workspace" month="2026-10" />);
    const note = await screen.findByText(/These books hold 3 values of “Entity”/);
    assert.match(note.textContent || '', /Each world can be closed, reopened or unlocked on its own/);
    assert.match(screen.getByText(/1 of 3 worlds closed through Oct 31, 2026/).textContent || '', /1 of 3/);
    const table = screen.getByRole('table', { name: /Close state of each world for October 2026/ });
    const row = (name: RegExp) => within(table).getByRole('row', { name });
    assert.match(row(/east/).textContent || '', /ClosedOct 31, 2026/);
    assert.match(row(/west/).textContent || '', /OpenSep 30, 2026/);
    assert.match(row(/north/).textContent || '', /Soft-closedOct 31, 2026/);
  });

  test('when the groups cannot be read, that is said instead of showing nothing', async () => {
    seed({ groups: { status: 'error', message: 'Service unavailable' }, status: 503 });
    render(<GroupCloseStatus workspaceId="component-workspace" month="2026-10" />);
    await waitFor(() => assert.match(screen.getByRole('alert').textContent || '', /groups of books could not be read, so other companies are not shown/));
  });
});
