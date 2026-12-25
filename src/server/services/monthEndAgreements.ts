/**
 * What the records add up to on a day beside what their accounts hold: the month-end checklist's last three steps.
 * Each side is the figure a report already gives (receivables and payables by age, the stock history, the balances).
 */
import type { CloseAgreement } from '../../lib/closeChecklist';
import { openingDebitCents, resolveAccountRole } from '../../lib/accountUtils';
import { movesUpTo } from '../../lib/stockInvariants';
import type { StockMove } from '../../lib/stockMoves';
import { isPostable, lineAmount } from '../../lib/txFilters';
import type { ChartAccount, Transaction } from '../../types';
import type { Firestore } from '../db/firestore';
import { balancesAsOf } from './balanceSnapshots';
import { apAgingSummaryReport, arAgingSummaryReport } from './registeredOperationalReports';
import { loadWorkspaceCollection } from './registeredReportCore';

/** Month-end rates move the accounts of foreign documents, not what the documents say; they are no difference. */
const MONTH_END_RATES = ['fx-revaluation', 'fx-revaluation-reversal'];

export async function monthEndAgreements(db: Firestore, workspaceId: string, workspace: Record<string, unknown>, baseCurrency: string, day: string): Promise<CloseAgreement[]> {
  const chart = await loadWorkspaceCollection<ChartAccount>(db, 'chartAccounts', workspaceId);
  const of = (role: string) => chart.filter(account => resolveAccountRole(account) === role);
  const accounts = { ar: of('ar'), ap: of('ap'), inventory: of('inventory') };
  if (!accounts.ar.length && !accounts.ap.length && !accounts.inventory.length) return [];
  const [balances, rates, moves] = await Promise.all([
    balancesAsOf(db, workspaceId, day),
    db.collection('transactions').where('workspaceId', '==', workspaceId).where('metadata.type', 'in', MONTH_END_RATES).get(),
    accounts.inventory.length ? loadWorkspaceCollection<StockMove>(db, 'stockMoves', workspaceId) : [],
  ]);
  const byRates = new Map<string, number>();
  for (const entry of rates.docs.map(doc => doc.data() as Transaction)) {
    if (!isPostable(entry) || String(entry.date || '').slice(0, 10) > day) continue;
    for (const line of entry.lines || []) byRates.set(line.accountId, (byRates.get(line.accountId) || 0) + lineAmount(line, entry, baseCurrency));
  }
  /** debit-positive */
  const held = (list: ChartAccount[]) => list.reduce((sum, account) => sum + openingDebitCents(account) + (balances.accounts[account.id] || 0) - (byRates.get(account.id) || 0), 0);
  const scope = { workspaceId, baseCurrency, timezone: typeof workspace.timezone === 'string' ? workspace.timezone : 'UTC' };
  const open = async (report: typeof arAgingSummaryReport) => {
    const { totals } = await report.compute({ db, scope, workspaceData: workspace } as never, { asOfDate: day } as never);
    return Number(totals?.totalCents) || 0;
  };
  const found = await Promise.all([
    accounts.ar.length ? open(arAgingSummaryReport).then((recordsCents): CloseAgreement => ({ id: 'receivables', recordsCents, booksCents: held(accounts.ar) })) : null,
    accounts.ap.length ? open(apAgingSummaryReport as typeof arAgingSummaryReport).then((recordsCents): CloseAgreement => ({ id: 'payables', recordsCents, booksCents: 0 - held(accounts.ap) })) : null,
    accounts.inventory.length ? { id: 'stock' as const, recordsCents: movesUpTo(moves, day).reduce((sum, move) => sum + (Number(move.valueCents) || 0), 0), booksCents: held(accounts.inventory) } : null,
  ]);
  // books that use none of it (a business without stock) have nothing to compare
  return found.filter((one): one is CloseAgreement => one !== null && (one.recordsCents !== 0 || one.booksCents !== 0));
}
