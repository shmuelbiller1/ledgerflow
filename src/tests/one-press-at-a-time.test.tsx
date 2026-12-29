/**
 * PREV-1 (the ISS-A rule: one press at a time, buttons disabled while saving): the journal's bulk
 * actions (Lock, Unlock, Approve, Flag, Void, Suggest categories) start one save per press, and
 * their buttons are disabled until it ends.
 */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { useOneAtATime } from '../hooks/useOneAtATime';
import { TransactionGridToolbar } from '../components/ledger/TransactionGridToolbar';
import type { TransactionGridModel } from '../components/ledger/TransactionGrid';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { stubFetch } from './helpers/dom';
import { makeTransaction } from './fixtures';
import SelectionBar from '../components/transactions/SelectionBar';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';

describe('useOneAtATime', () => {
  test('a second press while the first is saving starts nothing; afterwards a press runs again', async () => {
    const { result } = renderHook(() => useOneAtATime());
    let finish = () => {};
    let calls = 0;
    const task = () => { calls++; return new Promise<void>(resolve => { finish = resolve; }); };
    let first: Promise<boolean> = Promise.resolve(true);
    let second: Promise<boolean> = Promise.resolve(true);
    act(() => { first = result.current.run(task); second = result.current.run(task); });
    assert.equal(calls, 1, 'the double press started one save');
    assert.equal(await second, false, 'the skipped press says it saved nothing');
    assert.equal(result.current.busy, true);
    await act(async () => { finish(); assert.equal(await first, true); });
    assert.equal(result.current.busy, false);
    await act(async () => { const next = result.current.run(task); finish(); await next; });
    assert.equal(calls, 2);
  });

  test('a save that fails frees the button again and the failure still reaches the caller', async () => {
    const { result } = renderHook(() => useOneAtATime());
    await act(async () => {
      await assert.rejects(result.current.run(async () => { throw new Error('refused'); }), /refused/);
    });
    assert.equal(result.current.busy, false);
  });
});

describe('Journal bulk buttons', () => {
  const realFetch = globalThis.fetch;
  beforeEach(() => { stubFetch(200, {}); setComponentWorkspace('owner'); });
  afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

  const entries = [makeTransaction({ id: 'a' }), makeTransaction({ id: 'b' })];
  function model(bulkBusy: boolean, pressed: string[]): TransactionGridModel {
    const concrete: Record<string, unknown> = {
      bulkBusy,
      selectedIds: new Set(['a', 'b']),
      transactionsWithBalance: entries,
      accounts: [],
      hiddenColumns: new Set<string>(),
      stats: { count: 2, inflowCents: 0, outflowCents: 0, discrepancies: 0 },
      totalBalancedSum: 0,
      searchTerm: '',
      viewMode: 'grid',
      formId: 'bulk-test',
      handleBulkUpdate: (updates: Record<string, unknown>) => { pressed.push(JSON.stringify(updates)); },
    };
    return new Proxy(concrete, { get: (target, key) => (key in target ? target[key as string] : () => {}) }) as unknown as TransactionGridModel;
  }
  const bulkButtons = ['Lock', 'Unlock', 'Approve', 'Flag', 'Void'];

  test('while a bulk save runs its buttons are disabled; once it ends they work', () => {
    const pressed: string[] = [];
    const { rerender } = render(<TransactionGridToolbar model={model(true, pressed)} />);
    const busySaving = screen.getAllByRole('button', { name: 'Saving…' });
    assert.equal(busySaving.length, 4, 'Lock, Unlock, Flag and Void show their saving word');
    const busyApprove = screen.getByRole('button', { name: 'Approving…' });
    for (const button of [...busySaving, busyApprove]) assert.equal((button as HTMLButtonElement).disabled, true, 'bulk buttons are disabled while saving');
    fireEvent.click(busyApprove);
    assert.deepEqual(pressed, []);

    rerender(<TransactionGridToolbar model={model(false, pressed)} />);
    for (const name of bulkButtons) assert.equal((screen.getByRole('button', { name }) as HTMLButtonElement).disabled, false);
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    assert.deepEqual(pressed, [JSON.stringify({ status: 'approved' })]);
  });

  const withLabels = () => useAuthStore.setState({ currentWorkspaceId: 'component-workspace', workspaces: [{ id: 'component-workspace', name: 'W', dimensions: [{ id: 'category', name: 'Category' }, { id: 'property', name: 'Property' }] }] as never });
  const bar = (busy: boolean, onBulkUpdate: () => void | Promise<unknown>) => (
    <SelectionBar selectedCount={2} totalAmount={0} avgAmount={0} onCopy={() => {}} onClear={() => {}}
      onBulkUpdate={onBulkUpdate} accounts={[]} formatCurrency={c => String(c)} busy={busy} />
  );

  test('the selection bar waits while another bulk save runs: Set is disabled and Enter starts nothing', () => {
    withLabels();
    useLedgerStore.setState({ dimensionNodes: [] });
    let calls = 0;
    render(bar(true, () => { calls++; }));
    fireEvent.change(screen.getByLabelText('Set label'), { target: { value: 'Maui' } });
    assert.equal((screen.getByRole('button', { name: 'Set' }) as HTMLButtonElement).disabled, true);
    fireEvent.keyDown(screen.getByLabelText('Set label'), { key: 'Enter' });
    assert.equal(calls, 0);
    assert.equal((screen.getByLabelText('Set label') as HTMLInputElement).value, 'Maui', 'the typed value stays');
  });

  test('a press the shared guard skipped (it answers false) keeps the typed value: nothing was saved', async () => {
    withLabels();
    useLedgerStore.setState({ dimensionNodes: [] });
    render(bar(false, () => Promise.resolve(false)));
    fireEvent.change(screen.getByLabelText('Set label'), { target: { value: 'Maui' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Set' })); });
    assert.equal((screen.getByLabelText('Set label') as HTMLInputElement).value, 'Maui');
  });
});
