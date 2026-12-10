/**
 * F-9 / P2-63 batch 3B: unsaved-changes guards on view/settings inline write modals and drafts
 * (`PayrollView` employee + pay-run modals, `TaxManager` tax-rate modal, `RulesSettings` rule modal,
 * `TeamSettings` invite draft, and `FeedbackWidget` unsent report).
 */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { confirmUnsavedLeave } from '../hooks/useDialog';
import { PayrollView } from '../components/hr/PayrollView';
import TaxManager from '../components/finance/TaxManager';
import { RulesSettings } from '../components/platform/settings/RulesSettings';
import TeamSettings from '../components/platform/settings/TeamSettings';
import FeedbackWidget from '../components/support/FeedbackWidget';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { Employee, Workspace } from '../types';
import { makeChartAccount } from './fixtures';

const EUR = 'EUR';

const accounts = [
  makeChartAccount({ id: 'bank-1', workspaceId: 'w1', name: 'Checking', code: '1010', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'wages-1', workspaceId: 'w1', name: 'Salaries & Wages', code: '6010', type: 'expense', category: 'Payroll' }),
  makeChartAccount({ id: 'ptax-1', workspaceId: 'w1', name: 'Employer Payroll Tax', code: '6020', type: 'expense', category: 'Payroll' }),
  makeChartAccount({ id: 'pliab-1', workspaceId: 'w1', name: 'Payroll Liabilities', code: '2110', type: 'liability', category: 'Payroll' }),
];

const rosterEmployee: Employee = {
  id: 'emp-1',
  uid: 'u1',
  workspaceId: 'w1',
  name: 'Alex Morgan',
  email: 'alex@norden.example',
  role: 'Staff Engineer',
  salaryCents: 960_000,
  payFrequency: 'Monthly',
  filingStatus: 'Single',
  workerType: 'employee',
  state: 'CA',
  status: 'Active',
  createdAt: '2026-01-01',
};

describe('F-9 batch 3B: unsaved-changes guards across view/settings modals and drafts', () => {
  const realFetch = globalThis.fetch;
  const originalConfirm = window.confirm;
  let confirmCalls: string[] = [];
  let confirmResult = true;

  beforeEach(() => {
    confirmCalls = [];
    confirmResult = true;
    window.confirm = (msg?: string) => {
      confirmCalls.push(String(msg ?? ''));
      return confirmResult;
    };
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          status: 'success',
          members: ['u1'],
          ownerUid: 'u1',
          roles: { u1: 'owner' },
          invites: [],
          entries: [],
          months: {},
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch;

    const ws: Workspace = {
      id: 'w1',
      name: 'Norden GmbH',
      uid: 'u1',
      businessType: 'custom',
      roles: { u1: 'owner' },
      currency: EUR,
      createdAt: '2026-01-01',
    };
    useAuthStore.setState({
      user: { uid: 'u1', email: 'owner@norden.example' } as never,
      currentWorkspaceId: 'w1',
      workspaces: [ws],
    });
    useLedgerStore.setState({
      accounts,
      employees: [rosterEmployee],
      payRuns: [],
      taxRates: [],
      autoRules: [],
      transactions: [],
      baseCurrency: EUR,
    });
  });

  afterEach(() => {
    cleanup();
    window.confirm = originalConfirm;
    globalThis.fetch = realFetch;
  });

  test('PayrollView AddEmployeeModal: clean close skips confirm, dirty close prompts and resets on confirm', () => {
    render(<PayrollView />);
    fireEvent.click(screen.getAllByRole('button', { name: /Add Employee/i })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Close employee dialog' }));
    assert.equal(confirmCalls.length, 0);
    assert.equal(screen.queryByRole('dialog'), null);

    fireEvent.click(screen.getAllByRole('button', { name: /Add Employee/i })[0]);
    fireEvent.change(screen.getByLabelText('Full Name'), { target: { value: 'Dana Cohen' } });

    confirmResult = false;
    fireEvent.click(screen.getByRole('button', { name: 'Close employee dialog' }));
    assert.equal(confirmCalls.length, 1);
    assert.match(confirmCalls[0], /Discard your changes to this employee\?/i);
    assert.ok(screen.getByRole('dialog'));
    assert.equal(confirmUnsavedLeave(), false);

    confirmResult = true;
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    assert.equal(screen.queryByRole('dialog'), null);
  });

  test('PayrollView ExecutePayRunModal: clean close skips confirm, dirty close prompts before discarding', () => {
    render(<PayrollView />);
    fireEvent.click(screen.getByRole('button', { name: 'Generate First Pay Run' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close payroll run dialog' }));
    assert.equal(confirmCalls.length, 0);
    assert.equal(screen.queryByRole('dialog'), null);

    fireEvent.click(screen.getByRole('button', { name: 'Generate First Pay Run' }));
    fireEvent.change(screen.getByLabelText('Who is paid'), { target: { value: 'Monthly' } });

    confirmResult = false;
    fireEvent.click(screen.getByRole('button', { name: 'Close payroll run dialog' }));
    assert.equal(confirmCalls.length, 1);
    assert.match(confirmCalls[0], /Discard your changes to this pay run\?/i);
    assert.ok(screen.getByRole('dialog'));

    confirmResult = true;
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    assert.equal(screen.queryByRole('dialog'), null);
  });

  test('TaxManager New Tax modal: clean close skips confirm, dirty close prompts before discarding', () => {
    render(<TaxManager user={{ uid: 'u1', email: 'owner@norden.example' } as never} />);
    fireEvent.click(screen.getByRole('button', { name: 'New tax' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    assert.equal(confirmCalls.length, 0);

    fireEvent.click(screen.getByRole('button', { name: 'New tax' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'VAT 19%' } });

    confirmResult = false;
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    assert.equal(confirmCalls.length, 1);
    assert.match(confirmCalls[0], /Discard your changes to this tax rate\?/i);
    assert.ok(screen.getByLabelText('Name'));

    confirmResult = true;
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    assert.equal(confirmCalls.length, 2);
  });

  test('RulesSettings Create Automation Rule modal: clean close skips confirm, dirty close prompts before discarding', () => {
    render(<RulesSettings />);
    fireEvent.click(screen.getByRole('button', { name: 'Create Rule' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    assert.equal(confirmCalls.length, 0);
    assert.equal(screen.queryByRole('dialog'), null);

    fireEvent.click(screen.getByRole('button', { name: 'Create Rule' }));
    fireEvent.change(screen.getByLabelText('Rule Name'), { target: { value: 'Cloud Hosting' } });

    confirmResult = false;
    fireEvent.click(screen.getByRole('button', { name: 'Close rule editor' }));
    assert.equal(confirmCalls.length, 1);
    assert.match(confirmCalls[0], /Discard your changes to this rule\?/i);
    assert.ok(screen.getByRole('dialog'));

    confirmResult = true;
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    assert.equal(screen.queryByRole('dialog'), null);
  });

  test('TeamSettings and FeedbackWidget register unsaved-leave guards while drafts are non-empty', async () => {
    const teamView = render(<TeamSettings />);
    const emailInput = await screen.findByLabelText('Invite team member email');
    fireEvent.change(emailInput, { target: { value: 'accountant@norden.example' } });
    confirmResult = false;
    assert.equal(confirmUnsavedLeave(), false);
    assert.match(confirmCalls[0], /You have unsaved changes\. Leave anyway\?/i);
    teamView.unmount();

    confirmCalls = [];
    render(<FeedbackWidget />);
    act(() => {
      window.dispatchEvent(new window.Event('ledgerflow:feedback'));
    });
    const bodyBox = await screen.findByLabelText('What happened?');
    fireEvent.change(bodyBox, { target: { value: 'Invoice PDF alignment issue' } });
    confirmResult = false;
    assert.equal(confirmUnsavedLeave(), false);
    assert.match(confirmCalls[0], /You have unsaved changes\. Leave anyway\?/i);
  });
});
