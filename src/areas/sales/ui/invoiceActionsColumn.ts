import { createElement } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import type { Invoice } from '../../../types';
import type { InvoiceColumnDeps } from '../../../components/sales/salesColumns';
import { InvoiceRowActions } from './invoiceListActions';

/** Drop-in replacement for the invoice actions column, which stays untouched for other branches. */
export function invoiceActionsColumn(deps: InvoiceColumnDeps): ColumnDef<Invoice, unknown> {
  return {
    id: 'actions',
    enableSorting: false,
    header: () => createElement('span', { className: 'sr-only' }, deps.salesText('table.actions', 'Actions')),
    cell: ({ row }) => createElement(InvoiceRowActions, { inv: row.original, deps }),
  };
}
