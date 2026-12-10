/**
 * F-9 / P2-63 batch 3: unsaved-changes guards (`useGuardedClose` / `confirmUnsavedLeave`) across
 * the remaining 13 standalone write dialogs (plus `OrderDeliveryDialog` covered in `deliveries.test.tsx`).
 */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React, { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { confirmUnsavedLeave } from '../hooks/useDialog';
import DisposeAssetDialog from '../components/assets/DisposeAssetDialog';
import TransferAssetDialog from '../components/assets/TransferAssetDialog';
import MergePartyDialog from '../components/common/MergePartyDialog';
import { DirectDepositDialog } from '../components/hr/DirectDepositDialog';
import CategoryManagerDialog from '../components/inventory/CategoryManagerDialog';
import InventoryItemDialog from '../components/inventory/InventoryItemDialog';
import MergeAccountDialog from '../components/ledger/MergeAccountDialog';
import { WorkspacePolicyDialog } from '../components/platform/WorkspacePolicyDialog';
import type { SystemCommandCenterModel } from '../components/platform/SystemCommandCenter';
import PaymentRunDialog from '../components/purchases/PaymentRunDialog';
import EstimateDepositDialog from '../components/sales/EstimateDepositDialog';
import InvoiceEmailDialog from '../components/sales/InvoiceEmailDialog';
import BulkPaymentDialog from '../components/ui/BulkPaymentDialog';
import SavedViewsManagerModal from '../components/ui/SavedViewsManagerModal';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { Bill, Customer, Estimate, FixedAsset, InventoryItem, PayRun, Vendor, Workspace } from '../types';
import { makeChartAccount, makeInvoice } from './fixtures';

const EUR = 'EUR';

const accounts = [
  makeChartAccount({ id: 'bank-1', name: 'Checking', code: '1010', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'bank-2', name: 'Savings', code: '1020', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'equip', name: 'Equipment', code: '1500', type: 'asset', category: 'Fixed Asset' }),
  makeChartAccount({ id: 'accum', name: 'Accumulated Depreciation', code: '1590', type: 'asset', category: 'Fixed Asset' }),
  makeChartAccount({ id: 'gain', name: 'Gain or Loss on Disposal', code: '7100', type: 'expense', category: 'Other Expense' }),
  makeChartAccount({ id: 'office-a', name: 'Office Supplies', code: '6100', type: 'expense', category: 'Operating' }),
  makeChartAccount({ id: 'office-b', name: 'Office Expenses', code: '6110', type: 'expense', category: 'Operating' }),
];

const fixedAsset: FixedAsset = {
  id: 'ast-1',
  uid: 'u1',
  workspaceId: 'w1',
  name: 'Delivery Van',
  purchaseDate: '2025-01-01',
  purchasePriceCents: 240_000,
  salvageValueCents: 0,
  usefulLifeMonths: 48,
  depreciationMethod: 'straight_line',
  accumulatedDepreciationCents: 60_000,
  assetAccountId: 'equip',
  accumulatedAccountId: 'accum',
  location: 'HQ',
  status: 'active',
  createdAt: '2025-01-01',
};

const keepCustomer: Customer = {
  id: 'cust-keep',
  uid: 'u1',
  workspaceId: 'w1',
  name: 'Norden GmbH',
  email: 'ap@norden.example',
  createdAt: '2026-01-01',
};

const dupCustomer: Customer = {
  id: 'cust-dup',
  uid: 'u1',
  workspaceId: 'w1',
  name: 'Norden GmbH Berlin',
  email: 'ap@norden.example',
  createdAt: '2026-01-02',
};

const vendorOne: Vendor = {
  id: 'vend-1',
  uid: 'u1',
  workspaceId: 'w1',
  name: 'Nordic Parts AB',
  email: 'billing@nordic.example',
  createdAt: '2026-01-01',
};

const openBill: Bill = {
  id: 'bill-1',
  uid: 'u1',
  workspaceId: 'w1',
  vendorId: 'vend-1',
  vendorName: 'Nordic Parts AB',
  number: 'BILL-01',
  date: '2026-03-01',
  dueDate: '2026-03-05',
  amountCents: 45_000,
  amountPaidCents: 0,
  currency: EUR,
  status: 'open',
  createdAt: '2026-03-01',
};

const estimateDoc: Estimate = {
  id: 'est-1',
  uid: 'u1',
  workspaceId: 'w1',
  customerId: 'cust-keep',
  customerName: 'Norden GmbH',
  number: 'EST-10',
  date: '2026-03-01',
  amountCents: 80_000,
  currency: EUR,
  status: 'accepted',
  createdAt: '2026-03-01',
};

const sentInvoice = makeInvoice({
  id: 'inv-mail-1',
  number: 'INV-900',
  customerId: 'cust-keep',
  customerName: 'Norden GmbH',
  status: 'sent',
  currency: EUR,
  amountCents: 32_000,
  amountPaidCents: 0,
  date: '2026-03-01',
});

const itemWithCategory: InventoryItem = {
  id: 'item-1',
  uid: 'u1',
  workspaceId: 'w1',
  name: 'Brass Valve',
  sku: 'BV-1',
  category: 'Hardware',
  unitPriceCents: 2_500,
  unitCostCents: 1_100,
  quantityAtHand: 4,
  reorderPoint: 1,
  createdAt: '2026-01-01',
};

const payRun: PayRun = {
  id: 'pr-1',
  workspaceId: 'w1',
  date: '2026-03-15',
  periodStart: '2026-03-01',
  periodEnd: '2026-03-15',
  status: 'posted',
  grossCents: 300_000,
  netCents: 240_000,
  employees: [{ employeeId: 'emp-1', name: 'Dana', grossCents: 300_000, netCents: 240_000, deductionsCents: 60_000, employerTaxesCents: 20_000 }],
} as unknown as PayRun;

function PolicyDialogHarness({ onClose }: { onClose: () => void }) {
  const [formState, setFormState] = useState({
    plan: 'sandbox',
    concurrentUserLimit: 50,
    maxSeats: 3,
    computeCreditBalance: 100000,
    apiQuotaMonthlyLimitCents: 0,
    creditCostMultiplier: 1,
    quotaCentsMultiplier: 1,
    bypassBilling: false,
    customKeyCreditCharge: 10,
    customKeyCentsCharge: 0,
  });
  const [activeFormTab, setActiveFormTab] = useState<'tier' | 'access' | 'credits' | 'rates' | 'roadmap'>('tier');
  const model = {
    overlay1DialogProps: { role: 'dialog' as const, 'aria-modal': true as const, tabIndex: -1 },
    overlay1TitleId: 'policy-title',
    formId: 'policy-form',
    editingWorkspace: {
      id: 'ws-policy-1',
      name: 'Norden Books',
      plan: 'sandbox',
      concurrentUserLimit: 50,
      maxSeats: 3,
      computeCreditBalance: 100000,
      apiQuotaMonthlyLimitCents: 0,
      creditCostMultiplier: 1,
      quotaCentsMultiplier: 1,
      bypassBilling: false,
      customKeyCreditCharge: 10,
      customKeyCentsCharge: 0,
    },
    setEditingWorkspace: (next: unknown) => {
      if (next === null) onClose();
    },
    savingWorkspace: false,
    activeFormTab,
    setActiveFormTab,
    formState,
    setFormState,
    handleSaveWorkspaceLimits: (e: React.FormEvent) => e.preventDefault(),
  } as unknown as SystemCommandCenterModel;
  return <WorkspacePolicyDialog model={model} />;
}

interface DialogCase {
  name: string;
  expectedPrompt: RegExp;
  mount: (onClose: () => void) => React.ReactElement;
  makeDirty: () => void;
  triggerDismiss: () => void;
}

const DIALOG_CASES: DialogCase[] = [
  {
    name: 'DisposeAssetDialog',
    expectedPrompt: /Discard your changes to this asset disposal\?/i,
    mount: onClose => (
      <DisposeAssetDialog asset={fixedAsset} accounts={accounts} workspaceId="w1" today="2026-06-01" currency={EUR} onClose={onClose} />
    ),
    makeDirty: () => {
      fireEvent.change(screen.getByLabelText(/Amount received/i), { target: { value: '500' } });
    },
    triggerDismiss: () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    },
  },
  {
    name: 'TransferAssetDialog',
    expectedPrompt: /Discard your changes to this asset transfer\?/i,
    mount: onClose => (
      <TransferAssetDialog asset={fixedAsset} accounts={accounts} workspaceId="w1" today="2026-06-01" currency={EUR} onClose={onClose} />
    ),
    makeDirty: () => {
      fireEvent.change(screen.getByLabelText('Location'), { target: { value: 'Berlin Warehouse' } });
    },
    triggerDismiss: () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    },
  },
  {
    name: 'MergePartyDialog',
    expectedPrompt: /Discard your changes to this customer merge\?/i,
    mount: onClose => <MergePartyDialog side="customer" party={keepCustomer} onClose={onClose} />,
    makeDirty: () => {
      fireEvent.change(screen.getByLabelText(/Duplicate customer to merge in/i), { target: { value: 'cust-dup' } });
    },
    triggerDismiss: () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    },
  },
  {
    name: 'DirectDepositDialog',
    expectedPrompt: /Discard your changes to this direct deposit\?/i,
    mount: onClose => <DirectDepositDialog run={payRun} workspace={{ id: 'w1', name: 'Norden GmbH', currency: EUR }} onClose={onClose} />,
    makeDirty: () => {
      fireEvent.change(screen.getByLabelText(/Company ID from your bank/i), { target: { value: '1234567890' } });
    },
    triggerDismiss: () => {
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    },
  },
  {
    name: 'CategoryManagerDialog',
    expectedPrompt: /Discard your changes to this category changes\?/i,
    mount: onClose => <CategoryManagerDialog items={[itemWithCategory]} onClose={onClose} />,
    makeDirty: () => {
      fireEvent.change(screen.getByLabelText('New name for Hardware'), { target: { value: 'Fittings' } });
    },
    triggerDismiss: () => {
      fireEvent.click(screen.getByRole('button', { name: 'Close item categories' }));
    },
  },
  {
    name: 'InventoryItemDialog',
    expectedPrompt: /Discard your changes to this item\?/i,
    mount: onClose => (
      <InventoryItemDialog
        open
        editingItem={null}
        categories={['Hardware']}
        canChangeStock
        currency={EUR}
        onClose={onClose}
        onSubmit={e => e.preventDefault()}
        onAdjust={() => {}}
      />
    ),
    makeDirty: () => {
      fireEvent.change(screen.getByLabelText('Item Name'), { target: { value: 'Copper Pipe' } });
    },
    triggerDismiss: () => {
      fireEvent.click(screen.getByRole('button', { name: 'Close item dialog' }));
    },
  },
  {
    name: 'MergeAccountDialog',
    expectedPrompt: /Discard your changes to this account merge\?/i,
    mount: onClose => <MergeAccountDialog account={accounts[5]} accounts={accounts} onClose={onClose} />,
    makeDirty: () => {
      fireEvent.change(screen.getByLabelText('Account to keep'), { target: { value: 'office-b' } });
    },
    triggerDismiss: () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    },
  },
  {
    name: 'WorkspacePolicyDialog',
    expectedPrompt: /Discard your changes to this workspace policy\?/i,
    mount: onClose => <PolicyDialogHarness onClose={onClose} />,
    makeDirty: () => {
      const selects = screen.getAllByRole('combobox');
      fireEvent.change(selects[0], { target: { value: 'pro' } });
    },
    triggerDismiss: () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    },
  },
  {
    name: 'PaymentRunDialog',
    expectedPrompt: /Discard your changes to this payment run\?/i,
    mount: onClose => <PaymentRunDialog bills={[openBill]} vendors={[vendorOne]} onClose={onClose} />,
    makeDirty: () => {
      fireEvent.change(screen.getByLabelText('Pay on'), { target: { value: '2026-04-01' } });
    },
    triggerDismiss: () => {
      fireEvent.click(screen.getByRole('button', { name: 'Close payment run' }));
    },
  },
  {
    name: 'EstimateDepositDialog',
    expectedPrompt: /Discard your changes to this deposit\?/i,
    mount: onClose => <EstimateDepositDialog estimate={estimateDoc} onClose={onClose} />,
    makeDirty: () => {
      fireEvent.change(screen.getByLabelText(`Deposit (${EUR})`), { target: { value: '250' } });
    },
    triggerDismiss: () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    },
  },
  {
    name: 'InvoiceEmailDialog',
    expectedPrompt: /Discard your changes to this email\?/i,
    mount: onClose => <InvoiceEmailDialog invoice={sentInvoice} onClose={onClose} />,
    makeDirty: () => {
      fireEvent.change(screen.getByLabelText('To'), { target: { value: 'cfo@norden.example' } });
    },
    triggerDismiss: () => {
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    },
  },
  {
    name: 'BulkPaymentDialog',
    expectedPrompt: /Discard your changes to this payment\?/i,
    mount: onClose => (
      <BulkPaymentDialog
        side="bill"
        documents={[{ id: 'bill-1', number: 'BILL-01', partyId: 'vend-1', partyName: 'Nordic Parts AB', amountCents: 45_000, amountPaidCents: 0, currency: EUR, status: 'open' }]}
        onClose={onClose}
        onDone={() => {}}
      />
    ),
    makeDirty: () => {
      fireEvent.change(screen.getByLabelText('Method'), { target: { value: 'check' } });
    },
    triggerDismiss: () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    },
  },
  {
    name: 'SavedViewsManagerModal',
    expectedPrompt: /Discard your changes to this saved view\?/i,
    mount: onClose => <SavedViewsManagerModal isOpen onClose={onClose} />,
    makeDirty: () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create Custom View' }));
      fireEvent.change(screen.getByLabelText(/View Name/i), { target: { value: 'High Value Receivables' } });
    },
    triggerDismiss: () => {
      fireEvent.click(screen.getByRole('button', { name: 'Close saved views dialog' }));
    },
  },
];

describe('F-9 batch 3: unsaved-changes guard across all remaining standalone write dialogs', () => {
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
    globalThis.fetch = (async () => new Response(JSON.stringify({ events: [], into: 'office-b', changes: {}, total: 0 }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;

    const ws: Workspace = {
      id: 'w1',
      name: 'Norden GmbH',
      uid: 'u1',
      members: ['u1'],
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
      customers: [keepCustomer, dupCustomer],
      vendors: [vendorOne],
      invoices: [sentInvoice],
      bills: [openBill],
      payments: [],
      assets: [fixedAsset],
      employees: [],
    });
  });

  afterEach(() => {
    cleanup();
    window.confirm = originalConfirm;
    globalThis.fetch = realFetch;
  });

  for (const dialogCase of DIALOG_CASES) {
    test(`${dialogCase.name}: clean close skips confirm, dirty close prompts on dismiss and navigation leave`, () => {
      let closed = 0;
      const cleanView = render(dialogCase.mount(() => { closed++; }));
      dialogCase.triggerDismiss();
      assert.equal(closed, 1, `${dialogCase.name} should close immediately when clean`);
      assert.equal(confirmCalls.length, 0, `${dialogCase.name} should not confirm when clean`);
      cleanView.unmount();

      closed = 0;
      confirmCalls = [];
      render(dialogCase.mount(() => { closed++; }));
      dialogCase.makeDirty();

      // Declining the discard prompt keeps the dialog open AND blocks in-app navigation leave
      confirmResult = false;
      dialogCase.triggerDismiss();
      assert.equal(closed, 0, `${dialogCase.name} must stay open when person cancels discard`);
      assert.equal(confirmCalls.length, 1);
      assert.match(confirmCalls[0], dialogCase.expectedPrompt);
      assert.equal(confirmUnsavedLeave(), false, `${dialogCase.name} blocks unsaved navigation leave`);

      // Accepting the discard prompt closes the dialog cleanly
      confirmResult = true;
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
      assert.equal(closed, 1, `${dialogCase.name} closes once person confirms discard`);
    });
  }
});
