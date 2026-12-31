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
import type { Invoice } from '../types';
import { expectedMoney, moneyPattern } from './helpers/currencyExpectations';
import { TEST_CURRENCY } from './helpers/testCurrency';

afterEach(() => cleanup());

test(`PR-062: buildInvoiceColumns status cell formats writtenOffCents using independent ${TEST_CURRENCY} oracle`, () => {
  const writtenOffCents = 12_500;
  const columns = buildInvoiceColumns({
    salesText: (_k, fb) => fb,
    canEditContacts: true,
    payments: [],
    currentWorkspaceId: 'ws-1',
    homeCurrency: TEST_CURRENCY,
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
    id: `inv-${TEST_CURRENCY}`,
    uid: 'u1',
    workspaceId: 'ws-1',
    number: 'INV-100',
    customerId: 'c1',
    customerName: 'Buyer',
    date: '2026-10-01',
    dueDate: '2026-10-31',
    status: 'sent',
    currency: TEST_CURRENCY,
    amountCents: writtenOffCents,
    writtenOffCents,
  } as Invoice;

  const Cell = statusCol.cell as (ctx: { row: { original: Invoice } }) => React.ReactNode;
  const { container } = render(<>{Cell({ row: { original: invoice } })}</>);
  const pattern = new RegExp(moneyPattern(writtenOffCents));
  assert.match(container.textContent || '', pattern, `Expected ${expectedMoney(writtenOffCents)} in "${container.textContent}"`);
});
