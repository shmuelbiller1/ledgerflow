// P-03-2: Sales by Item on a tax-inclusive invoice versus the revenue the posting books
import { computeSalesByItem } from '../../../src/server/reports/itemReports';
import { TransactionTemplates } from '../../../src/kernel/templates/TransactionTemplates';
const rev = { id: 'rev', name: 'Sales', type: 'income' } as never, ar = { id: 'ar', name: 'AR', type: 'asset' } as never, tax = { id: 'vat', name: 'VAT', type: 'liability' } as never;
const inv = { id: 'i1', status: 'sent', date: '2026-11-01', currency: 'ILS', amountCents: 11800, taxAmountCents: 1800, taxVersion: 2, pricesIncludeTax: true, taxInclusive: true, lineSumCents: 11800,
  items: [{ id: 'l1', itemId: 'it1', description: 'Widget', quantity: 1, rateCents: 11800, amountCents: 11800, accountId: 'rev' }] } as never;
const r = computeSalesByItem({ invoices: [inv], items: [{ id: 'it1', name: 'Widget', sku: 'W', unitCostCents: 0 }] as never, transactions: [], accounts: [rev, ar, tax], baseCurrency: 'ILS' });
console.log('sales by item salesCents =', r.totals.salesCents);
const lines = TransactionTemplates.buildInvoiceLines({ invoiceNumber: '1', customerName: 'C', totalCents: 11800, taxCents: 1800, discountCents: 0, retainageCents: 0, exchangeRate: 1,
  arAccount: ar, revenueAccount: rev, lineAccounts: [{ account: rev, amountCents: 11800 }] as never, taxAccount: tax, discountAccount: null, retainageAccount: null } as never);
console.log('posted lines', JSON.stringify((lines as Array<{ accountId: string; amountCents: number }>).map(l => [l.accountId, l.amountCents])));
