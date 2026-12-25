/**
 * Books too big to load whole: the browser holds the newest entries only, so a project's figures are the server's sums
 * through the oldest loaded day plus the loaded entries after it. The two must give what every entry gives, wherever the
 * cut falls, and a screen that has not got the older part says so.
 *
 * By hand, euro books. 2025: Barn earns 1,000.00 and costs 100.00, shared 70% Barn 30% Boathouse. 2026: a credit takes
 * 200.00 back from Barn, Barn costs 50.00 more. Barn 800.00 − 120.00 = 680.00, Boathouse −30.00. Loaded: 2026 only.
 */
import './helpers/dom';
import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Projects from '../components/projects/Projects';
import { projectResults } from '../lib/projectResults';
import { sumEntries } from '../server/services/balanceSnapshots';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { ChartAccount, Project, Transaction } from '../types';
import { setComponentWorkspace } from './helpers/componentFixtures';

const accounts = [
  { id: 'bank', workspaceId: 'w', name: 'Bank', type: 'asset', category: 'Cash', code: '1010' }, { id: 'sales', workspaceId: 'w', name: 'Sales', type: 'income', category: 'Income', code: '4000' },
  { id: 'costs', workspaceId: 'w', name: 'Job costs', type: 'expense', category: 'Expense', code: '5990' },
] as unknown as ChartAccount[];
const projects = [{ id: 'p1', name: 'Barn' }, { id: 'p2', name: 'Boathouse' }].map(p => ({ ...p, workspaceId: 'w', status: 'active', type: 'general', budgetCents: 0 })) as unknown as Project[];
const on = (project: string) => ({ dimensions: { project } });
const entry = (id: string, date: string, lines: Array<[string, number, object?]>, more: object = {}) => ({
  id, workspaceId: 'w', uid: 'u', date, description: id, currency: 'EUR', status: 'completed', type: 'actual', totalAmountCents: 1,
  lines: lines.map(([accountId, amountCents, extra], i) => ({ id: `${id}-${i}`, accountId, amountCents, ...extra })), ...more,
}) as unknown as Transaction;
const books = [
  entry('sold', '2025-04-02', [['bank', 100000], ['sales', -100000, on('Barn')]]),
  entry('shared', '2025-09-10', [['costs', 10000, { splitAllocations: [{ ...on('Barn'), weight: 0.7 }, { ...on('Boathouse'), weight: 0.3 }] }], ['bank', -10000]]),
  entry('voided', '2025-10-01', [['costs', 99900, on('Barn')], ['bank', -99900]], { status: 'void' }),
  entry('credit', '2026-02-01', [['bank', -20000], ['sales', 20000, on('p1')]]),
  entry('more', '2026-03-01', [['costs', 5000, on('Barn')], ['bank', -5000]]),
];
const through = (day: string) => ({ asOf: day, byProject: sumEntries(books.filter(t => t.date <= day), ['project'], 'EUR').byLabel.project });
const expected = { p1: { incomeCents: 80000, expenseCents: 12000, actualCents: 68000, budgetCents: 0 }, p2: { incomeCents: 0, expenseCents: 3000, actualCents: -3000, budgetCents: 0 } };

describe('a project in books too big to load whole', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { cleanup(); globalThis.fetch = realFetch; useLedgerStore.setState({ transactions: [], projects: [], accounts: [], truncatedCollections: {} }); });

  test('the sums of the older entries and the newer ones give what all of them give, wherever the cut falls', () => {
    assert.deepEqual(projectResults(projects, books, accounts, [], 'EUR'), expected);
    for (const { date } of books) {
      const loaded = books.filter(t => t.date >= date);
      assert.deepEqual(projectResults(projects, loaded, accounts, [], 'EUR', through(date)), expected, `cut on ${date}`);
    }
  });

  test('the screen asks for the older entries, says it when they are missing, and counts them once they are there', async () => {
    setComponentWorkspace('owner', 'EUR');
    useDataNeedsStore.setState({ loaded: { transactions: true, accounts: true, projects: true, bills: true, budgets: true, vendors: true } } as never);
    useLedgerStore.setState({ accounts, projects, transactions: books.filter(t => t.date >= '2026-02-01'), dimensionNodes: [], truncatedCollections: { transactions: true } });
    let up = false;
    const asked: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (!url.startsWith('/api/v1/balances?')) return new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json' } });
      asked.push(url);
      return new Response(JSON.stringify(up ? { status: 'success', byLabel: { project: through('2026-02-01').byProject } } : { status: 'error', message: 'down' }), { status: up ? 200 : 503, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    const { container } = render(<Projects />);
    await waitFor(() => assert.ok(screen.getByText(/older entries could not be added/)), { timeout: 8000 });
    assert.match(asked[0], /asOf=2026-02-01/);
    assert.match(asked[0], /byLabel=1/);
    up = true;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    // the board says what was spent, the list what is left
    await waitFor(() => assert.match(container.textContent || '', /Spent€120\.00/), { timeout: 8000 });
    fireEvent.click(screen.getByRole('button', { name: 'List' }));
    await waitFor(() => assert.match(container.textContent || '', /680\.00/), { timeout: 8000 });
    assert.equal(screen.queryByText(/older entries/), null);
  });
});
