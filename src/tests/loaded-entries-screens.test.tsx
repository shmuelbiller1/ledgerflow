/**
 * Screens that add up or check the entries loaded in the browser say so when the books hold more than was loaded, and say
 * nothing when everything is here. By hand: Oak earns 100.00 and Elm 40.00; a draft of 900.00 is in no figure and no count.
 */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import Consolidation from '../components/finance/Consolidation';
import BalanceBreakPanel from '../components/system/BalanceBreakPanel';
import HealthCheckModal from '../components/system/HealthCheckModal';
import { useLedgerStore } from '../stores/useLedgerStore';
import { formatCurrency } from '../lib/utils';
import { makeChartAccount, makeTransaction } from './fixtures';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';

const accounts = [makeChartAccount({ id: 'bank', code: '1010', name: 'Bank', type: 'asset', category: 'Cash' }), makeChartAccount({ id: 'sales', code: '4000', name: 'Sales', type: 'income', category: 'Revenue' })];
const sale = (id: string, world: string, amountCents: number, status: 'completed' | 'draft' = 'completed') => makeTransaction({ id, workspaceId: 'component-workspace', date: '2026-03-01', description: id, status, currency: 'KWD',
  lines: [{ accountId: 'bank', amountCents, dimensions: { world } }, { accountId: 'sales', amountCents: -amountCents, dimensions: { world } }] });

const SCREENS: Array<[string, string, () => React.ReactElement]> = [
  ['the companies together', 'consolidation-loaded-only', () => <Consolidation />],
  ['since when the books do not balance', 'balance-break-loaded-only', () => <BalanceBreakPanel />],
  ['the health check', 'health-check-capped', () => <HealthCheckModal isOpen onClose={() => undefined} />],
];

describe('screens of the loaded entries', () => {
  const before = useLedgerStore.getState();
  beforeEach(() => {
    setComponentWorkspace('owner', 'KWD');
    markComponentCollectionsLoaded('transactions', 'bankLines');
    useLedgerStore.setState({ accounts, bankLines: [], transactions: [sale('oak', 'Oak', 10_000), sale('elm', 'Elm', 4_000), sale('draft', 'Oak', 90_000, 'draft')], truncatedCollections: {} });
  });
  afterEach(() => { cleanup(); useLedgerStore.setState(before, true); });

  for (const [name, note, show] of SCREENS) test(`${name}: says when not every entry is loaded, and only then`, () => {
    render(show());
    assert.equal(screen.queryByTestId(note) === null, true, 'everything is here');
    cleanup();
    useLedgerStore.setState({ truncatedCollections: { transactions: true } as never });
    render(show());
    assert.match(screen.getByTestId(note).textContent || '', /loaded/);
  });

  test('the companies together: the total counts the entries the companies count', () => {
    render(<Consolidation />);
    const [, ...cells] = [...screen.getByText('Consolidated Group Total').parentElement!.children].map(cell => cell.textContent);
    assert.deepEqual(cells, ['2', formatCurrency(14_000, 'KWD'), formatCurrency(0, 'KWD'), formatCurrency(14_000, 'KWD')], 'entries, revenue, expenses, net income');
  });
});
