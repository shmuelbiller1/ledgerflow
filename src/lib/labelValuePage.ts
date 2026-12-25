/**
 * EU-E6: one page per label value ("Maui house"): its open invoices and bills and its last entries. A document or
 * entry belongs to the value when it, any of its lines, or a share of a split line carries it, whether the line names the
 * value by its id or, as older and imported records do, by its name: the reports' own rule (reportLabelScope.ts). The profit
 * figure on the page is the server's Profit by Label column for the value, so the page and the report always agree. Read-only.
 */
import type { Bill, DimensionNode, Invoice, Transaction } from '../types';
import { scopeDocumentsToLabel, scopeTransactionsToLabel, type LabelledDocument } from './reportLabelScope';
import { isOpenBill, isOpenInvoice, isPostable } from './txFilters';

export function labelValueView(input: {
  label: string; value: string; nodes?: readonly DimensionNode[]; transactions: readonly Transaction[]; invoices: readonly Invoice[]; bills: readonly Bill[];
  /** the books' currency, for the shares of a split line */
  currency: string; lastCount?: number;
}) {
  const { label, value, nodes = [], transactions, invoices, bills, currency, lastCount = 10 } = input;
  if (!label || !value) return { openInvoices: [], openBills: [], entries: [] };
  const filter = { dimensionId: label, value };
  const carrying = <T extends Invoice | Bill>(documents: readonly T[]) => scopeDocumentsToLabel(documents as ReadonlyArray<T & LabelledDocument>, filter, nodes) as T[];
  const carried = new Set(scopeTransactionsToLabel(transactions.filter(isPostable), filter, nodes, currency).map(t => t.id));
  const entries = transactions
    .filter(t => carried.has(t.id))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
    .slice(0, lastCount);
  return { openInvoices: carrying(invoices.filter(isOpenInvoice)), openBills: carrying(bills.filter(isOpenBill)), entries };
}
