/**
 * F-9 / P2-63 batch 4: unsaved-changes guards on remaining inline & standalone write modals
 * (`SplitEditor`, `ListSavedFiltersMenu`, `ReceiptEmailInboxModal`, `ApiHubKeys`,
 * `DeductionsCell`, and `ConstructionActions` cost-addition & asset-placement dialogs).
 */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React, { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { confirmUnsavedLeave } from '../hooks/useDialog';
import SplitEditor from '../components/transactions/SplitEditor';
import ListSavedFiltersMenu from '../components/ui/ListSavedFiltersMenu';
import ReceiptEmailInboxModal from '../components/purchases/ReceiptEmailInboxModal';
import { ApiHubKeys } from '../components/platform/ApiHubKeys';
import { DeductionsCell } from '../components/hr/DeductionsCell';
import { ConstructionActions } from '../components/assets/ConstructionActions';
import BudgetManagerScreen from '../components/planning/BudgetManager';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { Employee, FixedAsset, Transaction, Workspace } from '../types';
import { makeChartAccount } from './fixtures';

const accounts = [
  makeChartAccount({ id: 'cash-1', workspaceId: 'w1', name: 'Operating Cash', code: '1010', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'equip-1', workspaceId: 'w1', name: 'Machinery & Equipment', code: '1510', type: 'asset', category: 'Fixed Assets' }),
  makeChartAccount({ id: 'cip-1', workspaceId: 'w1', name: 'Construction in Progress', code: '1590', type: 'asset', category: 'Fixed Assets' }),
  makeChartAccount({ id: 'exp-1', workspaceId: 'w1', name: 'Office Supplies', code: '6110', type: 'expense', category: 'Operating' }),
];

const employeeFixture: Employee = {
  id: 'emp-1',
  uid: 'u1',
  workspaceId: 'w1',
  name: 'Jordan Rivera',
  email: 'jordan@norden.example',
  role: 'Controller',
  salaryCents: 1_040_000,
  payFrequency: 'Monthly',
  filingStatus: 'Single',
  workerType: 'employee',
  state: 'NY',
  status: 'Active',
  createdAt: '2026-01-01',
};

describe('F-9 batch 4: unsaved-changes guards on inline & standalone modals', () => {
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
      new Response(JSON.stringify({ status: 'success', data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const ws: Workspace = {
      id: 'w1',
      name: 'Norden Foundry',
      uid: 'u1',
      businessType: 'custom',
      roles: { u1: 'owner' },
      currency: 'USD',
      createdAt: '2026-01-01',
    };
    useAuthStore.setState({
      user: { uid: 'u1', email: 'owner@norden.example' } as never,
      currentWorkspaceId: 'w1',
      workspaces: [ws],
      isGuest: false,
    });
    useLedgerStore.setState({
      accounts,
      vendors: [],
      employees: [employeeFixture],
      budgets: [],
      transactions: [],
      projects: [],
      assets: [],
      dimensionNodes: [],
      classes: [],
      locations: [],
    });
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = realFetch;
    window.confirm = originalConfirm;
    localStorage.clear();
  });

  test('SplitEditor closes cleanly when untouched and guards dirty split lines on Escape and navigation', () => {
    const tx: Transaction = {
      id: 'tx-1',
      uid: 'u1',
      workspaceId: 'w1',
      date: '2026-12-01',
      description: 'Vendor bundle',
      currency: 'USD',
      totalAmountCents: 10_000,
      type: 'expense',
      status: 'completed',
      lines: [{ id: 'l1', accountId: 'exp-1', accountName: 'Office Supplies', amountCents: 10_000 }],
      createdAt: '2026-12-01',
    };
    let closed = 0;
    const { unmount } = render(
      <SplitEditor transaction={tx} accounts={accounts} projects={[]} onSave={() => {}} onClose={() => { closed += 1; }} />,
    );

    fireEvent.keyDown(document, { key: 'Escape' });
    assert.equal(closed, 1);
    assert.equal(confirmCalls.length, 0);
    unmount();

    closed = 0;
    render(
      <SplitEditor transaction={tx} accounts={accounts} projects={[]} onSave={() => {}} onClose={() => { closed += 1; }} />,
    );
    fireEvent.change(screen.getByPlaceholderText(/line item description/i), {
      target: { value: 'Printer paper cases' },
    });

    confirmResult = false;
    assert.equal(confirmUnsavedLeave(), false);
    fireEvent.keyDown(document, { key: 'Escape' });
    assert.equal(closed, 0);
    assert.match(confirmCalls.at(-1) ?? '', /Discard your changes to this split transaction\?/);

    confirmResult = true;
    fireEvent.keyDown(document, { key: 'Escape' });
    assert.equal(closed, 1);
  });

  test('ListSavedFiltersMenu guards an unsaved filter name before closing on Escape', () => {
    render(<ListSavedFiltersMenu listId="invoices" current={{ status: 'unpaid' }} onApply={() => {}} />);

    fireEvent.click(screen.getByRole('button', { name: /saved filters/i }));
    const input = screen.getByPlaceholderText(/unpaid this quarter/i);
    fireEvent.change(input, { target: { value: 'Overdue Q4' } });

    confirmResult = false;
    fireEvent.keyDown(document, { key: 'Escape' });
    assert.equal((screen.getByPlaceholderText(/unpaid this quarter/i) as HTMLInputElement).value, 'Overdue Q4');
    assert.match(confirmCalls[0] ?? '', /Discard your changes to this saved filter\?/);

    confirmResult = true;
    fireEvent.keyDown(document, { key: 'Escape' });
    assert.equal(screen.queryByPlaceholderText(/unpaid this quarter/i), null);
  });

  test('ReceiptEmailInboxModal guards pasted raw .eml text before closing', () => {
    let closed = 0;
    render(<ReceiptEmailInboxModal isOpen onClose={() => { closed += 1; }} />);

    fireEvent.change(screen.getByLabelText(/paste raw e-mail/i), {
      target: { value: 'From: billing@supplier.example\nSubject: Invoice #99' },
    });

    confirmResult = false;
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    assert.equal(closed, 0);
    assert.match(confirmCalls[0] ?? '', /Discard your changes to this staged receipt e-mail\?/);

    confirmResult = true;
    fireEvent.keyDown(document, { key: 'Escape' });
    assert.equal(closed, 1);
  });

  test('ApiHubKeys hosts Escape/close guard for dirty API key credential drafts', () => {
    function Harness() {
      const [showCreateModal, setShowCreateModal] = useState(false);
      const [newKeyName, setNewKeyName] = useState('');
      const [selectedScopes, setSelectedScopes] = useState<string[]>(['ledger:read']);
      const [expiration, setExpiration] = useState<'never' | '1h' | '24h' | '30d' | '90d'>('never');
      const [perMinute, setPerMinute] = useState(120);
      const model = {
        formId: 'api-test',
        currentWorkspace: useAuthStore.getState().workspaces[0],
        nowMs: Date.now(),
        apiKey: null,
        isRegenerating: false,
        isCopied: false,
        publicKeys: [],
        newKeyName,
        setNewKeyName,
        selectedScopes,
        setSelectedScopes,
        expiration,
        setExpiration,
        perMinute,
        setPerMinute,
        showCreateModal,
        setShowCreateModal,
        generateNewKey: async () => {},
        revokeKey: async () => {},
        renameKey: async () => {},
        copyKey: () => {},
        keysError: null,
        loadWorkspaceKeys: async () => {},
      };
      return <ApiHubKeys model={model as never} />;
    }

    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: /generate new key/i }));
    const nameInput = screen.getByPlaceholderText(/acme production integration/i);
    fireEvent.change(nameInput, { target: { value: 'Warehouse ERP Token' } });

    confirmResult = false;
    fireEvent.keyDown(document, { key: 'Escape' });
    assert.ok(screen.getByPlaceholderText(/acme production integration/i));
    assert.match(confirmCalls[0] ?? '', /Discard your changes to this API key\?/);

    confirmResult = true;
    fireEvent.click(screen.getByRole('button', { name: 'Close credential form' }));
    assert.equal(screen.queryByPlaceholderText(/acme production integration/i), null);
  });

  test('AI-2 #2 (OPEN-1357): a discarded credential form starts over — name, scopes, expiry and rate limit reset', () => {
    function Harness() {
      const [showCreateModal, setShowCreateModal] = useState(false);
      const [newKeyName, setNewKeyName] = useState('');
      const [selectedScopes, setSelectedScopes] = useState<string[]>(['ledger:read']);
      const [expiration, setExpiration] = useState<'never' | '1h' | '24h' | '30d' | '90d'>('never');
      const [perMinute, setPerMinute] = useState(120);
      const model = {
        formId: 'api-test',
        currentWorkspace: useAuthStore.getState().workspaces[0],
        nowMs: Date.now(),
        apiKey: null,
        isRegenerating: false,
        isCopied: false,
        publicKeys: [],
        newKeyName,
        setNewKeyName,
        selectedScopes,
        setSelectedScopes,
        expiration,
        setExpiration,
        perMinute,
        setPerMinute,
        showCreateModal,
        setShowCreateModal,
        generateNewKey: async () => {},
        revokeKey: async () => {},
        renameKey: async () => {},
        copyKey: () => {},
        keysError: null,
        loadWorkspaceKeys: async () => {},
      };
      return <ApiHubKeys model={model as never} />;
    }

    render(<Harness />);
    const open = () => fireEvent.click(screen.getByRole('button', { name: /generate new key/i }));
    const nameInput = () => screen.getByPlaceholderText(/acme production integration/i) as HTMLInputElement;
    const checkedScopes = () => screen.getAllByRole('checkbox').filter(c => (c as HTMLInputElement).checked).length;

    open();
    fireEvent.change(nameInput(), { target: { value: 'Warehouse ERP Token' } });
    fireEvent.change(screen.getByLabelText(/ttl \/ expiration age/i), { target: { value: '30d' } });
    fireEvent.change(screen.getByLabelText(/requests a minute/i), { target: { value: '600' } });
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    assert.equal(checkedScopes(), 0, 'the form was filled in');

    confirmResult = true;
    fireEvent.keyDown(document, { key: 'Escape' }); // discard
    assert.equal(screen.queryByPlaceholderText(/acme production integration/i), null);

    open();
    assert.match(nameInput().value, /^Integration Key \(/, 'the old name is gone');
    assert.notEqual(nameInput().value, 'Warehouse ERP Token');
    assert.equal((screen.getByLabelText(/ttl \/ expiration age/i) as HTMLSelectElement).value, 'never', 'expiry reset');
    assert.equal((screen.getByLabelText(/requests a minute/i) as HTMLSelectElement).value, '120', 'rate limit reset');
    assert.ok(checkedScopes() > 0, 'scopes reset to all');

    // an untouched close leaves nothing behind either
    fireEvent.click(screen.getByRole('button', { name: 'Close credential form' }));
    assert.equal(screen.queryByPlaceholderText(/acme production integration/i), null);
    open();
    assert.match(nameInput().value, /^Integration Key \(/);
    assert.equal((screen.getByLabelText(/requests a minute/i) as HTMLSelectElement).value, '120');
  });

  test('DeductionsCell and ConstructionActions guard dirty deduction, cost addition, and asset placement drafts', () => {
    const cipAsset: FixedAsset = {
      id: 'asset-cip-1',
      uid: 'u1',
      workspaceId: 'w1',
      name: 'Kiln Line B',
      purchaseDate: '2026-11-01',
      purchasePriceCents: 250_000,
      salvageValueCents: 0,
      usefulLifeYears: 10,
      depreciationMethod: 'straight-line',
      accumulatedDepreciationCents: 0,
      status: 'in_progress',
      assetAccountId: 'cip-1',
      createdAt: '2026-11-01',
    };

    render(
      <div>
        <DeductionsCell employee={employeeFixture} canWrite />
        <ConstructionActions asset={cipAsset} accounts={accounts} workspaceId="w1" today="2026-12-04" currency="USD" />
      </div>,
    );

    fireEvent.click(screen.getByRole('button', { name: /deductions of jordan rivera/i }));
    fireEvent.change(screen.getByPlaceholderText(/401\(k\), health/i), { target: { value: 'Dental 125' } });
    confirmResult = false;
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    assert.ok(screen.getByPlaceholderText(/401\(k\), health/i));
    assert.match(confirmCalls.at(-1) ?? '', /Discard your changes to this deduction\?/);
    confirmResult = true;
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    assert.equal(screen.queryByPlaceholderText(/401\(k\), health/i), null);

    fireEvent.click(screen.getByRole('button', { name: /add cost to kiln line b/i }));
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '1250.00' } });
    confirmResult = false;
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    assert.ok(screen.getByLabelText('Amount'));
    assert.match(confirmCalls.at(-1) ?? '', /Discard your changes to this cost addition\?/);
    confirmResult = true;
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    assert.equal(screen.queryByLabelText('Amount'), null);

    fireEvent.click(screen.getByRole('button', { name: /place in service kiln line b/i }));
    fireEvent.change(screen.getByLabelText('Asset account it belongs in'), { target: { value: 'equip-1' } });
    confirmResult = false;
    fireEvent.keyDown(document, { key: 'Escape' });
    assert.ok(screen.getByLabelText('Asset account it belongs in'));
    assert.match(confirmCalls.at(-1) ?? '', /Discard your changes to this asset placement\?/);
    confirmResult = true;
    fireEvent.keyDown(document, { key: 'Escape' });
    assert.equal(screen.queryByLabelText('Asset account it belongs in'), null);
  });

  test('BudgetManager guards unsaved budget objective drafts on Escape and Abort', () => {
    render(<BudgetManagerScreen />);
    fireEvent.click(screen.getAllByRole('button', { name: /define target/i })[0]);

    const accountInput = screen.getByPlaceholderText(/select protocol node/i);
    fireEvent.change(accountInput, { target: { value: 'Office Supplies' } });

    confirmResult = false;
    fireEvent.keyDown(document, { key: 'Escape' });
    assert.ok(screen.getByPlaceholderText(/select protocol node/i));
    assert.match(confirmCalls.at(-1) ?? '', /Discard your changes to this budget\?/);

    confirmResult = true;
    fireEvent.click(screen.getByRole('button', { name: /abort/i }));
    assert.equal(confirmCalls.length >= 2, true);
  });
});
