/** What the sample company holds, month by month, and whether its books hang together (sampleBusinessYear.ts builds it). */
import { addToDateISO } from './calendarDate';
import type { SampleBusinessYearFixture } from './sampleBusinessYear';
import { stockHistoryProblem, type StockMove } from './stockMoves';
import { isPostable, lineAmount } from './txFilters';

export interface SampleBusinessMonthSummary {
  month: string;
  invoices: number;
  bills: number;
  purchaseOrders: number;
  payments: number;
  stockMoves: number;
  transactions: number;
  invoicedCents: number;
  billedCents: number;
}

export interface SampleBusinessVerification {
  ok: boolean;
  failures: string[];
  monthsCovered: number;
  balancedTransactions: number;
  totalLines: number;
}

export function summarizeSampleBusinessYear(fixture: SampleBusinessYearFixture): SampleBusinessMonthSummary[] {
  const byMonth = new Map<string, SampleBusinessMonthSummary>();
  const first = `${fixture.startDate.slice(0, 7)}-01`;
  for (let m = 0; m < 12; m++) {
    const month = addToDateISO(first, { months: m }).slice(0, 7);
    byMonth.set(month, {
      month, invoices: 0, bills: 0, purchaseOrders: 0,
      payments: 0, stockMoves: 0, transactions: 0, invoicedCents: 0, billedCents: 0,
    });
  }
  for (const inv of fixture.invoices) {
    const row = byMonth.get((inv.date || '').slice(0, 7));
    if (row) { row.invoices += 1; row.invoicedCents += inv.amountCents || 0; }
  }
  for (const bill of fixture.bills) {
    const row = byMonth.get((bill.date || '').slice(0, 7));
    if (row) { row.bills += 1; row.billedCents += bill.amountCents || 0; }
  }
  for (const po of fixture.purchaseOrders) {
    const row = byMonth.get(po.issueDate.slice(0, 7));
    if (row) row.purchaseOrders += 1;
  }
  for (const pay of fixture.payments) {
    const row = byMonth.get((pay.date || '').slice(0, 7));
    if (row) row.payments += 1;
  }
  for (const move of fixture.stockMoves) {
    const row = byMonth.get(move.date.slice(0, 7));
    if (row) row.stockMoves += 1;
  }
  for (const tx of fixture.transactions) {
    const row = byMonth.get(tx.date.slice(0, 7));
    if (row) row.transactions += 1;
  }
  return [...byMonth.values()];
}

export function verifySampleBusinessYear(fixture: SampleBusinessYearFixture): SampleBusinessVerification {
  const failures: string[] = [];
  const accountIds = new Set(fixture.accounts.map(a => a.id));
  const activeMonths = summarizeSampleBusinessYear(fixture).filter(m => m.invoices > 0 && m.bills > 0 && m.transactions > 0);
  if (activeMonths.length !== 12) failures.push(`Expected 12 active months, found ${activeMonths.length}.`);

  let balancedTransactions = 0;
  let totalLines = 0;
  for (const tx of fixture.transactions) {
    if (!isPostable(tx)) continue;
    const sum = (tx.lines || []).reduce((acc, line) => acc + lineAmount(line, tx, fixture.workspace.currency), 0);
    totalLines += (tx.lines || []).length;
    if (sum !== 0) failures.push(`Unbalanced transaction ${tx.id}: sum=${sum}`);
    else balancedTransactions += 1;
    for (const line of tx.lines || []) {
      if (!accountIds.has(line.accountId)) failures.push(`Transaction ${tx.id} references unknown account ${line.accountId}`);
    }
  }

  const movesByItem = new Map<string, StockMove[]>();
  for (const m of fixture.stockMoves) {
    const list = movesByItem.get(m.itemId);
    if (list) list.push(m);
    else movesByItem.set(m.itemId, [m]);
  }
  for (const item of fixture.inventory) {
    if (!movesByItem.has(item.id)) continue;
    const problem = stockHistoryProblem(item, movesByItem.get(item.id) || []);
    if (problem) failures.push(`Stock history drift on ${item.id}: ${problem}`);
  }

  return { ok: failures.length === 0, failures, monthsCovered: activeMonths.length, balancedTransactions, totalLines };
}
