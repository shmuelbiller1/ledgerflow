import type { RecordRef } from './recordLinks';
import type { Transaction, Invoice, Bill, RecurringTransaction, ChartAccount, InventoryItem, BankStatementLine, Customer, Vendor, Project } from '../types';
import { shellWords } from '../locales/areas/shell-words';
interface RecordCollections {
  transactions: Transaction[]; invoices: Invoice[]; bills: Bill[]; recurring?: RecurringTransaction[]; accounts: ChartAccount[];
  inventory?: InventoryItem[]; bankLines?: BankStatementLine[]; customers?: Customer[]; vendors?: Vendor[]; projects?: Project[];
}
export function recentRecordLabel(record: RecordRef, data: RecordCollections): string {
  switch (record.type) {
    case 'transaction': return data.transactions.find(item => item.id === record.id)?.description || shellWords.t('recentRecordLabel.transaction', { id: record.id });
    case 'invoice': { const invoice = data.invoices.find(item => item.id === record.id); return invoice ? shellWords.t('recentRecordLabel.invoice', { number: invoice.number || record.id, customerName: invoice.customerName || '' }) : shellWords.t('recentRecordLabel.invoice2', { id: record.id }); }
    case 'bill': { const bill = data.bills.find(item => item.id === record.id); return bill ? shellWords.t('recentRecordLabel.bill', { number: bill.number || record.id, vendorName: bill.vendorName || '' }) : shellWords.t('recentRecordLabel.bill2', { id: record.id }); }
    case 'account': return data.accounts.find(item => item.id === record.id)?.name || shellWords.t('recentRecordLabel.account', { id: record.id });
    case 'item': return data.inventory?.find(item => item.id === record.id)?.name || shellWords.t('recentRecordLabel.item', { id: record.id });
    case 'bankLine': return data.bankLines?.find(item => item.id === record.id)?.description || shellWords.t('recentRecordLabel.bankLine', { id: record.id });
    case 'customer': return data.customers?.find(item => item.id === record.id)?.name || shellWords.t('recentRecordLabel.customer', { id: record.id });
    case 'vendor': return data.vendors?.find(item => item.id === record.id)?.name || shellWords.t('recentRecordLabel.vendor', { id: record.id });
    case 'project': return data.projects?.find(item => item.id === record.id)?.name || shellWords.t('recentRecordLabel.project', { id: record.id });
    case 'estimate': return shellWords.t('recentRecordLabel.estimate', { id: record.id });
    case 'purchaseOrder': return shellWords.t('recentRecordLabel.purchaseOrder', { id: record.id });
    case 'payment': return shellWords.t('recentRecordLabel.payment', { id: record.id });
    case 'creditNote': return shellWords.t('recentRecordLabel.creditNote', { id: record.id });
    case 'vendorCredit': return shellWords.t('recentRecordLabel.vendorCredit', { id: record.id });
    case 'asset': return shellWords.t('recentRecordLabel.asset', { id: record.id });
    case 'loan': return shellWords.t('recentRecordLabel.loan', { id: record.id });
    case 'journalEntry': return shellWords.t('recentRecordLabel.journalEntry', { id: record.id });
    case 'period': return shellWords.t('recentRecordLabel.period', { id: record.id });
    case 'document': return shellWords.t('recentRecordLabel.document', { id: record.id });
    case 'reconciliation': return shellWords.t('recentRecordLabel.reconciliation', { id: record.id });
    case 'stockMove': return shellWords.t('recentRecordLabel.stockMove', { id: record.id });
    case 'budget': return shellWords.t('recentRecordLabel.budget', { id: record.id });
    case 'taxRate': return shellWords.t('recentRecordLabel.taxCode', { id: record.id });
    case 'recurring': return data.recurring?.find(item => item.id === record.id)?.description || shellWords.t('recentRecordLabel.recurring', { id: record.id });
    case 'lead': return shellWords.t('recentRecordLabel.lead', { id: record.id });
    case 'deal': return shellWords.t('recentRecordLabel.deal', { id: record.id });
  }
}
