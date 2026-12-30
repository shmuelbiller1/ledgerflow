/**
 * #1470 H08: the month-end checklist worked out on the server, by the same rules as the Month-End Close screen
 * (closeChecklist.ts), for Flo, connected apps and the nightly notice. It only reads: signing off and closing stay
 * with a person.
 */
import type { Bill, CreditNote, FixedAsset, Invoice, Transaction, VendorCredit } from '../../types';
import { monthEndRates } from '../../areas/accounting/server/monthEndRates';
import { bookCurrencyFrom } from '../../lib/bookCurrency';
import { buildCloseChecklist, closeChecklistRecords, readyToClose, type CloseAgreement, type CloseChecklistInput, type CloseItemStatus, type CloseRates, type CloseRecord, type SignOff } from '../../lib/closeChecklist';
import { closeStepItems, type CloseStep } from '../../lib/closeSteps';
import { monthCloseState, monthEnd, type MonthCloseState, type PeriodLockSettings } from '../../lib/periodLock';
import type { Firestore } from '../db/firestore';
import { monthEndAgreements } from './monthEndAgreements';
import { loadWorkspaceCollection } from './registeredReportCore';
import { checklistYearEndDate, yearEndCloseStatus } from '../../areas/accounting/domain/yearEndClose';

export interface MonthEndItem { id: string; title: string; status: CloseItemStatus; signedOff: boolean; count: number; detail: string; records: CloseRecord[] }
export interface MonthEndChecklist { month: string; state: MonthCloseState; ready: boolean; items: MonthEndItem[]; agreements: readonly CloseAgreement[]; rates?: CloseRates }
type Books = PeriodLockSettings & { currency?: string; closeSteps?: CloseStep[]; fiscalYearStartMonth?: number };

/** What still has to happen: nothing blocks and a person signed off the rest when this is empty. */
export const leftToDo = (items: readonly MonthEndItem[]): MonthEndItem[] => items.filter(item => item.status === 'blocker' || (item.status === 'attention' && !item.signedOff));

export async function monthEndChecklist(db: Firestore, workspaceId: string, workspace: Record<string, unknown>, month: string): Promise<MonthEndChecklist> {
  const books = workspace as Books;
  const rows = <T>(collection: string) => loadWorkspaceCollection<T>(db, collection, workspaceId);
  const [transactions, bankLines, invoices, bills, creditNotes, vendorCredits, journalEntries, assets, period] = await Promise.all([
    loadWorkspaceCollection<Transaction>(db, 'transactions', workspaceId),
    rows<CloseChecklistInput['bankLines'][number]>('bankLines'), rows<Invoice>('invoices'), rows<Bill>('bills'),
    rows<CreditNote>('creditNotes'), rows<VendorCredit>('vendorCredits'), rows<Transaction>('journalEntries'), rows<FixedAsset>('assets'),
    db.collection('periods').doc(`${workspaceId}_${month}`).get(),
  ]);
  const baseCurrency = bookCurrencyFrom(workspace) || '';
  // books without a currency hold no amounts that can be compared
  const agreements = baseCurrency ? await monthEndAgreements({ db, workspaceId, workspace, baseCurrency, transactions, asOf: monthEnd(month) }) : [];
  const foreign = baseCurrency ? await monthEndRates({ db, workspaceId, workspace, baseCurrency, transactions, invoices, bills, asOf: monthEnd(month) }) : undefined;
  const checklistYearEnd = checklistYearEndDate(month, Number(books.fiscalYearStartMonth) || 1);
  const yearEndStatus = checklistYearEnd ? yearEndCloseStatus(transactions, checklistYearEnd) : undefined;
  const input: CloseChecklistInput = {
    month, baseCurrency, agreements, rates: foreign?.rates, transactions, bankLines, invoices, bills, creditNotes, vendorCredits, journalEntries, assets,
    ...(yearEndStatus ? { yearEndClose: { yearEnd: checklistYearEnd!, closed: yearEndStatus.closed, ...(yearEndStatus.closedAt ? { closedAt: yearEndStatus.closedAt } : {}) } } : {}),
  };
  const own = closeChecklistRecords(input);
  const records: Partial<Record<string, CloseRecord[]>> = { ...own, rates: foreign?.documents };
  const signOffs = ((period.exists ? period.data() : undefined) as { signOffs?: Record<string, SignOff> } | undefined)?.signOffs || {};
  const found = [...buildCloseChecklist(input, own), ...closeStepItems(books.closeSteps, month, Number(books.fiscalYearStartMonth) || 1)];
  return {
    month, agreements, rates: foreign?.rates, state: monthCloseState(month, books), ready: readyToClose(found, signOffs).ready,
    items: found.map(({ id, title, status, count, detail }) => ({
      id, title, status, count, detail, signedOff: status === 'attention' && Boolean(signOffs[id]),
      records: records[id] ?? [],
    })),
  };
}
