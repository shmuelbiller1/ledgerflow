import type { RecordRef } from './recordLinks';
import type { Transaction, Invoice, Bill, RecurringTransaction, ChartAccount, InventoryItem, BankStatementLine, Customer, Vendor, Project } from '../types';
import { recordWords } from '../locales/areas/record-words';
interface RecordCollections {
  transactions: Transaction[]; invoices: Invoice[]; bills: Bill[]; recurring?: RecurringTransaction[]; accounts: ChartAccount[];
  inventory?: InventoryItem[]; bankLines?: BankStatementLine[]; customers?: Customer[]; vendors?: Vendor[]; projects?: Project[];
}
export function recentRecordLabel(record: RecordRef, data: RecordCollections): string {
  switch (record.type) {
    case 'transaction': return data.transactions.find(item => item.id === record.id)?.description || recordWords.t('recentRecordLabel.transaction', { id: record.id });
    case 'invoice': { const invoice = data.invoices.find(item => item.id === record.id); return invoice ? recordWords.t('recentRecordLabel.invoice', { number: invoice.number || record.id, customerName: invoice.customerName || '' }) : recordWords.t('recentRecordLabel.invoice2', { id: record.id }); }
    case 'bill': { const bill = data.bills.find(item => item.id === record.id); return bill ? recordWords.t('recentRecordLabel.bill', { number: bill.number || record.id, vendorName: bill.vendorName || '' }) : recordWords.t('recentRecordLabel.bill2', { id: record.id }); }
    case 'account': return data.accounts.find(item => item.id === record.id)?.name || recordWords.t('recentRecordLabel.account', { id: record.id });
    case 'item': return data.inventory?.find(item => item.id === record.id)?.name || recordWords.t('recentRecordLabel.item', { id: record.id });
    case 'bankLine': return data.bankLines?.find(item => item.id === record.id)?.description || recordWords.t('recentRecordLabel.bankLine', { id: record.id });
    case 'customer': return data.customers?.find(item => item.id === record.id)?.name || recordWords.t('recentRecordLabel.customer', { id: record.id });
    case 'vendor': return data.vendors?.find(item => item.id === record.id)?.name || recordWords.t('recentRecordLabel.vendor', { id: record.id });
    case 'project': return data.projects?.find(item => item.id === record.id)?.name || recordWords.t('recentRecordLabel.project', { id: record.id });
    case 'estimate': return recordWords.t('recentRecordLabel.estimate', { id: record.id });
    case 'purchaseOrder': return recordWords.t('recentRecordLabel.purchaseOrder', { id: record.id });
    case 'payment': return recordWords.t('recentRecordLabel.payment', { id: record.id });
    case 'creditNote': return recordWords.t('recentRecordLabel.creditNote', { id: record.id });
    case 'vendorCredit': return recordWords.t('recentRecordLabel.vendorCredit', { id: record.id });
    case 'asset': return recordWords.t('recentRecordLabel.asset', { id: record.id });
    case 'loan': return recordWords.t('recentRecordLabel.loan', { id: record.id });
    case 'journalEntry': return recordWords.t('recentRecordLabel.journalEntry', { id: record.id });
    case 'period': return recordWords.t('recentRecordLabel.period', { id: record.id });
    case 'document': return recordWords.t('recentRecordLabel.document', { id: record.id });
    case 'reconciliation': return recordWords.t('recentRecordLabel.reconciliation', { id: record.id });
    case 'stockMove': return recordWords.t('recentRecordLabel.stockMove', { id: record.id });
    case 'budget': return recordWords.t('recentRecordLabel.budget', { id: record.id });
    case 'taxRate': return recordWords.t('recentRecordLabel.taxCode', { id: record.id });
    case 'recurring': return data.recurring?.find(item => item.id === record.id)?.description || recordWords.t('recentRecordLabel.recurring', { id: record.id });
  }
}
