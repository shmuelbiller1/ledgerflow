/**
 * TB-3: one read and run of the books health checks over a workspace, as of a day. This module is
 * browser-safe (no logger and no database import): the nightly monitor, `check_the_books` and the
 * month-end checklist all import it, so they cannot report different results.
 */
import type { Firestore } from '../../../server/db/firestore';
import { runDataChecks, type CheckContext, type CheckFinding } from '../../../lib/dataChecks';
import { booksCurrency } from '../../../lib/bookCurrency';

export const LEDGER_HEALTH_SOURCES = {
  dimensionNodes: { table: 'dimensionNodes', cap: 10000 },
  transactions: { table: 'transactions', cap: 20000 },
  accounts: { table: 'chartAccounts', cap: 2000 },
  invoices: { table: 'invoices', cap: 10000 },
  bills: { table: 'bills', cap: 10000 },
  // what is left unapplied on them is already off the receivable and payable accounts
  creditNotes: { table: 'creditNotes', cap: 5000 },
  vendorCredits: { table: 'vendorCredits', cap: 5000 },
  recurring: { table: 'recurring', cap: 1000 },
  inventory: { table: 'inventory', cap: 5000 },
  bankLines: { table: 'bankLines', cap: 10000 },
  // CB-23: each payment has its entry
  payments: { table: 'payments', cap: 20000 },
  reconciliations: { table: 'reconciliations', cap: 1000 },
  // W-02: the stock history, checked against each item's quantity
  stockMoves: { table: 'stockMoves', cap: 50000 },
  // EG-7: the stock closings, checked against the moves they cover
  stockClosings: { table: 'stockClosings', cap: 200 },
  // EG-10: the payment ledger, checked against each document's amount paid
  allocations: { table: 'paymentAllocations', cap: 50000 },
} as const;

/** The date fields that say when a row belongs in the books, by source; an empty list is a list of facts. */
const DATED_SOURCES: Record<keyof typeof LEDGER_HEALTH_SOURCES, readonly string[]> = {
  dimensionNodes: [], transactions: ['date'], accounts: [], invoices: ['date'], bills: ['date'], creditNotes: ['date'],
  vendorCredits: ['date'], recurring: [], inventory: [], bankLines: ['date'], payments: ['paymentDate', 'date'],
  reconciliations: ['statementDate', 'date'], stockMoves: ['date'], stockClosings: ['date', 'asOfDate'], allocations: ['date'],
};

function throughDate(key: keyof typeof LEDGER_HEALTH_SOURCES, row: Record<string, unknown>, through: string): boolean {
  const fields = DATED_SOURCES[key];
  if (fields.length === 0) return true;
  const found = fields.map(field => row[field]).find(value => typeof value === 'string' && value.trim());
  return !found || String(found).slice(0, 10) <= through;
}

/** Reads every source the health checks use and builds one check context, as of a day (optionally through a day). */
export async function loadWorkspaceDataChecks(
  db: Firestore,
  workspaceId: string,
  workspace: Record<string, unknown>,
  today: string,
  baseCurrency = booksCurrency(workspace),
  through?: string,
): Promise<CheckContext> {
  const loaded = await Promise.all(Object.entries(LEDGER_HEALTH_SOURCES).map(async ([key, s]) => {
    const snap = await db.collection(s.table).where('workspaceId', '==', workspaceId).limit(s.cap).get();
    return [key, snap.docs.map(d => ({ ...d.data(), id: d.id })).filter(row => !through || throughDate(key as keyof typeof LEDGER_HEALTH_SOURCES, row, through))] as const;
  }));
  const data = Object.fromEntries(loaded) as unknown as Omit<CheckContext, 'today' | 'baseCurrency'>;
  // EG-7: a source read up to its cap is partial: the checks over it say so instead of comparing
  data.truncated = loaded.filter(([key, rows]) => rows.length >= LEDGER_HEALTH_SOURCES[key as keyof typeof LEDGER_HEALTH_SOURCES].cap).map(([key]) => key);
  return {
    ...data,
    books: workspace as CheckContext['books'],
    today,
    baseCurrency,
    dimensions: Array.isArray(workspace.dimensions) ? workspace.dimensions as CheckContext['dimensions'] : undefined,
  };
}

export async function runWorkspaceDataChecks(
  db: Firestore,
  workspaceId: string,
  workspace: Record<string, unknown>,
  today: string,
  baseCurrency = booksCurrency(workspace),
  through?: string,
): Promise<CheckFinding[]> {
  return runDataChecks(await loadWorkspaceDataChecks(db, workspaceId, workspace, today, baseCurrency, through));
}
