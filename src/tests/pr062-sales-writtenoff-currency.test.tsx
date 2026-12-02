/**
 * PR-062 (#1081) follow-up: written-off badge in Sales invoice columns formats `writtenOffCents`
 * in the invoice's own currency (falling back to `homeCurrency`), never hardcoded USD.
 */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { buildInvoiceColumns } from '../components/sales/salesColumns';
import { formatCurrency } from '../lib/utils';
import type { Invoice } from '../types';

afterEach(() => cleanup());

for (const { currency, writtenOffCents } of [
  { currency: 'USD', writtenOffCents: 12_500 },
  { currency: 'JPY', writtenOffCents: 12_500 },
  { currency: 'KWD', writtenOffCents: 12_500 },
]) {
  test(`PR-062: buildInvoiceColumns status cell formats writtenOffCents in ${currency}`, () => {
    const columns = buildInvoiceColumns({
      salesText: (_k, fb) => fb,
      canEditContacts: true,
      payments: [],
      currentWorkspaceId: 'ws-1',
      homeCurrency: currency,
      canDecideApproval: false,
      openRecord: () => {},
      invoiceOpenerId: id => `inv-${id}`,
      updateEntity: async () => {},
      onEditInvoice: () => {},
      onDuplicateInvoice: () => {},
      onOpenPayment: () => {},
      onSpreadInvoice: () => {},
      onReverseWriteOff: () => {},
      onWriteOffInvoice: () => {},
      onEmailInvoice: () => {},
      onPreviewPdf: () => {},
      onDecideApproval: () => {},
      onVoidInvoice: async () => {},
    });

    const statusCol = columns.find(c => 'accessorKey' in c && c.accessorKey === 'status')!;
    assert.ok(statusCol && typeof statusCol.cell === 'function');

    const invoice = {
      id: `inv-${currency}`,
      uid: 'u1',
      workspaceId: 'ws-1',
      number: 'INV-100',
      customerId: 'c1',
      customerName: 'Buyer',
      date: '2026-10-01',
      dueDate: '2026-10-31',
      status: 'sent',
      currency,
      amountCents: writtenOffCents,
      writtenOffCents,
    } as Invoice;

    const Cell = statusCol.cell as (ctx: { row: { original: Invoice } }) => React.ReactNode;
    const { container } = render(<>{Cell({ row: { original: invoice } })}</>);
    const expected = formatCurrency(writtenOffCents, currency);
    assert.ok((container.textContent || '').includes(expected), `Expected "${expected}" in "${container.textContent}"`);
  });
}
