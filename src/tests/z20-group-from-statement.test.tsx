/**
 * Z-20: from the P&L or the balance sheet, "Across a group of books" opens Reports → Group Summary for the
 * same period, account by account. The period is handed over once; Group Summary opened on its own
 * keeps its own defaults.
 */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import GroupSummaryReportView from '../components/reporting/GroupSummaryReportView';
import { GroupViewLink } from '../components/reporting/GroupViewLink';
import { useUIStore } from '../stores/useUIStore';
import { getSupabase } from '../lib/db/client';
import { setComponentWorkspace } from './helpers/componentFixtures';

const realFetch = globalThis.fetch;
const groups = [{ id: 'grp_aaaaaaaa', name: 'Family', workspaceIds: ['ws-a', 'ws-b'] }];
const figures = { income: 1000, cogs: 0, grossProfit: 1000, expense: 100, netIncome: 900, totalAssets: 5000, totalLiabilities: 0, totalEquity: 5000 };

describe('Z-20: a statement opens its period across a group of books', () => {
  let asked: string[] = [];
  beforeEach(() => {
    setComponentWorkspace('owner');
    useUIStore.setState({ groupSummaryRequest: null, activeTab: 'transactions', activeReportTab: 'pnl' } as never);
    asked = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      asked.push(url);
      const body = url.startsWith('/api/v1/account/groups') ? { status: 'success', groups }
        : { group: groups[0], notIncluded: 0, members: [{ workspaceId: 'ws-a', name: 'Holding', currency: 'USD', isBalanced: true, ...figures }], total: null, accountLines: [] };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
  });
  afterEach(async () => { cleanup(); globalThis.fetch = realFetch; getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

  test('the link opens Group Summary for the same period, account by account, and the hand-over is used once', async () => {
    render(<GroupViewLink startDate="2026-04-01" endDate="2026-04-30" />);
    fireEvent.click(screen.getByRole('button', { name: 'Across a group of books' }));
    const ui = useUIStore.getState();
    assert.deepEqual([ui.activeTab, ui.activeReportTab], ['reports', 'group-summary']);
    cleanup();

    render(<GroupSummaryReportView />);
    await waitFor(() => assert.ok(asked.some(url => url.startsWith('/api/v1/reports/group-summary'))));
    const query = new URLSearchParams(asked.find(url => url.startsWith('/api/v1/reports/group-summary'))!.split('?')[1]);
    assert.deepEqual([query.get('startDate'), query.get('endDate'), query.get('detail')], ['2026-04-01', '2026-04-30', 'accounts']);
    await waitFor(() => assert.equal(useUIStore.getState().groupSummaryRequest, null, 'taken once'));
  });

  test('from a cash-basis statement the link says Group Summary is accrual (it has no cash basis)', () => {
    render(<GroupViewLink startDate="2026-04-01" endDate="2026-04-30" basis="cash" />);
    const link = screen.getByRole('button', { name: 'Across a group of books (accrual basis)' });
    assert.match(link.getAttribute('title') || '', /accrual figures only/);
  });

  test('from a P&L narrowed to one label the link says Group Summary shows all labels; both changes are named together', () => {
    render(<GroupViewLink startDate="2026-04-01" endDate="2026-04-30" labelFiltered />);
    assert.match(screen.getByRole('button', { name: 'Across a group of books (all labels)' }).getAttribute('title') || '', /no label filter/);
    cleanup();
    render(<GroupViewLink startDate="2026-04-01" endDate="2026-04-30" basis="cash" labelFiltered />);
    const both = screen.getByRole('button', { name: 'Across a group of books (accrual basis, all labels)' });
    assert.match(both.getAttribute('title') || '', /accrual figures only.*no label filter/);
  });

  test('opened on its own, Group Summary keeps its own period and the summary view', async () => {
    render(<GroupSummaryReportView />);
    await waitFor(() => assert.ok(asked.some(url => url.startsWith('/api/v1/reports/group-summary'))));
    const query = new URLSearchParams(asked.find(url => url.startsWith('/api/v1/reports/group-summary'))!.split('?')[1]);
    assert.match(String(query.get('startDate')), /^\d{4}-01-01$/);
    assert.equal(query.get('detail'), null);
  });
});
