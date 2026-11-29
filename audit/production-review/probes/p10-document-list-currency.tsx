/* eslint-disable @typescript-eslint/no-explicit-any -- audit probe: seeds partial records into typed APIs */
// P-10-2: Invoice and bill lists, Amount column (components/sales/salesColumns.tsx:141, purchases/billColumns.tsx:140) format
// amountCents (held in the document's own currency, model/documents.ts) with formatCurrency(cents) and no currency, so the
// workspace's currency is used. The same file formats the same amount with inv.currency at :240 and :339.
// Run: npx tsx audit/production-review/probes/p10-document-list-currency.tsx
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useAuthStore } from '../../../src/stores/useAuthStore';
import { buildInvoiceColumns } from '../../../src/components/sales/salesColumns';
import { buildBillColumns } from '../../../src/components/purchases/billColumns';
import { formatCurrency } from '../../../src/lib/moneyFormat';
const ws = { id: 'w1', name: 'US books', currency: 'USD' } as any;
const st: any = useAuthStore.getState();
useAuthStore.setState({ ...st, currentWorkspaceId: 'w1', workspaces: [ws], getCurrentWorkspace: () => ws } as any);
const t = (_k: string, d: string) => d;
const noop = () => {};
const inv = (id: string, currency: string, amountCents: number) => ({ id, uid: 'u', workspaceId: 'w1', customerId: 'c', customerName: 'Tokyo KK', number: id, amountCents, currency, date: '2026-11-01', dueDate: '2026-12-01', status: 'sent' }) as any;
const invCols = buildInvoiceColumns({ salesText: t, canEditContacts: false, payments: [], currentWorkspaceId: 'w1', approvalSettings: undefined, homeCurrency: 'USD', canDecideApproval: false, openRecord: noop, invoiceOpenerId: null, updateEntity: noop, onEditInvoice: noop, onDuplicateInvoice: noop, onOpenPayment: noop, onSpreadInvoice: noop, onReverseWriteOff: noop, onWriteOffInvoice: noop, onEmailInvoice: noop, onPreviewPdf: noop, onDecideApproval: noop, onVoidInvoice: noop } as any);
const billCols = buildBillColumns({ purchasesText: t, canEditContacts: false, updateEntity: noop, billOpenerId: null, openRecord: noop, onPreviewPdf: noop, onEdit: noop, onUndoSpread: noop, onSpread: noop, onPay: noop, onVoid: noop, onDelete: noop } as any);
const cell = (cols: any[], row: any) => { const c = cols.find(c => c.accessorKey === 'amountCents'); return renderToStaticMarkup(React.createElement(React.Fragment, null, c.cell({ row: { original: row } }))).replace(/<[^>]+>/g, ''); };
console.log('Workspace currency USD.');
for (const [cur, cents, label] of [['JPY', 1_000_000, '¥1,000,000 (about $6,500)'], ['EUR', 100_000, '€1,000.00'], ['KWD', 1_250_000, 'KWD 1,250.000 (about $4,070)']] as const) {
  const d = inv('INV-' + cur, cur, cents);
  console.log(`  invoice ${label}: list Amount column shows "${cell(invCols, d)}"; correct "${formatCurrency(cents, cur)}"`);
  console.log(`  bill    ${label}: list Amount column shows "${cell(billCols, { ...d, vendorName: 'V' })}"`);
}
