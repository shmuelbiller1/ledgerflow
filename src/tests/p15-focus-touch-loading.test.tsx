/**
 * #1333 P1.5: standardized keyboard focus, touch targets and loading feedback.
 *
 * Source checks lock the shared CSS rules and the dialog close target class. Rendered checks
 * press real async controls and assert the shared AsyncButton loading sign (spinner, aria-busy,
 * disabled, one press at a time).
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import fs from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import SelectionBar from '../components/transactions/SelectionBar';
import TimeView from '../components/collaboration/TimeView';
import TimeRatesPanel from '../components/collaboration/TimeRatesPanel';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';

const css = fs.readFileSync(join(process.cwd(), 'src/index.css'), 'utf8');

describe('P1.5 shared focus and touch contracts', () => {
  test('high contrast keeps inset focus rings inside clipping parents', () => {
    assert.match(css, /html\.high-contrast \.focus-ring-inset:focus-visible[\s\S]*?outline-offset:\s*-3px\s*!important/);
    assert.match(css, /html\.high-contrast :where\(\[tabindex\]\):is\(\.overflow-auto[\s\S]*?outline-offset:\s*-3px\s*!important/);
  });

  test('dialog close controls use one 44px target based on the existing control height token', () => {
    const rule = css.match(/\.dialog-close\s*\{([^}]*)\}/s);
    assert.ok(rule, '.dialog-close exists');
    assert.match(rule[1], /min-height:\s*var\(--lf-control-height\)/);
    assert.match(rule[1], /min-width:\s*var\(--lf-control-height\)/);
    assert.match(rule[1], /inline-flex/);
  });

  test('every audited dialog close button carries the shared touch target', () => {
    const expected: Record<string, number> = {
      'src/components/system/HealthCheckModal.tsx': 1,
      'src/components/intelligence/DiagnosticConsole.tsx': 1,
      'src/components/inventory/CategoryManagerDialog.tsx': 1,
      'src/components/inventory/CogsDialog.tsx': 1,
      'src/components/inventory/StockAdjustDialog.tsx': 1,
      'src/components/inventory/StockCountDialog.tsx': 1,
      'src/components/inventory/StockHistoryDialog.tsx': 1,
      'src/components/hr/PayrollModals.tsx': 2,
      'src/components/banking/CashMovementDialog.tsx': 1,
      'src/components/banking/TransferModal.tsx': 1,
      'src/components/ui/BulkPaymentDialog.tsx': 1,
      'src/components/purchases/ExpenseClaims.tsx': 1,
      'src/components/purchases/PaymentRunDialog.tsx': 1,
      'src/components/purchases/PurchaseOrdersView.tsx': 2,
      'src/components/assets/TransferAssetDialog.tsx': 1,
      'src/components/assets/DisposeAssetDialog.tsx': 1,
      'src/components/sales/InvoiceEmailDialog.tsx': 1,
      'src/components/sales/WriteOffModal.tsx': 1,
      'src/components/sales/EstimateDepositDialog.tsx': 1,
      'src/components/sales/OrderDeliveryDialog.tsx': 1,
      'src/components/sales/OrderInvoiceDialog.tsx': 1,
      'src/components/ledger/MergeAccountDialog.tsx': 1,
      'src/components/common/MergePartyDialog.tsx': 1,
      'src/components/common/PartyModal.tsx': 1,
      'src/components/common/OpeningDocumentsDialog.tsx': 1,
      'src/components/platform/settings/RulesSettingsView.tsx': 2,
      'src/components/ledger/Ledger.tsx': 1,
      'src/components/ledger/JournalEntryModal.tsx': 1,
      'src/components/ledger/StatementImporter.tsx': 1,
      'src/components/transactions/SplitEditor.tsx': 1,
      'src/components/ledger/MagicEntry.tsx': 1,
      'src/components/finance/TaxManager.tsx': 1,
      'src/components/ledger/BankFeedImport.tsx': 1,
      'src/components/assets/FixedAssetsView.tsx': 1,
      'src/components/common/StagedAttachmentsField.tsx': 1,
      'src/components/finance/PaymentsView.tsx': 1,
      'src/components/intelligence/IntelligenceCenter.tsx': 1,
      'src/components/platform/settings/TeamSettings.tsx': 1,
      'src/components/platform/ToolSandbox.tsx': 1,
      'src/components/projects/ProjectsView.tsx': 2,
      'src/components/purchases/ReceiptEmailInboxModal.tsx': 1,
      'src/components/reporting/RegisteredReportExplorer.tsx': 1,
      'src/components/sales/ReceivePaymentModal.tsx': 1,
      'src/components/transactions/TransactionEditModalView.tsx': 1,
      'src/components/ui/PdfPreviewModal.tsx': 1,
      'src/components/ui/SavedViewsManagerModal.tsx': 2,
      'src/components/finance/CurrencyConverter.tsx': 1,
      'src/components/platform/ApiHubKeys.tsx': 1,
      'src/components/legal/LegalModal.tsx': 1,
    };
    for (const [file, count] of Object.entries(expected)) {
      const source = fs.readFileSync(join(process.cwd(), file), 'utf8');
      const found = source.match(/\bdialog-close\b/g)?.length ?? 0;
      assert.ok(found >= count, `${file} has ${found} dialog-close target(s), expected at least ${count}`);
    }
  });
});

describe('P1.5 async controls show the shared loading sign', () => {
  afterEach(async () => {
    cleanup();
    getSupabase().realtime.disconnect();
    await getSupabase().auth.dispose();
  });

  test('SelectionBar Set shows a spinner and aria-busy while a bulk save runs', async () => {
    setComponentWorkspace('owner');
    useAuthStore.setState({
      currentWorkspaceId: 'component-workspace',
      workspaces: [{ id: 'component-workspace', name: 'W', dimensions: [{ id: 'category', name: 'Category' }, { id: 'property', name: 'Property' }] }] as never,
    });
    useLedgerStore.setState({ dimensionNodes: [] });
    let finish: (value: boolean) => void = () => {};
    let calls = 0;
    render(
      <SelectionBar selectedCount={2} totalAmount={0} avgAmount={0} onCopy={() => {}} onClear={() => {}}
        onBulkUpdate={() => { calls += 1; return new Promise<boolean>(resolve => { finish = resolve; }); }}
        accounts={[]} formatCurrency={c => String(c)} />,
    );
    fireEvent.change(screen.getByLabelText('Set label'), { target: { value: 'Maui' } });
    const setButton = screen.getByRole('button', { name: 'Set' });
    fireEvent.click(setButton);
    await waitFor(() => assert.equal(setButton.getAttribute('aria-busy'), 'true'));
    assert.equal((setButton as HTMLButtonElement).disabled, true);
    assert.ok(setButton.querySelector('svg.animate-spin'), 'spinner is visible while the save runs');
    fireEvent.click(setButton);
    assert.equal(calls, 1, 'a second press starts nothing');
    await act(async () => { finish(true); });
    await waitFor(() => assert.equal(setButton.getAttribute('aria-busy'), null));
  });

  test('TimeView Approve waits with the shared loading sign and blocks a duplicate request', async () => {
    setComponentWorkspace('owner');
    const me = useAuthStore.getState().user!.uid;
    useLedgerStore.setState({ customers: [], projects: [] });
    let finishMove: () => void = () => {};
    const pendingMove = new Promise<void>(resolve => { finishMove = resolve; });
    const moveCalls: unknown[] = [];
    const submitted = {
      id: 'w1', kind: 'timeEntry', workspaceId: 'w1', person: 'someone', date: '2026-12-20',
      minutes: 90, description: 'Fix the roof', billable: false, status: 'submitted', createdAt: '2026-12-20T10:00:00Z',
    };
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (url.includes('/time/move')) {
        moveCalls.push(body);
        await pendingMove;
        return new Response(JSON.stringify({ status: 'success', entries: [] }), { status: 200 });
      }
      if (url.includes('/time')) {
        return new Response(JSON.stringify({ status: 'success', entries: [submitted], rates: {}, canApprove: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ status: 'success', tasks: [], people: [], uid: me }), { status: 200 });
    }) as typeof fetch;
    render(<TimeView />);
    await waitFor(() => assert.ok(screen.getByText('Waiting for approval (1)')));
    const approve = screen.getByRole('button', { name: 'Approve Fix the roof' });
    fireEvent.click(approve);
    await waitFor(() => assert.equal(approve.getAttribute('aria-busy'), 'true'));
    assert.equal((approve as HTMLButtonElement).disabled, true);
    assert.ok(approve.querySelector('svg.animate-spin'), 'spinner is visible while the approval request runs');
    fireEvent.click(approve);
    assert.equal(moveCalls.length, 1, 'a second press starts nothing');
    await act(async () => { finishMove(); });
    await waitFor(() => assert.equal(approve.getAttribute('aria-busy'), null));
  });

  test('TimeRatesPanel Set the rate waits with the shared loading sign', async () => {
    setComponentWorkspace('owner');
    useLedgerStore.setState({ projects: [{ id: 'p1', name: 'Web' }] as never, customers: [] });
    let finish: () => void = () => {};
    const pendingSave = new Promise<void>(resolve => { finish = resolve; });
    let calls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/time/rates') && init?.method === 'PUT') {
        calls += 1;
        await pendingSave;
        return new Response(JSON.stringify({ status: 'success', rates: { projects: { p1: 12000 } } }), { status: 200 });
      }
      return new Response(JSON.stringify({ status: 'success' }), { status: 200 });
    }) as typeof fetch;
    render(<TimeRatesPanel workspaceId="w1" rates={{ projects: { p1: 10000 } }} onSaved={() => {}} people={[]} />);
    fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: 'p1' } });
    fireEvent.change(document.querySelector('input[inputmode="decimal"]')!, { target: { value: '120' } });
    const setRate = screen.getByRole('button', { name: 'Set the rate' });
    fireEvent.click(setRate);
    await waitFor(() => assert.equal(setRate.getAttribute('aria-busy'), 'true'));
    assert.equal((setRate as HTMLButtonElement).disabled, true);
    assert.ok(setRate.querySelector('svg.animate-spin'), 'spinner is visible while the rate saves');
    fireEvent.click(setRate);
    assert.equal(calls, 1, 'a second press starts nothing');
    await act(async () => { finish(); });
    await waitFor(() => assert.equal(setRate.getAttribute('aria-busy'), null));
  });

  test('TimeView Log waits with the shared loading sign while the entry is saved', async () => {
    setComponentWorkspace('owner');
    const me = useAuthStore.getState().user!.uid;
    useLedgerStore.setState({ customers: [], projects: [] });
    let finishLog: () => void = () => {};
    const pendingLog = new Promise<void>(resolve => { finishLog = resolve; });
    const logCalls: unknown[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (url.includes('/time') && init?.method === 'POST') {
        logCalls.push(body);
        await pendingLog;
        return new Response(JSON.stringify({
          status: 'success',
          entry: { id: 'n1', kind: 'timeEntry', workspaceId: 'w1', person: me, date: '2026-12-25', minutes: 30, description: 'Call', billable: false, status: 'open', createdAt: '2026-12-25T10:00:00Z' },
        }), { status: 200 });
      }
      if (url.includes('/time')) {
        return new Response(JSON.stringify({ status: 'success', entries: [], rates: {}, canApprove: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ status: 'success', tasks: [], people: [] }), { status: 200 });
    }) as typeof fetch;
    render(<TimeView />);
    await waitFor(() => assert.ok(screen.getByLabelText('How long')));
    fireEvent.click(screen.getByLabelText('Billable'));
    fireEvent.change(screen.getByLabelText('How long'), { target: { value: '0:30' } });
    fireEvent.change(screen.getByLabelText('What was done'), { target: { value: 'Call' } });
    const logButton = screen.getByRole('button', { name: 'Log it' });
    fireEvent.click(logButton);
    await waitFor(() => assert.equal(logButton.getAttribute('aria-busy'), 'true'));
    assert.equal((logButton as HTMLButtonElement).disabled, true);
    assert.ok(logButton.querySelector('svg.animate-spin'), 'spinner is visible while the entry saves');
    fireEvent.click(logButton);
    assert.equal(logCalls.length, 1, 'a second press starts nothing');
    await act(async () => { finishLog(); });
    await waitFor(() => assert.equal(logButton.getAttribute('aria-busy'), null));
  });
});
