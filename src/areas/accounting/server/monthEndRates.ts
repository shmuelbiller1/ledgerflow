/**
 * Whether the books' foreign invoices and bills stand at the rates of the last day of a month. What was open that day is
 * worked out as the reports by age do it, so a document paid since still counts; the entry is `period.fxrevaluation`'s own.
 */
import { outstandingAsOfCents } from '../../../lib/aging';
import { closeRecord, type CloseRates, type CloseRecord } from '../../../lib/closeChecklist';
import { byCodeUnit } from '../../../lib/codeUnitOrder';
import { formatTzDate } from '../../../lib/calendarDate';
import { postedControl } from '../../../lib/postedControl';
import { isPostable } from '../../../lib/txFilters';
import type { Bill, ChartAccount, Invoice, Transaction } from '../../../types';
import type { Firestore } from '../../../server/db/firestore';
import { loadAgingSettlements } from '../../../server/reports/agingSettlements';
import { documentVoidDates } from '../../../server/reports/documentVoidDates';
import { loadWorkspaceCollection } from '../../../server/services/registeredReportCore';

const code = (value: unknown) => String(value || '').trim().toUpperCase();
type Document = (Invoice | Bill) & { issueDate?: string; arAccountId?: string; apAccountId?: string };
const day = (doc: Document) => String(doc.date || doc.issueDate || '').slice(0, 10);

export async function monthEndRates({ db, workspaceId, workspace, baseCurrency, transactions, invoices, bills, asOf }: {
  db: Firestore; workspaceId: string; workspace: Record<string, unknown>; baseCurrency: string; transactions: Transaction[]; invoices: Invoice[]; bills: Bill[]; asOf: string;
}): Promise<{ rates: CloseRates; documents: CloseRecord[] } | undefined> {
  const base = code(baseCurrency);
  // that day's rates do not exist before the day itself
  if (asOf > formatTzDate(new Date(), typeof workspace.timezone === 'string' ? workspace.timezone : 'UTC')) return undefined;
  // a document without a rate has nothing to compare with, so the run leaves it out too
  const inOtherMoney = (doc: Document) => code(doc.currency) && code(doc.currency) !== base && Number(doc.exchangeRate) > 0 && day(doc) && day(doc) <= asOf;
  const foreignInvoices = invoices.filter(inOtherMoney), foreignBills = bills.filter(inOtherMoney);
  // most books keep one currency: nothing more is read for them
  if (!foreignInvoices.length && !foreignBills.length) return undefined;
  const chart = await loadWorkspaceCollection<ChartAccount>(db, 'chartAccounts', workspaceId);
  const live = transactions.filter(isPostable);
  const openOn = async (type: 'invoice' | 'bill', documents: Document[]) => {
    if (!documents.length) return [];
    const [settlements, voided] = await Promise.all([loadAgingSettlements(db, workspaceId, type, baseCurrency), documentVoidDates(db, workspaceId, type)]);
    const party = type === 'invoice' ? 'customerId' : 'vendorId', link = type === 'invoice' ? 'invoiceId' : 'billId';
    return documents.filter(doc => {
      // the side is told by the party's field, so a document without a party keeps an empty one, as in the reports by age
      if (outstandingAsOfCents({ [party]: '', ...doc, date: day(doc) } as Invoice | Bill, settlements, asOf, baseCurrency, voided) <= 0) return false;
      // an account kept in the other currency already holds that money: there is nothing to bring to a rate
      const chosen = type === 'invoice' ? doc.arAccountId : doc.apAccountId;
      const account = chart.find(a => a.id === chosen) ?? postedControl(live.filter(entry => entry.metadata?.[link] === doc.id), chart, doc);
      return !code(account?.currency) || code(account?.currency) === base;
    });
  };
  const [openInvoices, openBills] = await Promise.all([openOn('invoice', foreignInvoices), openOn('bill', foreignBills)]);
  if (!openInvoices.length && !openBills.length) return undefined;

  const posted = live.find(entry => !entry.reversalEventId && entry.metadata?.type === 'fx-revaluation' && String(entry.metadata.revaluationDate || '').slice(0, 10) === asOf);
  const moved = new Set(((posted?.metadata?.documents ?? []) as Array<{ id?: unknown }>).map(doc => String(doc.id)));
  const madeAt = (entry: Transaction | undefined) => Date.parse(String(entry?.createdAt || ''));
  // a document dated in the month but entered after its rates were posted still stands at its own rate
  const waits = (link: 'invoiceId' | 'billId') => (doc: Document) => !posted
    || (!moved.has(doc.id) && live.filter(entry => entry.metadata?.[link] === doc.id).every(entry => madeAt(entry) > madeAt(posted)));
  const waiting = { invoices: openInvoices.filter(waits('invoiceId')), bills: openBills.filter(waits('billId')) };
  const left = [...waiting.invoices, ...waiting.bills];
  return {
    rates: { open: left.length, currencies: [...new Set(left.map(doc => code(doc.currency)))].sort(byCodeUnit), done: left.length === 0 },
    documents: [...waiting.invoices.map(doc => closeRecord('invoices', { ...doc, date: day(doc) })), ...waiting.bills.map(doc => closeRecord('bills', { ...doc, date: day(doc) }))],
  };
}
