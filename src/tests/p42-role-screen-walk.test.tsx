/**
 * P4.2 role screen walk: a role that may not change a setting or run payroll sees no
 * control that fails and gets a plain line that says why. The same writes sent straight
 * to the local server are refused with 403 and write nothing.
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import PayrollView from '../components/hr/PayrollView';
import AISettings from '../components/platform/settings/AISettings';
import AppearanceSettings from '../components/platform/settings/AppearanceSettings';
import CustomerPortalLink from '../components/sales/CustomerPortalLink';
import { RelatedRecordEditButton } from '../components/common/RelatedRecordEditButton';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import { makeChartAccount } from './fixtures';
import { bootSec13LiveContext } from './helpers/sec13RouteMatrix';
import type { Customer, Employee } from '../types';

const realFetch = globalThis.fetch;
const accounts = [
  makeChartAccount({ id: 'bank', code: '1000', name: 'Checking', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'wages', code: '6000', name: 'Wages and salaries', type: 'expense', category: 'Payroll' }),
  makeChartAccount({ id: 'ptax', code: '6010', name: 'Payroll tax expense', type: 'expense', category: 'Payroll' }),
  makeChartAccount({ id: 'liab', code: '2100', name: 'Payroll liabilities', type: 'liability', category: 'Current liabilities' }),
];
const ann = { id: 'ann', uid: 'u', workspaceId: 'component-workspace', name: 'Ann', role: 'Staff', salaryCents: 6_000_000, payFrequency: 'Monthly', status: 'Active', filingStatus: 'Single', state: 'TX', createdAt: '2026-01-01' } as Employee;

afterEach(async () => {
  cleanup();
  globalThis.fetch = realFetch;
  getSupabase().realtime.disconnect();
  await getSupabase().auth.dispose();
});

describe('P4.2 role screen walk', () => {
  test('payroll: a bookkeeper sees no run control and a plain line why', () => {
    setComponentWorkspace('bookkeeper');
    useLedgerStore.setState({ employees: [ann], payRuns: [], accounts } as never);
    markComponentCollectionsLoaded('employees', 'payRuns');
    render(<PayrollView />);
    assert.equal(screen.queryByRole('button', { name: /Generate Pay Run/ }), null);
    assert.equal(screen.queryByRole('button', { name: /Generate First Pay Run/ }), null);
    assert.equal(screen.queryByRole('button', { name: /Import from payroll provider/ }), null);
    assert.ok(screen.getByText('Only owners and accountants can run payroll.'));
  });

  test('AI settings: a bookkeeper sees no Save controls and a plain line why, but can still clear patterns', () => {
    setComponentWorkspace('bookkeeper');
    render(<AISettings />);
    assert.equal(screen.queryByRole('button', { name: 'Save assistant boundary' }), null);
    assert.equal(screen.queryByRole('button', { name: 'Save matching threshold' }), null);
    assert.ok(screen.getByText('Only owners and accountants can change AI settings.'));
    assert.equal((screen.getByLabelText('Assistant world read boundary') as HTMLSelectElement).disabled, true);
    assert.equal((screen.getByLabelText(/Matching confidence/) as HTMLInputElement).disabled, true);
    assert.ok(screen.getByRole('button', { name: 'Clear learned patterns' }));
  });

  test('AI settings: a viewer sees no Save or Delete control, and a plain line why', () => {
    setComponentWorkspace('viewer');
    render(<AISettings />);
    assert.equal(screen.queryByRole('button', { name: 'Save assistant boundary' }), null);
    assert.equal(screen.queryByRole('button', { name: 'Save matching threshold' }), null);
    assert.equal(screen.queryByRole('button', { name: 'Clear learned patterns' }), null);
    assert.ok(screen.getByText('Only owners and accountants can change AI settings.'));
    assert.ok(screen.getByText('Only owners, accountants and bookkeepers can clear learned patterns.'));
  });

  test('appearance: a bookkeeper cannot change time zone, fiscal year or tax rounding and sees why', () => {
    setComponentWorkspace('bookkeeper');
    globalThis.fetch = (async () => Response.json({ status: 'success', data: {} })) as typeof fetch;
    render(<AppearanceSettings />);
    assert.equal((screen.getByLabelText(/Workspace Timezone/) as HTMLSelectElement).disabled, true);
    assert.equal((screen.getByLabelText('Fiscal year starts in') as HTMLSelectElement).disabled, true);
    assert.equal((screen.getByLabelText('Tax rounding') as HTMLSelectElement).disabled, true);
    assert.ok(screen.getByText('Only owners and accountants can change the time zone.'));
    assert.ok(screen.getByText('Only owners and accountants can change the fiscal year start.'));
    assert.ok(screen.getByText('Only owners and accountants can change tax rounding.'));
  });

  test('customer portal link: a viewer sees no share control and a plain line why', () => {
    setComponentWorkspace('viewer');
    render(<CustomerPortalLink customer={{ id: 'c1', name: 'Cust' } as Customer} />);
    assert.equal(screen.queryByRole('button', { name: /portal link/i }), null);
    assert.ok(screen.getByText('Only owners, accountants and bookkeepers can share a portal link.'));
  });

  test('shared related-record edit button is hidden from viewers and shown to owners', () => {
    setComponentWorkspace('viewer');
    render(<RelatedRecordEditButton target={{ kind: 'vendors', id: 'v1' }} />);
    assert.equal(screen.queryByRole('button', { name: 'Edit details' }), null);
    cleanup();
    setComponentWorkspace('owner');
    render(<RelatedRecordEditButton target={{ kind: 'vendors', id: 'v1' }} />);
    assert.ok(screen.getByRole('button', { name: 'Edit details' }));
  });

  test('server refuses the hidden writes with 403 and writes nothing', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, async () => {
    const ctx = await bootSec13LiveContext('p42role');
    try {
      await ctx.db.collection('workspaces').doc(ctx.wsA).update({ timezone: 'UTC' } as never);
      const payRunRes = await ctx.call('POST', `/api/v1/workspaces/${ctx.wsA}/pay-runs`, ctx.tokens.bookkeeperA, {});
      assert.equal(payRunRes.status, 403);
      const settingsRes = await ctx.call('POST', '/api/v1/commands/workspace.settings', ctx.tokens.bookkeeperA, { workspaceId: ctx.wsA, input: { timezone: 'Asia/Tokyo' } });
      assert.equal(settingsRes.status, 403);
      const viewerSettingsRes = await ctx.call('POST', '/api/v1/commands/workspace.settings', ctx.tokens.viewerA, { workspaceId: ctx.wsA, input: { timezone: 'Asia/Tokyo' } });
      assert.equal(viewerSettingsRes.status, 403);
      const viewerPortalRes = await ctx.call('POST', `/api/v1/workspaces/${ctx.wsA}/customers/cust1/portal-link`, ctx.tokens.viewerA, {});
      assert.equal(viewerPortalRes.status, 403);
      const ws = (await ctx.db.collection('workspaces').doc(ctx.wsA).get()).data() as { timezone?: string };
      assert.equal(ws.timezone, 'UTC');
      const payRuns = await ctx.db.collection('payRuns').where('workspaceId', '==', ctx.wsA).get();
      assert.equal(payRuns.size, 0);
    } finally {
      await ctx.close(['payRuns', 'payRuns_lines', 'portalTokens']);
    }
  });
});
