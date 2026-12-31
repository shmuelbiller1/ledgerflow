/**
 * #1470 H08: the month-end checklist worked out on the server, by the same rules as the Month-End Close screen
 * (closeChecklist.ts), for Flo, connected apps and the nightly notice. It only reads: signing off and closing stay
 * with a person.
 */
import type { Bill, CreditNote, DimensionNode, FixedAsset, Invoice, Transaction, VendorCredit } from '../../types';
import { monthEndRates } from '../../areas/accounting/server/monthEndRates';
import { bookCurrencyFrom } from '../../lib/bookCurrency';
import { buildCloseChecklist, closeChecklistRecords, readyToClose, type CloseAgreement, type CloseChecklistInput, type CloseItemStatus, type CloseRates, type CloseRecord, type SignOff } from '../../lib/closeChecklist';
import { closeStepItems, type CloseStep } from '../../lib/closeSteps';
import { monthCloseState, monthEnd, type MonthCloseState, type PeriodLockSettings } from '../../lib/periodLock';
import type { Firestore } from '../db/firestore';
import { monthEndAgreements } from './monthEndAgreements';
import { runWorkspaceDataChecks } from '../../areas/accounting/server/workspaceDataChecks';
import { blocksMonthEndClose } from '../../lib/dataChecks';
import { loadWorkspaceCollection } from './registeredReportCore';

export interface MonthEndItem { id: string; title: string; status: CloseItemStatus; signedOff: boolean; count: number; detail: string; records: CloseRecord[] }
export interface MonthEndChecklist { month: string; state: MonthCloseState; ready: boolean; items: MonthEndItem[]; agreements: readonly CloseAgreement[]; rates?: CloseRates; waitingDrafts: CloseRecord[] }
type Books = PeriodLockSettings & { currency?: string; closeSteps?: CloseStep[]; fiscalYearStartMonth?: number };

/** What still has to happen: nothing blocks and a person signed off the rest when this is empty. */
export const leftToDo = (items: readonly MonthEndItem[]): MonthEndItem[] => items.filter(item => item.status === 'blocker' || (item.status === 'attention' && !item.signedOff));

const dateFromStep = (value: unknown): string | undefined => {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  for (const key of ['effectiveDate', 'postingDay', 'date', 'paymentDate', 'issueDate']) {
    const found = record[key];
    if (typeof found === 'string' && /^\d{4}-\d{2}-\d{2}/.test(found)) return found.slice(0, 10);
  }
  for (const key of ['doc', 'bill', 'invoice', 'creditNote', 'vendorCredit', 'transaction', 'entry', 'payment', 'data', 'replacement']) {
    const found = dateFromStep(record[key]);
    if (found) return found;
  }
  return undefined;
};

/** Unresolved steps of open drafts in this workspace: they wait for a person and carry a date. */
async function waitingSandboxDrafts(db: Firestore, workspaceId: string): Promise<CloseRecord[]> {
  // The sandbox schema belongs to the Postgres data layer. A handle without tablesExist (a partial or test
  // double) has no sandbox tables, so there are no sandbox drafts to report.
  if (db.sandboxId || typeof db.readRows !== 'function' || typeof db.tablesExist !== 'function') return [];
  const rows = await db.readRows<{ id: string; command: string; input: unknown; preview: unknown }>(
    `select st.id, st.command_name as command, st.input, st.preview from sandbox."sandboxSteps" st
      join sandbox.sandboxes s on s.id = st.sandbox_id
      where s.workspace_id = $1 and s.status = 'open' and s.expires_at > statement_timestamp()
        and st.state in ('pending', 'needs-recheck', 'failed')
      order by st.position, st.id`, [workspaceId]);
  return rows.flatMap(row => {
    const preview = (row.preview && typeof row.preview === 'object' ? row.preview : {}) as { effectiveDate?: unknown; title?: unknown };
    const date = dateFromStep({ effectiveDate: preview.effectiveDate }) ?? dateFromStep(row.input);
    if (!date) return [];
    const title = typeof preview.title === 'string' && preview.title.trim() ? preview.title.trim() : row.command;
    return [{ collection: 'drafts', id: row.id, number: title, date }];
  });
}

export async function monthEndChecklist(db: Firestore, workspaceId: string, workspace: Record<string, unknown>, month: string): Promise<MonthEndChecklist> {
  const books = workspace as Books;
  const rows = <T>(collection: string) => loadWorkspaceCollection<T>(db, collection, workspaceId);
  const [transactions, bankLines, invoices, bills, creditNotes, vendorCredits, payments, journalEntries, assets, dimensionNodes, period, waitingDrafts] = await Promise.all([
    loadWorkspaceCollection<Transaction>(db, 'transactions', workspaceId),
    rows<CloseChecklistInput['bankLines'][number]>('bankLines'), rows<Invoice>('invoices'), rows<Bill>('bills'),
    rows<CreditNote>('creditNotes'), rows<VendorCredit>('vendorCredits'), rows<NonNullable<CloseChecklistInput['payments']>[number]>('payments'),
    rows<Transaction>('journalEntries'), rows<FixedAsset>('assets'), rows<DimensionNode>('dimensionNodes'),
    db.collection('periods').doc(`${workspaceId}_${month}`).get(),
    waitingSandboxDrafts(db, workspaceId),
  ]);
  const baseCurrency = bookCurrencyFrom(workspace) || '';
  // books without a currency hold no amounts that can be compared
  const agreements = baseCurrency ? await monthEndAgreements({ db, workspaceId, workspace, baseCurrency, transactions, asOf: monthEnd(month) }) : [];
  const foreign = baseCurrency ? await monthEndRates({ db, workspaceId, workspace, baseCurrency, transactions, invoices, bills, asOf: monthEnd(month) }) : undefined;
  // TB-3: the same health result check_the_books and the health screen read. Only findings that prove the books
  // are wrong block the close; every other finding needs a person's review and sign-off.
  // The checks run over the books as of the month's last day, so entries dated after it are left out consistently.
  const end = monthEnd(month);
  const findings = baseCurrency ? await runWorkspaceDataChecks(db, workspaceId, workspace, end, baseCurrency, end) : [];
  const input: CloseChecklistInput = { month, baseCurrency, agreements, rates: foreign?.rates, health: { findings: findings.length, blocking: findings.filter(blocksMonthEndClose).length }, dimensionNodes, transactions, bankLines, invoices, bills, creditNotes, vendorCredits, payments, journalEntries, assets, dimensions: Array.isArray(books.dimensions) ? books.dimensions : undefined, waitingDrafts };
  const own = closeChecklistRecords(input);
  const records: Partial<Record<string, CloseRecord[]>> = { ...own, rates: foreign?.documents };
  const signOffs = ((period.exists ? period.data() : undefined) as { signOffs?: Record<string, SignOff> } | undefined)?.signOffs || {};
  const found = [...buildCloseChecklist(input, own), ...closeStepItems(books.closeSteps, month, Number(books.fiscalYearStartMonth) || 1)];
  return {
    month, agreements, rates: foreign?.rates, waitingDrafts, state: monthCloseState(month, books), ready: readyToClose(found, signOffs).ready,
    items: found.map(({ id, title, status, count, detail }) => ({
      id, title, status, count, detail, signedOff: status === 'attention' && Boolean(signOffs[id]),
      records: records[id] ?? [],
    })),
  };
}
