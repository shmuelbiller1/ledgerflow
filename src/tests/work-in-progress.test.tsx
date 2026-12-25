/**
 * V-08 / BI-05: work in progress by project. Figures worked by hand.
 *
 * Boat ramp: price 10,000.00, expected cost 6,000.00. By 31 March it cost 1,500.00 (900.00 timber, 600.00 wages) and
 * 4,000.00 was billed: 25% done, worth 2,500.00, so 1,500.00 was billed ahead; expected profit 4,000.00. In April it costs
 * 3,000.00 more: 75%, worth 7,500.00, so 3,500.00 is done and not billed.
 * Tool shed: price 5,000.00, expected 3,000.00, cost 3,300.00: done, worth 5,000.00, billed 2,000.00: 3,000.00 not billed;
 * expected profit 1,700.00, not 2,000.00.
 */
import './helpers/dom';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import WorkInProgressView from '../areas/work/ui/WorkInProgressView';
import { workInProgress, workInProgressRow, workInProgressTotals } from '../areas/work/domain/workInProgress';
import { editableValueProblem } from '../lib/editableValues';
import { inlineRecordAdapter } from '../lib/inlineRecordAdapter';
import { projectCostsByAccount, projectResults } from '../lib/projectResults';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { ChartAccount, Project, Transaction } from '../types';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { expectedMoney, inputMoney, moneyPattern } from './helpers/currencyExpectations';

const accounts = [
  { id: 'bank', workspaceId: 'w', name: 'Bank', type: 'asset', category: 'Cash', code: '1010' }, { id: 'sales', workspaceId: 'w', name: 'Sales', type: 'income', category: 'Income', code: '4000' },
  { id: 'timber', workspaceId: 'w', name: 'Timber', type: 'expense', category: 'Expense', code: '5100' }, { id: 'wages', workspaceId: 'w', name: 'Wages', type: 'expense', category: 'Expense', code: '6100' },
] as unknown as ChartAccount[];
const project = (id: string, name: string, budgetCents: number, agreedPriceCents?: number, status = 'active') =>
  ({ id, name, workspaceId: 'w', status, type: 'general', budgetCents, dimensions: [], createdAt: '2026-01-02', metadata: { client: 'Quay club', ...(agreedPriceCents ? { agreedPriceCents } : {}) } }) as unknown as Project;
const ramp = project('ramp', 'Boat ramp', 600_000, 1_000_000), shed = project('shed', 'Tool shed', 300_000, 500_000), fence = project('fence', 'Fence', 0);
let n = 0;
const entry = (date: string, lines: Array<[string, number, string?]>) => ({
  id: `t${++n}`, workspaceId: 'w', uid: 'u', date, description: 'x', currency: 'USD', status: 'completed', type: 'actual', totalAmountCents: 1,
  lines: lines.map(([accountId, amountCents, p], i) => ({ id: `${n}-${i}`, accountId, amountCents, ...(p ? { dimensions: { project: p } } : {}) })),
}) as unknown as Transaction;
const transactions = [
  entry('2026-02-03', [['bank', 400_000], ['sales', -400_000, 'ramp']]),
  entry('2026-02-10', [['timber', 90_000, 'ramp'], ['wages', 60_000, 'ramp'], ['bank', -150_000]]),
  entry('2026-03-05', [['timber', 330_000, 'shed'], ['bank', -330_000]]),
  entry('2026-03-06', [['bank', 200_000], ['sales', -200_000, 'shed']]),
  entry('2026-03-31', [['wages', 7_700, 'fence'], ['bank', -7_700]]),
  entry('2026-04-09', [['wages', 300_000, 'ramp'], ['bank', -300_000]]),
];
const resultsTo = (day: string) => projectResults([ramp, shed, fence], transactions.filter(t => t.date <= day), accounts, [], 'USD');

describe('work in progress, the figures', () => {
  test('how far, what it is worth and what was billed ahead or not yet', () => {
    const march = workInProgress([ramp, shed, fence], resultsTo('2026-03-31'));
    assert.deepEqual(march.map(r => [r.project.name, r.costCents, r.done, r.earnedCents, r.billedCents, r.aheadCents, r.expectedProfitCents, r.overCost]), [
      ['Boat ramp', 150_000, 0.25, 250_000, 400_000, 150_000, 400_000, false],
      ['Fence', 7_700, null, null, 0, null, null, false],
      ['Tool shed', 330_000, 1, 500_000, 200_000, -300_000, 170_000, true],
    ]);
    assert.deepEqual(workInProgressTotals(march), {
      count: 2, priceCents: 1_500_000, expectedCostCents: 900_000, costCents: 480_000, billedCents: 600_000, earnedCents: 750_000, aheadCents: 150_000, notBilledCents: 300_000, expectedProfitCents: 570_000,
    });
    const april = workInProgressRow(ramp, resultsTo('2026-04-30').ramp);
    assert.deepEqual([april.done, april.earnedCents, april.aheadCents], [0.75, 750_000, -350_000]);
  });

  test('a finished project is fully done at its real cost; an archived one waits to be asked for', () => {
    const finished = workInProgressRow({ ...ramp, status: 'completed' }, { incomeCents: 1_000_000, expenseCents: 450_000 });
    assert.deepEqual([finished.done, finished.earnedCents, finished.aheadCents, finished.expectedProfitCents], [1, 1_000_000, 0, 550_000]);
    const old = { ...shed, status: 'archived' } as Project;
    assert.equal(workInProgress([old], resultsTo('2026-03-31')).length, 0);
    assert.equal(workInProgress([old], resultsTo('2026-03-31'), true).length, 1);
  });

  test('yen and dinars stay whole in their smallest unit, and money taken back is no negative progress', () => {
    // ¥100,000 × 1/3 = ¥33,333; KWD 1.000 × 2/3 = 0.667
    assert.equal(workInProgressRow(project('a', 'A', 30_000, 100_000), { incomeCents: 0, expenseCents: 10_000 }).earnedCents, 33_333);
    assert.equal(workInProgressRow(project('b', 'B', 300, 1_000), { incomeCents: 0, expenseCents: 200 }).earnedCents, 667);
    const refunded = workInProgressRow(ramp, { incomeCents: 0, expenseCents: -5_000 });
    assert.deepEqual([refunded.done, refunded.earnedCents, refunded.aheadCents], [0, 0, 0]);
  });

  test('the accounts of a project add up to its cost, also with the older part from the server', () => {
    const books = { transactions, accounts, nodes: [], homeCurrency: 'USD' };
    assert.deepEqual(projectCostsByAccount([ramp, shed], books), { ramp: { timber: 90_000, wages: 360_000 }, shed: { timber: 330_000 } });
    const opening = { asOf: '2026-02-28', byProject: { ramp: { timber: 90_000, wages: 60_000, sales: -400_000 } } };
    assert.deepEqual(projectCostsByAccount([ramp, shed], { ...books, transactions: transactions.slice(2), opening }).ramp, { timber: 90_000, wages: 360_000 });
  });

  test('the price takes whole amounts only', () => {
    assert.equal(editableValueProblem('projects', 'metadata.agreedPriceCents', 500), null);
    for (const bad of [-1, 1.5, '12']) assert.ok(editableValueProblem('projects', 'metadata.agreedPriceCents', bad));
  });
});

describe('work in progress, the page', () => {
  beforeEach(() => {
    setComponentWorkspace('owner');
    useDataNeedsStore.setState(s => ({ loaded: { ...s.loaded, projects: true, transactions: true, accounts: true } }));
    useLedgerStore.setState({ projects: [ramp, shed, fence], transactions, accounts, dimensionNodes: [], truncatedCollections: {} } as never);
  });
  afterEach(cleanup);
  const row = (name: string) => screen.getByRole('row', { name: new RegExp(`^${name}`) });

  test('the period’s last day decides, and a cost opens its accounts', () => {
    const view = render(<WorkInProgressView endDate="2026-03-31" />);
    assert.match(row('Boat ramp').textContent || '', new RegExp(`25\\.0%.*${moneyPattern(250_000)}.*${moneyPattern(400_000)}.*${moneyPattern(150_000)} Billed ahead of the work`));
    assert.match(row('Tool shed').textContent || '', new RegExp(`Above the expected cost.*${moneyPattern(300_000)} Done, not billed yet`));
    assert.ok(screen.getByText(/are not in the total/));
    fireEvent.click(screen.getByRole('button', { name: /what Boat ramp was spent on/ }));
    const list = screen.getByRole('list');
    assert.deepEqual(within(list).getAllByRole('listitem').map(li => li.textContent), [`5100 Timber${expectedMoney(90_000)}`, `6100 Wages${expectedMoney(60_000)}`]);
    view.rerender(<WorkInProgressView endDate="2026-04-30" />);
    assert.match(row('Boat ramp').textContent || '', new RegExp(`75\\.0%.*${moneyPattern(350_000)} Done, not billed yet`));
  });

  test('a price typed here is saved with the project and leaves its client alone', async t => {
    const saved: unknown[] = [];
    t.mock.method(inlineRecordAdapter, 'read', async () => ({ ...fence, workspaceId: useLedgerStore.getState() && inlineRecordAdapter.session()!.workspaceId }));
    t.mock.method(inlineRecordAdapter, 'update', async (_target: unknown, fields: unknown, expected: unknown) => { saved.push([fields, expected]); });
    render(<WorkInProgressView endDate="2026-03-31" />);
    fireEvent.click(screen.getByRole('button', { name: /Agreed price of Fence/ }));
    const box = screen.getByRole('textbox');
    fireEvent.change(box, { target: { value: inputMoney(25_050) } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.deepEqual(saved, [[{ 'metadata.agreedPriceCents': 25_050 }, { 'metadata.agreedPriceCents': '' }]]);
    const kept = useLedgerStore.getState().projects.find(p => p.id === 'fence')!;
    assert.deepEqual(kept.metadata, { client: 'Quay club', agreedPriceCents: 25_050 });
  });

  test('a viewer reads and cannot type', () => {
    setComponentWorkspace('viewer');
    render(<WorkInProgressView endDate="2026-03-31" />);
    assert.equal(screen.queryByRole('button', { name: /Agreed price of/ }), null);
  });
});
