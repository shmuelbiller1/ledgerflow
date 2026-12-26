/**
 * What the records add up to on a day beside what their accounts hold: the month-end checklist's last three steps.
 * The open documents and credits are the reports by age, the stock is its history, the accounts are the entries. What
 * cannot be known is left out rather than called a difference.
 */
import type { CloseAgreement } from '../../lib/closeChecklist';
import { isNoSupplierDebt, openingDebitCents, resolveAccountRole, taxPayableInUse } from '../../lib/accountUtils';
import { historyStarts, movesUpTo } from '../../areas/stock/domain/stockInvariants';
import type { StockMove } from '../../lib/stockMoves';
import { isPostable, lineAmount } from '../../lib/txFilters';
import type { ChartAccount, Transaction } from '../../types';
import type { Firestore } from '../db/firestore';
import { agingSettlementEvents, type LedgerRow } from '../reports/agingSettlements';
import { apAgingSummaryReport, arAgingSummaryReport } from './registeredOperationalReports';
import { loadWorkspaceCollection } from './registeredReportCore';

/** Month-end rates move the accounts of foreign documents, not what the documents say; they are no difference. */
const MONTH_END_RATES = new Set(['fx-revaluation', 'fx-revaluation-reversal']);
const DOCUMENT_KEYS = ['invoiceId', 'billId', 'paymentId', 'creditNoteId', 'vendorCreditId'];
type Row = Record<string, unknown> & { id: string };
const day = (value: unknown) => String(value || '').slice(0, 10);
const about = (entry: Transaction) => (entry.metadata || {}) as Record<string, unknown>;

interface Books { db: Firestore; workspaceId: string; workspace: Record<string, unknown>; baseCurrency: string; transactions: Transaction[]; asOf: string }

export async function monthEndAgreements({ db, workspaceId, workspace, baseCurrency, transactions, asOf }: Books): Promise<CloseAgreement[]> {
  const chart = await loadWorkspaceCollection<ChartAccount>(db, 'chartAccounts', workspaceId);
  const posted = transactions.filter(entry => isPostable(entry) && day(entry.date) !== '' && day(entry.date) <= asOf);
  /** debit-positive, by account */
  const sumsOf = (entries: Transaction[]) => {
    const sums = new Map<string, number>();
    for (const entry of entries) for (const line of entry.lines || []) sums.set(line.accountId, (sums.get(line.accountId) || 0) + lineAmount(line, entry, baseCurrency));
    return sums;
  };
  const balances = sumsOf(posted.filter(entry => !MONTH_END_RATES.has(String(about(entry).type))));
  const held = (accounts: ChartAccount[]) => accounts.reduce((sum, account) => sum + openingDebitCents(account) + (balances.get(account.id) || 0), 0);

  // accrued wages or a loan to a colleague may be filed under Payables or Receivables too: what counts here is where
  // invoices, bills and payments go, and only when none has gone anywhere, every such account
  const tax = taxPayableInUse(chart, workspace.defaultAccountMappings as Record<string, string | undefined> | undefined)?.id;
  const used = new Set(posted.filter(entry => DOCUMENT_KEYS.some(key => about(entry)[key])).flatMap(entry => (entry.lines || []).map(line => line.accountId)));
  const control = (role: 'ar' | 'ap') => {
    const all = chart.filter(account => resolveAccountRole(account) === role && account.id !== tax && !isNoSupplierDebt(account));
    const inUse = all.filter(account => used.has(account.id));
    return inUse.length ? inUse : all;
  };
  const accounts = { ar: control('ar'), ap: control('ap'), stock: chart.filter(account => resolveAccountRole(account) === 'inventory') };

  const [payments, allocations, moves, items] = await Promise.all([
    loadWorkspaceCollection<Row>(db, 'payments', workspaceId), loadWorkspaceCollection<Row>(db, 'paymentAllocations', workspaceId),
    accounts.stock.length ? loadWorkspaceCollection<StockMove>(db, 'stockMoves', workspaceId) : [],
    accounts.stock.length ? loadWorkspaceCollection<Row>(db, 'inventory', workspaceId) : [],
  ]);

  /**
   * Money received (paid) that no invoice (bill) was named for yet waits on the receivable (payable) account when the
   * books have no account for deposits. The reports by age do not show it: it is what the payment put there less what
   * it has cleared by that day.
   */
  const entriesOf = new Map<string, Transaction[]>();
  for (const entry of posted) if (about(entry).paymentId) entriesOf.set(String(about(entry).paymentId), [...(entriesOf.get(String(about(entry).paymentId)) || []), entry]);
  const rowsOf = new Map<string, Row[]>();
  for (const row of allocations) if (row.sourceType === 'payment') rowsOf.set(String(row.sourceId), [...(rowsOf.get(String(row.sourceId)) || []), row]);
  const waiting = (side: 'invoice' | 'bill', list: ChartAccount[]) => {
    const ids = new Set(list.map(account => account.id)), sign = side === 'invoice' ? -1 : 1;
    return payments.filter(payment => ids.has(String(payment.advanceAccountId || payment.offsetAccountId || ''))).reduce((sum, payment) => {
      const put = sign * [...sumsOf(entriesOf.get(payment.id) || [])].reduce((total, [id, cents]) => total + (ids.has(id) ? cents : 0), 0);
      const cleared = agingSettlementEvents((rowsOf.get(payment.id) || []) as LedgerRow[], [payment], side, baseCurrency).filter(event => event.date <= asOf).reduce((total, event) => total + event.amountCents, 0);
      return sum + Math.max(0, put - cleared);
    }, 0);
  };
  const open = async (report: typeof arAgingSummaryReport) => {
    const scope = { workspaceId, baseCurrency, timezone: typeof workspace.timezone === 'string' ? workspace.timezone : 'UTC' };
    const { totals } = await report.compute({ db, scope, workspaceData: workspace } as never, { asOfDate: asOf } as never);
    return Number(totals?.totalCents) || 0;
  };
  // stock without a history, or from before it, has no value that is known; books may also keep stock on an account alone
  const moved = new Set(moves.map(move => move.itemId));
  const stockIsKnown = moves.length > 0 && [...historyStarts(moves).values()].every(start => start === 0)
    && items.every(item => item.itemType === 'service' || !Number(item.quantityAtHand) || moved.has(item.id));
  const found: CloseAgreement[] = [];
  if (accounts.ar.length) found.push({ id: 'receivables', recordsCents: await open(arAgingSummaryReport) - waiting('invoice', accounts.ar), booksCents: held(accounts.ar) });
  if (accounts.ap.length) found.push({ id: 'payables', recordsCents: await open(apAgingSummaryReport as typeof arAgingSummaryReport) - waiting('bill', accounts.ap), booksCents: 0 - held(accounts.ap) });
  if (stockIsKnown) found.push({ id: 'stock', recordsCents: movesUpTo(moves, asOf).reduce((sum, move) => sum + (Number(move.valueCents) || 0), 0), booksCents: held(accounts.stock) });
  // books that use none of it have nothing to compare
  return found.filter(one => one.recordsCents !== 0 || one.booksCents !== 0);
}
