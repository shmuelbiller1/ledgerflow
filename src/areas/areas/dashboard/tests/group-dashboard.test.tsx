/**
 * #1319: 15+ entity group dashboard (Path A).
 * The pure mapping takes the existing group summary (same access, translations, eliminations) and
 * adds entity identity, warnings and each workspace's close status for the month.
 * The bound is 50 entities, so a 20-entity proof passes and 51 is refused.
 * The component renders all 20 entities, close status, the total and the read-only notice.
 */
import './helpers/dom';
import test, { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import {
  GROUP_DASHBOARD_LIMIT_MESSAGE,
  buildGroupDashboard,
  dashboardProfileOf,
  groupDashboardProblem,
} from '../server/services/groupDashboardService';
import type { GroupSummary } from '../server/reports/groupReport';
import GroupDashboardView from '../components/reporting/GroupDashboardView';
import { registerGroupDashboardRoutes } from '../server/routes/groupDashboardRoutes';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { getSupabase } from '../lib/db/client';

test('group dashboard read route is registered as a function', () => {
  assert.equal(typeof registerGroupDashboardRoutes, 'function');
});

afterEach(async () => {
  cleanup();
  getSupabase().realtime.disconnect();
  await getSupabase().auth.dispose();
});

function summaryOf(count: number): GroupSummary {
  return {
    group: { id: 'grp_family', name: 'Family group' },
    startDate: '2026-01-01',
    endDate: '2026-12-31',
    members: Array.from({ length: count }, (_, i) => ({
      workspaceId: `ws_${i + 1}`, name: `Entity ${i + 1}`, currency: 'USD', isBalanced: true, share: 100,
      income: (i + 1) * 10_000, cogs: 0, grossProfit: (i + 1) * 10_000, expense: 1_000, netIncome: (i + 1) * 10_000 - 1_000,
      totalAssets: 50_000, totalLiabilities: 10_000, totalEquity: 40_000,
    })),
    total: {
      currency: 'USD', cta: 0,
      income: 10_000 * (count * (count + 1)) / 2, cogs: 0, grossProfit: 10_000 * (count * (count + 1)) / 2,
      expense: 1_000 * count, netIncome: 10_000 * (count * (count + 1)) / 2 - 1_000 * count,
      totalAssets: 50_000 * count, totalLiabilities: 10_000 * count, totalEquity: 40_000 * count,
      eliminated: { assets: 1_000, liabilities: 1_000, difference: 0, income: 500, cogs: 0, expense: 500, profitDifference: 0, investment: 0 },
    },
    parent: { workspaceId: 'ws_1', name: 'Entity 1' },
    notIncluded: 0,
    intercompany: { matched: 2, unmatched: [] },
  };
}

test('dashboard bound is 50 entities (covers 15+); 51 is refused with a clear message', () => {
  assert.equal(groupDashboardProblem(1), null);
  assert.equal(groupDashboardProblem(15), null);
  assert.equal(groupDashboardProblem(20), null);
  assert.equal(groupDashboardProblem(50), null);
  assert.equal(groupDashboardProblem(51), GROUP_DASHBOARD_LIMIT_MESSAGE);
  assert.match(String(groupDashboardProblem(0)), /at least one/);
});

test('mapping 20 entities keeps each member, total, profile, warnings and per-workspace close status without a second report engine', () => {
  const summary = summaryOf(20);
  summary.notIncluded = 1;
  summary.intercompany.unmatched.push({
    workspaceId: 'ws_2', transactionId: 'ic-1', date: '2026-03-01', description: 'Loan', amountCents: 500,
    currency: 'USD', withWorkspaceId: 'ws_3', withName: 'Entity 3', reason: 'missing',
  });
  const dashboard = buildGroupDashboard(summary, {
    ws_1: { legalName: 'Entity One Ltd', taxIds: [{ country: 'IL', kind: 'vat', value: '123' }], jurisdiction: 'IL', parentCompanyWorkspaceId: 'ws_1' },
  }, 'USD', {
    ws_1: { lockDate: '2026-12-31', softLockDate: '2026-12-31' },
    ws_2: { lockDate: '2026-11-30', softLockDate: '2026-12-31' },
    ws_3: {},
    ws_20: { lockDate: '2026-09-30', softLockDate: '2026-09-30', worldPeriodLocks: { east: { lockDate: '2026-12-31', softLockDate: '2026-12-31', updatedAt: '2026-12-31' } } },
  }, '2026-12');
  assert.equal(dashboard.group.entityCount, 20);
  assert.equal(dashboard.members.length, 20);
  assert.equal(dashboard.members[0].profile?.legalName, 'Entity One Ltd');
  assert.equal(dashboard.members[19].name, 'Entity 20');
  assert.deepEqual(dashboard.members[0].closeStatus, { month: '2026-12', state: 'hard', closedThrough: '2026-12-31' });
  assert.deepEqual(dashboard.members[1].closeStatus, { month: '2026-12', state: 'soft', closedThrough: '2026-12-31' });
  assert.deepEqual(dashboard.members[2].closeStatus, { month: '2026-12', state: 'open', closedThrough: '' });
  assert.deepEqual(dashboard.members[19].closeStatus, { month: '2026-12', state: 'worlds-closed', closedThrough: '2026-12-31' }, 'a per-world lock shows as some worlds closed, not a whole-workspace close');
  assert.equal(dashboard.total?.income, summary.total!.income);
  assert.deepEqual(dashboard.total?.eliminated, summary.total!.eliminated);
  assert.equal(dashboard.intercompany.unmatchedCount, 1);
  assert.equal(dashboard.notIncluded, 1);
  assert.equal(dashboard.warnings.length, 2, 'left-out member and unmatched intercompany are surfaced');
  assert.match(dashboard.warnings[0], /not open to you/);
});

test('dashboard profile drops logo bytes and keeps only identity fields', () => {
  const p = dashboardProfileOf({
    books: { legalName: 'Acme', taxIds: [{ country: 'US', kind: 'tax', value: '99' }], address: { line1: '1 Main' }, logoDataUrl: 'data:image/png;base64,AAAA' },
    labels: { 'world:a': { legalName: 'A' }, 'world:b': { legalName: 'B' } },
  });
  assert.deepEqual(p, { legalName: 'Acme', taxIds: [{ country: 'US', kind: 'tax', value: '99' }], jurisdiction: 'US', labelProfileCount: 2 });
  assert.equal('logoDataUrl' in (p || {}), false);
  assert.equal(dashboardProfileOf(undefined), null);
});

describe('GroupDashboardView', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; });

  it('says it is loading while the group list has not arrived', async () => {
    setComponentWorkspace('owner');
    let release!: (response: Response) => void;
    globalThis.fetch = (() => new Promise<Response>(resolve => { release = resolve; })) as typeof fetch;
    render(<GroupDashboardView />);
    assert.match(screen.getByRole('status').textContent || '', /Loading/);
    await waitFor(() => assert.equal(typeof release, 'function'));
    await act(async () => { release(new Response(JSON.stringify({ status: 'success', groups: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })); });
    await waitFor(() => assert.equal(screen.queryByRole('status'), null));
  });

  it('renders the 20-entity table, close status, total, eliminations and read-only notice', async () => {
    setComponentWorkspace('owner');
    useAuthStore.setState({ workspaces: [{ id: 'ws_1', uid: 'test-user', name: 'Entity 1', businessType: 'custom', createdAt: '2026-01-01', currency: 'USD' }] });
    const dashboard = buildGroupDashboard(summaryOf(20), {}, 'USD', {
      ws_1: { lockDate: '2026-12-31', softLockDate: '2026-12-31' },
      ws_2: { softLockDate: '2026-12-31' },
    }, '2026-12');
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/account/groups')) {
        return new Response(JSON.stringify({ status: 'success', groups: [{ id: 'grp_family', name: 'Family group', workspaceIds: Array.from({ length: 20 }, (_, i) => `ws_${i + 1}`) }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/api/v1/reports/group-dashboard')) {
        assert.match(url, /groupId=grp_family/);
        return new Response(JSON.stringify({ status: 'success', dashboard }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ status: 'error' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    render(<GroupDashboardView />);
    await waitFor(() => assert.ok(screen.getByRole('option', { name: 'Family group (20)' })));
    const { fireEvent } = await import('@testing-library/react');
    fireEvent.click(screen.getByRole('button', { name: /Show dashboard/i }));
    await waitFor(() => assert.ok(screen.getByText(/Entity 20/)));
    assert.ok(screen.getByText(/20 of 50 entities/));
    assert.ok(screen.getByText(/Up to 50 entities side by side/));
    assert.ok(screen.getByText(/Group total \(USD\)/));
    assert.ok(screen.getByText(/2 matched · 0 unmatched/));
    assert.ok(screen.getAllByText('Closed').length >= 1, 'close status column shows closed workspaces');
    assert.ok(screen.getAllByText('Soft-closed').length >= 1, 'close status column shows soft-closed workspaces');
  });
});
