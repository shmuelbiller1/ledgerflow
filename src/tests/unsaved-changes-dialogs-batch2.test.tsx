/**
 * F-9 batch 2: unsaved-changes guards (`useGuardedClose` / `confirmUnsavedLeave`) across the
 * remaining write dialogs (WriteOffModal, CreditActionDialog, BankLineActionDialog, SpreadDialog,
 * StockAdjustDialog, StockCountDialog, StockRevalueDialog, CogsDialog, PayrollImportDialog, and
 * PartyModal / CustomerModal / VendorModal).
 */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { confirmUnsavedLeave } from '../hooks/useDialog';
import WriteOffModal from '../components/sales/WriteOffModal';
import CreditActionDialog from '../components/finance/CreditActionDialog';
import BankLineActionDialog from '../components/ledger/BankLineActionDialog';
import SpreadDialog from '../components/common/SpreadDialog';
import StockAdjustDialog from '../components/inventory/StockAdjustDialog';
import StockCountDialog from '../components/inventory/StockCountDialog';
import StockRevalueDialog from '../components/inventory/StockRevalueDialog';
import CogsDialog from '../components/inventory/CogsDialog';
import PayrollImportDialog from '../components/hr/PayrollImportDialog';
import CustomerModal from '../components/sales/CustomerModal';
import VendorModal from '../components/purchases/VendorModal';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { InventoryItem, Workspace } from '../types';
import { makeChartAccount, makeInvoice } from './fixtures';

const EUR = 'EUR';

const accounts = [
  makeChartAccount({ id: 'bank', name: 'Checking', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'inv', name: 'Inventory', type: 'asset', category: 'Inventory' }),
  makeChartAccount({ id: 'prep', name: 'Prepaid Expenses', type: 'asset' }),
  makeChartAccount({ id: 'def', name: 'Deferred Revenue', type: 'liability' }),
  makeChartAccount({ id: 'rev', name: 'Sales Revenue', type: 'income' }),
  makeChartAccount({ id: 'cogs', name: 'Cost of Goods Sold', type: 'expense', category: 'COGS' }),
  makeChartAccount({ id: 'shrink', name: 'Inventory Shrinkage', type: 'expense' }),
  makeChartAccount({ id: 'bd', name: 'Bad Debts', type: 'expense' }),
];

const stockItem: InventoryItem = {
  id: 'it-1',
  uid: 'u1',
  workspaceId: 'w1',
  name: 'Rotor',
  sku: 'RT-1',
  unitPriceCents: 2500,
  unitCostCents: 1000,
  quantityAtHand: 8,
  reorderPoint: 2,
  createdAt: '2026-01-01',
};

const openInvoice = makeInvoice({
  id: 'inv-1',
  number: 'INV-101',
  customerId: 'c-1',
  customerName: 'Norden GmbH',
  status: 'sent',
  currency: EUR,
  amountCents: 12000,
  amountPaidCents: 0,
  date: '2026-03-01',
});

interface DialogCase {
  name: string;
  expectedPrompt: RegExp;
  mount: (onClose: () => void) => React.ReactElement;
  makeDirty: () => void;
  triggerDismiss: () => void;
}

const DIALOG_CASES: DialogCase[] = [
  {
    name: 'WriteOffModal',
    expectedPrompt: /Discard your changes to this write-off\?/,
    mount: onClose => <WriteOffModal isOpen invoice={openInvoice} onClose={onClose} />,
    makeDirty: () => { fireEvent.change(screen.getByLabelText('Write-off Reason / Notes'), { target: { value: 'Bankrupt debtor' } }); },
    triggerDismiss: () => { fireEvent.click(screen.getByText('Cancel')); },
  },
  {
    name: 'CreditActionDialog (apply)',
    expectedPrompt: /Discard your changes to this credit application\?/,
    mount: onClose => (
      <CreditActionDialog
        target={{ kind: 'customer', mode: 'apply', id: 'cn-1', number: 'CN-1', partyId: 'c-1', partyName: 'Norden GmbH', remainingCents: 5000, currency: EUR }}
        onClose={onClose}
      />
    ),
    makeDirty: () => { fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '25.00' } }); },
    triggerDismiss: () => { fireEvent.click(screen.getByText('Cancel')); },
  },
  {
    name: 'BankLineActionDialog (split)',
    expectedPrompt: /Discard your changes to this bank split\?/,
    mount: onClose => (
      <BankLineActionDialog
        target={{ mode: 'split', line: { id: 'bl-1', date: '2026-03-10', description: 'Wire', amountCents: -4000, accountId: 'bank', currency: EUR } }}
        onClose={onClose}
      />
    ),
    makeDirty: () => { fireEvent.change(screen.getByLabelText('Memo for line 1'), { target: { value: 'Office Supplies' } }); },
    triggerDismiss: () => { fireEvent.click(screen.getByText('Cancel')); },
  },
  {
    name: 'SpreadDialog',
    expectedPrompt: /Discard your changes to this schedule\?/,
    mount: onClose => <SpreadDialog kind="invoice" document={openInvoice} onClose={onClose} />,
    makeDirty: () => { fireEvent.change(screen.getByLabelText('Months'), { target: { value: '6' } }); },
    triggerDismiss: () => { fireEvent.click(screen.getByText('Cancel')); },
  },
  {
    name: 'StockAdjustDialog',
    expectedPrompt: /Discard your changes to this stock adjustment\?/,
    mount: onClose => <StockAdjustDialog item={stockItem} workspaceId="w1" accounts={accounts} currency={EUR} onClose={onClose} />,
    makeDirty: () => { fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '3' } }); },
    triggerDismiss: () => { fireEvent.click(screen.getByText('Cancel')); },
  },
  {
    name: 'StockCountDialog',
    expectedPrompt: /Discard your changes to this stock count\?/,
    mount: onClose => <StockCountDialog items={[stockItem]} workspaceId="w1" accounts={accounts} currency={EUR} onClose={onClose} />,
    makeDirty: () => { fireEvent.change(screen.getByLabelText('Counted quantity of Rotor'), { target: { value: '6' } }); },
    triggerDismiss: () => { fireEvent.click(screen.getByText('Cancel')); },
  },
  {
    name: 'StockRevalueDialog',
    expectedPrompt: /Discard your changes to this stock revaluation\?/,
    mount: onClose => <StockRevalueDialog item={stockItem} workspaceId="w1" accounts={accounts} currency={EUR} onClose={onClose} />,
    makeDirty: () => { fireEvent.change(screen.getByLabelText('New cost per unit'), { target: { value: '12.50' } }); },
    triggerDismiss: () => { fireEvent.click(screen.getByText('Cancel')); },
  },
  {
    name: 'CogsDialog',
    expectedPrompt: /Discard your changes to this cost of goods sold entry\?/,
    mount: onClose => <CogsDialog item={stockItem} workspaceId="w1" accounts={accounts} currency={EUR} onClose={onClose} />,
    makeDirty: () => { fireEvent.change(screen.getByLabelText('Units Sold / Dispatched'), { target: { value: '4' } }); },
    triggerDismiss: () => { fireEvent.click(screen.getByLabelText('Close cost of goods sold dialog')); },
  },
  {
    name: 'PayrollImportDialog',
    expectedPrompt: /Discard your changes to this payroll import\?/,
    mount: onClose => <PayrollImportDialog workspaceId="w1" accounts={accounts} dimensions={[]} currency={EUR} onClose={onClose} />,
    makeDirty: () => { fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'adp' } }); },
    triggerDismiss: () => { fireEvent.click(screen.getByText('Cancel')); },
  },
  {
    name: 'CustomerModal (PartyModal customer)',
    expectedPrompt: /Discard your changes to this customer\?/,
    mount: onClose => <CustomerModal isOpen onClose={onClose} onSave={() => {}} />,
    makeDirty: () => { fireEvent.change(screen.getByLabelText('Customer Name'), { target: { value: 'Studio Aviv' } }); },
    triggerDismiss: () => { fireEvent.click(screen.getByText('Cancel')); },
  },
  {
    name: 'VendorModal (PartyModal vendor)',
    expectedPrompt: /Discard your changes to this vendor\?/,
    mount: onClose => <VendorModal isOpen onClose={onClose} onSave={() => {}} />,
    makeDirty: () => {
      fireEvent.click(screen.getByText('Add a person'));
    },
    triggerDismiss: () => { fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' }); },
  },
];

describe('F-9 batch 2: unsaved-changes guards on remaining write dialogs', () => {
  const origConfirm = window.confirm;
  let prompts: string[] = [];
  let confirmAnswer = false;

  beforeEach(() => {
    prompts = [];
    confirmAnswer = false;
    window.confirm = ((msg?: string) => {
      prompts.push(String(msg || ''));
      return confirmAnswer;
    }) as typeof window.confirm;

    useAuthStore.setState({
      user: { uid: 'u1' } as never,
      currentWorkspaceId: 'w1',
      workspaces: [{ id: 'w1', name: 'Books', currency: EUR } as Workspace],
    });
    useLedgerStore.setState({
      accounts,
      invoices: [openInvoice],
      bills: [],
      dimensionNodes: [],
    });
  });

  afterEach(() => {
    cleanup();
    window.confirm = origConfirm;
  });

  for (const spec of DIALOG_CASES) {
    test(`${spec.name}: pristine closes silently; dirty edits guard Escape/Cancel and confirmUnsavedLeave`, () => {
      let closed = 0;
      const first = render(spec.mount(() => { closed++; }));
      assert.equal(confirmUnsavedLeave(), true);
      act(() => { spec.triggerDismiss(); });
      assert.equal(closed, 1, `${spec.name} pristine dismiss closes immediately`);
      assert.equal(prompts.length, 0, `${spec.name} pristine dismiss does not ask`);
      first.unmount();

      closed = 0;
      render(spec.mount(() => { closed++; }));
      act(() => { spec.makeDirty(); });

      confirmAnswer = false;
      assert.equal(confirmUnsavedLeave(), false, `${spec.name} blocks tab leave when dirty and declined`);
      act(() => { spec.triggerDismiss(); });
      assert.equal(closed, 0, `${spec.name} stays open when discard is declined`);
      assert.match(prompts.at(-1) || '', spec.expectedPrompt);

      confirmAnswer = true;
      act(() => { spec.triggerDismiss(); });
      assert.equal(closed, 1, `${spec.name} closes once discard is confirmed`);
    });
  }

  test('StockCountDialog search filter alone does not mark the count form dirty', () => {
    let closed = 0;
    render(<StockCountDialog items={[stockItem]} workspaceId="w1" accounts={accounts} currency={EUR} onClose={() => { closed++; }} />);
    act(() => {
      fireEvent.change(screen.getByLabelText('Filter items to count'), { target: { value: 'Rotor' } });
    });
    assert.equal(confirmUnsavedLeave(), true);
    act(() => { fireEvent.click(screen.getByText('Cancel')); });
    assert.equal(closed, 1);
    assert.equal(prompts.length, 0);
  });

  test('PartyModal clears discarded edits on confirmed close so reopening starts pristine', () => {
    let open = true;
    const view = render(<CustomerModal isOpen={open} onClose={() => { open = false; }} onSave={() => {}} />);
    act(() => {
      fireEvent.change(view.getByLabelText('Customer Name'), { target: { value: 'Unsaved contact' } });
    });
    confirmAnswer = true;
    act(() => {
      fireEvent.click(view.getByRole('button', { name: 'Cancel' }));
    });
    assert.equal(open, false);

    view.rerender(<CustomerModal isOpen={false} onClose={() => {}} onSave={() => {}} />);
    view.rerender(<CustomerModal isOpen onClose={() => { open = false; }} onSave={() => {}} />);
    assert.equal((view.getByLabelText('Customer Name') as HTMLInputElement).value, '');
    assert.equal(confirmUnsavedLeave(), true);
  });
});
