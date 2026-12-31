/**
 * #1333 P1.9: Sales and Purchases buttons, selected states and row shortcut.
 *
 * The Sales and Purchases screens had copies of the shared tonal, primary, danger and icon button
 * styles, with selected toggles that also had their own button classes. They now use the shared
 * .btn-* classes and pair .option-state selection with a shared button variant. The purchase-order
 * new-line Enter shortcut moved from a non-interactive table row to its inputs, so the row is not a
 * custom clickable candidate.
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import fs from 'node:fs';
import { join } from 'node:path';
import type { ColumnDef } from '@tanstack/react-table';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import BillApprovalDecision from '../components/purchases/BillApprovalDecision';
import PurchaseOrderLines from '../components/purchases/PurchaseOrderLines';
import { ReceiptFollowUpInbox } from '../components/purchases/ReceiptFollowUpInbox';
import VendorTaxRecordsButton from '../components/purchases/VendorTaxRecordsButton';
import { buildBillColumns } from '../components/purchases/billColumns';
import CustomerTaxCertificatesButton from '../components/sales/CustomerTaxCertificatesButton';
import InvoiceRecordPage from '../components/sales/InvoiceRecordPage';
import { MilestoneSchedule } from '../components/sales/MilestoneSchedule';
import type { Milestone } from '../lib/milestones';
import SalesSubTabs from '../components/sales/SalesSubTabs';
import { makeBill, makeInvoice } from './fixtures';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { getSupabase } from '../lib/db/client';
import { stubFetch } from './helpers/dom';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import type { Bill } from '../types';
import type { PurchaseOrder } from '../model/documents';

const source = (relativePath: string) => fs.readFileSync(join(process.cwd(), relativePath), 'utf8');
const hasShared = (relativePath: string, ...classes: string[]) => {
  const text = source(relativePath);
  for (const cls of classes) assert.match(text, new RegExp(`\\b${cls}\\b`), `${relativePath} must render ${cls}`);
  return text;
};
const noOld = (relativePath: string, ...fragments: string[]) => {
  const text = source(relativePath);
  for (const fragment of fragments) assert.equal(text.includes(fragment), false, `${relativePath} still contains ${fragment}`);
};

test('P1.9 source: approval, record and table controls use shared button variants', () => {
  hasShared('src/components/purchases/BillApprovalDecision.tsx', 'btn-primary', 'btn-danger', 'btn-tonal');
  noOld('src/components/purchases/BillApprovalDecision.tsx', 'rounded-xl bg-[var(--pos)]', 'disabled:opacity-60');
  hasShared('src/components/purchases/BillRecordPage.tsx', 'btn-tonal', 'btn-danger');
  noOld('src/components/purchases/BillRecordPage.tsx', 'inline-flex min-h-11 items-center gap-1.5 px-3 py-2');
  hasShared('src/ui/RowActionsMenu.tsx', 'btn-primary', 'btn-tonal', 'btn-danger', 'btn-quiet', 'btn-icon');
  assert.match(source('src/components/purchases/billColumns.tsx'), /RowActionsMenu/, 'bill row actions use the one shared menu');
  noOld('src/components/purchases/billColumns.tsx', 'p-2.5 bg-[var(--surface)]', 'min-h-11 px-2 py-1');
  hasShared('src/components/purchases/ExpectedBills.tsx', 'btn-tonal', 'btn-quiet');
  hasShared('src/components/purchases/PurchaseOrderLines.tsx', 'btn-quiet', 'btn-icon');
});

test('P1.9 source: purchase page and inbox controls use shared button variants', () => {
  hasShared('src/components/purchases/Purchases.tsx', 'btn-tonal', 'btn-primary', 'btn-quiet');
  hasShared('src/components/purchases/ReceiptFollowUpInbox.tsx', 'btn-tonal', 'btn-quiet', 'btn-icon');
  hasShared('src/components/purchases/VendorUploadsInbox.tsx', 'btn-primary', 'btn-tonal', 'btn-danger', 'btn-quiet');
  noOld('src/components/purchases/VendorUploadsInbox.tsx', '${button}', 'inline-flex min-h-11 items-center gap-1.5 rounded-md');
  hasShared('src/components/purchases/ReceiptEmailInboxLauncher.tsx', 'btn-quiet');
  hasShared('src/components/purchases/VendorTaxRecordsButton.tsx', 'btn-tonal', 'btn-quiet');
});

test('P1.9 source: sales record, modal, table, header and widget controls use shared button variants', () => {
  hasShared('src/components/sales/InvoiceRecordPage.tsx', 'btn-tonal', 'btn-danger');
  noOld('src/components/sales/InvoiceRecordPage.tsx', 'inline-flex min-h-11 items-center gap-1.5 px-3 py-2');
  hasShared('src/components/sales/InvoiceModal.tsx', 'btn-quiet', 'btn-icon', 'btn-tonal');
  hasShared('src/components/sales/InvoiceModalOptionsAndFooter.tsx', 'btn-tonal');
  hasShared('src/components/sales/salesColumns.tsx', 'btn-primary', 'btn-tonal', 'btn-danger', 'btn-quiet', 'btn-icon');
  noOld('src/components/sales/salesColumns.tsx', 'p-2.5 bg-[var(--surface)]', 'p-2.5 bg-[var(--neg)]/10');
  hasShared('src/components/sales/Sales.tsx', 'btn-tonal', 'btn-primary', 'btn-quiet');
  hasShared('src/areas/sales/ui/CustomersTab.tsx', 'btn-tonal', 'btn-quiet', 'btn-icon');
  hasShared('src/components/sales/CustomerPortalLink.tsx', 'btn-primary', 'btn-quiet', 'btn-danger');
  hasShared('src/components/sales/CustomerTaxCertificatesButton.tsx', 'btn-tonal', 'btn-quiet');
  hasShared('src/components/sales/EmailStatementsButton.tsx', 'btn-tonal');
  hasShared('src/components/sales/EstimateSignLink.tsx', 'btn-tonal');
  hasShared('src/components/sales/MilestoneSchedule.tsx', 'btn-primary', 'btn-quiet');
  hasShared('src/components/sales/CreditLimitRefusalPanel.tsx', 'btn-danger');
  hasShared('src/components/sales/PublicInvoicePage.tsx', 'btn-tonal', 'btn-primary', 'btn-quiet');
  hasShared('src/components/sales/PublicEstimatePage.tsx', 'btn-primary');
});

test('P1.9 source: selected-state controls pair .option-state with a shared button variant', () => {
  for (const file of [
    'src/components/sales/SalesSubTabs.tsx',
    'src/components/sales/CustomerPortalPage.tsx',
    'src/components/sales/CustomerActivityTimeline.tsx',
    'src/components/sales/salesColumns.tsx',
    'src/components/purchases/Purchases.tsx',
    'src/components/purchases/ReceiptFollowUpInbox.tsx',
  ]) {
    const text = hasShared(file, 'option-state');
    assert.match(text, /option-state[^"'`]*\bbtn-(primary|tonal|quiet|danger|icon)\b|option-state btn-(primary|tonal|quiet|danger|icon)|\bbtn-(primary|tonal|quiet|danger|icon)[^"'`]*option-state/,
      `${file} selected control must pair .option-state with a shared button variant`);
  }
});

test('P1.9 source: the purchase-order new-line Enter shortcut is on the inputs, not the table row', () => {
  const text = source('src/components/purchases/PurchaseOrderLines.tsx');
  assert.doesNotMatch(text, /<tr\s+onKeyDown=/);
  assert.ok((text.match(/onKeyDown=\{\(e\) => \{ if \(e\.key === 'Enter'\)/g) || []).length >= 3,
    'the description, quantity and unit price inputs each keep Enter-to-add');
});

describe('P1.9 rendered Sales and Purchases shared controls', () => {
  afterEach(async () => {
    cleanup();
    await getSupabase().auth.dispose();
  });

  test('BillApprovalDecision renders shared primary, danger and tonal buttons', () => {
    render(<BillApprovalDecision billLabel="B-7" onDecide={async () => true} />);
    const approve = screen.getByRole('button', { name: 'Approve' });
    assert.match(approve.className, /\bbtn-primary\b/);
    assert.match(screen.getByRole('button', { name: 'Reject' }).className, /\bbtn-danger\b/);
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    assert.equal(document.activeElement, screen.getByLabelText('Why is it rejected?'), 'the reason field takes focus when it opens');
    assert.match(screen.getByRole('button', { name: 'Reject with this reason' }).className, /\bbtn-danger\b/);
    assert.match(screen.getByRole('button', { name: 'Cancel' }).className, /\bbtn-tonal\b/);
  });

  test('bill row actions render shared primary, tonal, quiet-icon and danger-icon buttons', () => {
    const nothing = async () => undefined;
    const renderActions = (bill: Bill) => {
      const columns = buildBillColumns({
        purchasesText: (_key, fallback) => fallback,
        canEditContacts: true,
        updateEntity: nothing,
        billOpenerId: id => id,
        openRecord: () => undefined,
        onPreviewPdf: () => undefined,
        onEdit: () => undefined,
        onUndoSpread: nothing,
        onSpread: () => undefined,
        onPay: () => undefined,
        onVoid: nothing,
        onDelete: nothing,
        isHeld: () => false,
      });
      const cell = (columns.find(column => column.id === 'actions') as ColumnDef<Bill, unknown>).cell as
        (context: { row: { original: Bill } }) => React.ReactNode;
      render(<>{cell({ row: { original: bill } })}</>);
    };

    renderActions(makeBill({ id: 'b1', number: 'B-7', vendorId: 'v1', status: 'approved', amountCents: 4000 }));
    fireEvent.click(screen.getByRole('button', { name: 'Actions for bill B-7' }));
    assert.equal(screen.queryByRole('button', { name: 'Pay' }), null, 'row actions live in the one menu');
    assert.match(screen.getByRole('menuitem', { name: 'Pay' }).className, /\bbtn-primary\b/);
    assert.match(screen.getByRole('menuitem', { name: 'Edit bill B-7' }).className, /\bbtn-quiet\b/);
    assert.match(screen.getByRole('menuitem', { name: 'PDF of bill B-7' }).className, /\bbtn-quiet\b/);
    assert.match(screen.getByRole('menuitem', { name: 'Void' }).className, /\bbtn-danger\b/);
    cleanup();

    renderActions(makeBill({ id: 'b2', number: 'B-8', vendorId: 'v1', status: 'pending', amountCents: 4000 }));
    fireEvent.click(screen.getByRole('button', { name: 'Actions for bill B-8' }));
    assert.match(screen.getByRole('menuitem', { name: 'Review and approve bill B-8' }).className, /\bbtn-tonal\b/);
    cleanup();

    renderActions(makeBill({ id: 'b3', number: 'B-9', vendorId: 'v1', status: 'draft', amountCents: 4000 }));
    fireEvent.click(screen.getByRole('button', { name: 'Actions for bill B-9' }));
    assert.match(screen.getByRole('menuitem', { name: 'Delete draft bill B-9' }).className, /\bbtn-danger\b/);
  });

  test('invoice record actions render shared tonal and danger buttons', () => {
    setComponentWorkspace();
    useUIStore.setState({ language: 'en' });
    markComponentCollectionsLoaded('accounts', 'auditLogs', 'customers', 'payments', 'vendors', 'invoices', 'transactions');
    useLedgerStore.setState({
      accounts: [], auditLogs: [], customers: [], payments: [], vendors: [], bills: [],
      invoices: [makeInvoice({ id: 'inv-1', number: 'INV-1', customerId: 'acme', status: 'sent', workspaceId: 'component-workspace' })],
      transactions: [], truncatedCollections: {},
    });
    stubFetch(404);
    render(<InvoiceRecordPage invoiceId="inv-1" onBack={() => {}} onEdit={() => {}} onSendEmail={() => {}}
      onReceivePayment={() => {}} onPreviewPdf={() => {}} onDownloadPdf={() => {}} onVoid={() => {}} onOpenCustomer={() => {}} />);
    assert.match(screen.getByRole('button', { name: 'Preview PDF' }).className, /\bbtn-tonal\b/);
    assert.match(screen.getByRole('button', { name: 'Download PDF' }).className, /\bbtn-tonal\b/);
    assert.match(screen.getByRole('button', { name: 'Void' }).className, /\bbtn-danger\b/);
  });

  test('purchase inbox, tax review and milestone controls render shared button classes', () => {
    setComponentWorkspace();
    useUIStore.setState({ language: 'en' });
    render(<ReceiptFollowUpInbox readReceipt={async () => { throw new Error('not needed'); }} />);
    assert.match(screen.getByRole('button', { name: 'Receipts to match' }).className, /\bbtn-tonal\b/);
    cleanup();

    render(<VendorTaxRecordsButton />);
    assert.match(screen.getByRole('button').className, /\bbtn-tonal\b/);
    cleanup();

    render(<CustomerTaxCertificatesButton />);
    assert.match(screen.getByRole('button').className, /\bbtn-tonal\b/);
    cleanup();

    const milestones: Milestone[] = [{ id: 'm1', label: 'Halfway', percent: 100 }];
    render(<MilestoneSchedule estimate={{ id: 'e1', updatedAt: '2026-01-01' }} milestones={milestones}
      canWrite onPick={() => {}} onSaved={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Change the milestones' }));
    assert.match(screen.getByRole('button', { name: 'Save milestones' }).className, /\bbtn-primary\b/);
    assert.match(screen.getByRole('button', { name: 'Cancel' }).className, /\bbtn-quiet\b/);
  });

  test('SalesSubTabs renders the shared selected state with a shared quiet button', () => {
    render(<SalesSubTabs active="invoices" estimatesModuleOn
      labels={{ invoices: 'Invoices', estimates: 'Estimates', customers: 'Customers' }} onSelect={() => {}} />);
    const invoices = screen.getByRole('button', { name: 'Invoices' });
    const customers = screen.getByRole('button', { name: 'Customers' });
    for (const tab of [invoices, customers]) {
      assert.match(tab.className, /\boption-state\b/);
      assert.match(tab.className, /\bbtn-quiet\b/);
    }
    assert.equal(invoices.getAttribute('aria-pressed'), 'true');
    assert.equal(customers.getAttribute('aria-pressed'), 'false');
  });

  test('purchase-order Enter still adds the new line and remove uses the shared icon button', async () => {
    setComponentWorkspace();
    useUIStore.setState({ language: 'en' });
    const po = {
      id: 'po-1', workspaceId: 'component-workspace', uid: 'test-user', poNumber: 'PO-1', vendorId: 'v1',
      status: 'draft', currency: 'USD', date: '2026-01-01',
      items: [
        { id: 'i1', description: 'Paper', quantity: 1, unitPriceCents: 100, totalCents: 100, receivedQuantity: 0 },
        { id: 'i2', description: 'Staple', quantity: 1, unitPriceCents: 100, totalCents: 100, receivedQuantity: 0 },
      ],
    } as unknown as PurchaseOrder;
    const saved: Array<Partial<PurchaseOrder>> = [];
    render(<PurchaseOrderLines po={po} canEdit suggestions={[]}
      onSave={async (_po, changes) => { saved.push(changes); return true; }} />);
    assert.match(screen.getByRole('button', { name: 'Remove Paper' }).className, /\bbtn-quiet\b.*\bbtn-icon\b/);
    fireEvent.change(screen.getByLabelText('New line on PO-1'), { target: { value: 'Ink' } });
    fireEvent.change(screen.getByLabelText('Quantity of the new line on PO-1'), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('Unit price of the new line on PO-1'), { target: { value: '5' } });
    fireEvent.keyDown(screen.getByLabelText('New line on PO-1'), { key: 'Enter' });
    await waitFor(() => assert.equal(saved.length, 1));
    assert.equal(saved[0].items?.length, 3);
    assert.equal(saved[0].items?.[2].description, 'Ink');
  });
});
