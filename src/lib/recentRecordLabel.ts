import type { RecordRef } from './recordLinks';
import type { Transaction, Invoice, Bill, RecurringTransaction, ChartAccount, InventoryItem, BankStatementLine, Customer, Vendor, Project, Estimate, Payment, CreditNote, VendorCredit, FixedAsset, JournalEntry, TaxRate } from '../types';
interface RecordCollections {
  transactions: Transaction[]; invoices: Invoice[]; bills: Bill[]; recurring?: RecurringTransaction[]; accounts: ChartAccount[];
  inventory?: InventoryItem[]; bankLines?: BankStatementLine[]; customers?: Customer[]; vendors?: Vendor[]; projects?: Project[];
  workspaceId?: string | null; estimates?: Estimate[]; payments?: Payment[]; creditNotes?: CreditNote[]; vendorCredits?: VendorCredit[];
  assets?: FixedAsset[]; loans?: import('./loans').Loan[]; journalEntries?: JournalEntry[]; taxRates?: TaxRate[];
}
// A cached record is a label source only if it belongs to the current book. Some collections can
// lag a workspace switch, and missing workspace metadata is not evidence that it is safe to show.
function inBook<T extends { id: string; workspaceId?: string }>(rows: readonly T[] | undefined, id: string, workspaceId?: string | null): T | undefined {
  return workspaceId ? rows?.find(row => row.id === id && row.workspaceId === workspaceId) : undefined;
}
export function recentRecordLabel(record: RecordRef, data: RecordCollections): string {
  switch (record.type) {
    case 'transaction': return data.transactions.find(item => item.id === record.id)?.description || `Transaction ${record.id}`;
    case 'invoice': { const invoice = data.invoices.find(item => item.id === record.id); return invoice ? `Invoice ${invoice.number || record.id} · ${invoice.customerName || ''}` : `Invoice ${record.id}`; }
    case 'bill': { const bill = data.bills.find(item => item.id === record.id); return bill ? `Bill ${bill.number || record.id} · ${bill.vendorName || ''}` : `Bill ${record.id}`; }
    case 'account': return data.accounts.find(item => item.id === record.id)?.name || `Account ${record.id}`;
    case 'item': return data.inventory?.find(item => item.id === record.id)?.name || `Item ${record.id}`;
    case 'bankLine': return data.bankLines?.find(item => item.id === record.id)?.description || `Bank line ${record.id}`;
    case 'customer': return data.customers?.find(item => item.id === record.id)?.name || `Customer ${record.id}`;
    case 'vendor': return data.vendors?.find(item => item.id === record.id)?.name || `Vendor ${record.id}`;
    case 'project': return data.projects?.find(item => item.id === record.id)?.name || `Project ${record.id}`;
    case 'estimate': return `Estimate ${inBook(data.estimates, record.id, data.workspaceId)?.number || record.id}`;
    case 'purchaseOrder': return `Purchase order ${record.id}`;
    case 'payment': return `Payment ${inBook(data.payments, record.id, data.workspaceId)?.number || record.id}`;
    case 'creditNote': return `Credit note ${inBook(data.creditNotes, record.id, data.workspaceId)?.number || record.id}`;
    case 'vendorCredit': return `Vendor credit ${inBook(data.vendorCredits, record.id, data.workspaceId)?.number || record.id}`;
    case 'asset': return inBook(data.assets, record.id, data.workspaceId)?.name || `Asset ${record.id}`;
    case 'loan': return inBook(data.loans, record.id, data.workspaceId)?.lender || `Loan ${record.id}`;
    case 'journalEntry': return inBook(data.journalEntries, record.id, data.workspaceId)?.description || `Journal entry ${record.id}`;
    case 'period': return `Period ${record.id}`;
    case 'document': return `Document ${record.id}`;
    case 'reconciliation': return `Reconciliation ${record.id}`;
    case 'stockMove': return `Stock move ${record.id}`;
    case 'budget': return `Budget ${record.id}`;
    case 'taxRate': return inBook(data.taxRates, record.id, data.workspaceId)?.name || `Tax code ${record.id}`;
    case 'recurring': return data.recurring?.find(item => item.id === record.id)?.description || `Recurring ${record.id}`;
  }
}
