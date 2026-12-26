/**
 * Whether the books' foreign invoices and bills stand at the rates of the last day of a month. What was open that day is
 * worked out as the reports by age do it, so a document paid since still counts; the entry is `period.fxrevaluation`'s own.
 */
import { outstandingAsOfCents } from '../../../lib/aging';
import { closeRecord, type CloseRates, type CloseRecord } from '../../../lib/closeChecklist';
import { byCodeUnit } from '../../../lib/codeUnitOrder';
import { isPostable } from '../../../lib/txFilters';
import type { Bill, Invoice, Transaction } from '../../../types';
import type { Firestore } from '../../../server/db/firestore';
import { loadAgingSettlements } from '../../../server/reports/agingSettlements';
import { documentVoidDates } from '../../../server/reports/documentVoidDates';

const code = (value: unknown) => String(value || '').trim().toUpperCase();

export async function monthEndRates({ db, workspaceId, baseCurrency, transactions, invoices, bills, asOf }: {
  db: Firestore; workspaceId: string; baseCurrency: string; transactions: Transaction[]; invoices: Invoice[]; bills: Bill[]; asOf: string;
}): Promise<{ rates: CloseRates; documents: CloseRecord[] } | undefined> {
  const openOn = async (type: 'invoice' | 'bill', documents: Array<Invoice | Bill>) => {
    const foreign = documents.filter(doc => code(doc.currency) && code(doc.currency) !== code(baseCurrency) && doc.date && doc.date.slice(0, 10) <= asOf);
    // most books keep one currency: nothing more is read for them
    if (!foreign.length) return [];
    const [settlements, voided] = await Promise.all([loadAgingSettlements(db, workspaceId, type, baseCurrency), documentVoidDates(db, workspaceId, type)]);
    // the side is told by the party's field, so a document without a party keeps an empty one, as in the reports by age
    return foreign.filter(doc => outstandingAsOfCents({ [type === 'invoice' ? 'customerId' : 'vendorId']: '', ...doc } as Invoice | Bill, settlements, asOf, baseCurrency, voided) > 0);
  };
  const [openInvoices, openBills] = await Promise.all([openOn('invoice', invoices), openOn('bill', bills)]);
  const open = [...openInvoices, ...openBills];
  if (!open.length) return undefined;
  const done = transactions.some(entry => isPostable(entry) && !entry.reversalEventId && entry.metadata?.type === 'fx-revaluation' && String(entry.metadata.revaluationDate || '').slice(0, 10) === asOf);
  return {
    rates: { open: open.length, currencies: [...new Set(open.map(doc => code(doc.currency)))].sort(byCodeUnit), done },
    documents: done ? [] : [...openInvoices.map(doc => closeRecord('invoices', doc)), ...openBills.map(doc => closeRecord('bills', doc))],
  };
}
