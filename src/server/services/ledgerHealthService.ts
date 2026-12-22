import { requireLiveDb } from '../db/firestore';
import type { Firestore } from '../db/firestore';
import { runDataChecks, type CheckContext } from '../../lib/dataChecks';
import { healthSummary, newSeriousProblems, problemNotice, type LedgerHealth } from '../../lib/ledgerHealth';
import { formatMoney as formatCurrency } from '../../lib/moneyFormat';
import { formatTzDate } from '../../lib/calendarDate';
import { reconciliationDrift, type ReconciliationRecord } from '../../lib/reconciliationDrift';
import { unusualEntries } from '../../lib/unusualEntries';
import type { ChartAccount, Transaction } from '../../types';
import { logger } from '../utils/logger';
import { notify } from './notificationService';
import { byCodeUnit } from '../../lib/codeUnitOrder';

const SOURCES = {
  transactions: { table: 'transactions', cap: 20000 },
  accounts: { table: 'chartAccounts', cap: 2000 },
  invoices: { table: 'invoices', cap: 10000 },
  bills: { table: 'bills', cap: 10000 },
  recurring: { table: 'recurring', cap: 1000 },
  inventory: { table: 'inventory', cap: 5000 },
  bankLines: { table: 'bankLines', cap: 10000 },
  payments: { table: 'payments', cap: 20000 },
  reconciliations: { table: 'reconciliations', cap: 1000 },
  stockMoves: { table: 'stockMoves', cap: 50000 },
  stockClosings: { table: 'stockClosings', cap: 200 },
  allocations: { table: 'paymentAllocations', cap: 50000 },
} as const;

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

async function booksFingerprint(db: Firestore, workspaceId: string): Promise<string> {
  const existing = await db.tables();
  const parts = Object.values(SOURCES).filter(s => existing.has(s.table)).map(s => `select count(*) as n, max(updated_at) as at from ${db.tableSource(s.table)} where workspace_id = $1`);
  const { rows } = await db.pool.query(`select sum(n)::bigint as n, max(at) as at from (${parts.join(' union all ')}) changes`, [workspaceId]);
  const at = rows[0]?.at as Date | null;
  return `${rows[0]?.n || 0}:${at ? new Date(at).toISOString() : ''}`;
}

export async function checkLedgerHealth(db: Firestore, workspaceId: string, now = new Date()): Promise<{ problems: number; newProblems: number } | null> {
  requireLiveDb(db, 'Ledger health');
  const wsRef = db.collection('workspaces').doc(workspaceId);
  const ws = (await wsRef.get()).data();
  if (!ws || ws.deletedAt) return null;
  const fingerprint = await booksFingerprint(db, workspaceId);
  const loaded = await Promise.all(Object.entries(SOURCES).map(async ([key, s]) => {
    const snap = await db.collection(s.table).where('workspaceId', '==', workspaceId).limit(s.cap).get();
    return [key, snap.docs.map(d => ({ ...d.data(), id: d.id }))] as const;
  }));
  const data = Object.fromEntries(loaded) as unknown as Omit<CheckContext, 'today' | 'baseCurrency'>;
  data.truncated = loaded.filter(([key, rows]) => rows.length >= SOURCES[key as keyof typeof SOURCES].cap).map(([key]) => key);
  const transactionsTruncated = data.truncated.includes('transactions');
  const today = formatTzDate(now, typeof ws.timezone === 'string' ? ws.timezone : 'UTC');
  const findings = runDataChecks({ ...data, today, baseCurrency: String(ws.currency || 'USD'), dimensions: Array.isArray(ws.dimensions) ? ws.dimensions : undefined });
  const fresh = newSeriousProblems(findings, ws.ledgerHealth as LedgerHealth | undefined);
  const kept = ((ws.ledgerHealth as LedgerHealth | undefined)?.reconciled || {}) as Record<string, number>;
  const { baselines, drifted } = transactionsTruncated
    ? { baselines: kept, drifted: [] }
    : reconciliationDrift(data.accounts as ChartAccount[], data.transactions as Transaction[],
      (data as unknown as { reconciliations: ReconciliationRecord[] }).reconciliations || [], kept);
  const summary = { ...healthSummary(findings, now.toISOString(), fingerprint), reconciled: baselines };
  await wsRef.update({ ledgerHealth: summary });
  const currency = String(ws.currency || 'USD');
  for (const d of drifted) {
    await notify(db, {
      workspaceId, kind: 'reconciliation.discrepancy', title: `${d.account.name} no longer matches its reconciled statement`,
      message: `On ${d.statementDate} the books now differ from the statement by ${formatCurrency(d.nowCents, currency)} (it was ${formatCurrency(d.thenCents, currency)} when reconciled): an entry on or before that date was added, changed, voided or deleted.`,
      eventKey: `recon-drift:${d.reconciliationId}:${d.thenCents}:${d.nowCents}`, workspace: ws,
    });
  }
  if (fresh.length) {
    const notice = problemNotice(fresh);
    await notify(db, {
      workspaceId, kind: 'health.problem', title: notice.title, message: notice.message,
      eventKey: `health:${today}:${fresh.map(f => f.id).sort(byCodeUnit).join(',').slice(0, 150)}`, workspace: ws,
    });
  }
  for (const u of (transactionsTruncated ? [] : unusualEntries(data.transactions as Transaction[], data.accounts as ChartAccount[], today))) {
    await notify(db, {
      workspaceId, kind: 'transaction.unusual', title: `An unusual entry on ${u.account.name}`,
      message: `${formatCurrency(u.amountCents, currency)} on ${String(u.transaction.date).slice(0, 10)}${u.transaction.description ? ` ("${String(u.transaction.description).slice(0, 80)}")` : ''}; it usually sees about ${formatCurrency(u.usualCents, currency)}. Check it is right.`,
      eventKey: `unusual:${u.transaction.id}`, recordId: u.transaction.id, workspace: ws,
    });
  }
  return { problems: findings.length, newProblems: fresh.length };
}

export async function runLedgerHealthMonitor(
  db: Firestore,
  opts: { now?: Date; budgetMs?: number; workspaceIds?: string[] } = {},
): Promise<{ checked: number; notified: number; left: number }> {
  requireLiveDb(db, 'Ledger health job');
  const { now = new Date(), budgetMs = 60_000 } = opts;
  const started = Date.now();
  const workspaces = opts.workspaceIds
    ? { docs: (await Promise.all(opts.workspaceIds.map(id => db.collection('workspaces').doc(id).get()))).filter(d => d.exists) }
    : await db.collection('workspaces').get();
  const due: Array<{ id: string; checkedAt: string }> = [];
  for (const doc of workspaces.docs) {
    const ws = doc.data();
    if (!ws || ws.deletedAt) continue;
    const last = ws.ledgerHealth as LedgerHealth | undefined;
    const checkedAt = String(last?.checkedAt || '');
    if (checkedAt && now.getTime() - new Date(checkedAt).getTime() < WEEK_MS && last?.fingerprint === await booksFingerprint(db, doc.id)) continue;
    due.push({ id: doc.id, checkedAt });
  }
  due.sort((a, b) => a.checkedAt.localeCompare(b.checkedAt));
  let checked = 0;
  let notified = 0;
  for (const { id } of due) {
    if (Date.now() - started > budgetMs) break;
    try {
      const result = await checkLedgerHealth(db, id, now);
      if (result) { checked++; if (result.newProblems) notified++; }
    } catch (err) {
      logger.warn('ledger health check failed', { workspaceId: id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { checked, notified, left: due.length - checked };
}

export async function runDailyLedgerHealth() {
  const { getDb } = await import('../db/firestore');
  return runLedgerHealthMonitor(getDb());
}
