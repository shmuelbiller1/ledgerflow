/**
 * SF-41: a copied journal line with a project whose name is shared by two projects keeps
 * the project id, so saving cannot pick the other project.
 * SF-36: the disabled Post Reversal button uses the surface background, not brass.
 */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { journalList, linesToCopy } from '../areas/accounting/domain/journalList';
import JournalEntryModal from '../components/ledger/JournalEntryModal';
import TransactionEditModal from '../components/transactions/TransactionEditModal';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useAuthStore } from '../stores/useAuthStore';
import { makeChartAccount, makeTransaction } from './fixtures';
import type { DimensionNode, Project } from '../types';

const accounts = [
  makeChartAccount({ id: 'bank', code: '1000', name: 'Checking', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'rent', code: '6100', name: 'Premises', type: 'expense' }),
];
const projects = [
  { id: 'p1', name: 'Kitchen' },
  { id: 'p2', name: 'Kitchen' },
] as Project[];
const nodes = [
  { id: 'p1', dimensionId: 'project', description: 'Kitchen', status: 'active' },
  { id: 'p2', dimensionId: 'project', description: 'Kitchen', status: 'active' },
] as DimensionNode[];

beforeEach(() => {
  setComponentWorkspace('owner', 'USD');
  useLedgerStore.setState({
    accounts,
    baseCurrency: 'USD',
    transactions: [],
    lockDate: null,
    projects,
    dimensionNodes: nodes,
  } as never);
});

afterEach(async () => {
  cleanup();
  useLedgerStore.setState({ transactions: [], projects: [], dimensionNodes: [] } as never);
  const { getSupabase } = await import('../lib/db/client');
  await getSupabase().auth.dispose();
});

test('SF-41: duplicating a journal entry binds a shared project name to its project id', async () => {
  const tx = makeTransaction({
    id: 'je-shared-project', date: '2026-05-01', description: 'Kitchen job', status: 'completed', type: 'journal' as never,
    totalAmountCents: 5000,
    lines: [
      { accountId: 'rent', accountName: 'Premises', amountCents: 5000, dimensions: { project: 'p2' } },
      { accountId: 'bank', accountName: 'Checking', amountCents: -5000 },
    ],
  });
  const listed = journalList([tx], accounts, 'USD')[0];
  const copied = linesToCopy(listed.lines, nodes, projects);
  assert.equal(copied[0].dimensions?.project, 'p2', 'the second Kitchen project keeps its id');

  const sent: Array<Record<string, unknown>> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === '/api/v1/transactions') sent.push(JSON.parse(String(init?.body || '{}')));
    return new Response(JSON.stringify({ status: 'success' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;

  render(
    <JournalEntryModal isOpen onClose={() => {}} user={{ uid: 'test-user', getIdToken: async () => 't' } as never}
      accounts={accounts} workspaceId={useAuthStore.getState().currentWorkspaceId || 'w'}
      initialEntry={{ description: listed.description, lines: copied }} />,
  );
  assert.equal((screen.getByLabelText('Project for line 1') as HTMLInputElement).value, 'p2');
  await act(async () => { fireEvent.submit(screen.getByLabelText('Description').closest('form')!); });
  await waitFor(() => assert.equal(sent.length, 1));
  const saved = (sent[0].transaction as { lines: Array<{ project?: string; dimensions?: Record<string, string> }> }).lines;
  assert.equal(saved[0].project, 'p2');
  assert.equal(saved[0].dimensions?.project, 'p2');
});

test('SF-36: the disabled Post Reversal button has a surface background', () => {
  setComponentWorkspace('viewer', 'USD');
  const tx = makeTransaction({
    id: 'tx-reversal', date: '2026-02-01', description: 'Monthly hosting', currency: 'USD',
    lines: [
      { accountId: 'rent', accountName: 'Premises', amountCents: 5000 },
      { accountId: 'bank', accountName: 'Checking', amountCents: -5000 },
    ],
  });
  render(
    <TransactionEditModal isOpen transaction={tx} accounts={accounts} isReverseAndCorrectMode
      onReverseAndCorrect={async () => {}} onClose={() => {}} onUpdate={async () => {}} />,
  );
  const button = screen.getByRole('button', { name: /Post Reversal/i }) as HTMLButtonElement;
  assert.equal(button.disabled, true);
  assert.ok(button.className.includes('disabled:bg-[var(--surface)]'));
});
